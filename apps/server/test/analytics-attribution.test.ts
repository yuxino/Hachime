import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';
import { buildAnalyticsTracker } from '../src/analytics/tracker';
import { normalizeAnalyticsReferrer } from '../src/analytics/privacy';
import { analyticsAcquisitionSource } from '../src/analytics/source';

const key = 'mofu:analytics:source:v1';
const start = Date.parse('2026-09-12T12:00:00Z');
function storage() {
  const values = new Map<string, string>();
  return {
    getItem: vi.fn((key: string) => values.get(key) ?? null),
    setItem: vi.fn((key: string, value: string) => { values.set(key, value); }),
    removeItem: vi.fn((key: string) => { values.delete(key); }),
  };
}
function page({ session = storage(), referrer = 'https://search.example/results?private=value', now = start, privacy = false, type = 'navigate', search = '' } = {}) {
  let time = now;
  const fetch = vi.fn().mockResolvedValue({ status: 204 });
  const location = { origin: 'https://site.example', pathname: '/docs', search };
  const history = { pushState() {}, replaceState() {} };
  const window = { sessionStorage: session, addEventListener() {}, performance: { getEntriesByType: () => [{ type }] } };
  const navigator = { doNotTrack: privacy ? '1' : '0' };
  runInNewContext(buildAnalyticsTracker(), { window, location, history, fetch, URL, URLSearchParams, Date: { now: () => time }, navigator, document: { referrer } });
  const payload = () => JSON.parse(fetch.mock.calls.at(-1)![1].body);
  return {
    fetch, session,
    marker: () => payload().linkSource,
    source: () => payload().referrer,
    dimension: () => analyticsAcquisitionSource(normalizeAnalyticsReferrer(payload().referrer, 'site.example'), payload().linkSource || null),
    setPrivacy(paused: boolean) { navigator.doNotTrack = paused ? '1' : '0'; },
    navigate(path: string, at = time) { time = at; location.pathname = path; history.pushState(); },
  };
}

describe('tab-scoped entry attribution', () => {
  it('retains one entry for SPA routes and full-page internal navigation', () => {
    const first = page();
    first.navigate('/guide', start + 1000);
    expect(first.source()).toBe('https://search.example');
    const second = page({ session: first.session, referrer: 'https://site.example/guide', now: start + 2000 });
    expect(second.source()).toBe('https://search.example');
    expect(JSON.parse(second.session.getItem(key)!)).toEqual({ referrer: 'https://search.example', touched: start + 2000 });
  });
  it('preserves an unknown entry through internal navigation without inventing an external source', () => {
    const first = page({ referrer: '' });
    expect(page({ session: first.session, referrer: 'https://site.example/docs' }).source()).toBe('');
  });
  it('resets a fresh external or un-attributed arrival even when the tab has previous attribution', () => {
    const first = page();
    expect(page({ session: first.session, referrer: 'https://github.com/project' }).source()).toBe('https://github.com');
    expect(page({ session: first.session, referrer: '' }).source()).toBe('');
  });
  it('expires after 30 minutes without a tracked page view in both navigation modes', () => {
    const spa = page();
    spa.navigate('/guide', start + 30 * 60_000);
    expect(spa.source()).toBe('https://site.example');
    const full = page();
    expect(page({ session: full.session, referrer: 'https://site.example/docs', now: start + 30 * 60_000 }).source()).toBe('https://site.example');
  });
  it('refreshes inactivity expiry on each tracked page, not on query-only route changes', () => {
    const first = page();
    first.navigate('/guide', start + 20 * 60_000);
    expect(page({ session: first.session, referrer: 'https://site.example/guide', now: start + 40 * 60_000 }).source()).toBe('https://search.example');
    const untouched = page();
    untouched.navigate('/docs', start + 20 * 60_000);
    expect(untouched.fetch).toHaveBeenCalledTimes(1);
    expect(page({ session: untouched.session, referrer: 'https://site.example/docs', now: start + 30 * 60_000 }).source()).toBe('https://site.example');
  });
  it('retains a reload entry only while its stored attribution is valid', () => {
    const first = page();
    expect(page({ session: first.session, type: 'reload', now: start + 1000 }).source()).toBe('https://search.example');
    expect(page({ session: first.session, type: 'reload', now: start + 31 * 60_000 }).source()).toBe('https://site.example');
  });
  it('falls back to the observed document source when storage is blocked', () => {
    const blocked = storage();
    blocked.getItem.mockImplementation(() => { throw new Error('blocked'); });
    blocked.setItem.mockImplementation(() => { throw new Error('blocked'); });
    const first = page({ session: blocked });
    first.navigate('/guide');
    expect(first.source()).toBe('https://search.example');
    expect(page({ session: blocked, referrer: 'https://site.example/docs' }).source()).toBe('https://site.example');
  });
  it.each(['broken', JSON.stringify({ referrer: 'https://search.example/private?token=secret', touched: start }), JSON.stringify({ referrer: 'https://search.example', touched: start + 1 })])('rejects malformed, sensitive or future stored attribution', value => {
    const session = storage(); session.setItem(key, value);
    expect(page({ session, referrer: 'https://site.example/docs' }).source()).toBe('https://site.example');
  });
  it('stores only a host origin without credentials, port, path, query or fragment', () => {
    const first = page({ referrer: 'https://user:secret@search.example:8443/private?q=secret#secret' });
    expect(first.source()).toBe('https://search.example');
    expect(first.session.getItem(key)).not.toMatch(/secret|8443|private/);
  });
  it.each(['http://127.1/a', 'http://[::1]/', 'http://localhost/a'])('does not persist IP or localhost entry sources: %s', referrer => {
    const first = page({ referrer });
    expect(first.session.getItem(key)).toBeNull();
  });
  it('does not read or write source storage under a privacy opt-out', () => {
    const first = page({ privacy: true });
    expect(first.fetch).not.toHaveBeenCalled();
    expect(first.session.getItem).not.toHaveBeenCalled();
    expect(first.session.setItem).not.toHaveBeenCalled();
  });
});

