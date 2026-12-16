import { Directory, File, Paths } from 'expo-file-system';
import { Message } from '../types/crm';
import { mediaSrc } from './media';

// On-device media cache — WhatsApp-style auto-download. Voice notes, images
// and stickers are fetched to <documents>/media_cache/ in the background while
// the user reads the chat, so tapping play / opening the viewer never waits on
// the network. Videos and documents stay tap-to-download (too heavy to
// prefetch). Lives under the documents dir (not cache) so the OS can't evict
// it, and `hasFragileUserData` preserves it across uninstall+reinstall.
//
// Lookups are synchronous: a Map<messages.id, file:// uri> hydrated by the
// prefetch pass, plus a one-shot disk stat per message so rows cached in a
// previous session hit instantly on first render.

const cached = new Map<number, string>(); // message id -> file:// uri
const checked = new Set<number>(); // ids already stat'ed this session
const inflight = new Set<number>(); // ids currently downloading
const failed = new Set<number>(); // download blew up — don't hammer per merge
const listeners = new Set<() => void>();
let version = 0;

const PREFETCH_TYPES = new Set(['audio', 'voice', 'image', 'sticker']);
const MAX_PREFETCH_BYTES = 25 * 1024 * 1024;
const RETAIN_MS = 14 * 24 * 60 * 60 * 1000; // reap files older than 14 days
const CONCURRENCY = 3;

let mediaDir: Directory | null = null;
const dir = (): Directory => {
  if (!mediaDir) {
    mediaDir = new Directory(Paths.document, 'media_cache');
    if (!mediaDir.exists) {
      try {
        mediaDir.create({ intermediates: true, idempotent: true });
      } catch {}
    }
  }
  return mediaDir;
};

const MIME_EXT: Record<string, string> = {
  'audio/ogg': '.ogg',
  'audio/opus': '.ogg',
  'audio/mpeg': '.mp3',
  'audio/mp4': '.m4a',
  'audio/m4a': '.m4a',
  'audio/aac': '.aac',
  'audio/amr': '.amr',
  'audio/wav': '.wav',
  'audio/webm': '.webm',
  'image/jpeg': '.jpg',
  'image/jpg': '.jpg',
  'image/png': '.png',
  'image/webp': '.webp',
  'image/gif': '.gif',
  'video/mp4': '.mp4',
  'video/3gpp': '.3gp',
  'application/pdf': '.pdf',
};

type MediaLike = Pick<
  Message,
  'id' | 'local_uri' | 'media_url' | 'media_meta' | 'media_mime_type' | 'media_size' | 'message_type'
>;

const fileFor = (m: MediaLike): File => {
  // Mimes arrive like "audio/ogg; codecs=opus" — match on the base type.
  const mime = (m.media_mime_type || '').split(';')[0].trim().toLowerCase();
  let ext = MIME_EXT[mime] || '';
  if (!ext && m.media_url) {
    const seg = m.media_url.split('/').pop()?.split('?')[0] || '';
    const i = seg.lastIndexOf('.');
    if (i > 0 && seg.length - i <= 6) ext = seg.slice(i);
  }
  if (!ext) ext = '.bin';
  return new File(dir(), `m_${m.id}${ext}`);
};

/** file:// URI if this message's media is already on disk, else null. */
export const getCachedMediaUri = (m: MediaLike | null | undefined): string | null => {
  if (!m?.id || m.local_uri) return null;
  const hit = cached.get(m.id);
  if (hit) return hit;
  if (checked.has(m.id)) return null;
  checked.add(m.id);
  try {
    const f = fileFor(m);
    if (f.exists && (f.size ?? 0) > 0) {
      cached.set(m.id, f.uri);
      return f.uri;
    }
  } catch {}
  return null;
};

/** Monotonic fill counter — pair with useSyncExternalStore to rebuild
 *  aggregate lists (viewer gallery) when any file lands. */
export const mediaCacheVersion = (): number => version;

/** Subscribe to cache fills — pair with useSyncExternalStore + getCachedMediaUri. */
export const subscribeMediaCache = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => {
    listeners.delete(fn);
  };
};

const notify = () => {
  version++;
  for (const fn of listeners) {
    try {
      fn();
    } catch {}
  }
};

const pending: { id: number; url: string; m: MediaLike }[] = [];
const pendingIds = new Set<number>();
let active = 0;
let reaped = false;
let reapTimer: ReturnType<typeof setTimeout> | null = null;

const reapOnce = () => {
  if (reaped || reapTimer) return;
  // Defer filesystem directory scan so opening the first chat never stalls.
  reapTimer = setTimeout(() => {
    reapTimer = null;
    if (reaped) return;
    reaped = true;
    try {
      const cutoff = Date.now() - RETAIN_MS;
      for (const entry of dir().list()) {
        if (entry instanceof File && (entry.modificationTime ?? 0) < cutoff) {
          try {
            entry.delete();
          } catch {}
        }
      }
    } catch {}
  }, 8000);
};

const drain = () => {
  while (active < CONCURRENCY && pending.length) {
    const task = pending.shift()!;
    pendingIds.delete(task.id);
    if (cached.has(task.id) || inflight.has(task.id)) continue;
    inflight.add(task.id);
    active++;
    (async () => {
      try {
        const dest = fileFor(task.m);
        if (dest.exists && (dest.size ?? 0) > 0) {
          cached.set(task.id, dest.uri);
        } else {
          const f = await File.downloadFileAsync(task.url, dest);
          if (f?.exists && (f.size ?? 0) > 0) cached.set(task.id, f.uri);
        }
        notify();
      } catch {
        try {
          fileFor(task.m).delete(); // drop the partial download
        } catch {}
        failed.add(task.id);
      } finally {
        inflight.delete(task.id);
        active--;
        drain();
      }
    })();
  }
};

/** Queue downloads for every prefetch-eligible media message in the list.
 *  Cheap to call on each poll merge — already-cached/in-flight rows skip out. */
export const prefetchMediaFiles = (
  messages: readonly Message[] | null | undefined,
  token?: string | null
): void => {
  if (!messages?.length) return;
  reapOnce();
  for (const m of messages) {
    if (!m?.id || m.local_uri || !PREFETCH_TYPES.has(m.message_type)) continue;
    if (cached.has(m.id) || inflight.has(m.id) || failed.has(m.id) || pendingIds.has(m.id)) continue;
    if (m.media_size && m.media_size > MAX_PREFETCH_BYTES) continue;
    const url = mediaSrc(m, token);
    if (!url || !/^https?:/i.test(url)) continue;
    pendingIds.add(m.id);
    pending.push({ id: m.id, url, m });
  }
  drain();
};
