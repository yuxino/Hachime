import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
vi.mock('../src/config/database', () => ({ ensureDataSourceInitialized: vi.fn() }));
vi.mock('../src/config/env', () => ({ getEnvironment: () => ({ analyticsEnabled: true, releaseRootDomain: 'example.test' }) }));
import { BROWSER_DIRECTORY_BATCH_SIZE, emptyBrowserDirectory, parseBrowserDirectoryQuery, readBrowserDirectory } from '../src/analytics/browser-directory';
import { createAnalyticsRouter } from '../src/analytics/routes';
import { createControlPlaneAuth } from '../src/middleware/control-plane-auth';
import { type StoredBehaviorEvent } from '../src/analytics/behavior';
import { analyticsPublicPages } from '../src/analytics/public-pages';
import { AnalyticsService } from '../src/analytics/service';
import { ensureDataSourceInitialized } from '../src/config/database';

const NOW = new Date('2026-10-12T12:00:00.000Z');
const hash = (n: number) => n.toString(16).padStart(64, '0');
const scope = (extra: Record<string, unknown> = {}) => parseBrowserDirectoryQuery({ from: '2026-10-12', to: '2026-10-12', ...extra }, NOW);
type Row = StoredBehaviorEvent & { project: string };
function event(n: number, patch: Partial<Row> = {}): Row {
  return { project: 'alpha', visitorHash: hash(n), identityHash: hash(n), identityScope: 'shared', sessionHash: hash(n), sequence: 1,
    occurredAt: NOW.getTime() + n * 1000, type: 'pageview', eventName: '', target: '', path: '/', referrer: 'direct',
    country: 'CN', region: 'CN-GD', city: 'Shenzhen', operator: 'Example', device: 'desktop', browser: 'chrome', os: 'linux', language: 'zh', ...patch };
}
function compareKey(a: Pick<Row, 'project' | 'sessionHash' | 'sequence'>, b: Pick<Row, 'project' | 'sessionHash' | 'sequence'>) {
  return (a.project < b.project ? -1 : a.project > b.project ? 1 : 0) || (a.sessionHash < b.sessionHash ? -1 : a.sessionHash > b.sessionHash ? 1 : 0) || a.sequence - b.sequence;
}
function database(rows: Row[], limited = false) {
  return { query: vi.fn(async (sql: string, parameters: unknown[] = []) => {
    if (sql.includes('`analytics_event_budgets`')) return [{ limited: Number(limited) }];
    const projectScoped = sql.includes('`occurredAt` < ? AND `project` = ?');
    const scoped = rows.filter(row => row.occurredAt >= Number(parameters[2]) && row.occurredAt < Number(parameters[3]) && (projectScoped ? row.project === parameters[4] : row.project !== 'mofu')).sort(compareKey);
    if (sql.startsWith('SELECT `project`')) return scoped.slice(-1).map(row => ({ ...row }));
    const start = projectScoped ? 5 : 4;
    const key = (index: number) => ({ project: String(parameters[index]), sessionHash: String(parameters[index + 2]), sequence: Number(parameters[index + 5]) });
    const upper = key(start), after = parameters.length > start + 6 ? key(start + 6) : null;
    return scoped.filter(row => compareKey(row, upper) <= 0 && (!after || compareKey(row, after) > 0)).slice(0, BROWSER_DIRECTORY_BATCH_SIZE).map(row => ({ ...row }));
  }) };
}

