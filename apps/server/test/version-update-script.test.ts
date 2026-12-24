import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { runInNewContext } from 'node:vm';
import { load } from 'cheerio';
import { describe, expect, it } from 'vitest';
import { validateHtmlSnippet } from '../src/utils/html-snippet-validator';

const html = readFileSync(resolve(process.cwd(), 'scripts/library/version-update.html'), 'utf8');
const source = html.replace(/^<script>\s*|\s*<\/script>\s*$/g, '');

async function render(languages?: string[], language?: string, variant = 'stable') {
  const callbacks: Record<string, (event: any) => void> = {};
  const shadow = {
    innerHTML: '',
    querySelector: (selector: string) => ({
      addEventListener: (_event: string, callback: (event: any) => void) => { callbacks[selector] = callback; },
    }),
  };
  const host = { style: { cssText: '' }, lang: '', attachShadow: () => shadow };
  let reloads = 0;
  runInNewContext(source, {
    navigator: { languages, language },
    window: { location: { href: 'https://example.test/page', reload: () => { reloads++; } } },
    document: {
      querySelector: (selector: string) => selector.startsWith('meta') ? { content: selector.includes('rolloutVariant') ? variant : '1' } : null,
      createElement: () => host,
      body: { appendChild() {} },
      readyState: 'complete', visibilityState: 'visible', addEventListener() {},
    },
    fetch: async () => ({ ok: true, headers: { get: () => '2' } }),
    URL, AbortController, setTimeout: () => 1, clearTimeout() {}, setInterval() {},
  });
  await new Promise<void>((done) => setImmediate(done));
  return { $: load(shadow.innerHTML), host, callbacks, reloads: () => reloads };
}

describe('injected update notice language', () => {
  it.each(['candidate', 'preview'])('ignores the live version on a %s page', async (variant) => {
    const page = await render(['en'], 'en', variant);
    expect(page.$('.notice')).toHaveLength(0);
    expect(page.reloads()).toBe(0);
  });

  it.each(['zh', 'zh-CN', 'zh-TW', 'zh-HK', 'ZH-hant'])('uses Chinese for primary %s', async (locale) => {
    const { $, host } = await render([locale, 'en-US'], 'en-US');
    expect($('.message').text()).toBe('页面有更新啦');
    expect($('.refresh').text()).toBe('刷新');
    expect($('.close').attr('aria-label')).toBe('暂时关闭更新提示');
    expect(host.lang).toBe('zh-CN');
  });

  it.each(['en-US', 'ja-JP', 'de-DE', 'ar-SA'])('uses English for primary %s even with secondary Chinese', async (locale) => {
    const { $, host } = await render([locale, 'zh-CN'], 'zh-CN');
    expect($('.message').text()).toBe('A little update');
    expect($('.refresh').text()).toBe('Refresh');
    expect($('.notice').attr('aria-label')).toBe('Page update');
    expect($('.close').attr('aria-label')).toBe('Dismiss update notice');
    expect($('.close').attr('title')).not.toMatch(/[\u3400-\u9fff]/);
    expect(host.lang).toBe('en');
  });

  it('falls back to navigator.language then English when browser preferences are absent', async () => {
    expect((await render([], 'zh-CN')).$('.message').text()).toBe('页面有更新啦');
    expect((await render()).$('.message').text()).toBe('A little update');
  });

  it.each([['zh-CN', '刷新中'], ['en-US', 'Refreshing']])('localizes the pending refresh state for %s', async (locale, label) => {
    const page = await render([locale]);
    const button = { disabled: false, textContent: '' };
    page.callbacks['.refresh']({ currentTarget: button });
    expect(button).toEqual({ disabled: true, textContent: label });
    expect(page.reloads()).toBe(1);
  });

  it('remains accepted by the script library HTML validator', () => {
    expect(validateHtmlSnippet(html)).toEqual({ valid: true });
  });
});
