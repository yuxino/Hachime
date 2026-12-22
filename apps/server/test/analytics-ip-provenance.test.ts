import { describe, expect, it, vi } from 'vitest';
import { analyticsIpProvenance, storedIpProvenance } from '../src/analytics/client-ip';
import { eventDisplayGeography, readBehavior } from '../src/analytics/behavior';
import { readVisitor } from '../src/analytics/visitor';

const request = (peer = '127.0.0.1', source: string | string[] = 'aliyun-cdn', connection: string | string[] = '59.83.224.43') => ({ ip: '2408:8256:2e83:1575:301d:3961:d895:18e3', socket: { remoteAddress: peer }, headers: { 'x-mofu-client-ip-source': source, 'x-mofu-connection-ip': connection } });
describe('server-attested client IP provenance', () => {
  it('accepts local nginx evidence and normalizes the public connection address', () => {
    for (const peer of ['127.0.0.1', '::1', '::ffff:127.0.0.1', '::ffff:7f00:1']) expect(analyticsIpProvenance(request(peer, 'aliyun-cdn', '::ffff:59.83.224.43'))).toEqual({ clientIpSource: 'aliyun-cdn', connectionIp: '59.83.224.43' });
  });
  it('ignores forged evidence from a remote socket', () => {
    expect(analyticsIpProvenance(request('8.8.8.8'))).toEqual({ clientIpSource: 'direct', connectionIp: '8.8.8.8' });
  });
  it('leaves missing, malformed, private or historical evidence unverified', () => {
    for (const value of [request('::1', 'cdn-node'), request('::1', 'unknown'), request('::1', ['aliyun-cdn']), request('::1', 'aliyun-cdn', ['8.8.8.8']), request('::1', 'aliyun-cdn', '10.0.0.1'), request('::1', 'aliyun-cdn', '8.8.8.8, 1.1.1.1'), { ...request(), headers: {} }, { ...request(), ip: '127.0.0.1' }]) expect(analyticsIpProvenance(value)).toEqual({ clientIpSource: 'legacy-unverified', connectionIp: null });
  });
  it('only attests a direct proxy connection if it matches authoritative req.ip', () => {
    expect(analyticsIpProvenance(request('::1', 'direct'))).toMatchObject({ clientIpSource: 'legacy-unverified' });
    expect(analyticsIpProvenance({ ...request('::1', 'direct'), ip: '59.83.224.43' })).toEqual({ clientIpSource: 'direct', connectionIp: '59.83.224.43' });
  });
  it('keeps historical CDN addresses as diagnostic peers while masking their geography', async () => {
    const row = { project: 'site', clientIp: '59.83.224.43', clientIpSource: 'cdn-node', connectionIp: '', sessionHash: 's', sequence: 1, occurredAt: Date.parse('2026-09-19T12:00:00Z'), type: 'pageview' as const, path: '/', target: '', eventName: '', country: 'CN', region: 'CN-JS', city: '南京', operator: 'CDN', geoSource: 'ipwhois', geoQueriedAt: 1, device: 'desktop', browser: 'chrome', os: 'macos', language: 'zh', referrer: 'direct' };
    const geography = { country: 'ZZ', region: 'unknown', city: 'unknown', operator: 'unknown', geoSource: 'unknown', geoQueriedAt: null };
    expect(storedIpProvenance(row)).toEqual({ clientIpSource: 'cdn-node', connectionIp: row.clientIp });
    expect(eventDisplayGeography(row)).toEqual(geography);
    const db = { query: vi.fn(async () => [{ ...row }]) };
    const visitor = await readVisitor(db, { visitorId: 'shared:' + 'a'.repeat(64), identityScope: 'shared', hash: 'a'.repeat(64), from: '2026-09-19', to: '2026-09-19' });
    expect(visitor.records[0]).toMatchObject({ clientIpSource: 'cdn-node', connectionIp: row.clientIp, geoSource: 'unknown', geoQueriedAt: null, context: geography });
    const behavior = await readBehavior(db, { from: '2026-09-19', to: '2026-09-19', filters: { project: 'site' } });
    const filtered = await readBehavior(db, { from: '2026-09-19', to: '2026-09-19', filters: { project: 'site', city: '南京' } });
    expect(filtered.recentVisits).toEqual([]);
    expect(behavior.recentVisits[0]).toMatchObject({ clientIpSources: ['cdn-node'], connectionIps: [row.clientIp], context: { ...geography, clientIpSource: 'cdn-node' }, steps: [{ connectionIp: row.clientIp, clientIpSource: 'cdn-node' }] });
  });
});
