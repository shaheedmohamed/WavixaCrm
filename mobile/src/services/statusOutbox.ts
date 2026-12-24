/**
 * Status upload queue — WhatsApp's posting pipeline for «حالتي». Every
 * status post enters here FIRST: the ring shows it immediately with live
 * upload progress, jobs persist across app kills (kv-store), and the
 * serial pump retries on its own — realtime reconnect, app foreground,
 * and a 60s backstop tick all flush the queue.
 *
 * Media is staged into documentDirectory before the first upload attempt:
 * picker/compressor cache files can be reaped by the OS within hours, and a
 * persisted job that points at a dead cache uri can never finish.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { File } from 'expo-file-system';
import * as FileSystemLegacy from 'expo-file-system/legacy';
import { localDb } from './localDb';
import { chatService } from './chatService';
import { realtime } from './realtime';
import { appEvents } from './appEvents';
import { retryableStatusUploadError } from './uploadErrors';
import { compressVideoForUpload } from './videoCompression';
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
  /** WhatsApp splits long videos into ≤30s story segments. All segments in
   *  one group share ONE uploaded server-side master keyed by this group id;
   *  without it the same 100MB clip was uploaded once per segment. */
  segmentGroup?: string;
  segmentIndex?: number;
  segmentCount?: number;
  /** Internal recovery flag: the shared server master expired, so this
   *  segment must re-upload its local copy once and preserve it again. */
  sourceReupload?: boolean;
  /** Internal: local video compression already ran (or was consciously
   *  skipped) for the staged master — prevents re-encoding after every app
   *  restart while still allowing resume when the first attempt died. */
  videoPrepared?: boolean;
  // Upload state — drives the «حالتي» ring progress + retry strip.
  state: StatusJobState;
  pct: number; // 0-100
  attempts: number;
  last_error?: string;
  /** Failed retryable jobs become eligible again at this timestamp. Without
   *  it the pump used to pick the same failed row forever and block the
   *  whole queue while looking permanently "uploading". */
  next_retry_at?: number;
  /** Internal: the row is visible instantly while picker/cache files are
   *  copied into the durable status_media dir. The pump skips it until done. */
  staging?: boolean;
}

type PostOpts = Omit<
  StatusOutboxJob,
  'id' | 'created_at' | 'state' | 'pct' | 'attempts' | 'last_error' | 'next_retry_at' | 'staging' | 'sourceReupload' | 'videoPrepared'
>;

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

const errorText = (e: unknown): string => {
  const err = e as { response?: { data?: { message?: string } }; message?: string };
  return err?.response?.data?.message || err?.message || 'network error';
};

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

// ---------- durable media staging ----------

const STAGE_DIR = `${FileSystemLegacy.documentDirectory}status_media/`;

const ensureStageDir = async () => {
  try {
    const info = await FileSystemLegacy.getInfoAsync(STAGE_DIR);
    if (!info.exists) {
      await FileSystemLegacy.makeDirectoryAsync(STAGE_DIR, { intermediates: true });
    }
  } catch {}
};

const extOf = (name?: string, mime?: string): string => {
  const fromName = name?.split('.').pop();
  if (fromName && fromName.length <= 5 && fromName !== name) return `.${fromName.toLowerCase()}`;
  const base = (mime || '').split(';')[0].split('/')[1] || '';
  if (base) return `.${base.replace('jpeg', 'jpg').replace('mp4a', 'm4a')}`;
  return '.bin';
};

const stageStatusFile = async (
  jobId: string,
  suffix: '' | '_music' | '_c',
  file: { uri: string; name?: string; mimeType?: string }
): Promise<string | null> => {
  try {
    if (file.uri.startsWith(STAGE_DIR)) return file.uri;
    await ensureStageDir();
    const dest = `${STAGE_DIR}${jobId}${suffix}${extOf(file.name, file.mimeType)}`;
    await FileSystemLegacy.copyAsync({ from: file.uri, to: dest });
    return dest;
  } catch {
    return null;
  }
};

const deleteStagedFile = (uri?: string | null) => {
  if (!uri || !uri.startsWith(STAGE_DIR)) return;
  FileSystemLegacy.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
};

const deleteStagedFileIfUnused = (uri: string | null | undefined, exceptJobId: string) => {
  if (!uri || !uri.startsWith(STAGE_DIR)) return;
  const stillUsed = jobs.some(
    (j) => j.id !== exceptJobId && (j.file?.uri === uri || j.music?.uri === uri)
  );
  if (!stillUsed) deleteStagedFile(uri);
};

