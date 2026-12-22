import { randomUUID } from 'node:crypto';
import { runInNewContext } from 'node:vm';
import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../src/config/database', () => ({ ensureDataSourceInitialized: vi.fn() }));
vi.mock('../src/config/env', () => ({ getEnvironment: () => ({ analyticsEnabled: true, releaseRootDomain: 'example.com' }) }));
import { createAnalyticsRouter } from '../src/analytics/routes';
import { createControlPlaneAuth } from '../src/middleware/control-plane-auth';
import { normalizeAnalyticsClientIp } from '../src/analytics/enrichment';
import { normalizeAnalyticsPageUrl } from '../src/analytics/privacy';
import { parseVisitorQuery, readVisitor, VISITOR_EVENT_LIMIT } from '../src/analytics/visitor';
import { buildAnalyticsTracker } from '../src/analytics/tracker';
import { readBehavior } from '../src/analytics/behavior';
import { AnalyticsService } from '../src/analytics/service';
const hash = 'a'.repeat(64), other = 'b'.repeat(64), now = new Date('2026-09-16T12:00:00Z');
const query = () => parseVisitorQuery({ visitorId: `shared:${hash}`, from: '2026-09-16', to: '2026-09-16' }, now);
function app(enabled = true) {
  const service = { record: vi.fn(), summary: vi.fn(), dashboard: vi.fn(), projectTrends: vi.fn(), visitor: vi.fn().mockResolvedValue({ enabled: true }) };
  const app = express(); app.set('trust proxy', 'loopback'); app.use(express.json()); app.use(createControlPlaneAuth({ adminToken: 'admin', releaseToken: 'release' }));
  app.use('/api/v1/analytics', createAnalyticsRouter({ enabled: () => enabled, service, resolveProject: async () => 'prism', canAccessProject: async () => true }));
  return { app, service };
}
const row = (project = 'prism', clientIp = '8.8.8.8') => ({ project, visitorHash: other, identityHash: hash, identityScope: 'shared', sessionHash: 'session', sequence: 1, occurredAt: now.getTime(), type: 'pageview' as const, eventName: '', target: '', path: '/:id', pageUrl: `https://${project}.example.com/hello-2026`, clientIp, country: 'US', region: 'unknown', city: 'unknown', operator: 'unknown', device: 'desktop', browser: 'chrome', os: 'linux', language: 'en', referrer: 'direct' });
describe('browser identity reports', () => {
  it('validates identity and Beijing date limits and refuses arbitrary filters', () => {
    expect(query().identityScope).toBe('shared');
    expect(parseVisitorQuery({ visitorId: `site:prism:${hash}` }, now)).toMatchObject({ identityScope: 'site', project: 'prism' });
    for (const patch of [{ visitorId: '8.8.8.8' }, { visitorId: ['bad'] }, { ip: '8.8.8.8' }, { from: '2020-01-01' }, { to: '2026-09-17' }]) expect(() => parseVisitorQuery({ visitorId: `shared:${hash}`, ...patch }, now)).toThrow();
  });
  it('joins exact identities across projects and changing IPs; counts sessions per project', async () => {
    const database = { query: vi.fn().mockResolvedValue([row(), row('lumen', '1.1.1.1')]) };
    const result = await readVisitor(database, query(), now);
    expect(result.totals).toEqual({ projects: 2, visits: 2, pageViews: 2, events: 0 });
    expect(result.records.map(record => record.clientIp)).toEqual(['8.8.8.8', '1.1.1.1']);
    expect(database.query.mock.calls[0][1]).toEqual([hash, 'shared', Date.parse('2026-09-15T16:00:00Z'), Date.parse('2026-09-16T16:00:00Z')]);
    expect(database.query.mock.calls[0][0]).not.toContain('`clientIp` =');
    await readVisitor(database, parseVisitorQuery({ visitorId: `site:prism:${other}` }, now), now);
    expect(database.query.mock.calls[1][0]).toContain('AND `project` = ?');
    expect(database.query.mock.calls[1][1].slice(0, 3)).toEqual([other, 'site', 'prism']);
  });
  it('retains robot evidence and uses sequence to order equal-time events in the query', async () => {
    const database = { query: vi.fn().mockResolvedValue([{ ...row(), device: 'bot', browser: 'bot' }]) };
    const result = await readVisitor(database, query(), now);
    expect(result.records[0].context.device).toBe('bot');
    expect(result.totals.pageViews).toBe(1);
    expect(database.query.mock.calls[0][0]).toContain('ORDER BY `occurredAt` DESC,`project`,`sessionHash`,`sequence` DESC,`eventHash`');
  });
  it('bounds latest event rows and discloses sample totals', async () => {
    const result = await readVisitor({ query: vi.fn().mockResolvedValue(Array(VISITOR_EVENT_LIMIT + 1).fill(row())) }, query(), now);
    expect(result.records).toHaveLength(VISITOR_EVENT_LIMIT); expect(result.coverage.truncated).toBe(true); expect(result.totals.pageViews).toBe(VISITOR_EVENT_LIMIT);
  });
  it('never labels a mixed identity session as one browser', async () => {
    const result = await readBehavior({ query: vi.fn().mockImplementation(async sql => sql.includes('FROM `analytics_events`') ? [row(), { ...row(), identityHash: other, sequence: 2 }] : []) }, { from: '2026-09-16', to: '2026-09-16', filters: { project: 'prism' } }, now);
    expect(result.recentVisits[0]).toMatchObject({ visitorId: null, identityScope: null, identityCoverage: 'partial', clientIps: ['8.8.8.8'] });
    expect(result.recentVisits[0].steps[0].pageUrl).toBe('https://prism.example.com/hello-2026');
  });
  it('measures identity coverage independently of IP availability', async () => {
    const report = async (rows: ReturnType<typeof row>[]) => readBehavior({ query: vi.fn().mockImplementation(async sql => sql.includes('FROM `analytics_events`') ? rows : []) }, { from: '2026-09-16', to: '2026-09-16', filters: { project: 'prism' } }, now);
    const known = await report([row('prism', ''), { ...row('prism', ''), sequence: 2 }]);
    expect(known.recentVisits[0]).toMatchObject({ visitorId: `shared:${hash}`, identityCoverage: 'complete', clientIps: [] });
    const unknown = await report([{ ...row(), identityHash: '', visitorHash: '', identityScope: '' }]);
    expect(unknown.recentVisits[0]).toMatchObject({ visitorId: null, identityCoverage: 'none', clientIps: ['8.8.8.8'] });
    const partial = await report([row(), { ...row(), sequence: 2, identityHash: '', visitorHash: '', identityScope: '' }]);
    expect(partial.recentVisits[0]).toMatchObject({ visitorId: null, identityCoverage: 'partial' });
  });
  it('requires admin authorization and validates even when disabled', async () => {
    const state = app(false), url = '/api/v1/analytics/visitor?visitorId=shared:' + hash;
    await request(state.app).get(url).expect(401);
    await request(state.app).get(url).set('Authorization', 'Bearer release').expect(403);
    await request(state.app).get(url).set('Authorization', 'Bearer admin').expect(200).expect(res => expect(res.body.data.enabled).toBe(false));
    await request(state.app).get('/api/v1/analytics/visitor?visitorId=bad').set('Authorization', 'Bearer admin').expect(400);
    expect(state.service.visitor).not.toHaveBeenCalled();
  });
});
describe('read-only browser diagnostics and collection pause', () => {
  it('requires admin and reports the trusted peer without recording a visit', async () => {
    const state = app(), url = '/api/v1/analytics/browser-context';
    await request(state.app).get(url).expect(401);
    await request(state.app).get(url).set('Authorization', 'Bearer release').expect(403);
    const get = () => request(state.app).get(url).set('Authorization', 'Bearer admin')
      .set('Host', 'hachime.example.com').set('X-Forwarded-Proto', 'https')
      .set('X-Forwarded-For', '1.1.1.1, 8.8.8.8').set('User-Agent', 'Mozilla/5.0 (Macintosh) Chrome/140.0.0.0');
    const baseline = await get().expect(200);
    const forged = await get().set('CF-IPCountry', 'CN').set('X-Country', 'CN').set('X-City', 'Nanjing').expect(200);
    expect(forged.body.data).toEqual(baseline.body.data);
    expect(baseline.body.data).toMatchObject({ clientIpSource: 'legacy-unverified', connectionIp: null, sharedDomain: 'example.com', clientIp: '8.8.8.8', network: { country: 'ZZ', city: 'unknown', browser: 'chrome' } });
    expect(baseline.body.data.geolocation).toEqual({ configured: false, available: false, provider: null, queriedAt: null, cacheHit: false });
    expect(baseline.headers['set-cookie']).toBeUndefined();
    expect(baseline.body.data).not.toHaveProperty('visitorId');
    expect(baseline.headers['cache-control']).toContain('no-store');
    await get().set('X-Forwarded-Proto', 'http').expect(200).expect(res => expect(res.body.data.sharedDomain).toBeNull());
    await get().set('Host', 'unrelated.test').expect(200).expect(res => expect(res.body.data.sharedDomain).toBeNull());
    await get().set('X-Forwarded-For', '1.1.1.1, 10.1.2.3').expect(200).expect(res => expect(res.body.data.clientIp).toBeNull());
    await get().set('X-Mofu-Client-Ip-Source', 'aliyun-cdn').set('X-Mofu-Connection-Ip', '59.83.224.43').expect(200).expect(res => expect(res.body.data).toMatchObject({ clientIp: '8.8.8.8', clientIpSource: 'aliyun-cdn', connectionIp: '59.83.224.43' }));
    expect(state.service.record).not.toHaveBeenCalled();
  });
  it('blocks both legacy and event collection while any duplicate pause cookie is enabled', async () => {
    const state = app();
    const post = () => request(state.app).post('/api/v1/analytics/collect').set('Host', 'prism.example.com').set('Origin', 'https://prism.example.com').set('X-Forwarded-Proto', 'https');
    const payloads = [{ path: '/' }, { path: '/', sessionId: randomUUID(), eventId: randomUUID(), sequence: 1, type: 'pageview', timestamp: Date.now() }];
    for (const payload of payloads) {
      for (const cookie of ['mofu_analytics_paused_v1=1', 'mofu_analytics_paused_v1=0; mofu_analytics_paused_v1=1', 'mofu_analytics_paused_v1=1; mofu_analytics_paused_v1=0']) {
        await post().set('Cookie', cookie).send(payload).expect(204);
      }
    }
    expect(state.service.record).not.toHaveBeenCalled();
    await post().set('Cookie', 'mofu_analytics_paused_v1=0; other=1').send(payloads[0]).expect(204);
    await post().send(payloads[1]).expect(204);
    expect(state.service.record).toHaveBeenCalledTimes(2);
    await post().set('DNT', '1').send(payloads[0]).expect(204);
    await post().set('Sec-GPC', '1').send(payloads[0]).expect(204);
    expect(state.service.record).toHaveBeenCalledTimes(2);
  });
});
describe('trusted collection and identifier storage', () => {
  it('normalizes IPv4/IPv6, mapped IPv4 and rejects local addresses', () => {
    expect(normalizeAnalyticsClientIp('::ffff:8.8.8.8')).toBe('8.8.8.8');
    expect(normalizeAnalyticsClientIp(' 8.8.8.8 ')).toBe('8.8.8.8');
    expect(normalizeAnalyticsClientIp('2001:4860:4860:0:0:0:0:8888')).toBe('2001:4860:4860::8888');
    for (const ip of ['127.0.0.1', '10.0.0.1', '::ffff:192.168.1.1', '::1', 'fe80::1', 'garbage']) expect(normalizeAnalyticsClientIp(ip)).toBeNull();
    expect(normalizeAnalyticsPageUrl('https://user:pass@prism.example.com/hello-2026?a=b#c', 'https://prism.example.com')).toBe('https://prism.example.com/hello-2026');
  });
  it('derives shared scope from configured HTTPS host, rejects spoofed identity fields and foreign pages', async () => {
    const state = app(), browserId = randomUUID();
    const payload = { path: '/:id', pageUrl: 'https://prism.example.com/hello-2026?a=b', visitorId: randomUUID(), browserId, sessionId: randomUUID(), eventId: randomUUID(), sequence: 1, type: 'pageview', timestamp: Date.now() };
    const post = (host = 'prism.example.com') => request(state.app).post('/api/v1/analytics/collect').set('Host', host).set('Origin', 'https://' + host).set('X-Forwarded-Proto', 'https').set('X-Forwarded-For', '8.8.8.8');
    await post().send(payload).expect(204);
    expect(state.service.record.mock.calls[0][6]).toMatchObject({ browserId, sharedDomain: 'example.com', clientIp: '8.8.8.8', pageUrl: 'https://prism.example.com/hello-2026' });
    await post().send({ ...payload, clientIp: '1.1.1.1' }).expect(400);
    await post().send({ ...payload, clientIpSource: 'direct' }).expect(400);
    await post().send({ ...payload, connectionIp: '8.8.8.8' }).expect(400);
    await post().send({ ...payload, identityScope: 'shared' }).expect(400);
    await post().send({ ...payload, pageUrl: 'https://evil.example/path' }).expect(400);
    await post('other.test').send({ ...payload, pageUrl: 'https://other.test/path' }).expect(204);
    expect(state.service.record.mock.calls[1][6]).not.toHaveProperty('sharedDomain');
    await post().set('DNT', '1').send(payload).expect(204); expect(state.service.record).toHaveBeenCalledTimes(2);
    await post().set('X-Mofu-Client-Ip-Source', 'aliyun-cdn').set('X-Mofu-Connection-Ip', '59.83.224.43').send(payload).expect(204);
    expect(state.service.record.mock.calls[2][6]).toMatchObject({ clientIp: '8.8.8.8', clientIpSource: 'aliyun-cdn', connectionIp: '59.83.224.43' });
  });
  it('persists only project hashes and domain-separated shared hashes, never raw UUIDs', async () => {
    const queries = vi.fn(async (sql: string) => sql.includes('SELECT `storedEvents`') ? [{ storedEvents: 0 }] : sql.startsWith('INSERT IGNORE INTO `analytics_events`') ? { affectedRows: 1 } : []);
    const service = new AnalyticsService(async () => ({ query: queries, transaction: async fn => fn({ query: queries }) }));
    const visitorId = randomUUID(), browserId = randomUUID();
    for (const project of ['prism', 'lumen']) await service.record(project, '/', 'direct', now, undefined, visitorId, { sessionId: randomUUID(), eventId: randomUUID(), sequence: 1, timestamp: now.getTime(), type: 'event', eventName: 'outbound', browserId, sharedDomain: 'example.com', clientIp: '8.8.8.8', clientIpSource: 'aliyun-cdn', connectionIp: '59.83.224.43', pageUrl: `https://${project}.example.com/` });
    const inserts = queries.mock.calls.filter(([sql]) => sql.startsWith('INSERT IGNORE INTO `analytics_events`')) as unknown as [string, unknown[]][];
    expect(inserts[0][1].slice(26, 28)).toEqual(['aliyun-cdn', '59.83.224.43']);
    expect(inserts[0][1][19]).not.toBe(inserts[1][1][19]); expect(inserts[0][1][20]).toBe(inserts[1][1][20]);
    expect(JSON.stringify(queries.mock.calls)).not.toContain(visitorId); expect(JSON.stringify(queries.mock.calls)).not.toContain(browserId);
  });
});
describe('shared first-party cookie', () => {
  function browser(host: string, jar: { value: string }, blocked = false, privacy = false, pathname = '/hello-2026') {
    const fetch = vi.fn().mockResolvedValue({ status: 204 }), values = new Map();
    const storage = { getItem: (key: string) => values.get(key) ?? null, setItem: (key: string, value: string) => values.set(key, value), removeItem: (key: string) => values.delete(key) };
    const document = { referrer: '', addEventListener() {}, get cookie() { return jar.value; }, set cookie(value: string) { if (!blocked) jar.value = value.split(';')[0]; } };
    runInNewContext(buildAnalyticsTracker([], 'example.com'), { window: { crypto: { randomUUID }, localStorage: storage, sessionStorage: storage, addEventListener() {} }, document, location: { hostname: host, protocol: 'https:', origin: 'https://' + host, pathname }, history: { pushState() {}, replaceState() {} }, navigator: { globalPrivacyControl: privacy }, URL, fetch });
    return fetch.mock.calls.map(([, init]) => JSON.parse(init.body));
  }
  it('shares a browser UUID across sibling domains and preserves complete page paths', () => {
    const jar = { value: '' }, a = browser('prism.example.com', jar)[0], b = browser('lumen.example.com', jar)[0];
    expect(a.browserId).toBeTruthy(); expect(a.browserId).toBe(b.browserId); expect(a.visitorId).not.toBe(b.visitorId); expect(a.pageUrl).toBe('https://prism.example.com/hello-2026');
  });
  it('omits an oversized optional page URL while preserving normalized path and identity', async () => {
    const payload = browser('prism.example.com', { value: '' }, false, false, '/' + 'a'.repeat(2040))[0];
    expect(payload).not.toHaveProperty('pageUrl');
    expect(payload.path).toBe('/:id');
    expect(payload.visitorId).toBeTruthy(); expect(payload.browserId).toBeTruthy();
    expect(payload.type).toBe('pageview');
    const state = app();
    await request(state.app).post('/api/v1/analytics/collect').set('Host', 'prism.example.com').set('Origin', 'https://prism.example.com').set('X-Forwarded-Proto', 'https').send(payload).expect(204);
    expect(state.service.record.mock.calls[0][1]).toBe('/:id');
    expect(state.service.record.mock.calls[0][5]).toBe(payload.visitorId);
    expect(state.service.record.mock.calls[0][6]).toMatchObject({ type: 'pageview', browserId: payload.browserId });
  });
  it('falls back to site identity for rejected cookies/unrelated domains and honors opt-out', () => {
    expect(browser('prism.example.com', { value: '' }, true)[0]).not.toHaveProperty('browserId');
    expect(browser('other.test', { value: '' })[0]).not.toHaveProperty('browserId');
    const jar = { value: '' }; expect(browser('prism.example.com', jar, false, true)).toEqual([]); expect(jar.value).toBe('');
  });
});

