import { webcrypto, createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { browserCollectionPaused, browserVisitorId, sharedBrowserId, sharedCookieScope } from './browser-context';
const uuid = 'b5212af3-bd94-40b1-ae3f-b6141dc0a8e2';
describe('current browser evidence', () => {
  it('uses the exact backend shared hash, independent of IP', async () => {
    const cookie = `mofu_analytics_browser_v1=${uuid}.${Date.now()}`;
    expect(await browserVisitorId(cookie, 'example.com', webcrypto.subtle as SubtleCrypto)).toBe('shared:' + createHash('sha256').update(JSON.stringify(['shared', 'example.com', uuid])).digest('hex'));
  });
  it('does not claim missing, duplicate, expired or future identities', () => {
    const now = Date.now();
    for (const cookie of ['', `mofu_analytics_browser_v1=${uuid}.${now + 1}`, `mofu_analytics_browser_v1=${uuid}.${now - 90 * 86400000}`, `mofu_analytics_browser_v1=${uuid}.${now}; mofu_analytics_browser_v1=${uuid}.${now}`]) expect(sharedBrowserId(cookie, now)).toBeNull();
  });
  it('limits cookie controls to an exact shared-domain boundary', () => {
    expect(sharedCookieScope('hachime.example.com', 'example.com')).toBe('example.com');
    expect(sharedCookieScope('hachime.example.com.evil.test', 'example.com')).toBeNull();
    expect(sharedCookieScope('localhost', 'example.com')).toBeNull();
    expect(sharedCookieScope('hachime.example.com', 'com')).toBeNull();
  });
  it('honors any duplicate pause flag without matching arbitrary cookie text', () => {
    expect(browserCollectionPaused('other=mofu_analytics_paused_v1=1')).toBe(false);
    expect(browserCollectionPaused('mofu_analytics_paused_v1=0; mofu_analytics_paused_v1=1')).toBe(true);
  });
});