const reapOrphanStagedFiles = async () => {
  try {
    const info = await FileSystemLegacy.getInfoAsync(STAGE_DIR);
    if (!info.exists) return;
    const live = new Set(jobs.map((j) => j.id));
    const liveUris = new Set(
      jobs.flatMap((j) => [j.file?.uri, j.music?.uri].filter((x): x is string => !!x))
    );
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const names = await FileSystemLegacy.readDirectoryAsync(STAGE_DIR);
    for (const name of names) {
      const base = name.replace(/\.[^.]+$/, '');
      const owner = base.replace(/_(?:music|c)$/, '');
      const full = `${STAGE_DIR}${name}`;
      if (live.has(owner) || liveUris.has(full)) continue;
      try {
        const stat = await FileSystemLegacy.getInfoAsync(full);
        const mtime = (stat as { modificationTime?: number }).modificationTime
          ? (stat as { modificationTime?: number }).modificationTime! * 1000
          : 0;
        if (!live.has(owner) || mtime < cutoff) {
          FileSystemLegacy.deleteAsync(full, { idempotent: true }).catch(() => undefined);
        }
      } catch {}
    }
  } catch {}
};

const fileSizeOf = async (uri: string): Promise<number> => {
  try {
    const info = await FileSystemLegacy.getInfoAsync(uri);
    return info.exists && typeof (info as { size?: number }).size === 'number'
      ? (info as { size?: number }).size!
      : 0;
  } catch {
    return 0;
  }
};

/** Local WhatsApp-style compression. The input here is ALREADY the durable
 *  staged master whenever possible; the compressed output is then staged as
 *  `<job>_c.mp4` and the raw staged copy is released. Compression failure is
 *  never fatal — the durable original remains uploadable. */
const prepareVideoFile = async (
  job: StatusOutboxJob,
  file: { uri: string; name?: string; mimeType?: string }
): Promise<{ uri: string; name?: string; mimeType?: string }> => {
  if (job.kind !== 'video') return file;
  const compressed = await compressVideoForUpload(file.uri, {
    hd: job.editSpec?.hd !== false,
    onProgress: (pct) => patch(job.id, { pct: Math.max(1, Math.min(96, pct)) }),
  });
  if (!compressed || compressed === file.uri) return file;
  const [before, after] = await Promise.all([fileSizeOf(file.uri), fileSizeOf(compressed)]);
  if (!after || (before > 0 && after >= before)) {
    FileSystemLegacy.deleteAsync(compressed, { idempotent: true }).catch(() => undefined);
    return file;
  }
  const baseName = (file.name || 'status_video.mp4').replace(/\.[^.]+$/, '');
  const compressedFile = {
    ...file,
    uri: compressed,
    name: `${baseName}.mp4`,
    mimeType: 'video/mp4',
  };
  const stagedCompressed = await stageStatusFile(job.id, '_c', compressedFile);
  if (!stagedCompressed) return file;
  FileSystemLegacy.deleteAsync(compressed, { idempotent: true }).catch(() => undefined);
  if (file.uri !== stagedCompressed) deleteStagedFileIfUnused(file.uri, job.id);
  return { ...compressedFile, uri: stagedCompressed };
};

/** Segment followers reuse the leader's durable prepared master. Their
 *  editSpec carries the distinct trim window; the bytes underneath are the
 *  same source video, so per-segment copies would only waste phone storage. */
const shareGroupMasterFile = (
  leader: StatusOutboxJob,
  file?: { uri: string; name?: string; mimeType?: string }
) => {
  if (!leader.segmentGroup || (leader.segmentIndex ?? 0) !== 0) return;
  if (!file?.uri || !file.uri.startsWith(STAGE_DIR)) return;
  let changed = false;
  jobs = jobs.map((j) => {
    if (j.id === leader.id || j.segmentGroup !== leader.segmentGroup || (j.segmentIndex ?? 0) <= 0) return j;
    changed = true;
    return { ...j, file: { ...(j.file || {}), uri: file.uri, name: file.name, mimeType: file.mimeType } };
  });
  if (changed) {
    persist();
    notify();
  }
};

/** Copy picker/cache media into the durable queue directory, then unlock the
 *  job for the pump. If copying fails we deliberately keep the original uri —
 *  an immediate upload can still succeed, and the row is no worse than the
 *  pre-staging implementation. */
