import { ref, computed, watch } from 'vue';
import ar from './locales/ar.json';
import en from './locales/en.json';
import crmLiteralsEn from './crm-literals-en.json';

const STORAGE_KEY = 'wavixa-locale';
const SUPPORTED = ['ar', 'en'];

const messages = { ar, en };

// «الترجمة الكاملة» — mirrors the mobile i18n exactly: the stored value is a
// PREFERENCE ('ar'/'en'/'system'), 'system' (the default) resolves from the
// browser language: Arabic browsers → Arabic, everything else → English.
// Legacy stored values without 'system' keep working.
const resolveSystemLang = () => {
  try {
    const code = (navigator.language || 'ar').toLowerCase();
    return code.startsWith('ar') ? 'ar' : 'en';
  } catch {
    return 'ar';
  }
};

const readInitial = () => {
  const saved = localStorage.getItem(STORAGE_KEY);
  if (saved === 'system' || SUPPORTED.includes(saved)) return saved;
  return 'system';
};

const pref = ref(readInitial());
const locale = ref(pref.value === 'system' ? resolveSystemLang() : pref.value);

const isRTL = computed(() => locale.value === 'ar');

function t(key, fallback = key) {
  const parts = String(key).split('.');
  let obj = messages[locale.value];
  if (!obj) return fallback;
  for (const p of parts) {
    if (obj && typeof obj === 'object' && p in obj) {
      obj = obj[p];
    } else {
      return fallback;
    }
  }
  return typeof obj === 'string' ? obj : fallback;
}

// Literal-based translation — the mobile app's exact model: Arabic source
// string is the key, English table is seeded from the app's own dictionary
// (1,369 entries). Missing keys fall back to the Arabic itself, so uncovered
// UI still reads correctly and coverage can grow incrementally.
function tl(s) {
  if (!s || locale.value === 'ar') return s;
  return crmLiteralsEn[s] ?? s;
}

// tf('بعد {} ساعة', n) — translate then swap {} placeholders in order.
function tf(tpl, ...args) {
  let out = tl(tpl);
  for (const a of args) out = out.replace('{}', String(a));
  return out;
}

function setLocale(value) {
  if (value !== 'system' && !SUPPORTED.includes(value)) return;
  pref.value = value;
  localStorage.setItem(STORAGE_KEY, value);
  locale.value = value === 'system' ? resolveSystemLang() : value;
}

const getLangPref = () => pref.value;

function applyLocale(value) {
  document.documentElement.lang = value;
  document.documentElement.dir = value === 'ar' ? 'rtl' : 'ltr';
}

watch(locale, applyLocale, { immediate: true });

/** BCP-47 tag for date/number formatting — follows the app language,
 *  mirroring the mobile locale() helper. */
function dateLocale() {
  return locale.value === 'ar' ? 'ar-EG' : 'en-US';
}

export { locale, isRTL, t, tl, tf, setLocale, getLangPref, dateLocale, messages };
