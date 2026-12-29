/**
 * Offline send outbox — WhatsApp's "clock" queue.
 *
 * A text send that fails with NO HTTP response (airplane mode, dead
 * network) gets persisted here instead of going 'failed'. Every row keeps
 * the send's original client_temp_id as client_ref, so flushing re-POSTs
 * through the same cref_* idempotency key — a re-sent stanza can never
 * duplicate on the wire.
 *
 * Flush triggers: realtime reconnect, app foreground, a slow interval —
 * plus the room injects persisted rows back as queued bubbles so pending
 * sends survive app restarts.
 */
import * as FileSystemLegacy from 'expo-file-system/legacy';
import { chatService } from './chatService';
import { localDb } from './localDb';
import { chatCache } from './chatCache';
import { realtime } from './realtime';
import { appEvents } from './appEvents';
import { Message } from '../types/crm';
import { t } from './i18n';
import { isEmptyTransport400 } from './uploadErrors';
import { compressVideoForUpload } from './videoCompression';

export interface OutboxPayload {
  kind: 'text' | 'media';
  text?: string;
  replyToId?: string | null;
  mentions?: string[] | null;
  sessionId?: number | null;
  // media rows — the file ALWAYS points at the staged copy under
  // documentDirectory (picker/compressor cache files can be reaped by the
  // OS within hours, which is exactly why media was never queued before).
  mediaType?: 'image' | 'video' | 'audio' | 'voice' | 'document';
  file?: { uri: string; name?: string; mimeType?: string; size?: number };
  caption?: string;
  editSpec?: unknown;
  mediaMeta?: { fileName?: string; seconds?: number };
  /** Internal: local video compression already completed/was skipped for
   *  this payload. Prevents every offline retry from paying a full re-encode. */
  videoCompressed?: boolean;
}

export interface OutboxEvent {
  type: 'queued' | 'sent' | 'failed';
  clientRef: string;
  convId: number;
  message?: Message;
  error?: string;
}

const listeners = new Set<(ev: OutboxEvent) => void>();
// client_refs whose upload is IN FLIGHT in this process right now. Without
// this guard the 60s flush tick would start a SECOND upload of the same big
// file while the first is still mid-transmission — and because PHP only
// sees a multipart request after its body fully arrives, NEITHER side can
// dedupe two concurrent in-transit uploads. The server-side cref idempotency
// covers every OTHER ordering; this set covers the only window it can't.
const inFlight = new Set<string>();
let flushing = false;
let initialized = false;

const emit = (ev: OutboxEvent) => {
  for (const fn of listeners) {
    try {
      fn(ev);
    } catch {}
  }
};

const patchConvPreview = (convId: number, text: string) => {
  chatCache.patchConversationEverywhere(convId, {
    last_message: text,
    last_message_type: 'text',
    last_message_direction: 'outgoing',
    last_message_status: 'sent',
    last_message_at: new Date().toISOString(),
  });
};

// ---------- media staging (documentDirectory — survives OS cache sweeps) ----------

const STAGE_DIR = `${FileSystemLegacy.documentDirectory}outbox_media/`;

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

/**
 * Copy the picker/compressor cache file into the app's own documents dir so
 * the queued send survives cache sweeps, restarts and reinstalls-adjacent
 * cleanups. Returns the staged file:// uri, or null when the source is
 * already gone (nothing to queue then).
 */
const stageMediaFile = async (
  clientRef: string,
  file: { uri: string; name?: string; mimeType?: string },
  suffix = ''
): Promise<string | null> => {
  try {
    await ensureStageDir();
    const ext = extOf(file.name, file.mimeType);
    const dest = `${STAGE_DIR}${clientRef}${suffix}${ext}`;
    if (file.uri.startsWith(STAGE_DIR)) return file.uri; // already staged
    await FileSystemLegacy.copyAsync({ from: file.uri, to: dest });
    return dest;
  } catch {
    return null;
  }
};

const deleteStagedFile = (uri?: string) => {
  if (!uri || !uri.startsWith(STAGE_DIR)) return;
  FileSystemLegacy.deleteAsync(uri, { idempotent: true }).catch(() => undefined);
};