const prepareJobMedia = async (jobId: string) => {
  const job = jobs.find((j) => j.id === jobId);
  if (!job?.staging) return;
  let file = job.file;
  if (file?.uri && !file.uri.startsWith(STAGE_DIR)) {
    // Durability comes BEFORE the potentially minutes-long video transcode.
    // Persist this staged uri immediately: if Android kills the app halfway
    // through compression, the retry still owns a complete copy of the raw
    // media instead of pointing at a long-dead picker cache file.
    const stagedOriginal = await stageStatusFile(jobId, '', file);
    if (stagedOriginal) {
      file = { ...file, uri: stagedOriginal };
      if (jobs.some((j) => j.id === jobId)) patch(jobId, { file, staging: true });
    }
  }
  // Music is small compared with video — durable-copy it before the long
  // transcode too, or a mid-compression kill can silently lose the track.
  let music = job.music;
  if (music?.uri && !music.uri.startsWith(STAGE_DIR)) {
    const stagedMusic = await stageStatusFile(jobId, '_music', music);
    if (stagedMusic) {
      music = { ...music, uri: stagedMusic };
      if (jobs.some((j) => j.id === jobId)) patch(jobId, { file, music, staging: true });
    }
  }
  let videoPrepared = job.videoPrepared;
  if (file?.uri && job.kind === 'video' && !videoPrepared) {
    file = await prepareVideoFile({ ...job, file }, file);
    videoPrepared = true;
  }
  if (!jobs.some((j) => j.id === jobId)) return;
  patch(jobId, { file, music, staging: undefined, pct: 0, videoPrepared });
  shareGroupMasterFile(job, file);
  void pump();
};

/** Preparation must be failure-containment, never a hidden dead end: any
 *  unexpected exception still lets the durable/raw job enter the upload pump. */
const prepareJobMediaSafely = (jobId: string) => {
  void prepareJobMedia(jobId).catch(() => {
    if (jobs.some((j) => j.id === jobId)) {
      patch(jobId, { staging: undefined, pct: 0, videoPrepared: true });
    }
    void pump();
  });
};

const usesSharedMaster = (job: StatusOutboxJob): boolean =>
  !!job.segmentGroup && (job.segmentIndex ?? 0) > 0 && !job.sourceReupload;

const retryDelayMs = (attempts: number): number => {
  const exp = Math.min(5, Math.max(0, attempts - 1));
  return Math.min(15 * 60_000, 30_000 * 2 ** exp);
};

