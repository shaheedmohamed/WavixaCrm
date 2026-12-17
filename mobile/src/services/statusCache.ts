/**
 * Statuses cache — same localDb/AsyncStorage pattern as chatCache so the
 * Status tab paints instantly from disk while the network refresh runs.
 *
 * The cached blob is one JSON payload (the /crm/statuses response — a 30h
 * window keeps it small). Rows that aged past the window while sitting in
 * cache are pruned on load so stale stories never flash on screen.
 */
import AsyncStorage from '@react-native-async-storage/async-storage';
import { localDb } from './localDb';
import { StatusGroup, StatusesResponse } from '../types/crm';

const AS_KEY = 'wavixa_statuses_v1';
const KV_KEY = 'statuses_payload';
const WINDOW_MS = 30 * 60 * 60 * 1000;

const withinWindow = (iso?: string | null): boolean => {
  if (!iso) return false;
  const t = Date.parse(iso);
  return Number.isFinite(t) && t >= Date.now() - WINDOW_MS;
};

// A cached row older than the 30h window must not paint — the backend scopes
// live responses but the disk snapshot can sit for days.
const prune = (res: StatusesResponse): StatusesResponse => {
  const groups = (gs: StatusGroup[] | undefined): StatusGroup[] =>
    (gs || [])
      .map((g) => ({ ...g, items: (g.items || []).filter((i) => withinWindow(i.posted_at)) }))
      .filter((g) => g.items.length > 0 || withinWindow(g.latest_at));
  return {
    ...res,
    mine: (res.mine || []).filter((i) => withinWindow(i.posted_at)),
    recent: groups(res.recent),
    viewed: groups(res.viewed),
    muted: groups(res.muted),
  };
};

export const statusCache = {
  /** Cached payload or null — SQLite first, AsyncStorage fallback for
   *  binaries without the native module (same degrade rule as chatCache). */
  async load(): Promise<StatusesResponse | null> {
    try {
      if (localDb.init()) {
        const raw = localDb.kvGet(KV_KEY);
        if (raw) {
          const parsed = JSON.parse(raw) as StatusesResponse;
          return prune(parsed);
        }
      }
    } catch {}
    try {
      const raw = await AsyncStorage.getItem(AS_KEY);
      if (raw) return prune(JSON.parse(raw) as StatusesResponse);
    } catch {}
    return null;
  },

  save(res: StatusesResponse) {
    // Strip items past the window before persisting — keeps the blob small
    // and makes the next load() a no-op prune.
    const slim = prune(res);
    try {
      if (localDb.init()) {
        localDb.kvSet(KV_KEY, JSON.stringify(slim));
        return;
      }
    } catch {}
    AsyncStorage.setItem(AS_KEY, JSON.stringify(slim)).catch(() => {});
  },

  /** Called on logout/account switch — chatCache.clear() already wipes the
   *  sqlite meta row; this covers the AsyncStorage fallback key. */
  async clear(): Promise<void> {
    try {
      if (localDb.init()) {
        // kv has no delete — overwrite with an empty payload.
        localDb.kvSet(KV_KEY, '');
      }
    } catch {}
    try {
      await AsyncStorage.removeItem(AS_KEY);
    } catch {}
  },
};
