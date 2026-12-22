// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  applyTheme,
  cycleThemePreference,
  readStoredTheme,
  resolveTheme,
  setThemePreference,
} from './theme';

describe('theme preference utilities', () => {
  beforeEach(() => {
    window.localStorage.clear();
    delete document.documentElement.dataset.theme;
    delete document.documentElement.dataset.themePreference;
  });

  afterEach(() => {
    window.localStorage.clear();
  });

  it('defaults to system and cycles through light and dark', () => {
    expect(readStoredTheme()).toBe('system');
    expect(cycleThemePreference('system')).toBe('light');
    expect(cycleThemePreference('light')).toBe('dark');
    expect(cycleThemePreference('dark')).toBe('system');
  });

  it('persists explicit theme preference and updates document dataset', () => {
    expect(setThemePreference('dark')).toBe('dark');
    expect(readStoredTheme()).toBe('dark');
    expect(document.documentElement.dataset.theme).toBe('dark');
    expect(document.documentElement.dataset.themePreference).toBe('dark');

    expect(applyTheme('light')).toBe('light');
    expect(document.documentElement.dataset.theme).toBe('light');
    expect(resolveTheme('light')).toBe('light');
  });
});
