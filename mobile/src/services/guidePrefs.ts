import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSyncExternalStore } from 'react';

// "Gestures guide seen" flag — was a per-screen AsyncStorage read, which
// meant the hint bubble on the shortcuts tab could stay lit after the user
// opened the guide from a different screen. Now a shared in-memory flag:
// seeded once, flips notify every subscriber (BottomNav on any screen).
const KEY = 'wavixa_guide_seen';

let seen: boolean | null = null; // null = storage read still in flight
const listeners = new Set<(v: boolean) => void>();
const emit = () => listeners.forEach((cb) => cb(seen === true));

export const guidePrefs = {
  /** Read once from storage — safe to call on every mount (idempotent). */
  init() {
    if (seen !== null) return;
    AsyncStorage.getItem(KEY)
      .then((v) => {
        seen = v === '1';
        emit();
      })
      .catch(() => {
        seen = false;
      });
  },
  /** Hint bubble shows only once storage confirms NOT seen — mirroring the
   *  old screen-local behaviour (no bubble flash before the read lands). */
  hintVisible(): boolean {
    return seen === false;
  },
  markSeen() {
    if (seen === true) return;
    seen = true;
    emit();
    AsyncStorage.setItem(KEY, '1').catch(() => {});
  },
  subscribe(cb: (v: boolean) => void): () => void {
    listeners.add(cb);
    return () => {
      listeners.delete(cb);
    };
  },
};

export function useGuideHintVisible(): boolean {
  return useSyncExternalStore(guidePrefs.subscribe, guidePrefs.hintVisible);
}
