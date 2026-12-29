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
const CLEARED_STORAGE_KEY = 'wavixa_cache_cleared_convs_v1';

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

const inFlightPushSyncs = new Map<number, Promise<boolean>>();
const LIVE_THREAD_MEMORY_CAP = 120;
const DEFAULT_SCOPE_KEY = 'chats||all';
const clearEpochs = new Map<number, number>();
const locallyClearedConvIds = new Set<number>();

const clearEpochFor = (convId: number) => clearEpochs.get(convId) || 0;

const parseClearedIds = (raw: string | null): number[] => {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed)
      ? parsed.map(Number).filter((id: number) => Number.isFinite(id) && id > 0)
      : [];
  } catch {
    return [];
  }
};

const persistClearedIds = () => {
  const raw = JSON.stringify(Array.from(locallyClearedConvIds));
  if (localDb.init()) localDb.kvSet(CLEARED_STORAGE_KEY, raw);
  AsyncStorage.setItem(CLEARED_STORAGE_KEY, raw).catch(() => {});
};

const isFreshAfterClear = (conversation: Conversation): boolean => {
  if (!conversation.cleared_at || !conversation.cleared_before) return false;
  const clearedBefore = Date.parse(conversation.cleared_before);
  const lastMessageAt = Date.parse(conversation.last_message_at || '');
  return Number.isFinite(clearedBefore) && Number.isFinite(lastMessageAt) && lastMessageAt >= clearedBefore;
};

const isClearedInactive = (conversation: Conversation): boolean => {
  if (!conversation.cleared_at) return false;
  if (!conversation.cleared_before) return !conversation.last_message_at;
  return !isFreshAfterClear(conversation);
};

const forgetTombstoneIfFresh = (conversation?: Conversation | null) => {
  if (!conversation?.id || !locallyClearedConvIds.has(conversation.id)) return;
  if (isFreshAfterClear(conversation)) {
    locallyClearedConvIds.delete(conversation.id);
    persistClearedIds();
  }
};

const cleanLegacyAsyncStorage = async (ids: number[]) => {
  const idSet = new Set(ids);
  if (!idSet.size) return;
  try {
    const [rawConvs, rawMsgs, rawLists] = await AsyncStorage.multiGet([
      CONVS_STORAGE_KEY,
      MSGS_STORAGE_KEY,
      LISTS_STORAGE_KEY,
    ]);
    if (rawConvs[1]) {
      const parsed = JSON.parse(rawConvs[1]) as Record<string, Conversation[]>;
      for (const [scope, rows] of Object.entries(parsed)) {
        parsed[scope] = Array.isArray(rows) ? rows.filter((conv) => !idSet.has(conv.id)) : [];
      }
      await AsyncStorage.setItem(CONVS_STORAGE_KEY, JSON.stringify(parsed));
    }
    if (rawMsgs[1]) {
      const parsed = JSON.parse(rawMsgs[1]) as Record<string, CachedThread>;
      for (const id of ids) delete parsed[String(id)];
      await AsyncStorage.setItem(MSGS_STORAGE_KEY, JSON.stringify(parsed));
    }
    if (rawLists[1]) {
      const parsed = JSON.parse(rawLists[1]) as ChatList[];
      if (Array.isArray(parsed)) {
        await AsyncStorage.setItem(
          LISTS_STORAGE_KEY,
          JSON.stringify(
            parsed.map((list) => ({
              ...list,
              conversation_ids: (list.conversation_ids || []).filter((id) => !idSet.has(id)),
            }))
          )
        );
      }
    }
  } catch {}
};

const durableMessageKey = (m: Message): string | null => {
  if (m.client_temp_id) return null;
  if ((m.id as number) > 0) return `id:${m.id}`;
  if (m.message_id) return `wire:${m.message_id}`;
  return null;
};

const messageSortTuple = (m: Message): [number, number] => {
  const ts = m.timestamp ? Date.parse(m.timestamp) : NaN;
  return [Number.isFinite(ts) ? ts : 0, Number(m.id) || 0];
};

/** Merge server rows by their durable identity, newest copy winning. Realtime
 * rows are raw models while HTTP rows are server-decorated, so `fresh` must be
 * applied after `base` — it carries the fuller shape when both exist. */
