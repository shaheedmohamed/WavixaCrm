/**
 * Local SQLite store — the durable layer under chatCache.
 *
 * Design rules (offline-parity without breaking the live paths):
 *  - The API stays the source of truth; this module is only ever consulted
 *    for cold-start paint and when a network call fails.
 *  - expo-sqlite is required LAZILY: a JS bundle shipped OTA to an old
 *    binary without the native module must degrade to the AsyncStorage
 *    snapshot instead of crashing at import time.
 *  - All reads/writes are synchronous (openDatabaseSync) and tiny — every
 *    write is called from chatCache's already-debounced persist path.
 */
import { Conversation, Message, PinnedPreview, ChatList } from '../types/crm';

let SQLite: typeof import('expo-sqlite') | null = null;
try {
  // eslint-disable-next-line @typescript-eslint/no-require-imports -- lazy require: an OTA'd bundle on an old binary must degrade to AsyncStorage, not crash at import.
  SQLite = require('expo-sqlite');
} catch {
  SQLite = null;
}

let db: import('expo-sqlite').SQLiteDatabase | null = null;
let initTried = false;

const DB_NAME = 'wavixa.db';

// Per-scope caps — the live list only renders page-1 (~60), the rest is
// offline gravy, so keep a deep-but-bounded bench.
const CONVS_PER_SCOPE = 250;
const THREADS_KEPT = 60;
const THREAD_MSG_TAIL = 40;

const convSortMs = (c: Conversation): number => {
  if (c.is_pinned) {
    return (
      (c.pinned_at ? Date.parse(c.pinned_at) : NaN) ||
      (c.created_at ? Date.parse(c.created_at) : NaN) ||
      c.id ||
      0
    );
  }
  return (c.last_message_at ? Date.parse(c.last_message_at) : NaN) || c.id || 0;
};

const msgSortMs = (m: Message): number => {
  const t = m.timestamp ? Date.parse(m.timestamp) : NaN;
  return Number.isFinite(t) ? t : (m.id as number) || 0;
};

const stripMsg = (m: Message): Message => {
  const { retry_payload: _rp, local_uri: _lu, client_temp_id: _ct, ...rest } = m;
  return rest as Message;
};

const parseRows = <T>(rows: { data: string }[]): T[] => {
  const out: T[] = [];
  for (const r of rows) {
    try {
      out.push(JSON.parse(r.data) as T);
    } catch {}
  }
  return out;
};

