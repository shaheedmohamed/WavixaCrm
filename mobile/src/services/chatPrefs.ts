import AsyncStorage from '@react-native-async-storage/async-storage';

const PREFS_STORAGE_KEY = 'wavixa_chat_prefs_v1';
export const FAVORITES_LIST_NAME = 'المفضلة';

interface StoredPrefs {
  mutedUntil: Record<string, number>;
  /** Same mutes keyed by contact_jid — a chat can exist as several rows
   *  (session/LID twins), so the jid mute silences every copy at once. */
  mutedJids: Record<string, number>;
  markedUnread: number[];
  favoriteIds: number[];
  groupsInChats: boolean;
  /** Unread count on the app icon — on by default, toggleable in settings. */
  appBadge: boolean;
  /** Manager waiting-room banner on the chat list — on by default. */
  waitingBanner: boolean;
}

let state: StoredPrefs = {
  mutedUntil: {},
  mutedJids: {},
  markedUnread: [],
  favoriteIds: [],
  // Groups land inside the «الشاتات» filter by default (owner request
  //  2026-12-19) — only an explicit toggle-off ('false' stored) hides them.
  groupsInChats: true,
  appBadge: true,
  waitingBanner: true,
};

// Server-side mutes (crm_conversation_mutes) mirrored from the conversation
// list's is_muted flag on every fetch — in-memory only, the server is the
// source of truth. Keys: both the conv id and the contact_jid (twin rows
// of the same chat mute together). Needed because local AsyncStorage mutes
// are lost on reinstall/other devices while the badge icon still renders
// from is_muted — without this, a "muted" chat still plays the ding.
let serverMuted: Record<string, true> = {};

let loaded = false;
const listeners = new Set<() => void>();

const emit = () => {
  listeners.forEach((fn) => {
    try {
      fn();
    } catch {}
  });
};

const persist = () => {
  AsyncStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(state)).catch(() => {});
};