const fileSizeOf = async (uri: string): Promise<number> => {
  try {
    const info = await FileSystemLegacy.getInfoAsync(uri);
    return info.exists ? ((info as { size?: number }).size || 0) : 0;
  } catch {
    return 0;
  }
};

/** Compress a queued video during background replay when the live path was
 *  killed before preparation finished. The payload flag makes this a once-
 *  only step; failures deliberately keep the durable raw file. */
const prepareQueuedVideo = async (
  clientRef: string,
  p: OutboxPayload
): Promise<{ uri: string; name?: string; mimeType?: string; size?: number } | undefined> => {
  const file = p.file;
  if (!file?.uri || p.mediaType !== 'video' || p.videoCompressed) return file;
  const compressed = await compressVideoForUpload(file.uri, {
    hd: (p.editSpec as { hd?: boolean } | undefined)?.hd !== false,
  });
  let nextFile = file;
  if (compressed && compressed !== file.uri) {
    const [before, after] = await Promise.all([fileSizeOf(file.uri), fileSizeOf(compressed)]);
    if (after > 0 && (!before || after < before)) {
      const baseName = (file.name || 'video.mp4').replace(/\.[^.]+$/, '');
      const compressedFile = {
        ...file,
        uri: compressed,
        name: `${baseName}.mp4`,
        mimeType: 'video/mp4',
      };
      const stagedCompressed = await stageMediaFile(clientRef, compressedFile, '_c');
      if (stagedCompressed) {
        nextFile = { ...compressedFile, uri: stagedCompressed };
        FileSystemLegacy.deleteAsync(compressed, { idempotent: true }).catch(() => undefined);
        if (file.uri !== stagedCompressed) deleteStagedFile(file.uri);
      } else {
        FileSystemLegacy.deleteAsync(compressed, { idempotent: true }).catch(() => undefined);
      }
    } else {
      FileSystemLegacy.deleteAsync(compressed, { idempotent: true }).catch(() => undefined);
    }
  }
  localDb.updateOutboxPayload(clientRef, { ...p, file: nextFile, videoCompressed: true });
  return nextFile;
};

/** Reap staged files whose outbox row vanished (dismissed bubbles, crashes
 *  mid-write) plus anything older than 7 days — the queue never legitimately
 *  holds a file that long. */
const reapOrphanStagedFiles = async () => {
  try {
    const info = await FileSystemLegacy.getInfoAsync(STAGE_DIR);
    if (!info.exists) return;
    const live = new Set(localDb.listOutbox().map((r) => r.client_ref));
    const cutoff = Date.now() - 7 * 24 * 60 * 60 * 1000;
    const names = await FileSystemLegacy.readDirectoryAsync(STAGE_DIR);
    for (const name of names) {
      const ref = name.replace(/\.[^.]+$/, '').replace(/_c$/, '');
      if (live.has(ref)) continue;
      try {
        const full = `${STAGE_DIR}${name}`;
        const stat = await FileSystemLegacy.getInfoAsync(full);
        const mtime = (stat as any).modificationTime
          ? (stat as any).modificationTime * 1000
          : 0;
        if (!live.has(ref) || mtime < cutoff) {
          FileSystemLegacy.deleteAsync(full, { idempotent: true }).catch(() => undefined);
        }
      } catch {}
    }
  } catch {}
};

