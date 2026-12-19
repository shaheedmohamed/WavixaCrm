/**
 * Status upload queue — WhatsApp's posting pipeline for «حالتي». Every
 * status post enters here FIRST: the ring shows it immediately with live
 * upload progress, jobs persist across app kills (kv-store), and the
 * serial pump retries on its own — realtime reconnect, app foreground,
 * and a 60s backstop tick all flush the queue.
 *
 * Media caveat (same as chat outbox): the queued file uri can vanish from
 * the cache dir, so each run verifies File.exists first and drops dead
 * jobs; a vanished music track just posts without it.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { File } from 'expo-file-system';
import { localDb } from './localDb';
import { chatService } from './chatService';
import { realtime } from './realtime';
import { appEvents } from './appEvents';
import type { MediaEditSpec, StatusPrivacy } from '../types/crm';

const AS_KEY = 'wavixa_status_outbox_v1';
const KV_KEY = 'status_outbox';

export type StatusJobState = 'queued' | 'uploading' | 'failed';

export interface StatusOutboxJob {
  id: string;
  created_at: number;
  kind: 'text' | 'image' | 'video' | 'voice';
  text?: string;
  caption?: string;
  file?: { uri: string; name?: string; mimeType?: string };
  editSpec?: MediaEditSpec | null;
  backgroundColor?: string;
  font?: number;
  privacy?: StatusPrivacy | null;
  mentions?: string[];
  music?: { uri: string; name?: string; mimeType?: string };
  // Upload state — drives the «حالتي» ring progress + retry strip.
  state: StatusJobState;
  pct: number; // 0-100
  attempts: number;
  last_error?: string;
}

type PostOpts = Omit<StatusOutboxJob, 'id' | 'created_at' | 'state' | 'pct' | 'attempts' | 'last_error'>;

let jobs: StatusOutboxJob[] = [];
let loaded = false;
let pumping = false;
let initialized = false;
const listeners = new Set<() => void>();
const postedListeners = new Set<(job: StatusOutboxJob) => void>();

const notify = () => listeners.forEach((l) => l());

const persist = () => {
  const raw = JSON.stringify(jobs);
  try {
    if (localDb.init()) {
      localDb.kvSet(KV_KEY, raw);
      return;
    }
  } catch {}
  AsyncStorage.setItem(AS_KEY, raw).catch(() => {});
};

const patch = (id: string, p: Partial<StatusOutboxJob>) => {
  jobs = jobs.map((j) => (j.id === id ? { ...j, ...p } : j));
  persist();
  notify();
};

const fileExists = (uri?: string | null): boolean => {
  if (!uri) return true;
  try {
    return new File(uri).exists;
  } catch {
    return false;
  }
};

// Server answers that mean "try again later" rather than a real rejection —
// the engine 409s while the session re-establishes and nginx 502s flap.
const retryable = (e: { response?: { status?: number } }): boolean =>
  !e?.response || [408, 409, 425, 429, 500, 502, 503, 504].includes(e.response?.status ?? 0);

const errorText = (e: unknown): string => {
  const err = e as { response?: { data?: { message?: string } }; message?: string };
  return err?.response?.data?.message || err?.message || 'network error';
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

const runJob = async (job: StatusOutboxJob) => {
  // A missing media file can never be sent — drop it like the chat outbox
  // drops dead payloads, no retry will resurrect it.
  if (job.file?.uri && !fileExists(job.file.uri)) {
    statusOutbox.remove(job.id);
    return;
  }
  const music = job.music?.uri && fileExists(job.music.uri) ? job.music : undefined;
  patch(job.id, { state: 'uploading' });

  for (let attempt = 0; attempt < 3; attempt++) {
    try {
      const res = await chatService.postStatus({
        type: job.kind,
        text: job.text,
        caption: job.caption,
        file: job.file,
        editSpec: job.editSpec,
        backgroundColor: job.backgroundColor,
        font: job.font,
        privacy: job.privacy ?? undefined,
        mentions: job.mentions,
        music,
        // The job id doubles as the idempotency key — stable across every
        // retry, so a timed-out post that actually landed can't duplicate.
        postRef: job.id,
        onUploadProgress: (p) => patch(job.id, { pct: p }),
      });
      if (res?.success) {
        const done = jobs.find((j) => j.id === job.id);
        statusOutbox.remove(job.id);
        if (done) postedListeners.forEach((fn) => { try { fn(done); } catch {} });
        return;
      }
      // success:false — the API answered but refused; retrying the same
      // payload won't change a validation verdict, park it as failed.
      patch(job.id, { state: 'failed', last_error: res?.message || 'post rejected', attempts: job.attempts + attempt + 1 });
      return;
    } catch (e) {
      const err = e as { response?: { status?: number } };
      if (!retryable(err)) {
        patch(job.id, { state: 'failed', last_error: errorText(e), attempts: job.attempts + attempt + 1 });
        return;
      }
      // Retryable → short inline backoff loop (the serial pump won't pick
      // the next job until this one resolves). The persisted queue + flush
      // triggers cover the case where all inline attempts die.
      if (attempt < 2) await sleep(2000 * (attempt + 1));
      else {
        patch(job.id, { state: 'failed', last_error: errorText(e), attempts: job.attempts + attempt + 1 });
        return;
      }
    }
  }
};

// Serial pump — one upload at a time like the WhatsApp outbox; a batch of
// queued stories fans out in order instead of racing for bandwidth.
const pump = async (): Promise<{ sent: number; failed: number; dropped: number }> => {
  if (pumping) return { sent: 0, failed: 0, dropped: 0 };
  pumping = true;
  const stats = { sent: 0, failed: 0, dropped: 0 };
  try {
    for (;;) {
      const next = jobs.find((j) => j.state === 'queued' || j.state === 'failed');
      if (!next) break;
      await runJob(next);
      const now = jobs.find((j) => j.id === next.id);
      if (!now) {
        stats[next.file?.uri && !fileExists(next.file.uri) ? 'dropped' : 'sent']++;
      } else if (now.state === 'failed') {
        stats.failed++;
      }
    }
  } finally {
    pumping = false;
  }
  return stats;
};

export const statusOutbox = {
  get: () => jobs,
  subscribe: (fn: () => void) => {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },

  /** Fires for every successful post — screens refresh their lists. */
  onPosted(fn: (job: StatusOutboxJob) => void): () => void {
    postedListeners.add(fn);
    return () => {
      postedListeners.delete(fn);
    };
  },

  init() {
    if (initialized) return;
    initialized = true;
    realtime.onStatus((s) => {
      if (s === 'connected') void pump();
    });
    appEvents.onForeground(() => void pump());
    setInterval(() => void pump(), 60_000);
    void pump();
  },

  async load(): Promise<void> {
    try {
      if (localDb.init()) {
        const raw = localDb.kvGet(KV_KEY);
        if (raw) jobs = JSON.parse(raw) as StatusOutboxJob[];
      } else {
        throw new Error('no-db');
      }
    } catch {
      try {
        const raw = await AsyncStorage.getItem(AS_KEY);
        if (raw) jobs = JSON.parse(raw) as StatusOutboxJob[];
      } catch {}
    }
    // Anything that was mid-flight when the app died rejoins the queue —
    // WhatsApp does the same resume, it never drops a posting story.
    let changed = false;
    jobs = jobs.map((j) => {
      if (j.state === 'uploading' || j.state === 'queued') {
        changed = true;
        return { ...j, state: 'queued' as const, pct: 0 };
      }
      return j;
    });
    loaded = true;
    if (changed) persist();
    notify();
  },

  /** Every post enters here — the job shows in «حالتي» instantly and the
   *  pump runs it. Returns the job id for callers that want it. */
  submit(opts: PostOpts): string {
    const id = `so_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    jobs = [
      ...jobs,
      { ...opts, id, created_at: Date.now(), state: 'queued', pct: 0, attempts: 0 },
    ];
    persist();
    notify();
    void pump();
    return id;
  },

  /** Legacy entry — a direct postStatus failure parks here. Prefer
   *  `submit` for new posts; this stays for the composer's catch path. */
  add(opts: PostOpts, noResponse: boolean) {
    if (!noResponse) return;
    this.submit(opts);
  },

  remove(id: string) {
    jobs = jobs.filter((j) => j.id !== id);
    persist();
    notify();
  },

  retry(id: string) {
    const j = jobs.find((x) => x.id === id);
    if (!j) return;
    patch(id, { state: 'queued', attempts: 0, pct: 0, last_error: undefined });
    void pump();
  },

  clear() {
    jobs = [];
    persist();
    notify();
  },

  /** Retry every queued/failed job in order — the strip's bulk button
   *  routes here; the pump serializes with any in-flight upload. */
  async retryAll(): Promise<{ sent: number; failed: number; dropped: number }> {
    return pump();
  },
};

// Seed from disk lazily — screens subscribe before any save runs.
void statusOutbox.load();

export const statusOutboxLoaded = () => loaded;
