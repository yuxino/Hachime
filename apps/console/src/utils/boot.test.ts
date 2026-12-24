// @vitest-environment jsdom
import { readFileSync } from 'node:fs';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { resolveTheme } from './theme';

const html = readFileSync('index.html', 'utf8');
const bootstrap = html.match(/<script>([\s\S]*?)<\/script>/)?.[1] ?? '';
beforeEach(() => {
  document.documentElement.innerHTML = html;
  document.documentElement.lang = 'zh-CN';
  delete document.documentElement.dataset.theme;
  vi.stubGlobal('matchMedia', () => ({ matches: true }));
});

it.each(['light', 'dark', 'system', 'unknown', 'unavailable'])('paints the correct neutral shell before the module loads (%s)', (preference) => {
  const storage = { getItem(key: string) {
    if (preference === 'unavailable') throw new Error('Storage is disabled');
    return key === 'mofu:theme' ? preference : 'en';
  } };
  // Execute only the checked-in, synchronous head script.
  new Function('document', 'window', 'localStorage', bootstrap)(document, window, storage);
  const saved = preference === 'light' || preference === 'dark' ? preference : 'system';
  expect(document.documentElement.dataset.theme).toBe(resolveTheme(saved));
  expect(document.documentElement.dataset.themePreference).toBe(saved);
  expect(document.documentElement.lang).toBe(preference === 'unavailable' ? 'zh-CN' : 'en');
  expect(document.querySelector('#root .hachime-boot')?.textContent).toContain('Hachime');
  expect(document.querySelector('#root input')).toBeNull();
});

afterEach(() => { vi.unstubAllGlobals(); });

it('offers recovery if the entry script fails, without reacting to image errors', () => {
  const handler = [...html.matchAll(/<script>([\s\S]*?)<\/script>/g)][1][1];
  new Function('document', 'window', handler)(document, window);
  document.querySelector('#boot img')!.dispatchEvent(new Event('error'));
  expect(document.querySelector('#boot button')).toBeNull();
  document.querySelector('script[type=module]')!.dispatchEvent(new Event('error'));
  expect(document.querySelector('#boot button')?.textContent).toContain('重试');
});
