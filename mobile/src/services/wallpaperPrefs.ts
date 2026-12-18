import AsyncStorage from '@react-native-async-storage/async-storage';
import { Appearance } from 'react-native';

/**
 * Chat-wallpaper look, per signed-in user ('default' = the light doodle
 * canvas, 'waDark' = the bundled WhatsApp dark doodle tile). Keyed by user
 * id so several accounts sharing one device keep their own choice — unlike
 * the older `chat_wallpaper_{conv}` / `default_chat_wallpaper` image keys,
 * which are device-global and still take precedence when set.
 *
 * The stored value is a PREFERENCE: 'default'/'waDark' are explicit picks
 * (light/dark), while 'system' — the default when nothing is stored —
 * resolves live from the OS theme via Appearance.getColorScheme(). The
 * cache holds the pref (never the resolution) so a system flip re-resolves
 * at read time; an Appearance change listener re-notifies subscribers so
 * open screens restyle in place when the OS theme flips.
 */
export type ChatWallpaperMode = 'default' | 'waDark';
export type WallpaperPref = ChatWallpaperMode | 'system';

const keyFor = (userId?: number | null) => `chat_wallpaper_mode_${userId ?? 'default'}`;

/** OS theme → app mode — dark OS means the dark doodle, anything else light. */
export const resolveSystemMode = (): ChatWallpaperMode => {
  try {
    return Appearance.getColorScheme() === 'dark' ? 'waDark' : 'default';
  } catch {
    return 'default';
  }
};

const resolvePref = (pref: WallpaperPref): ChatWallpaperMode =>
  pref === 'system' ? resolveSystemMode() : pref;

// In-memory mirror of the stored pref. AsyncStorage reads are async, so a
// chat room that loads the pref on mount flashes the light doodle for a
// frame before the dark one lands — the cache removes that flash: warmed
// once post-login via init(), kept fresh by setMode(), and read
// synchronously by getCachedMode() during the first render.
const cache = new Map<string, WallpaperPref>();

// Per-user listeners — a flip to the mode (settings toggle, warm-up read,
// or an OS theme change while the pref is 'system') re-renders subscribed
// screens immediately so dark mode applies live, not just on the next mount.
const listeners = new Map<string, Set<(mode: ChatWallpaperMode) => void>>();

const notify = (userId: number | null | undefined, mode: ChatWallpaperMode) => {
  const set = listeners.get(keyFor(userId));
  if (set) set.forEach((cb) => cb(mode));
};

// OS theme flips: every subscriber re-resolves (users on an explicit pick
// just re-render to the same mode — cheap and keeps the logic flat).
Appearance.addChangeListener(() => {
  for (const [key, set] of listeners) {
    const mode = resolvePref(cache.get(key) ?? 'system');
    set.forEach((cb) => {
      try {
        cb(mode);
      } catch {}
    });
  }
});

const isPref = (v: unknown): v is WallpaperPref => v === 'waDark' || v === 'default' || v === 'system';

export const wallpaperPrefs = {
  /** Sync snapshot for first-render use — resolves the cached (or default
   *  'system') pref against the current OS theme. */
  getCachedMode(userId?: number | null): ChatWallpaperMode {
    return resolvePref(cache.get(keyFor(userId)) ?? 'system');
  },

  /** The stored preference itself — for pickers that need to highlight
   *  «حسب نظام الجهاز» vs an explicit pick. */
  getCachedPref(userId?: number | null): WallpaperPref {
    return cache.get(keyFor(userId)) ?? 'system';
  },

  /** Warm the cache for a user — call once post-login so the first chat
   *  opened never flashes the light wallpaper. */
  async init(userId?: number | null): Promise<void> {
    try {
      const v = await AsyncStorage.getItem(keyFor(userId));
      if (isPref(v)) {
        cache.set(keyFor(userId), v);
        notify(userId, resolvePref(v));
      }
    } catch {}
  },

  async getMode(userId?: number | null): Promise<ChatWallpaperMode> {
    try {
      const v = await AsyncStorage.getItem(keyFor(userId));
      if (isPref(v)) {
        cache.set(keyFor(userId), v);
        return resolvePref(v);
      }
    } catch {}
    return resolvePref(cache.get(keyFor(userId)) ?? 'system');
  },

  async setMode(userId: number | null | undefined, mode: WallpaperPref): Promise<void> {
    // Cache first — a screen that mounts before the disk write lands must
    // already see the new mode (toggling dark then instantly opening a chat).
    cache.set(keyFor(userId), mode);
    notify(userId, resolvePref(mode));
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
