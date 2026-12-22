import { createHash, randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../src/config/database', () => ({ ensureDataSourceInitialized: vi.fn() }));
vi.mock('../src/config/env', () => ({ getEnvironment: () => ({ analyticsEnabled: true }) }));
vi.mock('../src/analytics/enrichment', async () => {
  const { normalizeAnalyticsClientIp } = await import('../src/analytics/client-ip');
  return { normalizeAnalyticsClientIp, enrichAnalyticsRequest: async () => undefined };
});
import { AnalyticsService } from '../src/analytics/service';
import { createAnalyticsRouter } from '../src/analytics/routes';
import { BEHAVIOR_DAILY_EVENT_LIMIT } from '../src/analytics/behavior';
const event = () => ({ path: '/', type: 'pageview' as const, sessionId: randomUUID(), eventId: randomUUID(), sequence: 1, timestamp: Date.now() });
function setup(options: { duplicate?: boolean; collision?: boolean; capped?: boolean; failure?: boolean; commitFailure?: boolean; enabled?: boolean; remote?: boolean; forbidden?: boolean; maxRequests?: number } = {}) {
  const query = vi.fn(async (sql: string) => {
    if (options.failure) throw new Error('private database error');
    if (sql.startsWith('SELECT `storedEvents`')) return [{ storedEvents: options.capped ? BEHAVIOR_DAILY_EVENT_LIMIT : 0 }];
    if (sql.startsWith('SELECT `eventHash`')) return options.duplicate ? [{ eventHash: 'exists' }] : [];
    if (sql.startsWith('INSERT IGNORE INTO `analytics_events`')) return { affectedRows: options.duplicate || options.collision ? 0 : 1 };
    return [];
  });
  const transaction = vi.fn(async (work: any) => { const value = await work({ query }); if (options.commitFailure) throw new Error('commit failed'); return value; });
  const service = new AnalyticsService(async () => ({ query, transaction }));
  const app = express(); app.set('trust proxy', 'loopback'); app.use(express.json());
  if (options.remote) app.use((req, _res, next) => { Object.defineProperty(req.socket, 'remoteAddress', { value: '8.8.4.4' }); next(); });
  app.use('/analytics', createAnalyticsRouter({ service, enabled: () => options.enabled !== false, resolveProject: async () => 'site', canAccessProject: async () => !options.forbidden, maxRequestsPerMinute: options.maxRequests }));
  const post = () => request(app).post('/analytics/collect').set('Host', 'site.test').set('Origin', 'http://site.test').set('X-Forwarded-For', '8.8.8.8').set('X-Mofu-Client-Ip-Source', 'aliyun-cdn').set('X-Mofu-Connection-Ip', '59.83.224.43');
  return { service, query, transaction, post };
}
const receiptHeaders = (response: { headers: Record<string, unknown> }) => Object.fromEntries(Object.entries(response.headers).filter(([key]) => key.startsWith('x-mofu-analytics-')));
describe('committed event audit receipts', () => {
  it.each(['pageview', 'event'] as const)('attests the stored %s key and IP only after its transaction commits', async type => {
    const state = setup(), body = { ...event(), type, ...(type === 'event' ? { eventName: 'download' } : {}) };
    const response = await state.post().send(body).expect(204);
    expect(receiptHeaders(response)).toEqual({
      'x-mofu-analytics-project': 'site', 'x-mofu-analytics-event-hash': createHash('sha256').update(JSON.stringify(['site',body.eventId])).digest('hex'),
      'x-mofu-analytics-outcome': 'stored', 'x-mofu-analytics-client-ip': '8.8.8.8', 'x-mofu-analytics-ip-source': 'aliyun-cdn', 'x-mofu-analytics-connection-ip': '59.83.224.43',
    });
    const insert = state.query.mock.calls.find(([sql]) => sql.startsWith('INSERT IGNORE INTO `analytics_events`'));
    expect(insert).toBeDefined(); expect(state.transaction).toHaveBeenCalledOnce();
    expect(state.query.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO `analytics_buckets`'))).toBe(type === 'pageview');
  });
  it.each([false,true])('duplicate at capacity=%s returns only its key, never the retry exit IP', async capped => {
    const state = setup({ duplicate: true, capped }), body = event();
    const response = await state.post().set('X-Forwarded-For','1.1.1.1').send(body).expect(204);
    expect(receiptHeaders(response)).toEqual({ 'x-mofu-analytics-project': 'site', 'x-mofu-analytics-event-hash': createHash('sha256').update(JSON.stringify(['site',body.eventId])).digest('hex'), 'x-mofu-analytics-outcome': 'duplicate' });
    expect(state.query.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO `analytics_buckets`'))).toBe(false);
  });
  it('does not invent an event receipt for a different event colliding on session/sequence', async () => {
    expect(receiptHeaders(await setup({ collision: true }).post().send(event()).expect(204))).toEqual({});
  });
  it.each([{ failure: true }, { commitFailure: true }])('does not expose a receipt on failed writes or failed commit: %j', async options => {
    expect(receiptHeaders(await setup(options).post().send(event()).expect(503))).toEqual({});
  });
  it('does not expose internal receipts to non-loopback callers', async () => {
    expect(receiptHeaders(await setup({ remote: true }).post().send(event()).expect(204))).toEqual({});
  });
  it('omits receipts for legacy requests and paused, disabled, privacy-opted-out or rejected collection', async () => {
    expect(receiptHeaders(await setup().post().send({ path: '/' }).expect(204))).toEqual({});
    for (const [name,value] of [['Cookie','mofu_analytics_paused_v1=1'], ['DNT','1'], ['Sec-GPC','1']]) {
      const state = setup(); expect(receiptHeaders(await state.post().set(name,value).send(event()).expect(204))).toEqual({}); expect(state.transaction).not.toHaveBeenCalled();
    }
    expect(receiptHeaders(await setup({ enabled: false }).post().send(event()).expect(204))).toEqual({});
    expect(receiptHeaders(await setup().post().send({ path: '?invalid' }).expect(400))).toEqual({});
    expect(receiptHeaders(await setup().post().set('Origin','http://other.test').send(event()).expect(403))).toEqual({});
    expect(receiptHeaders(await setup({ forbidden: true }).post().send(event()).expect(401))).toEqual({});
    expect(receiptHeaders(await setup({ capped: true }).post().send(event()).expect(429))).toEqual({});
    const rateLimited = setup({ maxRequests: 1 }); await rateLimited.post().send(event()).expect(204);
    expect(receiptHeaders(await rateLimited.post().send(event()).expect(429))).toEqual({});
  });
});