export const localDb = {
  /** True once the database opened and its schema exists. False on every
   *  failure — callers must fall back to the AsyncStorage snapshot. */
  get available(): boolean {
    return db != null;
  },

  init(): boolean {
    if (db) return true;
    if (initTried || !SQLite) return false;
    initTried = true;
    try {
      const handle = SQLite.openDatabaseSync(DB_NAME);
      handle.execSync(`
        PRAGMA journal_mode = WAL;
        PRAGMA user_version = 1;
        CREATE TABLE IF NOT EXISTS meta (
          k TEXT PRIMARY KEY,
          v TEXT
        );
        CREATE TABLE IF NOT EXISTS convs (
          scope TEXT NOT NULL,
          id INTEGER NOT NULL,
          ord INTEGER NOT NULL DEFAULT 0,
          pin INTEGER NOT NULL DEFAULT 0,
          data TEXT NOT NULL,
          PRIMARY KEY (scope, id)
        );
        CREATE INDEX IF NOT EXISTS convs_scope_order
          ON convs(scope, pin DESC, ord DESC);
        CREATE TABLE IF NOT EXISTS threads (
          conv_id INTEGER PRIMARY KEY,
          data TEXT NOT NULL,
          updated_at INTEGER NOT NULL DEFAULT 0
        );
        CREATE TABLE IF NOT EXISTS msgs (
          conv_id INTEGER NOT NULL,
          id INTEGER NOT NULL,
          ord INTEGER NOT NULL DEFAULT 0,
          data TEXT NOT NULL,
          PRIMARY KEY (conv_id, id)
        );
        CREATE INDEX IF NOT EXISTS msgs_conv_order
          ON msgs(conv_id, id DESC);
        CREATE TABLE IF NOT EXISTS outbox (
          client_ref TEXT PRIMARY KEY,
          conv_id INTEGER NOT NULL,
          payload TEXT NOT NULL,
          created_at INTEGER NOT NULL DEFAULT 0
        );
      `);
      db = handle;
      return true;
    } catch {
      db = null;
      return false;
    }
  },

  // ---------- conversations ----------

  getConvs(scope: string, limit = CONVS_PER_SCOPE): Conversation[] {
    if (!db) return [];
    try {
      const rows = db.getAllSync<{ data: string }>(
        'SELECT data FROM convs WHERE scope = ? ORDER BY pin DESC, ord DESC, id DESC LIMIT ?',
        [scope, limit]
      );
      return parseRows<Conversation>(rows);
    } catch {
      return [];
    }
  },

  /** Every scope currently stored — hydrate paints all buckets at once so
   *  a cold start lands on whatever tab the user last viewed. */
  getAllConvs(): Map<string, Conversation[]> {
    const out = new Map<string, Conversation[]>();
    if (!db) return out;
    try {
      const rows = db.getAllSync<{ scope: string; data: string }>(
        'SELECT scope, data FROM convs ORDER BY pin DESC, ord DESC, id DESC'
      );
      for (const r of rows) {
        let list = out.get(r.scope);
        if (!list) {
          list = [];
          out.set(r.scope, list);
        }
        if (list.length >= CONVS_PER_SCOPE) continue;
        try {
          list.push(JSON.parse(r.data) as Conversation);
        } catch {}
      }
    } catch {}
    return out;
  },

  putConvs(scope: string, convs: Conversation[]) {
    if (!db || !convs.length) return;
    try {
      db.withTransactionSync(() => {
        const stmt = db!.prepareSync(
          'INSERT OR REPLACE INTO convs (scope, id, ord, pin, data) VALUES (?, ?, ?, ?, ?)'
        );
        try {
          for (const c of convs.slice(0, CONVS_PER_SCOPE)) {
            stmt.executeSync([
              scope,
              c.id,
              convSortMs(c),
              c.is_pinned ? 1 : 0,
              JSON.stringify(c),
            ]);
          }
        } finally {
          stmt.finalizeSync();
        }
        // Keep the bench bounded — drop anything past the cap.
        db!.runSync(
          `DELETE FROM convs WHERE scope = ? AND id NOT IN (
             SELECT id FROM convs WHERE scope = ?
             ORDER BY pin DESC, ord DESC, id DESC LIMIT ?
           )`,
          [scope, scope, CONVS_PER_SCOPE]
        );
      });
    } catch {}
  },

  getConv(convId: number): Conversation | null {
    if (!db || !convId) return null;
    try {
      const row = db.getFirstSync<{ data: string }>(
        'SELECT data FROM convs WHERE id = ? ORDER BY pin DESC, ord DESC LIMIT 1',
        [convId]
      );
      return row ? (JSON.parse(row.data) as Conversation) : null;
    } catch {
      return null;
    }
  },

  /** Insert/update one conversation in a scope without rewriting the whole
   *  bucket — push-time sync uses this when a brand-new chat arrives. */
  putConv(scope: string, conv: Conversation) {
    if (!db || !conv?.id) return;
    try {
      db.runSync(
        'INSERT OR REPLACE INTO convs (scope, id, ord, pin, data) VALUES (?, ?, ?, ?, ?)',
        [scope, conv.id, convSortMs(conv), conv.is_pinned ? 1 : 0, JSON.stringify(conv)]
      );
    } catch {}
  },

  /** Permanently drop every local copy of cleared conversations — all scope
   *  buckets, room tails, offline message pages and queued sends. This is a
   *  LOCAL-ONLY purge: the server database rows are deliberately preserved. */
  removeConversations(convIds: number[]) {
    if (!db) return;
    const ids = Array.from(new Set(convIds.map((id) => Number(id)).filter((id) => id > 0)));
    if (!ids.length) return;
    const marks = ids.map(() => '?').join(',');
    try {
      db.withTransactionSync(() => {
        db!.runSync(`DELETE FROM convs WHERE id IN (${marks})`, ids);
        db!.runSync(`DELETE FROM threads WHERE conv_id IN (${marks})`, ids);
        db!.runSync(`DELETE FROM msgs WHERE conv_id IN (${marks})`, ids);
        db!.runSync(`DELETE FROM outbox WHERE conv_id IN (${marks})`, ids);
      });
    } catch {}
  },

  /** Patch every scoped copy of one conversation. Returns how many cached
   *  rows were updated; callers use 0 to decide whether to insert a new row. */
  patchConv(convId: number, patch: Partial<Conversation>): number {
    if (!db || !convId) return 0;
    let changed = 0;
    try {
      const rows = db.getAllSync<{ scope: string; data: string }>(
        'SELECT scope, data FROM convs WHERE id = ?',
        [convId]
      );
      db.withTransactionSync(() => {
        const stmt = db!.prepareSync(
          'UPDATE convs SET ord = ?, pin = ?, data = ? WHERE scope = ? AND id = ?'
        );
        try {
          for (const r of rows) {
            try {
              const cur = JSON.parse(r.data) as Conversation;
              const next = { ...cur, ...patch } as Conversation;
              stmt.executeSync([
                convSortMs(next),
                next.is_pinned ? 1 : 0,
                JSON.stringify(next),
                r.scope,
                convId,
              ]);
              changed++;
            } catch {}
          }
        } finally {
          stmt.finalizeSync();
        }
      });
    } catch {}
    return changed;
  },

  // ---------- threads (room tail snapshot) ----------

  getThread(convId: number): { messages: Message[]; pinned: PinnedPreview | null; hasMore: boolean; updatedAt: number } | null {
    if (!db || !convId) return null;
    try {
      const row = db.getFirstSync<{ data: string }>(
        'SELECT data FROM threads WHERE conv_id = ?',
        [convId]
      );
      if (!row) return null;
      const t = JSON.parse(row.data);
      if (!t || !Array.isArray(t.messages)) return null;
      return {
        messages: t.messages,
        pinned: t.pinned ?? null,
        hasMore: Boolean(t.hasMore),
        updatedAt: Number(t.updatedAt) || 0,
      };
    } catch {
      return null;
    }
  },

  getAllThreads(): Map<number, { messages: Message[]; pinned: PinnedPreview | null; hasMore: boolean; updatedAt: number }> {
    const out = new Map<
      number,
      { messages: Message[]; pinned: PinnedPreview | null; hasMore: boolean; updatedAt: number }
    >();
    if (!db) return out;
    try {
      const rows = db.getAllSync<{ conv_id: number; data: string }>(
        'SELECT conv_id, data FROM threads ORDER BY updated_at DESC LIMIT ?',
        [THREADS_KEPT]
      );
      for (const r of rows) {
        try {
          const t = JSON.parse(r.data);
          if (t && Array.isArray(t.messages)) {
            out.set(r.conv_id, {
              messages: t.messages,
              pinned: t.pinned ?? null,
              hasMore: Boolean(t.hasMore),
              updatedAt: Number(t.updatedAt) || 0,
            });
          }
        } catch {}
      }
    } catch {}
    return out;
  },

  putThread(
    convId: number,
    thread: { messages: Message[]; pinned: PinnedPreview | null; hasMore: boolean; updatedAt: number }
  ) {
    if (!db) return;
    try {
      const serializable = {
        ...thread,
        messages: thread.messages
          .filter((m) => !m.client_temp_id)
          .slice(-THREAD_MSG_TAIL)
          .map(stripMsg),
      };
      db.withTransactionSync(() => {
        db!.runSync('INSERT OR REPLACE INTO threads (conv_id, data, updated_at) VALUES (?, ?, ?)', [
          convId,
          JSON.stringify(serializable),
          thread.updatedAt,
        ]);
        const stmt = db!.prepareSync(
          'INSERT OR REPLACE INTO msgs (conv_id, id, ord, data) VALUES (?, ?, ?, ?)'
        );
        try {
          for (const m of thread.messages) {
            // Server rows only — client_temp_id bubbles aren't durable.
            if (m.client_temp_id || !(m.id > 0)) continue;
            stmt.executeSync([convId, m.id, msgSortMs(m), JSON.stringify(stripMsg(m))]);
          }
        } finally {
          stmt.finalizeSync();
        }
      });
    } catch {}
  },

  /** Older page for offline scroll-back — mirrors the API's before_id
   *  paging exactly (id ordering == chronological on auto-increment ids). */
  getOlderMsgs(convId: number, beforeId: number, limit = 45): Message[] {
    if (!db) return [];
    try {
      const rows = db.getAllSync<{ data: string }>(
        'SELECT data FROM msgs WHERE conv_id = ? AND id < ? ORDER BY id DESC LIMIT ?',
        [convId, beforeId, limit]
      );
      return parseRows<Message>(rows).reverse();
    } catch {
      return [];
    }
  },

  /** Tail page for the "room opened while offline" paint. */
  getRecentMsgs(convId: number, limit = 60): Message[] {
    if (!db) return [];
    try {
      const rows = db.getAllSync<{ data: string }>(
        'SELECT data FROM msgs WHERE conv_id = ? ORDER BY id DESC LIMIT ?',
        [convId, limit]
      );
      return parseRows<Message>(rows).reverse();
    } catch {
      return [];
    }
  },

  pruneThreads(keep = THREADS_KEPT) {
    if (!db) return;
    try {
      db.runSync(
        `DELETE FROM threads WHERE conv_id NOT IN (
           SELECT conv_id FROM threads ORDER BY updated_at DESC LIMIT ?
         )`,
        [keep]
      );
    } catch {}
  },

  // ---------- outbox (offline send queue) ----------

  enqueue(ref: string, convId: number, payload: unknown) {
    if (!db) return;
    try {
      db.runSync(
        'INSERT OR REPLACE INTO outbox (client_ref, conv_id, payload, created_at) VALUES (?, ?, ?, ?)',
        [ref, convId, JSON.stringify(payload), Date.now()]
      );
    } catch {}
  },

  listOutbox(): { client_ref: string; conv_id: number; payload: any; created_at: number }[] {
    if (!db) return [];
    try {
      const rows = db.getAllSync<{ client_ref: string; conv_id: number; payload: string; created_at: number }>(
        'SELECT client_ref, conv_id, payload, created_at FROM outbox ORDER BY created_at ASC'
      );
      const out: { client_ref: string; conv_id: number; payload: any; created_at: number }[] = [];
      for (const r of rows) {
        try {
          out.push({ ...r, payload: JSON.parse(r.payload) });
        } catch {}
      }
      return out;
    } catch {
      return [];
    }
  },

  outboxForConv(convId: number) {
    return this.listOutbox().filter((r) => r.conv_id === convId);
  },

  updateOutboxPayload(ref: string, payload: unknown) {
    if (!db) return;
    try {
      db.runSync('UPDATE outbox SET payload = ? WHERE client_ref = ?', [JSON.stringify(payload), ref]);
    } catch {}
  },

  removeOutbox(ref: string) {
    if (!db) return;
    try {
      db.runSync('DELETE FROM outbox WHERE client_ref = ?', [ref]);
    } catch {}
  },

  // ---------- key/value (chat lists, sync cursors) ----------

  kvGet(key: string): string | null {
    if (!db) return null;
    try {
      const row = db.getFirstSync<{ v: string }>('SELECT v FROM meta WHERE k = ?', [key]);
      return row?.v ?? null;
    } catch {
      return null;
    }
  },

  kvSet(key: string, value: string) {
    if (!db) return;
    try {
      db.runSync('INSERT OR REPLACE INTO meta (k, v) VALUES (?, ?)', [key, value]);
    } catch {}
  },

  getLists(): ChatList[] {
    const raw = this.kvGet('chat_lists');
    if (!raw) return [];
    try {
      const parsed = JSON.parse(raw);
      return Array.isArray(parsed) ? parsed : [];
    } catch {
      return [];
    }
  },

  setLists(lists: ChatList[]) {
    this.kvSet('chat_lists', JSON.stringify(lists));
  },

  // ---------- maintenance ----------

  clearAll() {
    if (!db) return;
    try {
      db.execSync(
        "DELETE FROM convs; DELETE FROM threads; DELETE FROM msgs; DELETE FROM meta WHERE k != 'app_lang'; DELETE FROM outbox;"
      );
    } catch {}
  },
};
