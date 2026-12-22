import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { classifyAnalyticsAgent, createAnalyticsEnricher, primaryAnalyticsLanguage } from '../src/analytics/enrichment';
import { createIpLocationLookup, parseIpLocation, type GeoProvider } from '../src/analytics/ip-location';
const input = { ip: '::ffff:8.8.8.8', headers: { 'user-agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537', 'accept-language': 'zh-CN' } };
const response = (ip = '8.8.8.8') => ({ ip, success: true, country_code: 'CN', region_code: 'BJ', region: '北京市', city: '北京', connection: { isp: 'Example network' } });
function setup(extra: Partial<Parameters<typeof createIpLocationLookup>[0]> = {}) {
  let clock = Date.parse('2026-09-19T12:00:00Z');
  const fetcher = vi.fn(async () => new Response(JSON.stringify(response()), { headers: { 'content-type': 'application/json' } }));
  const options = { provider: () => 'ipwhois' as const, now: () => clock, fetch: fetcher as typeof fetch, ...extra };
  return { fetcher, options, enricher: createAnalyticsEnricher(options), advance: (ms = 6 * 3600000 + 1) => { clock += ms; } };
}
describe('official HTTPS IP lookup', () => {
  it('normalizes trusted request IP and retains source and actual lookup time without precise location', async () => {
    const state = setup(), result = await state.enricher.browserContext(input);
    expect(result.network).toEqual({ country: 'CN', region: 'CN-BJ', city: '北京', operator: 'Example network', device: 'desktop', browser: 'chrome', os: 'windows', language: 'zh', geoSource: 'ipwhois', geoQueriedAt: '2026-09-19T12:00:00.000Z' });
    expect(result.geolocation).toEqual({ configured: true, available: true, provider: 'ipwhois', queriedAt: '2026-09-19T12:00:00.000Z', cacheHit: false });
    expect(state.fetcher.mock.calls[0][0]).toBe('https://ipwho.is/8.8.8.8?fields=ip,success,country_code,region,region_code,city,connection&lang=zh-CN');
    expect(state.fetcher.mock.calls[0][1]).toMatchObject({ redirect: 'error' });
    expect(JSON.stringify(result)).not.toMatch(/8\.8\.8\.8|Mozilla|latitude|longitude/);
    expect(await state.enricher.status()).toMatchObject({ configured: true, available: true, provider: 'ipwhois' });
  });
  it('uses only Express req.ip after the trusted loopback proxy boundary', async () => {
    const state = setup(), app = express(); app.set('trust proxy', 'loopback');
    app.get('/', async (req, res) => res.json(await state.enricher.enrich(req)));
    await request(app).get('/').set('X-Forwarded-For', '1.1.1.1, 8.8.8.8').set('CF-IPCountry', 'US').expect(200);
    expect(state.fetcher.mock.calls[0][0]).toContain('/8.8.8.8?');
  });
  it.each(['127.0.0.1','10.0.0.1','172.16.0.1','192.168.0.1','100.64.0.1','::1','::ffff:127.0.0.1','fd00::1','fe80::1','bad',undefined])('never sends private or invalid IP %s to a provider', async ip => {
    const state = setup(); expect(await state.enricher.enrich({ ...input, ip })).toMatchObject({ country: 'ZZ', geoSource: 'unknown', geoQueriedAt: null }); expect(state.fetcher).not.toHaveBeenCalled();
  });
  it('fails unknown when unconfigured without guessing from headers/language', async () => {
    const state = setup({ provider: () => null });
    expect(await state.enricher.enrich({ ...input, headers: { 'cf-ipcountry': 'CN', 'accept-language': 'zh-CN' } })).toMatchObject({ country: 'ZZ', city: 'unknown', operator: 'unknown', language: 'zh' });
    expect(state.fetcher).not.toHaveBeenCalled();
  });
  it('uses IPinfo Core with a server-only bearer token and rejects country-only Lite responses', async () => {
    const state = setup({ provider: () => 'ipinfo', token: () => 'private-token' });
    state.fetcher.mockResolvedValueOnce(new Response(JSON.stringify({ ip: '8.8.8.8', geo: { country_code: 'US', region_code: 'CA', region: 'California', city: 'Mountain View' }, as: { name: 'Google LLC' } })));
    expect(await state.enricher.enrich(input)).toMatchObject({ country: 'US', region: 'US-CA', city: 'Mountain View', geoSource: 'ipinfo' });
    expect(state.fetcher.mock.calls[0][0]).toBe('https://api.ipinfo.io/lookup/8.8.8.8');
    expect(state.fetcher.mock.calls[0][1]).toMatchObject({ headers: { Authorization: 'Bearer private-token' } });
    expect(() => parseIpLocation({ ip: '8.8.8.8', country_code: 'US' }, '8.8.8.8', 'ipinfo', '2026-09-19T12:00:00Z')).toThrow();
  });
  it('deduplicates simultaneous lookups and reuses results only until their TTL', async () => {
    const state = setup(); await Promise.all(Array.from({ length: 20 }, () => state.enricher.enrich(input)));
    expect(state.fetcher).toHaveBeenCalledTimes(1);
    state.advance(5000); expect((await state.enricher.browserContext(input)).geolocation).toMatchObject({ cacheHit: true, queriedAt: '2026-09-19T12:00:00.000Z' });
    state.advance(); await state.enricher.enrich(input); expect(state.fetcher).toHaveBeenCalledTimes(2);
  });
  it.each([new Response('private failure', { status: 500 }), new Response(JSON.stringify({ ...response(), success: false })), new Response(JSON.stringify(response('1.1.1.1'))), new Response('not json'), new Response('x'.repeat(17000))])('drops invalid/failed responses and never retains an expired city', async bad => {
    const state = setup(); await state.enricher.enrich(input); state.advance(); state.fetcher.mockResolvedValueOnce(bad);
    expect(await state.enricher.browserContext(input)).toMatchObject({ network: { country: 'ZZ', city: 'unknown', operator: 'unknown', geoSource: 'unknown', geoQueriedAt: null }, geolocation: { available: false, queriedAt: null } });
  });
  it('respects provider-wide Retry-After and recovers without retry storms', async () => {
    const state = setup(); state.fetcher.mockResolvedValueOnce(new Response('{}', { status: 429, headers: { 'retry-after': '120' } }));
    await state.enricher.enrich(input); await state.enricher.enrich({ ...input, ip: '1.1.1.1' });
    expect(state.fetcher).toHaveBeenCalledTimes(1); state.advance(120001); await state.enricher.enrich(input); expect(state.fetcher).toHaveBeenCalledTimes(2);
  });
  it('caps total outbound queries, including failed lookups', async () => {
    const state = setup({ dailyLimit: () => 1 });
    await state.enricher.enrich(input); expect(await state.enricher.enrich({ ...input, ip: '1.1.1.1' })).toMatchObject({ geoSource: 'unknown' });
    expect(state.fetcher).toHaveBeenCalledTimes(1); state.advance(86400001); await state.enricher.enrich(input); expect(state.fetcher).toHaveBeenCalledTimes(2);
  });
  it('bounds cache size and invalidates it on provider/configuration changes', async () => {
    let provider: GeoProvider | null = 'ipwhois';
    const state = setup({ provider: () => provider, maxCacheEntries: 1 });
    await state.enricher.enrich(input); state.fetcher.mockResolvedValueOnce(new Response(JSON.stringify(response('1.1.1.1')))); await state.enricher.enrich({ ...input, ip: '1.1.1.1' }); await state.enricher.enrich(input);
    expect(state.fetcher).toHaveBeenCalledTimes(3); provider = null;
    expect(await state.enricher.browserContext(input)).toMatchObject({ network: { geoSource: 'unknown' }, geolocation: { configured: false, provider: null } });
  });
  it('aborts a slow provider while preserving the analytics request', async () => {
    const state = setup({ timeoutMs: 5, fetch: ((_url, options) => new Promise((_resolve, reject) => options?.signal?.addEventListener('abort', () => reject(new Error('private error'))))) as typeof fetch });
    expect(await state.enricher.enrich(input)).toMatchObject({ geoSource: 'unknown', city: 'unknown' });
  });
  it('cancels a rejected streaming body even before reading it', async () => {
    const cancel = vi.fn(); let signal: AbortSignal | undefined;
    const state = setup({ fetch: (async (_url, options) => { signal = options?.signal as AbortSignal; return new Response(new ReadableStream({ cancel }), { headers: { 'content-length': '20000' } }); }) as typeof fetch });
    expect(await state.enricher.enrich(input)).toMatchObject({ geoSource: 'unknown' });
    expect(cancel).toHaveBeenCalledOnce(); expect(signal?.aborted).toBe(true);
  });
  it.each(['AA', 'ZZ', 'EU', 'CN\\n'])('rejects an invalid country %s', country_code => {
    expect(() => parseIpLocation({ ...response(), country_code }, '8.8.8.8', 'ipwhois', '2026-09-19T12:00:00Z')).toThrow();
  });
  it('bounds names and never infers province from a city', () => {
    const result = parseIpLocation({ ...response(), region: undefined, region_code: undefined, city: '\0' + 'x'.repeat(200) }, '8.8.8.8', 'ipwhois', '2026-09-19T12:00:00Z');
    expect(result).toMatchObject({ region: 'unknown', city: 'x'.repeat(128) });
  });
});

