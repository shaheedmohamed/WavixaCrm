import { useCallback, useSyncExternalStore } from 'react';
import { useAuth } from '../context/AuthContext';
import { wallpaperPrefs } from '../services/wallpaperPrefs';

/**
 * True while the «الوضع الداكن» pref is on for the signed-in user.
 *
 * Reads through useSyncExternalStore so the first frame is already dark —
 * the snapshot comes from the pref cache primed post-login by
 * wallpaperPrefs.init (no light flash) — and flipping the settings switch
 * notifies subscribers so open screens restyle in place.
 */
export const useDarkMode = (): boolean => {
  const { user } = useAuth();
  const uid = user?.id ?? null;
  const email = user?.email ?? null;

  const subscribe = useCallback(
    (onStoreChange: () => void) => wallpaperPrefs.subscribe(uid, onStoreChange),
    [uid],
  );
  const mode = useSyncExternalStore(
    subscribe,
    () => wallpaperPrefs.getCachedMode(uid, email),
  );

  return mode === 'waDark';
};