export const outboxService = {
  init() {
    if (initialized) return;
    initialized = true;
    realtime.onStatus((s) => {
      if (s === 'connected') void this.flush();
    });
    appEvents.onForeground(() => void this.flush());
    // Backstop — covers "API reachable, socket dead" windows.
    setInterval(() => void this.flush(), 60_000);
    void reapOrphanStagedFiles();
  },

  /** Mark a queued send as actively uploading in this process. */
  markInFlight(clientRef: string) {
    inFlight.add(clientRef);
  },

  unmarkInFlight(clientRef: string) {
    inFlight.delete(clientRef);
  },

  /** Stage a media file into the durable outbox dir (see stageMediaFile). */
  async stageMedia(
    clientRef: string,
    file: { uri: string; name?: string; mimeType?: string },
    suffix = ''
  ): Promise<string | null> {
    return stageMediaFile(clientRef, file, suffix);
  },

  on(fn: (ev: OutboxEvent) => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  enqueue(clientRef: string, convId: number, payload: OutboxPayload) {
    localDb.enqueue(clientRef, convId, payload);
    emit({ type: 'queued', clientRef, convId });
  },

  /** Replace a queued payload in place — used when the initial cache-file
   *  row finishes copying into the durable staged location. Keeps the row's
   *  original created_at/FIFO position and does not re-notify the room. */
  updatePayload(clientRef: string, payload: OutboxPayload) {
    localDb.updateOutboxPayload(clientRef, payload);
  },

  remove(clientRef: string) {
    try {
      const row = localDb.listOutbox().find((r) => r.client_ref === clientRef);
      const uri = (row?.payload as OutboxPayload | undefined)?.file?.uri;
      deleteStagedFile(uri);
    } catch {}
    localDb.removeOutbox(clientRef);
  },

  /** Drop queued sends and their staged files for chats removed from the app.
   *  Any already-running request is left in flight; server-side clear guards
   *  keep it from reopening an inactive thread. */
  removeConversations(conversationIds: number[]) {
    for (const convId of new Set(conversationIds)) {
      for (const row of localDb.outboxForConv(convId)) {
        const uri = (row.payload as OutboxPayload | undefined)?.file?.uri;
        deleteStagedFile(uri);
        localDb.removeOutbox(row.client_ref);
      }
    }
  },

  /** Direct uploads own their HTTP request outside flush(). When they win
   *  after the user left/re-entered the room, the new screen instance still
   *  needs the same morph event a flush replay would have emitted. */
  notifySent(clientRef: string, convId: number, message?: Message) {
    emit({ type: 'sent', clientRef, convId, message });
  },

  forConv(convId: number) {
    return localDb.outboxForConv(convId);
  },

  async flush() {
    if (flushing) return;
    if (!localDb.available) return;
    flushing = true;
    try {
      const rows = localDb.listOutbox();
      for (const row of rows) {
        const p = row.payload as OutboxPayload;
        if (p?.kind === 'media') {
          if (inFlight.has(row.client_ref)) continue; // live upload owns this row
          const outcome = await this.flushMediaRow(row, p);
          if (outcome === 'offline') return; // keep FIFO order — retry next trigger
          continue;
        }
        if (p?.kind !== 'text' || !p.text) {
          localDb.removeOutbox(row.client_ref);
          continue;
        }
        // The direct send path now persists its row BEFORE the first
        // attempt and marks it in-flight. Without this guard a flush tick
        // firing mid-attempt would POST a concurrent copy, get back
        // DUPLICATE_IN_FLIGHT, and DELETE the durable row — losing the
        // message entirely if the original attempt then dies offline.
        if (inFlight.has(row.client_ref)) continue;
        try {
          const res = await chatService.sendMessage(
            row.conv_id,
            p.text,
            p.replyToId ?? null,
            p.sessionId ?? undefined,
            p.mentions ?? null,
            row.client_ref
          );
          if (res && res.success !== false) {
            localDb.removeOutbox(row.client_ref);
            patchConvPreview(row.conv_id, p.text);
            emit({
              type: 'sent',
              clientRef: row.client_ref,
              convId: row.conv_id,
              message: res.message,
            });
          } else if (res?.code === 'DUPLICATE_IN_FLIGHT') {
            // The original attempt is already mid-flight — adopt, don't resend.
            localDb.removeOutbox(row.client_ref);
            emit({ type: 'sent', clientRef: row.client_ref, convId: row.conv_id });
          } else {
            // Definitive server rejection — stop queueing, surface failure.
            localDb.removeOutbox(row.client_ref);
            emit({
              type: 'failed',
              clientRef: row.client_ref,
              convId: row.conv_id,
              error: res?.message || t('فشل الإرسال'),
            });
          }
        } catch (err: any) {
          if (!err?.response) {
            // Still offline — keep FIFO order and retry on the next trigger.
            return;
          }
          localDb.removeOutbox(row.client_ref);
          emit({
            type: 'failed',
            clientRef: row.client_ref,
            convId: row.conv_id,
            error: err?.response?.data?.message || t('فشل الإرسال'),
          });
        }
      }
    } finally {
      flushing = false;
    }
  },

  /**
   * Replay one queued media send. The backend dedupes on the same cref_*
   * idempotency key, so re-uploading after a kill mid-upload can never
   * duplicate the message — worst case it adopts the already-sent row.
   * Returns 'offline' when the network never answered (row kept, FIFO halt).
   */
  async flushMediaRow(
    row: { client_ref: string; conv_id: number },
    p: OutboxPayload
  ): Promise<'done' | 'offline'> {
    if (!p.file?.uri || !p.mediaType) {
      this.remove(row.client_ref);
      return 'done';
    }
    // A staged file that got reaped externally (cleaner apps, manual wipe)
    // can never send — surface the failure instead of retrying forever.
    try {
      const info = await FileSystemLegacy.getInfoAsync(p.file.uri);
      if (!info.exists || (info as any).size === 0) {
        this.remove(row.client_ref);
        emit({
          type: 'failed',
          clientRef: row.client_ref,
          convId: row.conv_id,
          error: t('الملف لم يعد متاحًا على الجهاز'),
        });
        return 'done';
      }
    } catch {}
    inFlight.add(row.client_ref);
    let res: any;
    try {
      const uploadFile = (await prepareQueuedVideo(row.client_ref, p)) || p.file;
      res = await chatService.sendMedia(
        row.conv_id,
        uploadFile,
        p.mediaType,
        {
          caption: p.caption || undefined,
          sessionId: p.sessionId ?? undefined,
          replyToId: p.replyToId ?? null,
          editSpec: (p.editSpec as any) ?? null,
          clientRef: row.client_ref,
        }
      );
      if (res && res.success !== false) {
        this.remove(row.client_ref);
        const label =
          p.caption ||
          (p.mediaType === 'image'
            ? t('📷 صورة')
            : p.mediaType === 'video'
              ? t('🎥 فيديو')
              : p.mediaType === 'document'
                ? t('📄 مستند')
                : t('🎤 تسجيل صوتي'));
        chatCache.patchConversationEverywhere(row.conv_id, {
          last_message: label,
          last_message_type: p.mediaType,
          last_message_direction: 'outgoing',
          last_message_status: 'sent',
          last_message_at: new Date().toISOString(),
        });
        emit({
          type: 'sent',
          clientRef: row.client_ref,
          convId: row.conv_id,
          message: res.message,
        });
      } else if (res?.code === 'DUPLICATE_IN_FLIGHT') {
        this.remove(row.client_ref);
        emit({ type: 'sent', clientRef: row.client_ref, convId: row.conv_id });
      } else {
        this.remove(row.client_ref);
        emit({
          type: 'failed',
          clientRef: row.client_ref,
          convId: row.conv_id,
          error: res?.message || t('فشل الإرسال'),
        });
      }
    } catch (err: any) {
      if (!err?.response) {
        return 'offline';
      }
      // Timeouts are ambiguous — the server may hold the row in flight;
      // keep queueing rather than risk a parallel duplicate upload. A bare
      // nginx 400 is the poisoned keep-alive socket artifact, not a verdict:
      // it must never delete the only durable copy of the user's media.
      if (err?.response?.status === 504 || err?.code === 'ECONNABORTED' || isEmptyTransport400(err)) {
        return 'offline';
      }
      this.remove(row.client_ref);
      emit({
        type: 'failed',
        clientRef: row.client_ref,
        convId: row.conv_id,
        error: err?.response?.data?.message || t('فشل الإرسال'),
      });
    } finally {
      inFlight.delete(row.client_ref);
    }
    return 'done';
  },
};
