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

// ---- Status rings store (chat-list avatar rings + الحالة tab badge) ----
// Recomputed on every load()/save() so subscribers re-render off one
// snapshot — same useSyncExternalStore pattern as wallpaperPrefs.
export interface StatusRingInfo {
  /** unseen statuses for this poster within the 30h window */
  unseen: number;
  count: number;
  items: StatusGroup['items'];
  group: StatusGroup;
}

interface RingsSnapshot {
  /** poster phone digits → ring info */
  rings: Record<string, StatusRingInfo>;
  hasUnseen: boolean;
}

let snapshot: RingsSnapshot = { rings: {}, hasUnseen: false };
const listeners = new Set<() => void>();

const phoneDigits = (s?: string | null) => (s || '').replace(/\D/g, '');

const buildSnapshot = (res: StatusesResponse): RingsSnapshot => {
  const rings: Record<string, StatusRingInfo> = {};
  let hasUnseen = false;
  for (const g of [...(res.recent || []), ...(res.viewed || []), ...(res.muted || [])]) {
    const key = phoneDigits(g.poster_phone);
    if (!key) continue;
    const unseen =
      g.unseen_count ?? (g.items || []).filter((i) => !i.viewed_at && !i.deleted_at).length;
    const prev = rings[key];
    if (!prev || unseen > prev.unseen) {
      rings[key] = { unseen, count: g.count, items: g.items || [], group: g };
    }
    if (unseen > 0) hasUnseen = true;
  }
  return { rings, hasUnseen };
};

const publish = (res: StatusesResponse | null) => {
  snapshot = res ? buildSnapshot(res) : { rings: {}, hasUnseen: false };
  listeners.forEach((l) => l());
};

export const statusRings = {
  get: () => snapshot,
  subscribe: (fn: () => void) => {
    listeners.add(fn);
    return () => {
      listeners.delete(fn);
    };
  },
  /** Ring info for a contact phone (digit-normalized), or null. */
  lookup: (phone?: string | null): StatusRingInfo | null =>
    snapshot.rings[phoneDigits(phone)] ?? null,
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
          const pruned = prune(parsed);
          publish(pruned);
          return pruned;
        }
      }
    } catch {}
    try {
      const raw = await AsyncStorage.getItem(AS_KEY);
      if (raw) {
        const pruned = prune(JSON.parse(raw) as StatusesResponse);
        publish(pruned);
        return pruned;
      }
    } catch {}
    return null;
  },

  save(res: StatusesResponse) {
    // Strip items past the window before persisting — keeps the blob small
    // and makes the next load() a no-op prune.
    const slim = prune(res);
    publish(slim);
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
    publish(null);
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