export const chatPrefs = {
  async init(): Promise<void> {
    if (loaded) return;
    try {
      const raw = await AsyncStorage.getItem(PREFS_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<StoredPrefs>;
        state = {
          mutedUntil: parsed.mutedUntil || {},
          mutedJids: parsed.mutedJids || {},
          markedUnread: Array.isArray(parsed.markedUnread) ? parsed.markedUnread : [],
          favoriteIds: Array.isArray(parsed.favoriteIds) ? parsed.favoriteIds : [],
          groupsInChats: parsed.groupsInChats !== false,
          appBadge: parsed.appBadge !== false,
          waitingBanner: parsed.waitingBanner !== false,
        };
      }
    } catch {
    } finally {
      loaded = true;
      emit();
    }
  },

  subscribe(listener: () => void): () => void {
    listeners.add(listener);
    return () => {
      listeners.delete(listener);
    };
  },

  isMuted(conversationId: number, contactJid?: string | null): boolean {
    const keys: [Record<string, number>, string][] = [[state.mutedUntil, String(conversationId)]];
    if (contactJid) keys.push([state.mutedJids, contactJid]);
    let muted = false;
    let dirty = false;
    for (const [map, key] of keys) {
      const val = map[key];
      if (!val) continue;
      if (val === -1 || val > Date.now()) muted = true;
      else {
        delete map[key];
        dirty = true;
      }
    }
    if (dirty) persist();
    if (serverMuted[String(conversationId)]) muted = true;
    if (contactJid && serverMuted[contactJid]) muted = true;
    return muted;
  },

  /** Refresh the server-mute mirror from a freshly fetched conversation list.
   *  Scoped updates: only convs carrying an explicit `is_muted` flag are
   *  touched, so a partial-scope fetch can't drop other chats' entries. */
  setServerMuted(convs: { id: number; contact_jid?: string | null; is_muted?: boolean | number | null }[]) {
    let changed = false;
    for (const c of convs) {
      if (c.is_muted == null) continue;
      const muted = Boolean(c.is_muted);
      for (const key of [String(c.id), c.contact_jid || null]) {
        if (!key) continue;
        if (muted && !serverMuted[key]) {
          serverMuted[key] = true;
          changed = true;
        } else if (!muted && serverMuted[key]) {
          delete serverMuted[key];
          changed = true;
        }
      }
    }
    if (changed) emit();
  },

  /** Every active local mute — uploaded to the backend once per launch so
   *  pre-server-mute entries (AsyncStorage only) reach the push layer. */
  activeMutes(): { conversation_id: number; muted_until: string | null }[] {
    const now = Date.now();
    return Object.entries(state.mutedUntil)
      .filter(([, v]) => v === -1 || v > now)
      .map(([id, v]) => ({
        conversation_id: Number(id),
        muted_until: v === -1 ? null : new Date(v).toISOString(),
      }));
  },

  mute(conversationId: number, durationMs: number | 'forever', contactJid?: string | null) {
    const until = durationMs === 'forever' ? -1 : Date.now() + durationMs;
    state.mutedUntil = { ...state.mutedUntil, [String(conversationId)]: until };
    if (contactJid) state.mutedJids = { ...state.mutedJids, [contactJid]: until };
    persist();
    emit();
  },

  unmute(conversationId: number, contactJid?: string | null) {
    const next = { ...state.mutedUntil };
    delete next[String(conversationId)];
    state.mutedUntil = next;
    if (contactJid) {
      const nextJ = { ...state.mutedJids };
      delete nextJ[contactJid];
      state.mutedJids = nextJ;
    }
    persist();
    emit();
  },

  /** Forget every device-local preference attached to chats cleared from the
   *  app, so a later fresh thread does not inherit stale flags. */
  async removeConversations(conversationIds: number[], contactJids: string[] = []) {
    await this.init();
    const ids = new Set(conversationIds.map((id) => String(id)));
    const jids = new Set(contactJids.filter(Boolean));
    for (const key of ids) delete state.mutedUntil[key];
    for (const jid of jids) delete state.mutedJids[jid];
    state.markedUnread = state.markedUnread.filter((id) => !ids.has(String(id)));
    state.favoriteIds = state.favoriteIds.filter((id) => !ids.has(String(id)));
    for (const key of ids) delete serverMuted[key];
    for (const jid of jids) delete serverMuted[jid];
    persist();
    emit();
  },

  isGroupsInChats(): boolean {
    return state.groupsInChats === true;
  },

  setGroupsInChats(enabled: boolean) {
    if (state.groupsInChats === enabled) return;
    state.groupsInChats = enabled;
    persist();
    emit();
  },

  isAppBadgeEnabled(): boolean {
    return state.appBadge !== false;
  },

  setAppBadge(enabled: boolean) {
    if (state.appBadge === enabled) return;
    state.appBadge = enabled;
    persist();
    emit();
  },

  isWaitingBannerEnabled(): boolean {
    return state.waitingBanner !== false;
  },

  setWaitingBanner(enabled: boolean) {
    if (state.waitingBanner === enabled) return;
    state.waitingBanner = enabled;
    persist();
    emit();
  },

  isMarkedUnread(conversationId: number): boolean {
    return state.markedUnread.includes(conversationId);
  },

  markedUnreadIds(): number[] {
    return [...state.markedUnread];
  },

  setMarkedUnread(conversationId: number, unread: boolean) {
    const exists = state.markedUnread.includes(conversationId);
    if (unread && !exists) {
      state.markedUnread = [...state.markedUnread, conversationId];
      persist();
      emit();
    } else if (!unread && exists) {
      state.markedUnread = state.markedUnread.filter((id) => id !== conversationId);
      persist();
      emit();
    }
  },

  isFavorite(conversationId: number): boolean {
    return state.favoriteIds.includes(conversationId);
  },

  getFavoriteIds(): number[] {
    return state.favoriteIds;
  },

  syncFavoritesFromServer(ids: number[]) {
    const merged = Array.from(new Set(ids));
    if (
      merged.length === state.favoriteIds.length &&
      merged.every((id, i) => state.favoriteIds[i] === id)
    ) {
      return;
    }
    state.favoriteIds = merged;
    persist();
    emit();
  },

  setFavoriteLocal(conversationId: number, fav: boolean) {
    const exists = state.favoriteIds.includes(conversationId);
    if (fav && !exists) {
      state.favoriteIds = [...state.favoriteIds, conversationId];
      persist();
      emit();
    } else if (!fav && exists) {
      state.favoriteIds = state.favoriteIds.filter((id) => id !== conversationId);
      persist();
      emit();
    }
  },
};
