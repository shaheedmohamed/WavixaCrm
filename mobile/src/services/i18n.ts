import AsyncStorage from '@react-native-async-storage/async-storage';
import { useSyncExternalStore } from 'react';
import { I18nManager, StyleSheet } from 'react-native';
import { EN } from './i18n-en';
import { localDb } from './localDb';

// «الترجمة الكاملة» — synchronous, Arabic-default i18n with exact style mirroring.
//
// Why we DO NOT derive language or layout from I18nManager.isRTL:
//   1. An English Android OS boots with I18nManager.isRTL === false, which
//      would launch the app in English by default instead of Arabic.
//   2. Native I18nManager.forceRTL swaps physical left/right styles behind
//      our back and stays stale across BackHandler.exitApp() until the OS
//      kills the process — breaking Arabic spacing and desyncing text/layout.
//   3. Arabic keeps the app's exact original styles byte-for-byte; English
//      mirrors them cleanly through mirrorStyleSheet() + useDirStyles().
//
// The stored value is a PREFERENCE: 'ar'/'en' are explicit user picks, while
// 'system' (the default — nothing stored) resolves from the device locale at
// cold start: Arabic devices → 'ar', everything else → 'en'. Resolution is
// computed once per launch — a system-language flip mid-session applies on
// the next cold start (RN core exposes no locale-change event).
export type Lang = 'ar' | 'en';
export type LangPref = Lang | 'system';

const STORE_KEY = 'wavixa.lang.v1';
const DB_KEY = 'app_lang';

/** Device locale → app language. Chain: expo-localization (lazy require —
 *  older binaries lack the native module) → I18nManager's localeIdentifier →
 *  Arabic (the original default). Anything non-Arabic resolves to English. */
export const resolveSystemLang = (): Lang => {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const loc = require('expo-localization');
    const code = loc?.getLocales?.()?.[0]?.languageCode;
    if (typeof code === 'string' && code.length) {
      return code.toLowerCase().startsWith('ar') ? 'ar' : 'en';
    }
  } catch {}
  try {
    const id = (I18nManager.getConstants?.() as { localeIdentifier?: string } | undefined)
      ?.localeIdentifier;
    if (typeof id === 'string' && id.length) {
      return id.toLowerCase().startsWith('ar') ? 'ar' : 'en';
    }
  } catch {}
  return 'ar';
};

const resolvePref = (pref: LangPref): Lang => (pref === 'system' ? resolveSystemLang() : pref);

const readInitialPref = (): LangPref => {
  try {
    localDb.init();
    const v = localDb.kvGet(DB_KEY);
    if (v === 'en' || v === 'ar' || v === 'system') return v;
  } catch {}
  return 'system';
};

let currentPref: LangPref = readInitialPref();
let currentLang: Lang = resolvePref(currentPref);
const listeners = new Set<() => void>();
const notify = () => {
  for (const fn of listeners) fn();
};

export const subscribeLang = (fn: () => void): (() => void) => {
  listeners.add(fn);
  return () => listeners.delete(fn);
};

export const getLang = (): Lang => currentLang;
/** The stored preference — 'system' when the user never picked explicitly. */
export const getLangPref = (): LangPref => currentPref;
export const isRTL = (): boolean => currentLang === 'ar';
export const isArabic = (): boolean => currentLang === 'ar';
export const useLang = (): Lang => useSyncExternalStore(subscribeLang, getLang, getLang);
export const useIsRTL = (): boolean => useLang() === 'ar';

/** BCP-47 tag for date/number formatting — follows the app language. */
export const locale = (): string => (currentLang === 'ar' ? 'ar-EG' : 'en-US');

/** Translate a literal — Arabic returns unchanged, English looks up EN[s]
 *  and falls back to the Arabic source string when missing. */
export const t = (s: string): string =>
  currentLang === 'ar' ? s : (EN[s] ?? s);

/** tf('بعد {} ساعة', n) — translates then swaps {} placeholders in order. */
export const tf = (tpl: string, ...args: (string | number)[]): string => {
  let out = t(tpl);
  for (const a of args) out = out.replace('{}', String(a));
  return out;
};

/** Direction-aware picker — nav icons are physical, so pick per direction. */
export const dirIcon = <T>(rtl: T, ltr: T): T => (currentLang === 'ar' ? rtl : ltr);
/** Same idea for numbers — e.g. slide animation translateX signs. */
export const dirNum = (rtl: number, ltr: number): number =>
  currentLang === 'ar' ? rtl : ltr;

/** AsyncStorage fallback hydration (only needed when SQLite is unavailable). */
export const init = async (): Promise<void> => {
  const applyPref = (pref: LangPref) => {
    currentPref = pref;
    const resolved = resolvePref(pref);
    if (resolved !== currentLang) {
      currentLang = resolved;
      notify();
    }
  };
  try {
    const dbVal = localDb.available ? localDb.kvGet(DB_KEY) : null;
    if (dbVal === 'ar' || dbVal === 'en' || dbVal === 'system') {
      applyPref(dbVal);
      return;
    }
    const saved = await AsyncStorage.getItem(STORE_KEY);
    if (saved === 'en' || saved === 'ar' || saved === 'system') {
      if (localDb.available) localDb.kvSet(DB_KEY, saved);
      applyPref(saved);
    }
  } catch {
    // ignore — system default stands
  }
};

/** Persist a preference ('ar'/'en' explicit, 'system' follows the device) +
 *  notify subscribers so the whole tree switches live in place when the
 *  resolved language actually changes. */
export const setLang = async (next: LangPref): Promise<void> => {
  if (localDb.init()) localDb.kvSet(DB_KEY, next);
  currentPref = next;
  const resolved = resolvePref(next);
  if (resolved !== currentLang) {
    currentLang = resolved;
    notify();
  }
  try {
    await AsyncStorage.setItem(STORE_KEY, next);
  } catch {}
};

