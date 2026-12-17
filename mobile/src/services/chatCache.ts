import AsyncStorage from '@react-native-async-storage/async-storage';
import { ChatList, Conversation, Message, PinnedPreview } from '../types/crm';
import { chatService } from './chatService';
import { localDb } from './localDb';

const deferPersist = (fn: () => void) => {
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(() => setTimeout(fn, 0));
  } else {
    setTimeout(fn, 0);
  }
};

const CONVS_STORAGE_KEY = 'wavixa_cache_convs_v1';
const MSGS_STORAGE_KEY = 'wavixa_cache_msgs_v1';
const LISTS_STORAGE_KEY = 'wavixa_cache_lists_v1';
const OWNER_STORAGE_KEY = 'wavixa_cache_owner_v1';

export interface CachedThread {
  messages: Message[];
  pinned: PinnedPreview | null;
  hasMore: boolean;
  updatedAt: number;
}

const convsMemory = new Map<string, Conversation[]>();
const msgsMemory = new Map<number, CachedThread>();
const inFlightPrefetches = new Map<number, Promise<CachedThread | null>>();
let prefetchQueue: number[] = [];
let isQueueRunning = false;
let listsMemory: ChatList[] = [];
let hydrated = false;
let hydratePromise: Promise<void> | null = null;
let saveConvsTimer: ReturnType<typeof setTimeout> | null = null;
let saveMsgsTimer: ReturnType<typeof setTimeout> | null = null;