describe('browser directory range and pagination', () => {
  it('validates existing dimensions, Unicode search and integer pagination', () => {
    expect(scope({ project: 'alpha', search: '  中文  ', activity: 'download', sort: 'visits', offset: '25', limit: '25' })).toMatchObject({ filters: { project: 'alpha' }, search: '中文', activity: 'download', sort: 'visits', offset: 25, limit: 25 });
    expect(scope({ search: '😀'.repeat(256) }).search).toHaveLength(512);
    for (const extra of [{ search: '😀'.repeat(257) }, { search: ['a'] }, { search: '\nsecret' }, { city: 'c'.repeat(129) }, { operator: 'o'.repeat(129) }, { offset: '-1' }, { offset: '1.5' }, { offset: ['0'] }, { limit: '20' }, { activity: 'human' }, { sort: 'unknown' }, { sort: ['recent'] }, { breakdownMetric: 'pv' }, { unexpected: 'x' }, { to: '2026-10-13' }]) expect(() => scope(extra)).toThrow();
  });
  it('searches a copied complete site ID even when the valid project key is 128 characters', async () => {
    const project = 'p'.repeat(128);
    const visitorId = `site:${project}:${hash(1)}`;
    expect(visitorId.length).toBe(198);
    const result = await readBrowserDirectory(database([event(1, { project, identityScope: 'site' })]), scope({ search: visitorId }), NOW);
    expect(result.pagination.matched).toBe(1);
    expect(result.browsers[0].visitorId).toBe(visitorId);
  });
  it('makes more than twenty historical browser visits discoverable and paginates the entire directory', async () => {
    const rows = Array.from({ length: 65 }, (_, n) => event(n + 1)).reverse();
    const first = await readBrowserDirectory(database(rows), scope({ limit: '25' }), NOW);
    expect(first.totals).toMatchObject({ browsers: 65, visits: 65, pageViews: 65 });
    expect(first.pagination).toEqual({ offset: 0, limit: 25, matched: 65, sort: 'recent' });
    const final = await readBrowserDirectory(database(rows), scope({ offset: '50', limit: '25' }), NOW);
    expect(final.browsers).toHaveLength(15);
    expect(final.browsers.at(-1)?.visitorId).toBe(`shared:${hash(1)}`);
    expect(final.totals).toEqual(first.totals);
  });
  it('searches older scoped evidence and applies activities before pagination while preserving totals', async () => {
    const rows = [event(3), event(2, { type: 'event', eventName: 'download', target: 'https://example.test/archive.dmg' }), event(1, { identityHash: hash(2), path: '/older-page', sessionHash: hash(2), sequence: 2 })];
    const result = await readBrowserDirectory(database(rows), scope({ search: 'archive.dmg', activity: 'download', limit: '25' }), NOW);
    expect(result.pagination.matched).toBe(1);
    expect(result.browsers[0]).toMatchObject({ visitorId: `shared:${hash(2)}`, downloadClicks: 1, visits: 1 });
    expect(result.totals).toMatchObject({ browsers: 2, pageViews: 2, events: 1, downloadClicks: 1 });
    expect((await readBrowserDirectory(database(rows), scope({ search: 'older-page' }), NOW)).pagination.matched).toBe(1);
  });
  it('qualifies a whole visit only when all dimension conditions match one event', async () => {
    const rows = [event(1, { path: '/docs', country: 'US', sequence: 2 }), event(1, { path: '/', country: 'CN', sequence: 1 })];
    expect((await readBrowserDirectory(database(rows), scope({ path: '/docs', country: 'CN' }), NOW)).totals.browsers).toBe(0);
    const matched = await readBrowserDirectory(database(rows), scope({ path: '/docs', country: 'US' }), NOW);
    expect(matched.browsers[0].pageViews).toBe(2);
    expect(matched.browsers[0].multiPageVisits).toBe(1);
  });
  it('does not turn mixed legacy and full-URL observations of the same page into continued browsing', async () => {
    const rows = [event(1, { sequence: 1, path: '/' }), event(1, { sequence: 2, path: '/', pageUrl: 'https://alpha.example.test/' })];
    const result = await readBrowserDirectory(database(rows), scope(), NOW);
    expect(result.browsers[0]).toMatchObject({ pageViews: 2, multiPageVisits: 0 });
    expect(result.totals.multiPageBrowsers).toBe(0);
    expect((await readBrowserDirectory(database(rows), scope({ activity: 'multi' }), NOW)).pagination.matched).toBe(0);
  });
  it('counts only distinct proven page paths when legacy page identities were collapsed', async () => {
    const unknown = [event(1, { sequence: 1, path: '/article/:id' }), event(1, { sequence: 2, path: '/article/:id', pageUrl: 'https://alpha.example.test/article/123' })];
    expect((await readBrowserDirectory(database(unknown), scope(), NOW)).browsers[0].multiPageVisits).toBe(0);
    const proven = [...unknown, event(1, { sequence: 3, path: '/article/:id', pageUrl: 'https://alpha.example.test/article/456' })];
    expect((await readBrowserDirectory(database(proven), scope(), NOW)).browsers[0]).toMatchObject({ pageViews: 3, multiPageVisits: 1 });
  });
  it('keeps full identities distinct despite shared IPs and joins shared IDs across projects', async () => {
    const rows = [event(2, { clientIp: '192.0.2.1' }), event(1, { clientIp: '192.0.2.1' }), event(1, { project: 'beta', clientIp: '192.0.2.2' })];
    const result = await readBrowserDirectory(database(rows), scope(), NOW);
    expect(result.totals).toMatchObject({ browsers: 2, visits: 3, repeatBrowsers: 1 });
    expect(result.browsers.find(row => row.visitorId === `shared:${hash(1)}`)).toMatchObject({ projects: ['alpha', 'beta'], visits: 2 });
  });
  it('keeps exact-ID fragments and missing records separate without bridging an A/missing/B/A trail', async () => {
    const rows = [event(1, { sequence: 4, path: '/a-again' }), event(1, { sequence: 3, identityHash: hash(2), path: '/b' }),
      event(1, { sequence: 2, identityHash: '', visitorHash: '', identityScope: '', path: '/missing' }), event(1, { sequence: 1, path: '/a-start' })];
    const result = await readBrowserDirectory(database(rows), scope(), NOW);
    expect(result.totals).toMatchObject({ browsers: 2, visits: 1, pageViews: 3 });
    expect(result.unidentified).toEqual({ visits: 1, pageViews: 1, events: 0 });
    expect(result.coverage).toMatchObject({ missingIdentityEvents: 1, partialVisits: 1 });
    const a = result.browsers.find(row => row.visitorId === `shared:${hash(1)}`)!;
    expect(a).toMatchObject({ visits: 1, partialVisits: 1, pageViews: 2 });
    expect(a.recentVisit.partial).toBe(true);
    expect(a.recentVisit.trail).toEqual([{ type: 'path', value: '/a-again' }]);
  });
  it('marks clipped starts, sequence gaps and clock corrections as partial fragments', async () => {
    const rows = [event(1, { sequence: 2 }), event(2, { sequence: 1 }), event(2, { sequence: 3 }), event(3, { sequence: 1 }), event(3, { sequence: 2, occurredAt: NOW.getTime() - 1000 })];
    const result = await readBrowserDirectory(database(rows), scope(), NOW);
    expect(result.coverage.partialVisits).toBe(3);
    expect(result.browsers.every(row => row.partialVisits === 1 && row.recentVisit.partial)).toBe(true);
  });
  it('preserves the newest visit evidence when mixed-identity fragments share a timestamp', async () => {
    const at = NOW.getTime();
    const rows = [event(1, { occurredAt: at, country: 'CN' }), event(1, { sessionHash: hash(2), occurredAt: at, country: 'US' }),
      event(2, { sequence: 2, occurredAt: at + 1000 })];
    const result = await readBrowserDirectory(database(rows), scope(), NOW);
    const browser = result.browsers.find(row => row.visitorId === `shared:${hash(1)}`)!;
    expect(browser.latestContext.country).toBe('US');
    expect(browser.recentVisit.visitId).toBe(hash(2));
    expect(browser.recentVisit.trail).toHaveLength(1);
  });
  it('excludes entire recognized-bot visits after completing the full visit', async () => {
    const rows = [event(1, { device: 'bot' }), event(1, { sequence: 2 }), event(2, { browser: 'bot' }), event(3)];
    const db = database(rows); const result = await readBrowserDirectory(db, scope(), NOW);
    expect(result.totals.browsers).toBe(1);
    expect(result.coverage.botEventsExcluded).toBe(3);
    expect(db.query.mock.calls.every(([sql]) => !sql.includes('EXISTS('))).toBe(true);
  });
  it('suppresses CDN-node geography before exact filters, display and search', async () => {
    const rows = [event(1, { clientIpSource: 'cdn-node', country: 'CN', city: 'Shenzhen' })];
    expect((await readBrowserDirectory(database(rows), scope({ country: 'CN' }), NOW)).pagination.matched).toBe(0);
    expect((await readBrowserDirectory(database(rows), scope({ city: 'Shenzhen' }), NOW)).pagination.matched).toBe(0);
    expect((await readBrowserDirectory(database(rows), scope({ search: 'Shenzhen' }), NOW)).pagination.matched).toBe(0);
    const result = await readBrowserDirectory(database(rows), scope({ country: 'ZZ' }), NOW);
    expect(result.browsers[0].latestContext).toMatchObject({ country: 'ZZ', city: 'unknown', operator: 'unknown', geoSource: 'unknown', geoQueriedAt: null });
  });
  it('preserves observed source dimensions without promoting a historical log candidate', async () => {
    const rows = [event(1, { referrer: 'direct', sourceParam: 'ref', sourceValue: 'producthunt.com', sourceEvidence: 'log_candidate' })];
    const result = await readBrowserDirectory(database(rows), scope(), NOW);
    expect(result.browsers[0].sources).toEqual(['direct']);
    expect(result.browsers[0].latestContext.sourceEvidence).toBe('log_candidate');
    expect((await readBrowserDirectory(database(rows), scope({ search: 'producthunt.com' }), NOW)).pagination.matched).toBe(0);
  });
  it('uses only the existing public page catalog for readable trail titles, preserving exact path filters', async () => {
    expect(analyticsPublicPages('demo-blog')).toEqual({});
    const listed = await readBrowserDirectory(database([event(1, { project: 'demo-blog', path: '/about', pageUrl: 'https://example.test/about' })]), scope({ path: '/about' }), NOW);
    expect(listed.browsers[0].recentVisit.trail).toEqual([{ type: 'path', value: '/about', pageUrl: 'https://example.test/about' }]);
    const unknown = await readBrowserDirectory(database([event(1, { path: '/unlisted', pageUrl: 'https://example.test/unlisted' })]), scope(), NOW);
    expect(unknown.browsers[0].recentVisit.trail).toEqual([{ type: 'path', value: '/unlisted', pageUrl: 'https://example.test/unlisted' }]);
  });
  it('rejects incoherent stored scope/hash values instead of inventing unqueryable site identities', async () => {
    const rows = [event(1, { identityHash: '' }), event(2, { identityScope: '' }), event(3, { identityScope: 'site', visitorHash: hash(4) }), event(4, { identityScope: 'site', visitorHash: hash(4) })];
    const result = await readBrowserDirectory(database(rows), scope(), NOW);
    expect(result.totals).toMatchObject({ browsers: 1, pageViews: 1 });
    expect(result.unidentified).toEqual({ visits: 3, pageViews: 3, events: 0 });
    expect(result.browsers[0].visitorId).toBe(`site:alpha:${hash(4)}`);
  });
  it('finds older matches beyond twenty thousand events and paginates the full matched directory', async () => {
    const rows = Array.from({ length: 20010 }, (_, n) => event(n + 1, { occurredAt: NOW.getTime() - n, path: n === 20009 ? '/oldest-match' : '/' }));
    const result = await readBrowserDirectory(database(rows), scope({ search: 'oldest-match' }), NOW);
    expect(result.coverage).toMatchObject({ eventLimit: null, scannedEvents: 20010, truncated: false, partialVisits: 0 });
    expect(result.totals.browsers).toBe(20010);
    expect(result.pagination.matched).toBe(1);
    expect(result.browsers[0].visitorId).toBe(`shared:${hash(20010)}`);
    const final = await readBrowserDirectory(database(rows), scope({ offset: '20000', limit: '25' }), NOW);
    expect(final.pagination.matched).toBe(20010);
    expect(final.browsers).toHaveLength(10);
    expect(final.browsers.at(-1)?.visitorId).toBe(result.browsers[0].visitorId);
  });
  it('carries one long session across batches with bounded trail data and accurate collection limits', async () => {
    const rows = Array.from({ length: 20001 }, (_, n) => event(1, { sequence: n + 1, occurredAt: NOW.getTime() + n, path: `/page-${n}` }));
    const db = database(rows, true); const result = await readBrowserDirectory(db, scope(), NOW);
    expect(result.coverage).toMatchObject({ eventLimit: null, scannedEvents: 20001, truncated: false, captureLimited: true, partialVisits: 0 });
    expect(result.totals).toMatchObject({ visits: 1, pageViews: 20001 });
    expect(result.browsers[0].recentVisit).toMatchObject({ totalSteps: 20001, partial: false });
    expect(result.browsers[0].recentVisit.trail).toEqual([{ type: 'path', value: '/page-0' }, { type: 'path', value: '/page-1' }, { type: 'path', value: '/page-20000' }]);
    const reads = db.query.mock.calls.filter(([sql]) => sql.startsWith('SELECT *'));
    expect(reads.length).toBe(21);
    expect(reads.every(([sql]) => sql.endsWith(`LIMIT ${BROWSER_DIRECTORY_BATCH_SIZE}`))).toBe(true);
    expect(db.query.mock.calls[0][1]).toEqual(['2026-10-11', '2026-10-12', Date.parse('2026-10-11T16:00:00Z'), Date.parse('2026-10-12T16:00:00Z')]);
  });
  it('keeps bot, same-event filters, and identity continuity correct at batch boundaries', async () => {
    const rows = Array.from({ length: BROWSER_DIRECTORY_BATCH_SIZE + 1 }, (_, n) => event(1, { sequence: n + 1, occurredAt: NOW.getTime() + n, path: n === BROWSER_DIRECTORY_BATCH_SIZE ? '/last' : '/first', country: n === BROWSER_DIRECTORY_BATCH_SIZE ? 'US' : 'CN' }));
    expect((await readBrowserDirectory(database(rows), scope({ path: '/last', country: 'CN' }), NOW)).totals.visits).toBe(0);
    const result = await readBrowserDirectory(database(rows), scope({ path: '/last', country: 'US' }), NOW);
    expect(result.browsers[0]).toMatchObject({ visits: 1, pageViews: BROWSER_DIRECTORY_BATCH_SIZE + 1, partialVisits: 0, multiPageVisits: 1 });
    rows.at(-1)!.device = 'bot';
    const bot = await readBrowserDirectory(database(rows), scope(), NOW);
    expect(bot.browsers).toEqual([]);
    expect(bot.coverage.botEventsExcluded).toBe(BROWSER_DIRECTORY_BATCH_SIZE + 1);
    rows.at(-1)!.device = 'desktop'; rows.at(-1)!.identityHash = hash(2);
    const changed = await readBrowserDirectory(database(rows), scope(), NOW);
    expect(changed.coverage.partialVisits).toBe(1);
    expect(changed.browsers.every(browser => browser.recentVisit.partial)).toBe(true);
    expect(changed.browsers.find(browser => browser.visitorId === `shared:${hash(2)}`)?.recentVisit.trail).toEqual([{ type: 'path', value: '/last' }]);
  });
  it('sorts activities across the matched directory before pagination, with recent time and full-ID ties', async () => {
    const rows = Array.from({ length: 30 }, (_, n) => event(n + 1));
    rows.push(event(1, { sessionHash: hash(100), occurredAt: NOW.getTime() }), event(1, { sessionHash: hash(101), occurredAt: NOW.getTime() - 1000 }));
    rows.push(event(2, { sequence: 2 }), event(2, { sequence: 3 }), event(2, { sequence: 4 }));
    rows.push(event(3, { sequence: 2, type: 'event', eventName: 'download' }));
    for (const [sort, winner] of [['recent', 30], ['visits', 1], ['pageviews', 2], ['downloads', 3]] as const) {
      const result = await readBrowserDirectory(database(rows), scope({ sort, limit: '25' }), NOW);
      expect(result.browsers[0].visitorId).toBe(`shared:${hash(winner)}`);
      expect(result.pagination).toMatchObject({ matched: 30, sort });
    }
    const tied = [event(2, { occurredAt: NOW.getTime() }), event(1, { occurredAt: NOW.getTime() })];
    for (const sort of ['recent', 'visits', 'pageviews', 'downloads']) expect((await readBrowserDirectory(database(tied), scope({ sort }), NOW)).browsers.map(browser => browser.visitorId)).toEqual([`shared:${hash(1)}`, `shared:${hash(2)}`]);
  });
  it('searches sanitized recorded visitor IPs without promoting CDN nodes, connection IPs, or malformed values', async () => {
    const rows = [event(1, { clientIp: '192.0.2.1', clientIpSource: 'direct' }), event(1, { sequence: 2, clientIp: '192.0.2.2', clientIpSource: 'aliyun-cdn', connectionIp: '192.0.2.20' }), event(2, { clientIp: '192.0.2.3', clientIpSource: 'cdn-node' }), event(3, { clientIp: 'bad-ip' }), event(4, { clientIp: '127.0.0.1' })];
    for (const search of ['192.0.2.1', '192.0.2.2']) expect((await readBrowserDirectory(database(rows), scope({ search }), NOW)).browsers.map(browser => browser.visitorId)).toEqual([`shared:${hash(1)}`]);
    for (const search of ['192.0.2.3', '192.0.2.20', 'bad-ip', '127.0.0.1']) expect((await readBrowserDirectory(database(rows), scope({ search }), NOW)).pagination.matched).toBe(0);
  });
  it('freezes the upper key before reading batches instead of chasing newly appended events', async () => {
    const rows = Array.from({ length: BROWSER_DIRECTORY_BATCH_SIZE }, (_, n) => event(1, { sequence: n + 1, occurredAt: NOW.getTime() + n }));
    const db = database(rows), query = db.query;
    const adapter = { query: async (sql: string, parameters?: unknown[]) => {
      const result = await query(sql, parameters);
      if (sql.startsWith('SELECT *')) rows.push(event(1, { sequence: rows.length + 1 }));
      return result;
    } };
    const result = await readBrowserDirectory(adapter, scope(), NOW);
    expect(result.coverage.scannedEvents).toBe(BROWSER_DIRECTORY_BATCH_SIZE);
    expect(result.browsers[0].pageViews).toBe(BROWSER_DIRECTORY_BATCH_SIZE);
    expect(query.mock.calls.filter(([sql]) => sql.startsWith('SELECT *'))).toHaveLength(2);
  });
  it('uses an explicit repeatable-read snapshot for production batch reads', async () => {
    const db = database([event(1)]), transaction = vi.fn(async (isolation, work) => {
      expect(isolation).toBe('REPEATABLE READ');
      return work(db);
    });
    vi.mocked(ensureDataSourceInitialized).mockResolvedValue({ transaction } as never);
    const result = await new AnalyticsService().browserDirectory(scope(), NOW);
    expect(result.totals.browsers).toBe(1);
    expect(transaction).toHaveBeenCalledTimes(1);
  });
  it('excludes explicit mofu without querying storage, and provides deterministic full-ID ties', async () => {
    const db = database([event(2, { occurredAt: NOW.getTime() }), event(1, { occurredAt: NOW.getTime() })]);
    expect((await readBrowserDirectory(db, scope({ project: 'mofu' }), NOW)).browsers).toEqual([]);
    expect(db.query).not.toHaveBeenCalled();
    const result = await readBrowserDirectory(db, scope(), NOW);
    expect(result.browsers.map(row => row.visitorId)).toEqual([`shared:${hash(1)}`, `shared:${hash(2)}`]);
  });
});

