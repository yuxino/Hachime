// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { getAnalyticsBrowserContext } from './api';
const context = { sharedDomain: 'example.com', clientIp: '192.0.2.1', network: { country: 'CN', region: 'CN-JS', city: 'Nanjing', operator: 'Example' } };
const geo = { configured: true, available: true, provider: 'ipinfo', queriedAt: '2026-09-19T01:02:03.000Z', cacheHit: false };
function reply(value: unknown) { vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 0, data: value })))); }
afterEach(() => vi.unstubAllGlobals());
it('accepts validated online API evidence and remains compatible with older servers without it', async () => {
  reply({ ...context, geolocation: geo }); expect((await getAnalyticsBrowserContext()).geolocation).toEqual(geo);
  reply(context); expect((await getAnalyticsBrowserContext()).geolocation).toBeUndefined();
});
it.each([null, { ...geo, queriedAt: '2026-02-31T01:02:03.000Z' }, { ...geo, queriedAt: 'invalid' }, { ...geo, provider: 'untrusted' }, { ...geo, cacheHit: 'true' }, { ...geo, configured: false }, { ...geo, queriedAt: null }, { ...geo, available: 'true' }])('rejects malformed online API evidence: %j', async geolocation => {
  reply({ ...context, geolocation }); await expect(getAnalyticsBrowserContext()).rejects.toThrow('地区查询依据暂时无法读取');
});
it.each(['ipinfo', 'ipwhois'])('accepts %s source and preserves the cache query timestamp', async provider => {
  reply({ ...context, geolocation: { ...geo, provider, cacheHit: true } });
  expect((await getAnalyticsBrowserContext()).geolocation).toEqual({ ...geo, provider, cacheHit: true });
});
it('accepts unavailable and unconfigured API states without fabricating a query time', async () => {
  const unavailable = { configured: true, available: false, provider: 'ipinfo', queriedAt: null, cacheHit: false };
  reply({ ...context, geolocation: unavailable }); expect((await getAnalyticsBrowserContext()).geolocation).toEqual(unavailable);
  reply({ ...context, geolocation: { ...unavailable, configured: false, provider: null } });
  expect((await getAnalyticsBrowserContext()).geolocation?.queriedAt).toBeNull();
});
it.each(['direct', 'aliyun-cdn', 'legacy-unverified', 'cdn-node'])('accepts backwards-compatible client IP provenance %s', clientIpSource => {
  reply({ ...context, clientIpSource, connectionIp: '59.83.224.43' });
  return expect(getAnalyticsBrowserContext()).resolves.toMatchObject({ clientIpSource, connectionIp: '59.83.224.43' });
});
it.each([{ clientIpSource: 'xff-untrusted' }, { connectionIp: 123 }, { connectionIp: 'x'.repeat(46) }])('rejects malformed IP provenance %j', fields => {
  reply({ ...context, ...fields }); return expect(getAnalyticsBrowserContext()).rejects.toThrow('无法核对当前浏览器');
});
