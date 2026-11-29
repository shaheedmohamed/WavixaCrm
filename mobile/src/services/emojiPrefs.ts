import AsyncStorage from '@react-native-async-storage/async-storage';

const STORAGE_KEY = 'wavixa_emoji_prefs_v1';
const MAX_RECENT = 24;
const MAX_PINS = 24;

interface StoredEmojiPrefs {
  /** User-pinned emojis shown first — seeded with ❗ so it is always ready. */
  pinned: string[];
  /** Recently used — most recent first. */
  recent: string[];
}

let state: StoredEmojiPrefs = {
  pinned: ['❗'],
  recent: [],
};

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
  AsyncStorage.setItem(STORAGE_KEY, JSON.stringify(state)).catch(() => {});
};

export const emojiPrefs = {
  async init(): Promise<void> {
    if (loaded) return;
    try {
      const raw = await AsyncStorage.getItem(STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw) as Partial<StoredEmojiPrefs>;
        state = {
          pinned:
            Array.isArray(parsed.pinned) && parsed.pinned.length
              ? parsed.pinned.slice(0, MAX_PINS)
              : ['❗'],
          recent: Array.isArray(parsed.recent) ? parsed.recent.slice(0, MAX_RECENT) : [],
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

  getPinned(): string[] {
    return state.pinned;
  },

  getRecent(): string[] {
    return state.recent;
  },

  isPinned(emoji: string): boolean {
    return state.pinned.includes(emoji);
  },

  togglePinned(emoji: string) {
    if (state.pinned.includes(emoji)) {
      state.pinned = state.pinned.filter((e) => e !== emoji);
    } else {
      state.pinned = [...state.pinned, emoji].slice(0, MAX_PINS);
    }
    persist();
    emit();
  },

  recordUse(emoji: string) {
    const next = [emoji, ...state.recent.filter((e) => e !== emoji)].slice(0, MAX_RECENT);
    if (next.length === state.recent.length && next.every((e, i) => e === state.recent[i])) return;
    state.recent = next;
    persist();
    emit();
  },
};