describe('browser directory administrator route', () => {
  function app(enabled = true) {
    const service = { record: vi.fn(), summary: vi.fn(), dashboard: vi.fn(), projectTrends: vi.fn(), browserDirectory: vi.fn(async query => emptyBrowserDirectory(query, true)) };
    const instance = express(); instance.use(createControlPlaneAuth({ adminToken: 'test-admin', releaseToken: 'test-release' }));
    const router = createAnalyticsRouter({ service, enabled: () => enabled, resolveProject: async () => 'alpha', canAccessProject: async () => true });
    instance.use('/api/v1/analytics', router); instance.use('/analytics', router);
    return { instance, service };
  }
  it('requires administrator auth, rejects the legacy alias, and prohibits caches', async () => {
    const { instance, service } = app();
    await request(instance).get('/api/v1/analytics/browsers').expect(401);
    await request(instance).get('/api/v1/analytics/browsers').set('Authorization', 'Bearer test-release').expect(403);
    await request(instance).get('/analytics/browsers').set('Authorization', 'Bearer test-admin').expect(404);
    const response = await request(instance).get('/api/v1/analytics/browsers?search=older&activity=repeat&sort=downloads&offset=25&limit=25').set('Authorization', 'Bearer test-admin').expect(200);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(service.browserDirectory).toHaveBeenCalledWith(expect.objectContaining({ search: 'older', activity: 'repeat', sort: 'downloads', offset: 25, limit: 25 }));
  });
  it('returns disabled data without calling storage and rejects invalid query fields', async () => {
    const { instance, service } = app(false);
    const response = await request(instance).get('/api/v1/analytics/browsers').set('Authorization', 'Bearer test-admin').expect(200);
    expect(response.body.data).toMatchObject({ enabled: false, browsers: [], pagination: { matched: 0, limit: 50, offset: 0 } });
    expect(service.browserDirectory).not.toHaveBeenCalled();
    await request(instance).get('/api/v1/analytics/browsers?limit=20').set('Authorization', 'Bearer test-admin').expect(400);
  });
});
