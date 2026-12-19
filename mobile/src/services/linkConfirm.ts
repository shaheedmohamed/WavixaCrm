import { useSyncExternalStore } from 'react';

/**
 * «هل فعلاً ترغب بفتح اللينك؟» — central confirmation gate for user-content
 * links (owner request 2026-12-19). Taps never open the browser directly:
 * they call requestOpenUrl() which raises the confirmation sheet mounted in
 * the root layout (LinkConfirmHost); the sheet itself performs the actual
 * Linking.openURL on «فتح الرابط».
 *
 * Only USER-CONTENT links go through here (message text, link previews,
 * group invites, contact-info link rows). App-chrome openings — support
 * contacts, Google-Maps origins, plan sales, media/document files on our
 * own CDN, the self-update APK — keep opening directly.
 */

interface PendingLink {
  /** Full href ready for Linking.openURL — scheme included. */
  url: string;
}

let pending: PendingLink | null = null;
const listeners = new Set<() => void>();
const notify = () => {
  for (const fn of listeners) {
    try {
      fn();
    } catch {}
  }
};

const subscribe = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

/** Ask the user before opening — the sheet appears in place, above whatever
 *  screen raised it. Replaces any still-open request (a second tap while the
 *  sheet is up just re-points it). */
export const requestOpenUrl = (url: string): void => {
  if (!url) return;
  pending = { url };
  notify();
};

export const closeLinkConfirm = (): void => {
  if (!pending) return;
  pending = null;
  notify();
};

export const usePendingLink = (): PendingLink | null =>
  useSyncExternalStore(subscribe, () => pending, () => pending);

/** Display host for the sheet — regex parsing on purpose: RN's global URL
 *  has historically been partial, and a malformed href must never crash the
 *  confirmation UI. Strips a leading www. so «facebook.com» reads clean. */
export const linkHost = (url: string): string => {
  const host = url
    .replace(/^[a-z][a-z0-9+.-]*:\/\//i, '')
    .split(/[/?#]/)[0]
    .split('@')
    .pop() || '';
  return host.replace(/^www\./i, '') || url;
};
