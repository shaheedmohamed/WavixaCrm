/**
 * CRM display theme — mirrors the mobile app's wallpaperPrefs exactly:
 * the stored value is a PREFERENCE ('light'/'dark'/'system'), 'system'
 * resolves live from the OS theme via matchMedia, and flips apply instantly
 * through a listener so open screens restyle in place.
 *
 * The mode lands on <html data-theme="..."> — crm-theme.css scopes every
 * surface color to it. Per-user key so several accounts on one browser keep
 * their own choice.
 */
import crm from './crm';

const keyFor = () => {
  try {
    const u = crm.getUser();
    return `crm_theme_mode_${u?.id ?? 'default'}`;
  } catch {
    return 'crm_theme_mode_default';
  }
};

export const resolveSystemMode = () =>
  window.matchMedia && window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';

export const getPref = () => {
  const v = localStorage.getItem(keyFor());
  return v === 'light' || v === 'dark' || v === 'system' ? v : 'system';
};

export const resolveMode = () => {
  const p = getPref();
  return p === 'system' ? resolveSystemMode() : p;
};

export const applyTheme = () => {
  const mode = resolveMode();
  document.documentElement.dataset.theme = mode;
  return mode;
};

export const setPref = (pref) => {
  localStorage.setItem(keyFor(), pref);
  applyTheme();
};

// OS theme flips re-resolve while the pref is 'system'.
if (window.matchMedia) {
  window.matchMedia('(prefers-color-scheme: dark)').addEventListener('change', () => {
    if (getPref() === 'system') applyTheme();
  });
}

// Apply before first paint of any CRM screen.
applyTheme();
