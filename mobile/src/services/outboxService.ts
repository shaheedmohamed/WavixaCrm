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
import { chatService } from './chatService';
import { localDb } from './localDb';
import { chatCache } from './chatCache';
import { realtime } from './realtime';
import { appEvents } from './appEvents';
import { Message } from '../types/crm';
import { t } from './i18n';

export interface OutboxPayload {
  kind: 'text';
  text: string;
  replyToId?: string | null;
  mentions?: string[] | null;
  sessionId?: number | null;
}

export interface OutboxEvent {
  type: 'queued' | 'sent' | 'failed';
  clientRef: string;
  convId: number;
  message?: Message;
  error?: string;
}

const listeners = new Set<(ev: OutboxEvent) => void>();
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
  },

  on(fn: (ev: OutboxEvent) => void): () => void {
    listeners.add(fn);
    return () => listeners.delete(fn);
  },

  enqueue(clientRef: string, convId: number, payload: OutboxPayload) {
    localDb.enqueue(clientRef, convId, payload);
    emit({ type: 'queued', clientRef, convId });
  },

  remove(clientRef: string) {
    localDb.removeOutbox(clientRef);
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
        if (p?.kind !== 'text' || !p.text) {
          localDb.removeOutbox(row.client_ref);
          continue;
        }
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
};