describe('bounded UA and language dimensions', () => {
  it.each([
    ['Mozilla/5.0 (iPhone; CPU iPhone OS 17_0) Version/17.0 Mobile Safari/604.1', 'mobile', 'safari', 'ios'],
    ['Mozilla/5.0 (iPad; CPU OS 17_0) Version/17.0 Mobile Safari/604.1', 'tablet', 'safari', 'ios'],
    ['Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile Safari/537 SamsungBrowser/24.0', 'mobile', 'samsung', 'android'],
    ['Mozilla/5.0 (Linux; Android 14) Chrome/120 Safari/537', 'tablet', 'chrome', 'android'],
    ['Mozilla/5.0 (Windows NT 10.0) Chrome/120 Safari/537 Edg/120', 'desktop', 'edge', 'windows'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X) Firefox/120', 'desktop', 'firefox', 'macos'],
    ['Mozilla/5.0 (X11; CrOS x86_64) Chrome/120 Safari/537', 'desktop', 'chrome', 'chromeos'],
    ['Mozilla/5.0 (Linux; Android 6.0.1; Nexus 5X Build/MMB29P) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.7977.82 Mobile Safari/537.36 (compatible; GoogleOther)', 'bot', 'bot', 'android'],
    ['GoogleOther-Image/1.0', 'bot', 'bot', 'unknown'],
    ['Google-InspectionTool/1.0', 'bot', 'bot', 'unknown'],
    ['Googlebot/2.1', 'bot', 'bot', 'unknown'],
    ['Mozilla/5.0 AppleWebKit/537.36 Chrome/131.0.0.0 Safari/537.36; compatible; ChatGPT-User/1.0', 'bot', 'bot', 'unknown'],
    ['Mozilla/5.0 (compatible; Claude-User/1.0; +https://claude.ai)', 'bot', 'bot', 'unknown'],
    ['meta-externalagent/1.1 (+https://developers.facebook.com/docs/sharing/webmasters/crawler)', 'bot', 'bot', 'unknown'],
    ['meta-externalfetcher/1.1', 'bot', 'bot', 'unknown'],
    ['Mozilla/5.0 (Linux; Android 7.0; Moto G (4)) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/94.0.4590.2 Mobile Safari/537.36 Chrome-Lighthouse', 'bot', 'bot', 'android'],
    ['Mediapartners-Google', 'bot', 'bot', 'unknown'],
    ['', 'unknown', 'unknown', 'unknown'],
  ])('classifies %s without retaining the user agent', (ua, device, browser, os) => {
    expect(classifyAnalyticsAgent(ua)).toEqual({ device, browser, os });
  });

  it('respects language quality ordering and stores primary language only', () => {
    expect(primaryAnalyticsLanguage('en;q=0.2,zh-Hans-CN;q=0.9')).toBe('zh');
    expect(primaryAnalyticsLanguage('fr;q=0,en-US;q=1')).toBe('en');
    expect(primaryAnalyticsLanguage('*,<script>,en;q=100')).toBe('unknown');
    expect(primaryAnalyticsLanguage('')).toBe('unknown');
    expect(classifyAnalyticsAgent('x'.repeat(1100) + 'Googlebot/2')).toEqual({ device: 'unknown', browser: 'unknown', os: 'unknown' });
  });
});
