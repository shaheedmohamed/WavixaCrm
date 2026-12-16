import AsyncStorage from '@react-native-async-storage/async-storage';

/**
 * Chat-wallpaper look, per signed-in user ('default' = the light doodle
 * canvas, 'waDark' = the bundled WhatsApp dark doodle tile). Keyed by user
 * id so several accounts sharing one device keep their own choice — unlike
 * the older `chat_wallpaper_{conv}` / `default_chat_wallpaper` image keys,
 * which are device-global and still take precedence when set.
 *
 * sara@carebot.com asked for the dark look out of the box: when she's never
 * touched the toggle she lands on 'waDark'; once she flips it, her stored
 * choice wins. Everyone else defaults to 'default'.
 */
export type ChatWallpaperMode = 'default' | 'waDark';

const DARK_BY_DEFAULT = new Set(['sara@carebot.com']);

const keyFor = (userId?: number | null) => `chat_wallpaper_mode_${userId ?? 'default'}`;

// In-memory mirror of the stored mode. AsyncStorage reads are async, so a
// chat room that loads the pref on mount flashes the light doodle for a
// frame before the dark one lands — the cache removes that flash: warmed
// once post-login via init(), kept fresh by setMode(), and read
// synchronously by getCachedMode() during the first render.
const cache = new Map<string, ChatWallpaperMode>();

// Per-user listeners — a flip to the mode (settings toggle, warm-up read)
// re-renders subscribed screens immediately so dark mode applies live, not
// just on the next mount.
const listeners = new Map<string, Set<(mode: ChatWallpaperMode) => void>>();

const notify = (userId: number | null | undefined, mode: ChatWallpaperMode) => {
  const set = listeners.get(keyFor(userId));
  if (set) set.forEach((cb) => cb(mode));
};

const defaultFor = (email?: string | null): ChatWallpaperMode =>
  email && DARK_BY_DEFAULT.has(email.toLowerCase()) ? 'waDark' : 'default';

export const wallpaperPrefs = {
  /** Sync snapshot for first-render use — cached value if primed, else the
   *  account default (sara@carebot.com ships dark, everyone else light). */
  getCachedMode(userId?: number | null, email?: string | null): ChatWallpaperMode {
    return cache.get(keyFor(userId)) ?? defaultFor(email);
  },

  /** Warm the cache for a user — call once post-login so the first chat
   *  opened never flashes the light wallpaper. */
  async init(userId?: number | null): Promise<void> {
    try {
      const v = await AsyncStorage.getItem(keyFor(userId));
      if (v === 'waDark' || v === 'default') {
        cache.set(keyFor(userId), v);
        notify(userId, v);
      }
    } catch {}
  },

  async getMode(userId?: number | null, email?: string | null): Promise<ChatWallpaperMode> {
    try {
      const v = await AsyncStorage.getItem(keyFor(userId));
      if (v === 'waDark' || v === 'default') {
        cache.set(keyFor(userId), v);
        return v;
      }
    } catch {}
    return cache.get(keyFor(userId)) ?? defaultFor(email);
  },

  async setMode(userId: number | null | undefined, mode: ChatWallpaperMode): Promise<void> {
    // Cache first — a screen that mounts before the disk write lands must
    // already see the new mode (toggling dark then instantly opening a chat).
    cache.set(keyFor(userId), mode);
    notify(userId, mode);
    try {
      await AsyncStorage.setItem(keyFor(userId), mode);
    } catch {}
  },

  /** Live mode flips for one user — returns the unsubscribe fn. */
  subscribe(userId: number | null | undefined, cb: (mode: ChatWallpaperMode) => void): () => void {
    const key = keyFor(userId);
    let set = listeners.get(key);
    if (!set) listeners.set(key, (set = new Set()));
    set.add(cb);
    return () => {
      set.delete(cb);
      if (!set.size) listeners.delete(key);
    };
  },
};