describe('additive identity schema upgrade', () => {
  it('upgrades legacy events once without backfilling identity and validates empty defaults and index', async () => {
    const { ANALYTICS_EVENT_SCHEMA_SQL, ANALYTICS_EVENT_BUDGET_SCHEMA_SQL, ANALYTICS_EVENT_IDENTITY_ALTERS, ANALYTICS_EVENT_GEO_ALTERS, ANALYTICS_EVENT_IP_PROVENANCE_ALTERS, ANALYTICS_EVENT_IDENTITY_INDEX, ANALYTICS_EVENT_TARGET_EXPAND, migrateAnalyticsBehavior, assertAnalyticsBehaviorSchema } = await import('../src/migrations/analytics-behavior');
    const columns = new Map<string, any[]>();
    for (const [table, sql] of [['analytics_events', ANALYTICS_EVENT_SCHEMA_SQL], ['analytics_event_budgets', ANALYTICS_EVENT_BUDGET_SCHEMA_SQL]]) columns.set(table, [...sql.matchAll(/^  `([^`]+)` (date|(?:var)?char\(\d+\)|(?:bigint|int|tinyint) unsigned)(?: CHARACTER SET \w+ COLLATE (\w+))? NOT NULL/gm)].map(match => ({ Field: match[1], Type: match[2], Collation: match[3], Null: 'NO', Default: '' })));
    columns.get('analytics_events')!.find(column => column.Field === 'geoSource').Default = 'unknown';
    columns.get('analytics_events')!.find(column => column.Field === 'clientIpSource').Default = 'legacy-unverified';
    columns.get('analytics_events')!.push({ Field: 'geoQueriedAt', Type: 'bigint unsigned', Null: 'YES', Default: null });
    const addedColumns = { ...ANALYTICS_EVENT_IDENTITY_ALTERS, ...ANALYTICS_EVENT_GEO_ALTERS, ...ANALYTICS_EVENT_IP_PROVENANCE_ALTERS };
    const newColumns = columns.get('analytics_events')!.filter(column => column.Field in addedColumns);
    columns.set('analytics_events', columns.get('analytics_events')!.filter(column => !(column.Field in addedColumns)));
    columns.get('analytics_events')!.find(column => column.Field === 'target').Type = 'varchar(512)';
    let hasIndex = false;
    const db = { query: vi.fn(async (sql: string) => {
      for (const [name, alter] of Object.entries(addedColumns)) if (sql === alter) columns.get('analytics_events')!.push(newColumns.find(column => column.Field === name));
      if (sql === ANALYTICS_EVENT_TARGET_EXPAND) columns.get('analytics_events')!.find(column => column.Field === 'target').Type = 'varchar(2048)';
      if (sql === ANALYTICS_EVENT_IDENTITY_INDEX) hasIndex = true;
      if (sql.startsWith('SHOW FULL COLUMNS')) return columns.get(sql.match(/`([^`]+)`/)![1]);
      if (sql.startsWith('SHOW INDEX')) {
        const indexes = sql.includes('`analytics_events`') ? [['PRIMARY', 'project,eventHash', 0], ['sequence', 'project,sessionHash,sequence', 0], ['range', 'project,day,occurredAt', 1], ['retention', 'day', 1], ...(hasIndex ? [['IDX_analytics_event_identity', 'identityHash,identityScope,occurredAt', 1]] : [])] : [['PRIMARY', 'project,day', 0], ['retention', 'day', 1]];
        return indexes.flatMap(([name, fields, unique]) => String(fields).split(',').map((column, i) => ({ Key_name: name, Column_name: column, Non_unique: unique, Seq_in_index: i + 1 })));
      }
      if (sql.includes('information_schema')) return [{ ENGINE: 'InnoDB' }];
      return [];
    }) };
    await migrateAnalyticsBehavior(db); await migrateAnalyticsBehavior(db); await assertAnalyticsBehaviorSchema(db);
    for (const sql of [...Object.values(addedColumns), ANALYTICS_EVENT_IDENTITY_INDEX, ANALYTICS_EVENT_TARGET_EXPAND]) expect(db.query.mock.calls.filter(([value]) => value === sql)).toHaveLength(1);
    expect(db.query.mock.calls.some(([sql]) => sql.startsWith('UPDATE'))).toBe(false);
    columns.get('analytics_events')!.find(column => column.Field === 'identityHash').Default = 'invented';
    await expect(assertAnalyticsBehaviorSchema(db)).rejects.toThrow('empty identityHash default');
  });
});
