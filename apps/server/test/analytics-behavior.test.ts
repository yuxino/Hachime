import { randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../src/config/database', () => ({ ensureDataSourceInitialized: vi.fn() }));
vi.mock('../src/config/env', () => ({ getEnvironment: () => ({ analyticsEnabled: true }) }));
import { BEHAVIOR_QUERY_EVENT_LIMIT, BehaviorCapacityError, countFunnel, parseBehaviorEvent, parseBehaviorQuery, parseFunnelQuery, readBehavior, readFunnel, type BehaviorEvent, type BehaviorStep, type StoredBehaviorEvent } from '../src/analytics/behavior';
import { AnalyticsService } from '../src/analytics/service';
import { buildAnalyticsTracker } from '../src/analytics/tracker';
import { createAnalyticsRouter } from '../src/analytics/routes';
import { createControlPlaneAuth } from '../src/middleware/control-plane-auth';
import { normalizeAnalyticsEventName } from '../src/analytics/privacy';

const NOW = new Date('2026-09-12T12:00:00Z');
const SCOPE = { from: '2026-09-12', to: '2026-09-12', filters: { project: 'site' } };
const P = (value: string): BehaviorStep => ({ type: 'path', value });
const E = (value: string): BehaviorStep => ({ type: 'event', value });
function event(value: string, sequence: number, minute = sequence, sessionHash = 'session', type: 'pageview' | 'event' = 'pageview'): StoredBehaviorEvent {
  return { sessionHash, sequence, occurredAt: NOW.getTime() + minute * 60000, type, eventName: type === 'event' ? value : '', target: '', path: type === 'event' ? '/checkout' : value, referrer: 'github.com', country: 'CN', region: 'CN-BJ', city: '北京', operator: 'unknown', device: 'desktop', browser: 'chrome', os: 'macos', language: 'zh' };
}
const envelope = (): BehaviorEvent => ({ sessionId: randomUUID(), eventId: randomUUID(), sequence: 1, timestamp: NOW.getTime(), type: 'pageview' });

describe('behavior collection and query contracts', () => {
  it('keeps old PV requests valid and validates complete behavior envelopes without arbitrary properties', () => {
    expect(parseBehaviorEvent({ path: '/' }, NOW)).toBeUndefined();
    const data = envelope();
    expect(parseBehaviorEvent(data, NOW)).toEqual(data);
    expect(parseBehaviorEvent({ ...data, timestamp: NOW.getTime() - 300000 }, NOW)?.timestamp).toBe(NOW.getTime() - 300000);
    for (const invalid of [{ ...data, sessionId: 'email@example.com' }, { ...data, eventId: undefined }, { ...data, sequence: 0 }, { ...data, timestamp: NOW.getTime() + 300001 }, { ...data, type: 'click' }, { ...data, eventName: 'download' }, { ...data, type: 'event', eventName: 'https://secret.example' }]) expect(() => parseBehaviorEvent(invalid, NOW)).toThrow();
    expect(parseBehaviorEvent({ ...data, type: 'event', eventName: '下载应用' }, NOW)?.eventName).toBe('下载应用');
    for (const name of ['email@example.com', 'https://example.com', 'token=private', 'a\nvalue', '', 'a'.repeat(51), 'trailing ']) expect(normalizeAnalyticsEventName(name)).toBeNull();
  });
  it('requires a project, permits repeated exact steps and rejects wildcards and oversized funnels', () => {
    expect(() => parseBehaviorQuery({}, NOW)).toThrow('指定项目');
    const input = { project: 'site', steps: JSON.stringify([P('/'), P('/')]) };
    expect(parseFunnelQuery(input, NOW)).toMatchObject({ steps: [P('/'), P('/')], windowMinutes: 30 });
    for (const patch of [{ steps: JSON.stringify([P('/**'), E('download')]) }, { steps: JSON.stringify([P('/')]) }, { steps: JSON.stringify(Array(6).fill(P('/'))) }, { windowMinutes: '0' }, { windowMinutes: '1441' }, { windowMinutes: '1.5' }, { steps: [] }, { steps: JSON.stringify([{ type: 'event', value: null }, P('/')]) }, { steps: JSON.stringify([{ ...P('/'), extra: 'private' }, P('/')]) }]) expect(() => parseFunnelQuery({ ...input, ...patch }, NOW)).toThrow();
  });
});

describe('ordered visit funnels', () => {
  it('requires strict order, allows intervening records, and counts each visit once at each step', () => {
    const visits = [
      [event('/', 1), event('/help', 2), event('/pricing', 3), event('download', 4, 4, 'session', 'event')],
      [event('/pricing', 1), event('/', 2)],
      [event('/', 1), event('/', 2), event('/pricing', 3), event('download', 4, 4, 'session', 'event'), event('download', 5, 5, 'session', 'event')],
    ];
    expect(countFunnel(visits, [P('/'), P('/pricing'), E('download')], 30)).toEqual([3, 2, 2]);
  });
  it('never reuses one event for repeated conditions, including identical timestamps', () => {
    expect(countFunnel([[event('/', 1, 0)]], [P('/'), P('/')], 30)).toEqual([1, 0]);
    expect(countFunnel([[event('/', 1, 0), event('/', 2, 0)]], [P('/'), P('/'), P('/')], 30)).toEqual([1, 1, 0]);
  });
  it('uses each adjacent step window, includes its boundary, and retains later valid candidates', () => {
    expect(countFunnel([[event('/', 1, 0), event('/pricing', 2, 30), event('/download', 3, 60)]], [P('/'), P('/pricing'), P('/download')], 30)).toEqual([1, 1, 1]);
    expect(countFunnel([[event('/', 1, 0), event('/pricing', 2, 30.001)]], [P('/'), P('/pricing')], 30)).toEqual([1, 0]);
    expect(countFunnel([[event('/', 1, 0), event('/', 2, 40), event('/pricing', 3, 50)]], [P('/'), P('/pricing')], 30)).toEqual([1, 1]);
    expect(countFunnel([[event('/', 1, 0), event('/pricing', 2, 1), event('/pricing', 3, 29), event('/download', 4, 50)]], [P('/'), P('/pricing'), P('/download')], 30)).toEqual([1, 1, 1]);
  });
  it('does not infer chronological progress when the client clock goes backwards', () => {
    expect(countFunnel([[event('/', 1, 20), event('/pricing', 2, 10)]], [P('/'), P('/pricing')], 30)).toEqual([1, 0]);
    expect(countFunnel([[event('/', 1, 0), event('/', 2, 20), event('/pricing', 3, 10)]], [P('/'), P('/pricing')], 30)).toEqual([1, 1]);
  });
  it('distinguishes exact targets while an omitted target matches every destination', () => {
    const a = 'https://github.com/acme-labs/lumen', b = 'https://lumen.example.cn/';
    const visits = [
      [event('/', 1), { ...event('outbound', 2, 2, 'one', 'event'), target: a }, { ...event('outbound', 3, 3, 'one', 'event'), target: b }],
      [event('/', 1), { ...event('outbound', 2, 2, 'two', 'event'), target: b }],
      [event('/', 1), event('outbound', 2, 2, 'old', 'event')],
    ];
    expect(countFunnel(visits, [P('/'), E('outbound')], 30)).toEqual([3, 3]);
    expect(countFunnel(visits, [P('/'), { ...E('outbound'), target: a }], 30)).toEqual([3, 1]);
    expect(countFunnel(visits, [P('/'), { ...E('outbound'), target: a }, { ...E('outbound'), target: b }], 30)).toEqual([3, 1, 1]);
    expect(countFunnel(visits, [P('/'), { ...E('outbound'), target: b }, { ...E('outbound'), target: a }], 30)).toEqual([3, 2, 0]);
    expect(countFunnel(visits, [{ ...E('outbound'), target: a }, { ...E('outbound'), target: a }], 30)).toEqual([1, 0]);
  });
});

describe('bounded behavior reports', () => {
  function database(rows: StoredBehaviorEvent[], limited = false) {
    return { query: vi.fn(async (sql: string) => sql.includes('FROM `analytics_events`') ? rows.map(row => ({ ...row })) : [{ firstEventAt: NOW.getTime(), limited: limited ? 1 : 0 }]) };
  }
  it('qualifies visits by all filters together and preserves their other page/event steps', async () => {
    const rows = [event('/', 1), event('/pricing', 2), event('download', 3, 3, 'session', 'event'), { ...event('/pricing', 1, 1, 'other'), country: 'US' }];
    const db = database(rows);
    const result = await readBehavior(db, { ...SCOPE, filters: { ...SCOPE.filters, country: 'CN', path: '/pricing' } }, NOW);
    expect(result.totals).toEqual({ visits: 1, pageViews: 2, events: 1 });
    expect(result.journeys).toEqual([{ steps: [P('/'), P('/pricing'), E('download')], visits: 1, continued: false }]);
    expect(result.recentVisits).toHaveLength(1);
    expect(result.recentVisits[0].context).toEqual({ clientIpSource: 'legacy-unverified', connectionIp: null, geoSource: 'unknown', geoQueriedAt: null, country: 'CN', region: 'CN-BJ', city: '北京', language: 'zh', referrer: 'github.com', device: 'desktop', browser: 'chrome', operator: 'unknown' });
    expect(result.recentVisits[0].steps.map(step => ({ type: step.type, value: step.value }))).toEqual([P('/'), P('/pricing'), E('download')]);
    expect(result.recentVisits[0].visitId).toBe('session');
    expect(db.query.mock.calls[0][0]).toContain(`LIMIT ${BEHAVIOR_QUERY_EVENT_LIMIT + 1}`);
    const funnel = await readFunnel(db, { ...SCOPE, filters: { ...SCOPE.filters, path: '/pricing' }, steps: [P('/'), E('download')], windowMinutes: 30 }, NOW);
    expect(funnel.steps.map(step => step.visits)).toEqual([1, 1]);
  });
  it('excludes recognized bots, counts repeated nodes once per visit and marks continued paths', async () => {
    const rows = [event('/', 1), event('/', 2), ...Array.from({ length: 4 }, (_, i) => event('/next', i + 3)), { ...event('/', 1, 0, 'bot'), device: 'bot', browser: 'bot' }];
    const result = await readBehavior(database(rows), SCOPE, NOW);
    expect(result.totals).toEqual({ visits: 1, pageViews: 6, events: 0 });
    expect(result.coverage.botEventsExcluded).toBe(1);
    expect(result.nodes.find(node => node.value === '/')?.visits).toBe(1);
    expect(result.journeys[0]).toMatchObject({ continued: true });
    expect(result.journeys[0].steps).toHaveLength(5);
  });
  it('reports recorded entry geography independently of page language and later matching filters', async () => {
    const rows = [
      { ...event('/', 2), country: 'ZZ', region: 'unknown', city: 'unknown', language: 'zh' },
      { ...event('/en.html', 3), country: 'US', region: 'US-CA', city: 'San Francisco', language: 'en' },
    ];
    const result = await readBehavior(database(rows), { ...SCOPE, filters: { ...SCOPE.filters, country: 'US' } }, NOW);
    expect(result.recentVisits[0]).toMatchObject({
      startsMidVisit: true,
      context: { clientIpSource: 'legacy-unverified', connectionIp: null, geoSource: 'unknown', geoQueriedAt: null, country: 'ZZ', region: 'unknown', city: 'unknown', language: 'zh' },
      steps: [{ value: '/' }, { value: '/en.html' }],
    });
  });
  it('omits paths with missing sequence records instead of fabricating direct transitions', async () => {
    const db = database([event('/', 1), event('/download', 3)], true);
    const result = await readBehavior(db, SCOPE, NOW);
    expect(result.totals.visits).toBe(1);
    expect(result.journeys).toEqual([]);
    expect(result.recentVisits).toEqual([]);
    expect(result.coverage).toMatchObject({ captureLimited: true, incompleteVisits: 1 });
    expect((await readFunnel(db, { ...SCOPE, steps: [P('/'), P('/download')], windowMinutes: 30 }, NOW)).steps.map(step => step.visits)).toEqual([0, 0]);
  });
  it('drops the whole partially read boundary visit when the event read limit is exceeded', async () => {
    const rows = [event('/', 1, 0, 'complete'), ...Array.from({ length: BEHAVIOR_QUERY_EVENT_LIMIT }, (_, index) => event('/next', index + 1, 0, 'partial'))];
    const result = await readBehavior(database(rows), SCOPE, NOW);
    expect(result.coverage.truncated).toBe(true);
    expect(result.totals).toEqual({ visits: 1, pageViews: 1, events: 0 });
  });
  it('caps journey rankings without pretending the omitted visits have no next step', async () => {
    const result = await readBehavior(database(Array.from({ length: 101 }, (_, i) => event(`/page-${i}`, 1, 0, `visit-${i}`))), SCOPE, NOW);
    expect(result.totals.visits).toBe(101);
    expect(result.journeys).toHaveLength(100);
    expect(result.journeys.reduce((sum, row) => sum + row.visits, 0)).toBe(100);
  });
  it('returns the most recently active visits with original timestamps and admin-only visit identifiers', async () => {
    const result = await readBehavior(database([event('/', 1, 0, 'a'), event('/later', 2, 10, 'a'), event('/new', 1, 5, 'b')]), SCOPE, NOW);
    expect(result.recentVisits.map(visit => visit.steps[0].value)).toEqual(['/', '/new']);
    expect(result.recentVisits[0]).toEqual({
      visitorId: null, identityScope: null, visitId: 'a', clientIps: [], clientIpSources: ['legacy-unverified'], connectionIps: [], identityCoverage: 'none',
      context: { clientIpSource: 'legacy-unverified', connectionIp: null, geoSource: 'unknown', geoQueriedAt: null, country: 'CN', region: 'CN-BJ', city: '北京', language: 'zh', referrer: 'github.com', device: 'desktop', browser: 'chrome', operator: 'unknown' },
      firstEventAt: NOW.toISOString(), lastEventAt: new Date(NOW.getTime() + 600000).toISOString(), totalSteps: 2, startsMidVisit: false,
      steps: [{ ...P('/'), clientIpSource: 'legacy-unverified', connectionIp: null, occurredAt: NOW.toISOString(), path: '/' }, { ...P('/later'), clientIpSource: 'legacy-unverified', connectionIp: null, occurredAt: new Date(NOW.getTime() + 600000).toISOString(), path: '/later' }],
    });
  });
  it('bounds recent visits and their steps while retaining the actual latest activity and clipped-start flag', async () => {
    const rows = [...Array.from({ length: 55 }, (_, i) => event('/long', i + 3, i, 'long')),
      ...Array.from({ length: 25 }, (_, i) => event(`/page-${i}`, 1, i, `visit-${i}`))];
    const result = await readBehavior(database(rows), SCOPE, NOW);
    expect(result.recentVisits).toHaveLength(20);
    expect(result.recentVisits[0]).toMatchObject({ totalSteps: 55, startsMidVisit: true, lastEventAt: new Date(NOW.getTime() + 54 * 60000).toISOString() });
    expect(result.recentVisits[0].steps).toHaveLength(50);
    expect(result.recentVisits[1].steps[0].value).toBe('/page-24');
  });
  it('retains event sequence across Beijing midnight and clock corrections', async () => {
    const before = Date.parse('2026-09-12T15:59:50Z'), after = Date.parse('2026-09-12T16:00:20Z');
    const result = await readBehavior(database([{ ...event('/', 1), occurredAt: before }, { ...event('/next', 2), occurredAt: after }, { ...event('/clock-adjusted', 3), occurredAt: before - 1000 }]), { ...SCOPE, to: '2026-09-13' }, NOW);
    expect(result.recentVisits[0].steps.map(step => step.occurredAt)).toEqual([before, after, before - 1000].map(time => new Date(time).toISOString()));
    expect(result.recentVisits[0].lastEventAt).toBe(new Date(after).toISOString());
  });
  it('groups nodes and complete journeys by event name plus target and returns the source page in timelines', async () => {
    const a = 'https://github.com/acme-labs/lumen', b = 'https://lumen.example.cn/';
    const result = await readBehavior(database([
      event('/', 1, 1, 'one'), { ...event('outbound', 2, 2, 'one', 'event'), target: a },
      event('/', 1, 1, 'two'), { ...event('outbound', 2, 2, 'two', 'event'), target: b },
      event('/', 1, 1, 'old'), event('outbound', 2, 2, 'old', 'event'),
    ]), SCOPE, NOW);
    expect(result.nodes.filter(node => node.type === 'event')).toHaveLength(3);
    expect(result.journeys).toHaveLength(3);
    expect(result.nodes.find(node => node.target === a)).toMatchObject({ value: 'outbound', visits: 1 });
    expect(result.nodes.find(node => node.type === 'event' && !node.target)).not.toHaveProperty('target');
    expect(result.recentVisits.flatMap(visit => visit.steps).filter(step => step.type === 'event').every(step => step.path === '/checkout')).toBe(true);
    expect(result.recentVisits.flatMap(visit => visit.steps).find(step => step.target === b)?.value).toBe('outbound');
  });
});

describe('event transaction accounting', () => {
  function database({ duplicate = false, capped = false } = {}) {
    const query = vi.fn(async (sql: string) => {
      if (sql.startsWith('SELECT `storedEvents`')) return [{ storedEvents: capped ? 20000 : 0 }];
      if (sql.startsWith('SELECT `eventHash`')) return duplicate ? [{ eventHash: 'existing' }] : [];
      if (sql.startsWith('INSERT IGNORE INTO `analytics_events`')) return { affectedRows: duplicate ? 0 : 1 };
      return [];
    });
    const service = new AnalyticsService(async () => ({ query, transaction: async work => work({ query }) }));
    return { query, service };
  }
  it('stores project-separated hashes and custom events without adding PV or visitor membership', async () => {
    const db = database(), value = { ...envelope(), type: 'event' as const, eventName: 'download' };
    await db.service.record('site', '/docs', 'github.com', NOW, undefined, randomUUID(), value);
    expect(db.query.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO `page_view_aggregates`'))).toBe(false);
    expect(db.query.mock.calls.some(([sql]) => sql.includes('INSERT IGNORE INTO `analytics_visitors`'))).toBe(false);
    const calls = db.query.mock.calls as unknown as [string, unknown[]][];
    expect(JSON.stringify(calls)).not.toContain(value.sessionId);
    expect(JSON.stringify(calls)).not.toContain(value.eventId);
    expect(calls.find(([sql]) => sql.startsWith('INSERT IGNORE INTO `analytics_events`'))?.[1][6]).toBe('event');
  });
  it('does not increment PV, UV or capacity again for a duplicate request', async () => {
    const db = database({ duplicate: true });
    await db.service.record('site', '/', 'direct', NOW, undefined, undefined, envelope());
    expect(db.query.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO `page_view_aggregates`') || sql.startsWith('UPDATE `analytics_event_budgets`'))).toBe(false);
  });
  it('rejects newly saturated events atomically and still accepts existing retry IDs', async () => {
    const db = database({ capped: true });
    await expect(db.service.record('site', '/', 'direct', NOW, undefined, undefined, envelope())).rejects.toBeInstanceOf(BehaviorCapacityError);
    expect(db.query.mock.calls.some(([sql]) => sql.includes('SET `limited` = 1'))).toBe(true);
    expect(db.query.mock.calls.some(([sql]) => sql.startsWith('INSERT INTO `page_view_aggregates`'))).toBe(false);
    await expect(database({ capped: true, duplicate: true }).service.record('site', '/', 'direct', NOW, undefined, undefined, envelope())).resolves.toMatchObject({ outcome: 'duplicate' });
  });
});

describe('behavior endpoint authorization', () => {
  function app(enabled = true) {
    const service = { record: vi.fn(), summary: vi.fn(), dashboard: vi.fn(), projectTrends: vi.fn(), behavior: vi.fn().mockResolvedValue({ enabled: true }), funnel: vi.fn().mockResolvedValue({ enabled: true }) };
    const app = express(); app.use(express.json());
    app.use(createControlPlaneAuth({ adminToken: 'test-admin', releaseToken: 'test-release' }));
    const routes = createAnalyticsRouter({ resolveProject: async () => 'site', canAccessProject: async () => true, enabled: () => enabled, service });
    app.use('/api/v1/analytics', routes); app.use('/analytics', routes);
    return { app, service };
  }
  it.each(['behavior?project=site', 'funnel?project=site&steps=%5B%7B%22type%22%3A%22path%22%2C%22value%22%3A%22%2F%22%7D%2C%7B%22type%22%3A%22path%22%2C%22value%22%3A%22%2Fdocs%22%7D%5D'])('protects %s from public, release and alias access', async endpoint => {
    const state = app();
    await request(state.app).get('/api/v1/analytics/' + endpoint).expect(401);
    await request(state.app).get('/api/v1/analytics/' + endpoint).set('Authorization', 'Bearer test-release').expect(403);
    await request(state.app).get('/analytics/' + endpoint).set('Authorization', 'Bearer test-admin').expect(404);
    await request(state.app).get('/api/v1/analytics/' + endpoint).set('Authorization', 'Bearer test-admin').expect(200);
  });
  it('requires project scope and returns explicit disabled data without querying storage', async () => {
    const state = app(false);
    await request(state.app).get('/api/v1/analytics/behavior').set('Authorization', 'Bearer test-admin').expect(400);
    const result = await request(state.app).get('/api/v1/analytics/behavior?project=site').set('Authorization', 'Bearer test-admin').expect(200);
    expect(result.body.data).toMatchObject({ enabled: false, totals: { visits: 0, pageViews: 0, events: 0 } });
    expect(state.service.behavior).not.toHaveBeenCalled();
  });
  it('accepts complete envelopes, refuses custom properties and honors request privacy headers', async () => {
    const state = app(), payload = { path: '/docs?secret=value', ...envelope(), timestamp: Date.now(), type: 'event', eventName: 'download' };
    const post = () => request(state.app).post('/api/v1/analytics/collect').set('Host', 'site.example').set('Origin', 'http://site.example');
    await post().send(payload).expect(204);
    expect(state.service.record.mock.calls[0][1]).toBe('/docs');
    expect(state.service.record.mock.calls[0][6]).toMatchObject({ type: 'event', eventName: 'download' });
    await post().send({ ...payload, properties: { email: 'private' } }).expect(400);
    await post().set('Sec-GPC', '1').send(payload).expect(204);
    expect(state.service.record).toHaveBeenCalledTimes(1);
  });
  it('returns 429 for capture capacity without weakening authentication or leaking database errors', async () => {
    const state = app(); state.service.record.mockRejectedValue(new BehaviorCapacityError('private internal detail'));
    const result = await request(state.app).post('/api/v1/analytics/collect').set('Host', 'site.example').set('Origin', 'http://site.example').send({ path: '/', ...envelope(), timestamp: Date.now() }).expect(429);
    expect(result.headers['retry-after']).toBe('3600');
    expect(JSON.stringify(result.body)).not.toContain('private');
  });
});

describe('tracker anonymous visits and static events', () => {
  function storage() {
    const values = new Map<string, string>();
    return { getItem: vi.fn((key: string) => values.get(key) ?? null), setItem: vi.fn((key: string, value: string) => values.set(key, value)), removeItem: vi.fn((key: string) => values.delete(key)) };
  }
  function browser({ session = storage(), privacy = false, timestamp = NOW.getTime(), response = 204, opener = false, navigationType = 'navigate', historyLength = 1 } = {}) {
    let time = timestamp;
    const fetch = vi.fn().mockResolvedValue({ status: response });
    const localStorage = storage(), listeners: Record<string, (event: unknown) => void> = {};
    const location = { origin: 'https://site.example', href: 'https://site.example/docs', pathname: '/docs' };
    const history = { length: historyLength, pushState() {}, replaceState() {} };
    const navigator = { doNotTrack: privacy ? '1' : '0', globalPrivacyControl: false };
    const window = { sessionStorage: session, localStorage, crypto: { randomUUID }, opener: opener ? {} : null, performance: { getEntriesByType: () => [{ type: navigationType }] }, mofuAnalytics: undefined as unknown as { track(name: string, target?: string): void }, addEventListener() {} };
    const document = { referrer: 'https://site.example/', addEventListener: (name: string, callback: (event: unknown) => void) => { listeners[name] = callback; } };
    runInNewContext(buildAnalyticsTracker(), { window, navigator, document, location, history, fetch, URL, Date: { now: () => time } });
    return { session, localStorage, window, navigator, fetch, listeners, payloads: () => fetch.mock.calls.map(([, init]) => JSON.parse(init.body)), navigate: (path: string, at = time) => { time = at; location.pathname = path; history.pushState(); }, time: (at: number) => { time = at; } };
  }
  it('preserves visit order across SPA routes, reloads and custom events, then expires after inactivity', () => {
    const first = browser(); first.navigate('/pricing'); first.window.mofuAnalytics.track('download');
    const payloads = first.payloads();
    expect(payloads.map(value => value.sequence)).toEqual([1, 2, 3]);
    expect(new Set(payloads.map(value => value.eventId)).size).toBe(3);
    expect(new Set(payloads.map(value => value.sessionId)).size).toBe(1);
    const reloaded = browser({ session: first.session, timestamp: NOW.getTime() + 1000 });
    expect(reloaded.payloads()[0]).toMatchObject({ sessionId: payloads[0].sessionId, sequence: 4 });
    reloaded.navigate('/later', NOW.getTime() + 30 * 60000 + 1000);
    const afterTimeout = reloaded.payloads();
    expect(afterTimeout.map(p => p.type)).toEqual(['pageview', 'telemetry', 'pageview']);
    expect(afterTimeout[1]).not.toHaveProperty('sequence');
    expect(afterTimeout[2].sessionId).not.toBe(payloads[0].sessionId);
    expect(afterTimeout[2]).toMatchObject({ sequence: 1, path: '/later' });
  });
  it('does not count a prerendered document until the visitor activates it', () => {
    const session = storage();
    const prerender = browser({ session });
    prerender.fetch.mockClear();
    const listeners: Record<string, () => void> = {};
    const location = { origin: 'https://site.example', href: 'https://site.example/docs', pathname: '/docs' };
    const history = { length: 1, pushState() {}, replaceState() {} };
    const document = {
      prerendering: true,
      referrer: 'https://search.example/',
      addEventListener: (name: string, callback: () => void) => { listeners[name] = callback; },
    };
    const fetch = vi.fn().mockResolvedValue({ status: 204 });
    runInNewContext(buildAnalyticsTracker(), {
      window: { sessionStorage: session, localStorage: storage(), crypto: { randomUUID }, opener: null, performance: { getEntriesByType: () => [{ type: 'navigate' }] }, addEventListener() {} },
      navigator: { doNotTrack: '0', globalPrivacyControl: false },
      document, location, history, fetch, URL, Date: { now: () => NOW.getTime() },
    });
    expect(fetch).not.toHaveBeenCalled();
    document.prerendering = false;
    listeners.prerenderingchange();
    expect(JSON.parse(fetch.mock.calls[0][1].body)).toMatchObject({ path: '/docs', type: 'pageview' });
  });
  it('does not record query-only updates or privacy-opted-out custom events', () => {
    const state = browser(); state.navigate('/docs');
    expect(state.fetch).toHaveBeenCalledTimes(1);
    state.navigator.globalPrivacyControl = true;
    state.window.mofuAnalytics.track('download'); state.navigate('/pricing');
    expect(state.fetch).toHaveBeenCalledTimes(1);
    const optedOut = browser({ privacy: true });
    expect(optedOut.session.getItem).not.toHaveBeenCalled();
    expect(optedOut.localStorage.getItem).not.toHaveBeenCalled();
    state.navigator.globalPrivacyControl = false;
    state.window.mofuAnalytics.track('download');
    expect(state.payloads()[1].sessionId).not.toBe(state.payloads()[0].sessionId);
    expect(state.payloads()[1].sequence).toBe(1);
  });
  it('separates opener-copied storage without changing reload or normal same-tab visits', () => {
    const original = browser(), originalId = original.payloads()[0].sessionId;
    const copy = storage(); copy.setItem('mofu:analytics:session:v1', original.session.getItem('mofu:analytics:session:v1')!);
    const opened = browser({ session: copy, opener: true });
    expect(opened.payloads()[0].sessionId).not.toBe(originalId);
    expect(browser({ session: opened.session, opener: true, navigationType: 'reload' }).payloads()[0].sessionId).toBe(opened.payloads()[0].sessionId);
    expect(browser({ session: original.session, opener: true, historyLength: 2 }).payloads()[0].sessionId).toBe(originalId);
  });
  it('keeps a coherent document visit when session persistence is blocked', () => {
    const session = storage(); session.getItem.mockImplementation(() => { throw new Error('blocked'); }); session.setItem.mockImplementation(() => { throw new Error('blocked'); });
    const state = browser({ session }); state.navigate('/pricing');
    expect(state.payloads()[0].sessionId).toBe(state.payloads()[1].sessionId);
    expect(state.payloads()[1].sequence).toBe(2);
  });
  it('tracks Hachime/Umami labels and generic clicks once with sanitized targets and no DOM text', () => {
    const state = browser();
    const click = (attributes: Record<string, string>, tagged = false) => {
      const element = { getAttribute: (name: string) => attributes[name] ?? null, hasAttribute: (name: string) => name in attributes };
      state.listeners.click({ target: { closest: (selector: string) => selector.startsWith('[data') ? tagged ? element : null : element } });
    };
    click({ 'data-umami-event': '开始使用', href: 'https://lumen.example.cn/docs?token=private' }, true);
    click({ 'data-mofu-event': '下载客户端', href: 'https://github.com/acme-labs/lumen/releases/download/v1.3.0/Lumen_1.3.0_aarch64.dmg?private=value' }, true);
    click({ href: 'https://download.example/app.dmg?token=private' });
    click({ href: 'https://github.com/project?email=private' });
    click({ href: '/local' });
    click({ href: 'mailto:private@example.com' });
    expect(state.payloads().map(payload => payload.eventName)).toEqual([undefined, '开始使用', '下载客户端', 'download', 'outbound']);
    expect(state.payloads().map(payload => payload.target)).toEqual([undefined, 'https://lumen.example.cn/docs', 'https://github.com/acme-labs/lumen/releases/download/v1.3.0/Lumen_1.3.0_aarch64.dmg', 'https://download.example/app.dmg', 'https://github.com/project']);
    expect(JSON.stringify(state.payloads())).not.toMatch(/private|token|email/);
  });
  it('keeps old named custom events compatible and removes private custom click URLs', () => {
    const state = browser();
    state.window.mofuAnalytics.track('download');
    state.window.mofuAnalytics.track('download', 'https://user:password@cdn.example:8443/apps/Hachime_1.0.0.dmg?token=private#secret');
    state.window.mofuAnalytics.track('outbound', 'http://192.168.1.20/private');
    expect(state.payloads().map(payload => payload.target)).toEqual([undefined, undefined, 'https://cdn.example/apps/Hachime_1.0.0.dmg', undefined]);
    state.navigator.globalPrivacyControl = true;
    state.window.mofuAnalytics.track('download', 'https://cdn.example/app.dmg');
    expect(state.fetch).toHaveBeenCalledTimes(4);
  });
  it('never retries rejected custom events as pageviews', async () => {
    const state = browser({ response: 400 });
    await new Promise(setImmediate);
    state.window.mofuAnalytics.track('download');
    await new Promise(setImmediate);
    expect(state.payloads().filter(payload => payload.eventName === 'download')).toHaveLength(1);
    expect(state.fetch).toHaveBeenCalledTimes(3); // initial page, its old-collector fallback, then event
  });
});
