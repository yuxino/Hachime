import { useCallback, useEffect, useState } from 'react';

export type ThemePreference = 'system' | 'light' | 'dark';
export type ResolvedTheme = 'light' | 'dark';

const STORAGE_KEY = 'mofu:theme';
const THEME_CHANGE_EVENT = 'mofu:theme-change';

const LIGHT_THEME_COLOR = '#f3f3f0';
const DARK_THEME_COLOR = '#0f0f0e';

export function readStoredTheme(): ThemePreference {
  if (typeof window === 'undefined') return 'system';
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (raw === 'light' || raw === 'dark' || raw === 'system') return raw;
  } catch {
    // Ignore storage quota / privacy mode failures.
  }
  return 'system';
}

export function resolveTheme(preference: ThemePreference): ResolvedTheme {
  if (preference === 'light' || preference === 'dark') return preference;
  if (typeof window !== 'undefined' && typeof window.matchMedia === 'function') {
    return window.matchMedia('(prefers-color-scheme: dark)').matches ? 'dark' : 'light';
  }
  return 'light';
}

export function applyTheme(preference: ThemePreference): ResolvedTheme {
  const resolved = resolveTheme(preference);
  if (typeof document !== 'undefined') {
    const root = document.documentElement;
    root.dataset.theme = resolved;
    root.dataset.themePreference = preference;
    root.style.colorScheme = resolved;
    const meta = document.querySelector<HTMLMetaElement>('meta[name="theme-color"]');
    if (meta) {
      meta.content = resolved === 'dark' ? DARK_THEME_COLOR : LIGHT_THEME_COLOR;
    }
  }
  return resolved;
}

export function setThemePreference(preference: ThemePreference): ResolvedTheme {
  if (typeof window !== 'undefined') {
    try {
      window.localStorage.setItem(STORAGE_KEY, preference);
    } catch {
      // Ignore storage failures.
    }
  }
  const resolved = applyTheme(preference);
  if (typeof window !== 'undefined') {
    window.dispatchEvent(new CustomEvent(THEME_CHANGE_EVENT, { detail: { preference, resolved } }));
  }
  return resolved;
}

export function cycleThemePreference(current: ThemePreference): ThemePreference {
  if (current === 'system') return 'light';
  if (current === 'light') return 'dark';
  return 'system';
}

export function useThemePreference() {
  const [preference, setPreference] = useState<ThemePreference>(() => readStoredTheme());
  const [resolved, setResolved] = useState<ResolvedTheme>(() => applyTheme(readStoredTheme()));

  useEffect(() => {
    const sync = () => {
      const nextPref = readStoredTheme();
      setPreference(nextPref);
      setResolved(applyTheme(nextPref));
    };
    sync();

    const media = typeof window !== 'undefined' && typeof window.matchMedia === 'function'
      ? window.matchMedia('(prefers-color-scheme: dark)')
      : null;

    const onMediaChange = () => {
      if (readStoredTheme() === 'system') {
        setResolved(applyTheme('system'));
      }
    };

    window.addEventListener(THEME_CHANGE_EVENT, sync);
    window.addEventListener('storage', sync);
    media?.addEventListener?.('change', onMediaChange);
    return () => {
      window.removeEventListener(THEME_CHANGE_EVENT, sync);
      window.removeEventListener('storage', sync);
      media?.removeEventListener?.('change', onMediaChange);
    };
  }, []);

  const update = useCallback((next: ThemePreference) => {
    setPreference(next);
    setResolved(setThemePreference(next));
  }, []);

  const cycle = useCallback(() => {
    const next = cycleThemePreference(readStoredTheme());
    update(next);
  }, [update]);

  return { preference, resolved, setTheme: update, cycleTheme: cycle };
}