const mergeServerMessages = (base: Message[], fresh: Message[], cap = LIVE_THREAD_MEMORY_CAP): Message[] => {
  const byKey = new Map<string, Message>();
  for (const m of [...base, ...fresh]) {
    const key = durableMessageKey(m);
    if (key) byKey.set(key, m);
  }
  return Array.from(byKey.values())
    .sort((a, b) => {
      const ta = messageSortTuple(a);
      const tb = messageSortTuple(b);
      return ta[0] - tb[0] || ta[1] - tb[1];
    })
    .slice(-cap);
};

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
        let rawCleared = dbReady ? localDb.kvGet(CLEARED_STORAGE_KEY) : null;
        if (!rawCleared) {
          try {
            rawCleared = await AsyncStorage.getItem(CLEARED_STORAGE_KEY);
          } catch {}
        }
        for (const id of parseClearedIds(rawCleared)) locallyClearedConvIds.add(id);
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

        const staleTombstones = new Set<number>();
        for (const id of Array.from(locallyClearedConvIds)) {
          let fresh = false;
          for (const list of convsMemory.values()) {
            const conv = list.find((c) => c.id === id);
            if (conv && isFreshAfterClear(conv)) {
              fresh = true;
              break;
            }
          }
          if (fresh) {
            locallyClearedConvIds.delete(id);
          } else {
            staleTombstones.add(id);
          }
        }
        if (staleTombstones.size) {
          persistClearedIds();
          const staleIds = Array.from(staleTombstones);
          const staleSet = new Set(staleIds);
          for (const [scope, list] of convsMemory.entries()) {
            const next = list.filter((conv) => !staleSet.has(conv.id));
            if (next.length !== list.length) convsMemory.set(scope, next);
          }
          for (const id of staleIds) msgsMemory.delete(id);
          listsMemory = listsMemory.map((list) => ({
            ...list,
            conversation_ids: (list.conversation_ids || []).filter((id) => !staleSet.has(id)),
          }));
          if (dbReady) {
            localDb.removeConversations(staleIds);
            localDb.setLists(listsMemory);
          }
          await cleanLegacyAsyncStorage(staleIds);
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
    locallyClearedConvIds.clear();
    // init() first — clear() can run pre-hydrate (owner mismatch), and the
    // sqlite rows must be wiped too or the next hydrate reads them back.
    if (localDb.init()) localDb.clearAll();
    try {
      await AsyncStorage.multiRemove([
        CONVS_STORAGE_KEY,
        MSGS_STORAGE_KEY,
        LISTS_STORAGE_KEY,
        OWNER_STORAGE_KEY,
        CLEARED_STORAGE_KEY,
        // Statuses snapshot — account-scoped data, must not survive a switch.
        'wavixa_statuses_v1',
      ]);
    } catch {}
  },

  getConversations(scopeKey: string): Conversation[] | null {
    const list = convsMemory.get(scopeKey);
    if (!list) return null;
    return list.filter(
      (conv) => !locallyClearedConvIds.has(conv.id) && !isClearedInactive(conv)
    );
  },

  setConversations(scopeKey: string, list: Conversation[]) {
    const clean = list.filter((conv) => {
      forgetTombstoneIfFresh(conv);
      return !locallyClearedConvIds.has(conv.id) && !isClearedInactive(conv);
    });
    convsMemory.set(scopeKey, clean);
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

  /** True when the server has a clear watermark this device has not cached. */
  needsClearPurge(conversation: Conversation): boolean {
    if (!conversation?.cleared_at) return false;
    if (locallyClearedConvIds.has(conversation.id)) return true;
    const cached = this.findConversation(conversation.id);
    return !!cached && cached.cleared_at !== conversation.cleared_at;
  },

  /** Purge every local representation of the selected chats. This is an
   *  app-cache operation only; the server retains the complete DB history. */
  async removeConversations(conversationIds: number[]): Promise<void> {
    const ids = Array.from(new Set(conversationIds.map(Number).filter((id) => id > 0)));
    if (!ids.length) return;
    await this.hydrate();

    const idSet = new Set(ids);
    for (const id of ids) locallyClearedConvIds.add(id);
    persistClearedIds();
    for (const id of ids) clearEpochs.set(id, clearEpochFor(id) + 1);
    prefetchQueue = prefetchQueue.filter((id) => !idSet.has(id));
    for (const [scope, list] of convsMemory.entries()) {
      const next = list.filter((conv) => !idSet.has(conv.id));
      if (next.length !== list.length) convsMemory.set(scope, next);
    }
    for (const id of ids) msgsMemory.delete(id);

    listsMemory = listsMemory.map((list) => ({
      ...list,
      conversation_ids: (list.conversation_ids || []).filter((id) => !idSet.has(id)),
    }));

    if (localDb.init()) {
      localDb.removeConversations(ids);
      localDb.setLists(listsMemory);
    }

    // Keep the legacy AsyncStorage fallback clean too. It can still be
    // authoritative on binaries where expo-sqlite is unavailable.
    await cleanLegacyAsyncStorage(ids);
  },

  patchConversationEverywhere(convId: number, patch: Partial<Conversation>) {
    if (locallyClearedConvIds.has(convId)) return;
    for (const [k, list] of convsMemory.entries()) {
      const idx = list.findIndex((c) => c.id === convId);
      if (idx !== -1) {
        const next = list.slice();
        next[idx] = { ...next[idx], ...patch };
        convsMemory.set(k, next);
      }
    }
  },

  findConversation(conversationId: number): Conversation | null {
    const convId = Number(conversationId);
    if (!convId) return null;
    for (const list of convsMemory.values()) {
      const hit = list.find((c) => c.id === convId);
      if (hit) return hit;
    }
    return localDb.init() ? localDb.getConv(convId) : null;
  },

  getThread(conversationId: number): CachedThread | null {
    if (locallyClearedConvIds.has(conversationId)) return null;
    const mem = msgsMemory.get(conversationId);
    if (mem) return mem;
    // Cold start: memory is empty but SQLite still holds the last painted
    // tail (push sync writes it immediately when a notification arrives).
    // Reading it synchronously here is what lets a room paint INSTANTLY
    // offline — before this, the room opened empty and the user stared at
    // a spinner until the network fetch timed out, which read as
    // "الرسائل محتاجة نت عشان تتحمل" even though they were on disk.
    if (localDb.init()) {
      const row = localDb.getThread(conversationId);
      if (row) {
        msgsMemory.set(conversationId, row);
        return row;
      }
    }
    return null;
  },

  /** Persist a conversation snapshot synchronously into SQLite. Existing
   *  scoped copies are patched; a genuinely new active chat is inserted into
   *  the default cold-start bucket so the list is not empty after a push. */
  _persistConversationNow(conv?: Conversation | null) {
    if (!conv?.id) return;
    forgetTombstoneIfFresh(conv);
    if (locallyClearedConvIds.has(conv.id) || isClearedInactive(conv)) return;
    // Keep the warm in-memory snapshots fresh too — otherwise findConversation
    // prefers them over sqlite and a notification tap can open a stale header
    // even though the push sync just wrote the newer row.
    let inMemory = false;
    for (const [scope, list] of convsMemory.entries()) {
      const idx = list.findIndex((c) => c.id === conv.id);
      if (idx !== -1) {
        const next = list.slice();
        next[idx] = { ...next[idx], ...conv };
        convsMemory.set(scope, next);
        inMemory = true;
      }
    }
    if (!inMemory && !conv.archived_at && !conv.resolved_at) {
      const list = convsMemory.get(DEFAULT_SCOPE_KEY);
      if (list) convsMemory.set(DEFAULT_SCOPE_KEY, [conv, ...list].slice(0, 80));
    }
    if (!localDb.init()) return;
    const patched = localDb.patchConv(conv.id, conv);
    if (patched === 0 && !conv.archived_at && !conv.resolved_at) {
      localDb.putConv(DEFAULT_SCOPE_KEY, conv);
    }
  },

  /** Merge live/pushed rows into the cached room tail and write them to
   *  SQLite IMMEDIATELY. This path is used by headless pushes, where the
   *  normal debounced persistence timer can die with the background runtime. */
  ingestMessages(
    conversationId: number,
    incoming: Message | Message[] | null | undefined,
    conversation?: Conversation | null,
    options?: { immediate?: boolean }
  ) {
    const convId = Number(conversationId);
    if (!convId) return;
    if (conversation) forgetTombstoneIfFresh(conversation);
    if (locallyClearedConvIds.has(convId) || (conversation && isClearedInactive(conversation))) return;
    const fresh = (Array.isArray(incoming) ? incoming : incoming ? [incoming] : [])
      .filter((m): m is Message => !!m && !m.client_temp_id && ((m.id as number) > 0 || !!m.message_id));
    const dbReady = localDb.init();
    const existing = msgsMemory.get(convId) || (dbReady ? localDb.getThread(convId) : null);

    if (fresh.length) {
      const merged = mergeServerMessages(existing?.messages || [], fresh);
      const thread: CachedThread = {
        messages: merged,
        pinned: existing?.pinned ?? null,
        hasMore: existing?.hasMore ?? true,
        updatedAt: Date.now(),
      };
      if (options?.immediate === false) {
        // Foreground realtime bursts (history sync, rapid groups) must not
        // rewrite the whole sqlite tail per row — the normal debounced
        // persistence path coalesces them. Push/headless callers keep the
        // immediate path because their JS runtime can die before a timer.
        this.setThread(convId, thread);
      } else {
        msgsMemory.set(convId, thread);
        if (dbReady) {
          localDb.putThread(convId, thread);
          localDb.pruneThreads();
        }
      }
    }
    if (conversation) this._persistConversationNow(conversation);
  },

  /** Push-triggered synchronization: fetch the newest room tail with the
   *  stored API token and commit it to SQLite before the user even opens the
   *  app. `peek` is deliberate — background sync must never mark chat read.
   *  `expectedMessageRowId` lets simultaneous realtime/push deliveries skip the
   *  duplicate fetch, and closes a real race: a second push can arrive while
   *  the first push's fetch is already in flight; after that fetch settles we
   *  verify the second row landed and refetch once if it did not. */
  async syncThreadNow(
    conversationId: number,
    options?: { limit?: number; expectedMessageRowId?: number | string | null; retriedAfterInFlight?: boolean }
  ): Promise<boolean> {
    const convId = Number(conversationId);
    if (!convId) return false;
    const limit = options?.limit ?? 40;
    const expectedId = Number(options?.expectedMessageRowId) || 0;
    const hasExpectedRow = () => {
      if (!expectedId) return false;
      const dbReady = localDb.init();
      const thread = msgsMemory.get(convId) || (dbReady ? localDb.getThread(convId) : null);
      return Boolean(thread?.messages?.some((m) => Number(m.id) === expectedId));
    };
    if (expectedId && hasExpectedRow()) return true;

    const inFlight = inFlightPushSyncs.get(convId);
    if (inFlight) {
      const settled = await inFlight;
      if (!expectedId || hasExpectedRow() || options?.retriedAfterInFlight) return settled;
      return this.syncThreadNow(convId, { ...options, retriedAfterInFlight: true });
    }

    let requestEpoch = clearEpochFor(convId);
    const promise = (async () => {
      try {
        const res = await chatService.getMessages(convId, { limit, peek: true });
        if (!res?.success || !Array.isArray(res.messages)) return false;
        if (res.conversation && this.needsClearPurge(res.conversation)) {
          await this.removeConversations([convId]);
          if (isClearedInactive(res.conversation)) return false;
          requestEpoch = clearEpochFor(convId);
        }
        if (clearEpochFor(convId) !== requestEpoch) return false;
        const dbReady = localDb.init();
        const existing = msgsMemory.get(convId) || (dbReady ? localDb.getThread(convId) : null);
        const merged = mergeServerMessages(existing?.messages || [], res.messages);
        const thread: CachedThread = {
          messages: merged,
          pinned: res.pinned ?? existing?.pinned ?? null,
          hasMore: Boolean(res.has_more) || Boolean(existing?.hasMore),
          updatedAt: Date.now(),
        };
        msgsMemory.set(convId, thread);
        if (dbReady) {
          localDb.putThread(convId, thread);
          localDb.pruneThreads();
        }
        if (res.conversation) this._persistConversationNow(res.conversation);
        return true;
      } catch {
        return false;
      } finally {
        inFlightPushSyncs.delete(convId);
      }
    })();

    inFlightPushSyncs.set(convId, promise);
    return promise;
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
    if (locallyClearedConvIds.has(conversationId)) return [];
    return localDb.getOlderMsgs(conversationId, beforeId, limit);
  },

  getRecentMessages(conversationId: number, limit = 80): Message[] {
    if (locallyClearedConvIds.has(conversationId)) return [];
    return localDb.getRecentMsgs(conversationId, limit);
  },

  async prefetchThread(
    conversationId: number,
    options?: { force?: boolean }
  ): Promise<CachedThread | null> {
    if (!conversationId) return null;
    let requestEpoch = clearEpochFor(conversationId);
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
          if (res.conversation && this.needsClearPurge(res.conversation)) {
            await this.removeConversations([conversationId]);
            if (isClearedInactive(res.conversation)) return null;
            requestEpoch = clearEpochFor(conversationId);
          }
          if (clearEpochFor(conversationId) !== requestEpoch) return null;
          chatCache.setThread(conversationId, {
            messages: res.messages,
            pinned: res.pinned ?? null,
            hasMore: Boolean(res.has_more),
          });
          if (res.conversation) chatCache._persistConversationNow(res.conversation);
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