describe('allowlisted entry link markers', () => {
  it.each([
    ['reddit', 'reddit.com'], ['youtube.com', 'youtube.com'], ['v2ex.com', 'v2ex.com'],
    ['twitter', 'x.com'], ['deepseek', 'chat.deepseek.com'], ['wechat', 'weixin.qq.com'],
  ])('carries the previously dropped %s UTM assertion through tracker and collector normalization', (value, host) => {
    const first = page({ referrer: '', search: `?utm_source=${value}&campaign=private` });
    expect(first.dimension()).toBe(`utm_source:${host}`);
    first.navigate('/guide');
    expect(first.dimension()).toBe(`utm_source:${host}`);
    const full = page({ session: first.session, referrer: 'https://site.example/guide' });
    expect(full.dimension()).toBe(`utm_source:${host}`);
    expect(full.session.getItem(key)).not.toContain('private');
  });
  it('keeps query evidence separate from the document referrer and carries it through navigation', () => {
    const first = page({ referrer: '', search: '?utm_source=chatgpt.com&sessionid=private&flow_extra=private' });
    expect(first.source()).toBe('');
    expect(first.marker()).toEqual({ param: 'utm_source', value: 'chatgpt.com' });
    first.navigate('/guide');
    expect(first.marker()).toEqual({ param: 'utm_source', value: 'chatgpt.com' });
    const next = page({ session: first.session, referrer: 'https://site.example/guide', search: '?ref=producthunt' });
    expect(next.marker()).toEqual(first.marker());
    expect(page({ session: next.session, type: 'reload' }).marker()).toEqual(first.marker());
    expect(first.session.getItem(key)).not.toMatch(/private|sessionid|flow_extra/);
  });
  it('preserves both external referrer and source marker without substituting one for the other', () => {
    const first = page({ referrer: 'https://github.com/project', search: '?ref=producthunt' });
    expect(first.source()).toBe('https://github.com');
    expect(first.marker()).toEqual({ param: 'ref', value: 'producthunt.com' });
    expect(first.dimension()).toBe('github.com');
  });
  it('does not retain old markers on new arrivals, expiry, or invalid stored values', () => {
    const first = page({ referrer: '', search: '?ref=xinquji' });
    expect(page({ session: first.session, referrer: '' }).marker()).toBeUndefined();
    const expiring = page({ referrer: '', search: '?ref=producthunt' });
    expiring.navigate('/guide', start + 30 * 60_000);
    expect(expiring.marker()).toBeUndefined();
    const invalid = storage(); invalid.setItem(key, JSON.stringify({ referrer: '', touched: start, linkSource: { param: 'ref', value: 'private-secret' } }));
    expect(page({ session: invalid, referrer: 'https://site.example/docs' }).marker()).toBeUndefined();
  });
  it.each(['?ref=unknown', '?utm_source=secret&lang=zh', '?utm_source=chatgpt.com&utm_source=github.com', '?ref=producthunt&ref=xinquji', '?sessionid=private&flow_extra=private'])('omits unknown, duplicated and unrelated parameters: %s', search => {
    expect(page({ referrer: '', search }).marker()).toBeUndefined();
  });
  it('prefers a valid UTM source and does not collect even allowed markers under opt-out', () => {
    expect(page({ referrer: '', search: '?ref=xinquji&utm_source=chatgpt.com' }).marker()).toEqual({ param: 'utm_source', value: 'chatgpt.com' });
    const paused = page({ privacy: true, search: '?utm_source=chatgpt.com' });
    expect(paused.fetch).not.toHaveBeenCalled();
    expect(paused.session.getItem).not.toHaveBeenCalled();
  });
});