// ── Exact horizontal mirror for English (LTR) ─────────────────────────────────
// Arabic always uses the base stylesheet untouched (zero risk to Arabic UI).
// English builds a cached mirrored stylesheet once per StyleSheet object.

export interface MirrorOpts<T> {
  /** Style keys kept physically untouched in English (e.g. brand lockups,
   *  chat bubble left/right alignments, audio waveform tracks). */
  skip?: (keyof T)[];
  /** Style keys whose alignItems/alignSelf/justifyContent stays physical while
   *  margins/padding/textAlign mirror. */
  keepAlign?: (keyof T)[];
  /** Style keys whose flexDirection stays physical while margins/text mirror. */
  keepRow?: (keyof T)[];
}

const SWAP_KEYS: [string, string][] = [
  ['marginLeft', 'marginRight'],
  ['paddingLeft', 'paddingRight'],
  ['left', 'right'],
  ['borderLeftWidth', 'borderRightWidth'],
  ['borderLeftColor', 'borderRightColor'],
  ['borderTopLeftRadius', 'borderTopRightRadius'],
  ['borderBottomLeftRadius', 'borderBottomRightRadius'],
  ['marginStart', 'marginEnd'],
  ['paddingStart', 'paddingEnd'],
  ['start', 'end'],
  ['borderStartWidth', 'borderEndWidth'],
  ['borderStartColor', 'borderEndColor'],
  ['borderTopStartRadius', 'borderTopEndRadius'],
  ['borderBottomStartRadius', 'borderBottomEndRadius'],
];

const flipFlexDir = (v: unknown) =>
  v === 'row' ? 'row-reverse' : v === 'row-reverse' ? 'row' : v;

const flipFlexEdge = (v: unknown) =>
  v === 'flex-start' ? 'flex-end' : v === 'flex-end' ? 'flex-start' : v;

const flipTextAlign = (v: unknown) =>
  v === 'right' ? 'left' : v === 'left' ? 'right' : v;

const mirrorStyleObj = (
  raw: Record<string, any>,
  keepAlign: boolean,
  keepRow: boolean
): Record<string, any> => {
  const out: Record<string, any> = { ...raw };
  let changed = false;
  const isRow = raw.flexDirection === 'row' || raw.flexDirection === 'row-reverse';

  if (!keepRow && isRow) {
    out.flexDirection = flipFlexDir(raw.flexDirection);
    changed = true;
  }
  if (raw.textAlign === 'right' || raw.textAlign === 'left') {
    out.textAlign = flipTextAlign(raw.textAlign);
    changed = true;
  }
  if (!keepAlign) {
    // alignItems flips only on column containers — there the cross axis is
    // horizontal. On a row container it is vertical (top/bottom), so mirroring
    // it would break bottom-attached rows (composer pill, bubble tails).
    if (!isRow && (raw.alignItems === 'flex-start' || raw.alignItems === 'flex-end')) {
      out.alignItems = flipFlexEdge(raw.alignItems);
      changed = true;
    }
    if (raw.alignSelf === 'flex-start' || raw.alignSelf === 'flex-end') {
      out.alignSelf = flipFlexEdge(raw.alignSelf);
      changed = true;
    }
    // justifyContent NEVER flips: on a row it is the main axis — the
    // flexDirection swap above already mirrors the packing — and on a column
    // it is the vertical axis (top/bottom anchoring must survive).
  }
  for (const [a, b] of SWAP_KEYS) {
    const hasA = a in raw && raw[a] !== undefined;
    const hasB = b in raw && raw[b] !== undefined;
    if (!hasA && !hasB) continue;
    if (hasA) out[b] = raw[a];
    else delete out[b];
    if (hasB) out[a] = raw[b];
    else delete out[a];
    changed = true;
  }
  return changed ? out : raw;
};

const mirrorCache = new WeakMap<object, Map<string, unknown>>();

const buildMirrored = <T extends Record<string, any>>(
  base: T,
  opts?: MirrorOpts<T>
): T => {
  const key = opts ? JSON.stringify(opts) : '';
  let byOpts = mirrorCache.get(base);
  const hit = byOpts?.get(key);
  if (hit) return hit as T;

  const skip = new Set<string>(opts?.skip as string[] | undefined);
  const keepAlign = new Set<string>(opts?.keepAlign as string[] | undefined);
  const keepRow = new Set<string>(opts?.keepRow as string[] | undefined);

  const next: Record<string, any> = {};
  for (const k of Object.keys(base)) {
    const entry = base[k];
    if (skip.has(k) || !entry || typeof entry !== 'object') {
      next[k] = entry;
      continue;
    }
    next[k] = mirrorStyleObj(entry, keepAlign.has(k), keepRow.has(k));
  }
  const sheet = StyleSheet.create(next) as T;
  if (!byOpts) {
    byOpts = new Map();
    mirrorCache.set(base, byOpts);
  }
  byOpts.set(key, sheet);
  return sheet;
};

/** Non-hook helper for helper functions / render callbacks — Arabic gets base
 *  untouched, English gets the cached LTR mirror. */
export const dirStyles = <T extends Record<string, any>>(
  base: T,
  opts?: MirrorOpts<T>
): T => (currentLang === 'ar' ? base : buildMirrored(base, opts));

/** Reactive hook — Arabic returns `base` unchanged (zero overhead, exact
 *  original layout); English returns the cached mirrored StyleSheet. */
export const useDirStyles = <T extends Record<string, any>>(
  base: T,
  opts?: MirrorOpts<T>
): T => {
  const lang = useLang();
  return lang === 'ar' ? base : buildMirrored(base, opts);
};
