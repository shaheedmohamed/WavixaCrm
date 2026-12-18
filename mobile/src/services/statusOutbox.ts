/**
 * Status outbox — WhatsApp's "couldn't send" queue for status posts. A
 * postStatus call that fails with NO HTTP response (`!err.response`,
 * network dead) is persisted so «حالتي» can offer retry instead of losing
 * the story — same idempotence model as chat's outboxService.
 *
 * Media caveat (same as chat): the queued file uri can vanish from the
 * cache dir, so retry verifies File.exists first and drops dead jobs.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { File } from 'expo-file-system';
import { localDb } from './localDb';
import { chatService } from './chatService';
import type { MediaEditSpec, StatusPrivacy } from '../types/crm';

const AS_KEY = 'wavixa_status_outbox_v1';
const KV_KEY = 'status_outbox';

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
}

let jobs: StatusOutboxJob[] = [];
let loaded = false;
const listeners = new Set<() => void>();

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

export const statusOutbox = {
  get: () => jobs,
  subscribe: (fn: () => void) => {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },

  async load(): Promise<void> {
    try {
      if (localDb.init()) {
        const raw = localDb.kvGet(KV_KEY);
        if (raw) jobs = JSON.parse(raw) as StatusOutboxJob[];
        loaded = true;
        notify();
        return;
      }
    } catch {}
    try {
      const raw = await AsyncStorage.getItem(AS_KEY);
      if (raw) jobs = JSON.parse(raw) as StatusOutboxJob[];
    } catch {}
    loaded = true;
    notify();
  },

  /** Queue a failed post. `noResponse` = the request never reached the
   *  server (same gate as chat outbox — server-side failures aren't
   *  retried silently because the status may already exist there). */
  add(opts: Omit<StatusOutboxJob, 'id' | 'created_at'>, noResponse: boolean) {
    if (!noResponse) return;
    jobs = [
      ...jobs,
      { ...opts, id: `so_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`, created_at: Date.now() },
    ];
    persist();
    notify();
  },

  remove(id: string) {
    jobs = jobs.filter((j) => j.id !== id);
    persist();
    notify();
  },

  clear() {
    jobs = [];
    persist();
    notify();
  },

  /** Retry every queued job in order. Returns counts for the caller's
   *  toast; dead-file jobs are dropped uncounted. */
  async retryAll(): Promise<{ sent: number; failed: number; dropped: number }> {
    let sent = 0;
    let failed = 0;
    let dropped = 0;
    for (const job of [...jobs]) {
      if (job.file?.uri) {
        try {
          if (!new File(job.file.uri).exists) {
            this.remove(job.id);
            dropped++;
            continue;
          }
        } catch {
          this.remove(job.id);
          dropped++;
          continue;
        }
      }
      // A vanished music track doesn't kill the retry — post without it.
      let music = job.music;
      if (music?.uri) {
        try {
          if (!new File(music.uri).exists) music = undefined;
        } catch {
          music = undefined;
        }
      }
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
        });
        if (res?.success) {
          this.remove(job.id);
          sent++;
        } else {
          failed++;
        }
      } catch {
        failed++;
      }
    }
    return { sent, failed, dropped };
  },
};

// Seed from disk lazily — screens subscribe before any save runs.
void statusOutbox.load();

export const statusOutboxLoaded = () => loaded;