describe('Android app entry attribution across the injected tracker and collector normalization', () => {
  it.each(['com.google.android.googlequicksearchbox', 'com.google.android.gm', 'org.telegram.messenger'])('retains %s across first arrival, SPA, full navigation and reload', app => {
    const first = page({ referrer: `android-app://${app}/https/www.example.com/private?token=private#private`, search: '?utm_source=google' });
    expect(first.source()).toBe(`android-app://${app}`);
    expect(first.dimension()).toBe(`android-app:${app}`);
    expect(first.marker()).toEqual({ param: 'utm_source', value: 'google.com' });
    first.navigate('/guide');
    expect(first.dimension()).toBe(`android-app:${app}`);
    const full = page({ session: first.session, referrer: 'https://site.example/guide' });
    expect(full.dimension()).toBe(`android-app:${app}`);
    expect(page({ session: full.session, type: 'reload' }).dimension()).toBe(`android-app:${app}`);
    expect(full.session.getItem(key)).not.toMatch(/private|example\.com/);
  });
  it.each(['android-app://unknown.private.app/secret', 'android-app://com.google.android.gm:443/secret', 'android-app://com.google.android.gm.evil/secret', 'android-app://private@com.google.android.gm/secret', 'android-app://com.google.android.gm\\secret'])('drops an unknown or malformed package from both payload and storage: %s', referrer => {
    const first = page({ referrer });
    expect(first.source()).toBe('');
    expect(first.dimension()).toBe('direct');
    expect(first.session.getItem(key)).not.toMatch(/android-app|secret|private/);
  });
  it('rejects stored app attribution that still contains a private path or query', () => {
    const session = storage();
    session.setItem(key, JSON.stringify({ referrer: 'android-app://com.google.android.gm/private?secret=value', touched: start }));
    expect(page({ session, referrer: 'https://site.example/docs' }).dimension()).toBe('internal');
    expect(session.getItem(key)).not.toMatch(/android-app|private|secret/);
  });
  it('clears app provenance and link assertions after opt-out or inactivity instead of resurrecting them', () => {
    const first = page({ referrer: 'android-app://com.google.android.gm', search: '?utm_source=reddit' });
    const before = first.fetch.mock.calls.length;
    first.setPrivacy(true); first.navigate('/paused');
    expect(first.fetch).toHaveBeenCalledTimes(before);
    first.setPrivacy(false); first.navigate('/resumed');
    expect(first.dimension()).toBe('internal');
    expect(first.marker()).toBeUndefined();
    expect(page({ session: first.session, referrer: 'https://site.example/resumed' }).dimension()).toBe('internal');
    const expiring = page({ referrer: 'android-app://org.telegram.messenger' });
    expiring.navigate('/guide', start + 30 * 60_000);
    expect(expiring.dimension()).toBe('internal');
  });
});
