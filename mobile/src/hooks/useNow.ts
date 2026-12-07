import { useSyncExternalStore } from 'react';

interface ClockBucket {
  now: number;
  listeners: Set<() => void>;
  timer: ReturnType<typeof setInterval> | null;
  subscribe: (listener: () => void) => () => void;
  getSnapshot: () => number;
}

const buckets = new Map<number, ClockBucket>();
const noopSubscribe = () => () => {};
const zeroSnapshot = () => 0;

const getBucket = (ms: number): ClockBucket => {
  let b = buckets.get(ms);
  if (!b) {
    const bucket: ClockBucket = {
      now: Date.now(),
      listeners: new Set(),
      timer: null,
      subscribe: (listener: () => void) => {
        bucket.listeners.add(listener);
        if (!bucket.timer) {
          // Never mutate bucket.now synchronously inside subscribe — doing so
          // trips React 19's useSyncExternalStore snapshot-changed loop.
          bucket.timer = setInterval(() => {
            bucket.now = Date.now();
            bucket.listeners.forEach((fn) => {
              try {
                fn();
              } catch {}
            });
          }, ms);
        }
        return () => {
          bucket.listeners.delete(listener);
          if (bucket.listeners.size === 0 && bucket.timer) {
            clearInterval(bucket.timer);
            bucket.timer = null;
          }
        };
      },
      getSnapshot: () => bucket.now,
    };
    b = bucket;
    buckets.set(ms, b);
  } else if (b.listeners.size === 0 && !b.timer && Date.now() - b.now >= ms) {
    b.now = Date.now();
  }
  return b;
};

/**
 * Render-safe "current time". `Date.now()` inside render trips the
 * react-hooks/purity rule; sharing one timer + stable subscribe/snapshot
 * per refresh bucket keeps list-row timers O(1). `active=false` pauses
 * subscription (e.g. a closed modal).
 */
export function useNow(refreshMs = 30_000, active = true): number {
  const bucket = active ? getBucket(refreshMs) : null;
  return useSyncExternalStore(
    bucket ? bucket.subscribe : noopSubscribe,
    bucket ? bucket.getSnapshot : zeroSnapshot,
    zeroSnapshot
  );
}