const runJob = async (job: StatusOutboxJob) => {
  if (job.staging) return;
  // A missing media file can never be sent — drop it like the chat outbox
  // drops dead payloads, no retry will resurrect it.
  if (!usesSharedMaster(job) && job.file?.uri && !fileExists(job.file.uri)) {
    statusOutbox.remove(job.id);
    return;
  }
  const music = job.music?.uri && fileExists(job.music.uri) ? job.music : undefined;
  patch(job.id, { state: 'uploading', pct: 0, next_retry_at: undefined });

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
        sourceUploadToken: job.segmentGroup,
        sourcePreserve: !!job.segmentGroup && ((job.segmentIndex ?? 0) === 0 || !!job.sourceReupload),
        sourceFinal: !!job.segmentGroup && (job.segmentIndex ?? 0) === (job.segmentCount ?? 0) - 1,
        useSharedSource: usesSharedMaster(job),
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
      patch(job.id, {
        state: 'failed',
        last_error: res?.message || 'post rejected',
        attempts: job.attempts + attempt + 1,
        next_retry_at: undefined,
      });
      return;
    } catch (e) {
      const err = e as { response?: { status?: number; data?: unknown }; code?: string; message?: string };
      const responseData = err.response?.data as { code?: unknown } | undefined;
      if (
        err.response?.status === 410 &&
        responseData?.code === 'SOURCE_UPLOAD_EXPIRED' &&
        job.segmentGroup &&
        usesSharedMaster(job)
      ) {
        // The 12h server-side master expired before this follower got its
        // turn. Re-enter the queue immediately; the next attempt sends the
        // local master once with source_preserve and rebuilds the shared copy.
        patch(job.id, {
          state: 'queued',
          pct: 0,
          sourceReupload: true,
          last_error: undefined,
          next_retry_at: undefined,
        });
        return;
      }
      const attempts = job.attempts + attempt + 1;
      if (!retryableStatusUploadError(err)) {
        patch(job.id, {
          state: 'failed',
          last_error: errorText(e),
          attempts,
          next_retry_at: undefined,
        });
        return;
      }
      // Retryable → short inline backoff loop. After the inline attempts die,
      // the row becomes eligible again on a real future backoff instead of
      // being picked instantly forever (the infinite-pump bug).
      if (attempt < 2) await sleep(2000 * (attempt + 1));
      else {
        patch(job.id, {
          state: 'failed',
          last_error: errorText(e),
          attempts,
          next_retry_at: Date.now() + retryDelayMs(attempts),
        });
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
      const nowTs = Date.now();
      // A segment leader that died for good (no retry scheduled) strands its
      // followers on «جاري النشر» forever — the server-side shared master
      // can never exist. Fail them so the queue drains like WhatsApp.
      for (const f of jobs) {
        if (!f.segmentGroup || (f.segmentIndex ?? 0) === 0) continue;
        if (f.state !== 'queued' && !(f.state === 'failed' && f.next_retry_at)) continue;
        const leader = jobs.find(
          (x) => x.segmentGroup === f.segmentGroup && (x.segmentIndex ?? 0) === 0
        );
        if (leader && leader.state === 'failed' && !leader.next_retry_at) {
          patch(f.id, {
            state: 'failed',
            last_error: f.last_error || 'segment leader failed',
            next_retry_at: undefined,
          });
        }
      }
      const next = jobs.find((j) => {
        if (j.staging) return false;
        const eligible =
          j.state === 'queued' || (j.state === 'failed' && !!j.next_retry_at && j.next_retry_at <= nowTs);
        if (!eligible) return false;
        // Followers depend on segment zero's shared server master. While the
        // leader row exists (staging/uploading/failed), running a follower
        // would either 410 or reorder the story — wait for the leader to
        // finish and disappear, or for the user to remove it.
        if (j.segmentGroup && (j.segmentIndex ?? 0) > 0) {
          const leaderPresent = jobs.some(
            (x) => x.segmentGroup === j.segmentGroup && (x.segmentIndex ?? 0) === 0
          );
          if (leaderPresent) return false;
        }
        return true;
      });
      if (!next) break;
      const missingBefore = !!next.file?.uri && !usesSharedMaster(next) && !fileExists(next.file.uri);
      await runJob(next);
      const now = jobs.find((j) => j.id === next.id);
      if (!now) {
        stats[missingBefore ? 'dropped' : 'sent']++;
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
      // Rows written by the pre-backoff version have no next_retry_at. Treat
      // them as due once after upgrade instead of parking them forever.
      if (j.state === 'failed' && j.next_retry_at === undefined) {
        changed = true;
        return { ...j, next_retry_at: 0 };
      }
      return j;
    });
    loaded = true;
    if (changed) persist();
    notify();
    for (const j of jobs) {
      if (j.staging) prepareJobMediaSafely(j.id);
    }
    void reapOrphanStagedFiles();
    // init() can race this async load on app start; without an explicit kick
    // restored text/follower jobs waited for the 60s backstop unnecessarily.
    void pump();
  },

  /** Every post enters here — the job shows in «حالتي» instantly and the
   *  pump runs it as soon as its media has a durable staged copy. */
  submit(opts: PostOpts): string {
    const id = `so_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    // Segment followers normally post from the leader's server-side master,
    // so copying/compressing the same source once per segment would waste
    // exactly the bandwidth and CPU this design exists to save. The leader
    // shares its durable staged uri back into followers after preparation.
    const groupFollower = !!opts.segmentGroup && (opts.segmentIndex ?? 0) > 0;
    const needsStaging = !!(opts.file?.uri || opts.music?.uri) && !groupFollower;
    jobs = [
      ...jobs,
      {
        ...opts,
        id,
        created_at: Date.now(),
        state: 'queued',
        pct: 0,
        attempts: 0,
        staging: needsStaging,
      },
    ];
    persist();
    notify();
    if (needsStaging) prepareJobMediaSafely(id);
    else void pump();
    return id;
  },

  /** Legacy entry — a direct postStatus failure parks here. Prefer
   *  `submit` for new posts; this stays for the composer's catch path. */
  add(opts: PostOpts, noResponse: boolean) {
    if (!noResponse) return;
    this.submit(opts);
  },

  remove(id: string) {
    const job = jobs.find((j) => j.id === id);
    deleteStagedFileIfUnused(job?.file?.uri, id);
    deleteStagedFileIfUnused(job?.music?.uri, id);
    jobs = jobs.filter((j) => j.id !== id);
    persist();
    notify();
  },

  retry(id: string) {
    const j = jobs.find((x) => x.id === id);
    if (!j) return;
    patch(id, { state: 'queued', attempts: 0, pct: 0, last_error: undefined, next_retry_at: undefined });
    void pump();
  },

  clear() {
    for (const j of jobs) {
      deleteStagedFile(j.file?.uri);
      deleteStagedFile(j.music?.uri);
    }
    jobs = [];
    persist();
    notify();
  },

  /** Retry every failed job in order — the strip's bulk button routes here;
   *  automatic pumping only picks failed rows whose backoff has expired. */
  async retryAll(): Promise<{ sent: number; failed: number; dropped: number }> {
    let changed = false;
    jobs = jobs.map((j) => {
      if (j.state !== 'failed') return j;
      changed = true;
      return {
        ...j,
        state: 'queued' as const,
        attempts: 0,
        pct: 0,
        last_error: undefined,
        next_retry_at: undefined,
      };
    });
    if (changed) {
      persist();
      notify();
    }
    return pump();
  },
};

// Seed from disk lazily — screens subscribe before any save runs.
void statusOutbox.load();

export const statusOutboxLoaded = () => loaded;