export const chatCache = {
  async hydrate(ownerId?: number | null): Promise<void> {
    // Validate the snapshot's owner before touching memory — a different
    // account on this device must never see the previous user's chats.
    if (ownerId != null) {
      await this._ensureOwner(ownerId);
    }
    if (hydrated) return;
    if (hydratePromise) return hydratePromise;
    hydratePromise = (async () => {
      let seedDb = false;
      try {
        const dbReady = localDb.init();
        if (dbReady) {
          for (const [k, v] of localDb.getAllConvs()) {
            if (Array.isArray(v) && v.length && !convsMemory.has(k)) {
              convsMemory.set(k, v);
            }
          }
          for (const [id, t] of localDb.getAllThreads()) {
            if (!msgsMemory.has(id)) msgsMemory.set(id, t);
          }
          const lists = localDb.getLists();
          if (lists.length && listsMemory.length === 0) {
            listsMemory = lists;
          }
        }

        // AsyncStorage fallback — the older snapshot migrates into SQLite
        // once; on a binary without the native module it stays the store.
        const needFallback =
          !dbReady || (convsMemory.size === 0 && msgsMemory.size === 0);
        if (needFallback) {
          const [rawConvs, rawMsgs, rawLists] = await Promise.all([
            AsyncStorage.getItem(CONVS_STORAGE_KEY),
            AsyncStorage.getItem(MSGS_STORAGE_KEY),
            AsyncStorage.getItem(LISTS_STORAGE_KEY),
          ]);
          if (rawConvs) {
            const parsed = JSON.parse(rawConvs) as Record<string, Conversation[]>;
            for (const [k, v] of Object.entries(parsed)) {
              if (Array.isArray(v) && !convsMemory.has(k)) {
                convsMemory.set(k, v);
              }
            }
          }
          if (rawMsgs) {
            const parsed = JSON.parse(rawMsgs) as Record<string, CachedThread>;
            for (const [k, v] of Object.entries(parsed)) {
              const id = Number(k);
              if (id && v && Array.isArray(v.messages) && !msgsMemory.has(id)) {
                msgsMemory.set(id, v);
              }
            }
          }
          if (rawLists) {
            const parsed = JSON.parse(rawLists);
            if (Array.isArray(parsed) && listsMemory.length === 0) {
              listsMemory = parsed;
            }
          }
          seedDb = dbReady && (convsMemory.size > 0 || msgsMemory.size > 0);
        }
      } catch {
      } finally {
        hydrated = true;
        // Restore check — a reinstall that kept app data (hasFragileUserData)
        // lands here with a non-empty snapshot. Stamp it once so support can
        // tell "restored from preserved copy" apart from "fresh sync".
        if (convsMemory.size > 0 || msgsMemory.size > 0) {
          const info = {
            at: Date.now(),
            scopes: convsMemory.size,
            threads: msgsMemory.size,
            source: localDb.available ? 'sqlite' : 'asyncstorage',
          };
          try {
            if (localDb.available) localDb.kvSet('last_snapshot_restore', JSON.stringify(info));
          } catch {}
          console.info(
            `[chatCache] snapshot restored — ${info.scopes} scopes / ${info.threads} threads (${info.source})`
          );
        }
        if (seedDb) {
          deferPersist(() => this._seedDb());
        }
      }
    })();
    return hydratePromise;
  },

  // One-time AsyncStorage → SQLite copy so existing users keep their
  // snapshot across the upgrade instead of cold-starting empty once.
  _seedDb() {
    for (const [k, v] of convsMemory.entries()) localDb.putConvs(k, v);
    for (const [id, t] of msgsMemory.entries()) localDb.putThread(id, t);
    if (listsMemory.length) localDb.setLists(listsMemory);
  },

  async _ensureOwner(ownerId: number): Promise<void> {
    try {
      const raw = await AsyncStorage.getItem(OWNER_STORAGE_KEY);
      if (raw == null) {
        await AsyncStorage.setItem(OWNER_STORAGE_KEY, JSON.stringify(ownerId));
        return;
      }
      if (Number(JSON.parse(raw)) !== ownerId) {
        await this.clear();
        await AsyncStorage.setItem(OWNER_STORAGE_KEY, JSON.stringify(ownerId));
      }
    } catch {}
  },

  async clear(): Promise<void> {
    convsMemory.clear();
    msgsMemory.clear();
    listsMemory = [];
    prefetchQueue = [];
    // init() first — clear() can run pre-hydrate (owner mismatch), and the
    // sqlite rows must be wiped too or the next hydrate reads them back.
    if (localDb.init()) localDb.clearAll();
    try {
      await AsyncStorage.multiRemove([
        CONVS_STORAGE_KEY,
        MSGS_STORAGE_KEY,
        LISTS_STORAGE_KEY,
        OWNER_STORAGE_KEY,
        // Statuses snapshot — account-scoped data, must not survive a switch.
        'wavixa_statuses_v1',
      ]);
    } catch {}
  },

  getConversations(scopeKey: string): Conversation[] | null {
    return convsMemory.get(scopeKey) || null;
  },

  setConversations(scopeKey: string, list: Conversation[]) {
    convsMemory.set(scopeKey, list);
    if (saveConvsTimer) clearTimeout(saveConvsTimer);
    saveConvsTimer = setTimeout(() => {
      deferPersist(() => {
        if (localDb.available) {
          for (const [k, v] of convsMemory.entries()) {
            localDb.putConvs(k, v);
          }
          return;
        }
        const obj: Record<string, Conversation[]> = {};
        let kept = 0;
        for (const [k, v] of convsMemory.entries()) {
          if (kept >= 4 && k !== scopeKey) continue;
          obj[k] = v.slice(0, 80);
          kept++;
        }
        AsyncStorage.setItem(CONVS_STORAGE_KEY, JSON.stringify(obj)).catch(() => {});
      });
    }, 1500);
  },

  patchConversationEverywhere(convId: number, patch: Partial<Conversation>) {
    for (const [k, list] of convsMemory.entries()) {
      const idx = list.findIndex((c) => c.id === convId);
      if (idx !== -1) {
        const next = list.slice();
        next[idx] = { ...next[idx], ...patch };
        convsMemory.set(k, next);
      }
    }
  },

  getThread(conversationId: number): CachedThread | null {
    return msgsMemory.get(conversationId) || null;
  },

  setThread(conversationId: number, data: { messages: Message[]; pinned?: PinnedPreview | null; hasMore?: boolean }) {
    const existing = msgsMemory.get(conversationId);
    const persistedMessages = data.messages.filter((m) => !m.client_temp_id).slice(-60);
    msgsMemory.set(conversationId, {
      messages: data.messages,
      pinned: data.pinned !== undefined ? data.pinned : existing?.pinned ?? null,
      hasMore: data.hasMore !== undefined ? data.hasMore : existing?.hasMore ?? false,
      updatedAt: Date.now(),
    });

    if (saveMsgsTimer) clearTimeout(saveMsgsTimer);
    saveMsgsTimer = setTimeout(() => {
      // Defer persistence past active gestures, keyboard animations, and
      // screen transitions so typing never hitches.
      deferPersist(() => {
        if (localDb.available) {
          const thread = msgsMemory.get(conversationId);
          if (thread) localDb.putThread(conversationId, thread);
          localDb.pruneThreads();
          return;
        }
        const entries = Array.from(msgsMemory.entries())
          .sort((a, b) => b[1].updatedAt - a[1].updatedAt)
          .slice(0, 15);
        const serializable: Record<string, CachedThread> = {};
        for (const [id, thread] of entries) {
          serializable[String(id)] = {
            ...thread,
            messages: thread.messages
              .filter((m) => !m.client_temp_id)
              .slice(-40)
              .map(({ retry_payload: _rp, local_uri: _lu, ...rest }) => rest),
          };
        }
        AsyncStorage.setItem(MSGS_STORAGE_KEY, JSON.stringify(serializable)).catch(() => {});
      });
    }, 3500);
    return persistedMessages;
  },

  getChatLists(): ChatList[] {
    return listsMemory;
  },

  setChatLists(lists: ChatList[]) {
    listsMemory = lists;
    if (localDb.available) {
      localDb.setLists(lists);
    } else {
      AsyncStorage.setItem(LISTS_STORAGE_KEY, JSON.stringify(lists)).catch(() => {});
    }
  },

  /** Offline paging — rows accumulated from every window the room ever
   *  fetched. Empty on binaries without the sqlite native module. */
  getOlderMessages(conversationId: number, beforeId: number, limit = 45): Message[] {
    return localDb.getOlderMsgs(conversationId, beforeId, limit);
  },

  getRecentMessages(conversationId: number, limit = 80): Message[] {
    return localDb.getRecentMsgs(conversationId, limit);
  },

  async prefetchThread(
    conversationId: number,
    options?: { force?: boolean }
  ): Promise<CachedThread | null> {
    if (!conversationId) return null;
    const existing = msgsMemory.get(conversationId);
    const now = Date.now();
    // Return cached thread if fresh (within 90s) unless forced
    if (!options?.force && existing && existing.messages.length > 0 && now - existing.updatedAt < 90000) {
      return existing;
    }
    // Deduplicate in-flight requests
    const inFlight = inFlightPrefetches.get(conversationId);
    if (inFlight) return inFlight;

    const promise = (async () => {
      try {
        const res = await chatService.getMessages(conversationId, { limit: 30, peek: true });
        if (res?.success && Array.isArray(res.messages)) {
          chatCache.setThread(conversationId, {
            messages: res.messages,
            pinned: res.pinned ?? null,
            hasMore: Boolean(res.has_more),
          });
          return msgsMemory.get(conversationId) || null;
        }
      } catch {
        // Silently catch background prefetch errors
      } finally {
        inFlightPrefetches.delete(conversationId);
      }
      return msgsMemory.get(conversationId) || null;
    })();

    inFlightPrefetches.set(conversationId, promise);
    return promise;
  },

  prefetchConversations(conversationIds: number[]) {
    const now = Date.now();
    const needed = conversationIds
      .filter((id) => {
        if (!id) return false;
        const cached = msgsMemory.get(id);
        if (!cached || cached.messages.length === 0) return true;
        return now - cached.updatedAt > 120000;
      })
      .slice(0, 6);

    if (needed.length === 0) return;

    for (const id of needed) {
      if (!prefetchQueue.includes(id)) {
        prefetchQueue.push(id);
      }
    }

    if (!isQueueRunning) {
      this._runPrefetchQueue();
    }
  },

  async _runPrefetchQueue() {
    if (isQueueRunning) return;
    isQueueRunning = true;
    try {
      while (prefetchQueue.length > 0) {
        const id = prefetchQueue.shift();
        if (id) await this.prefetchThread(id);
        // Yield generously between background fetches so UI interactions stay crisp.
        await new Promise((r) => setTimeout(r, 160));
      }
    } finally {
      isQueueRunning = false;
    }
  },
};
