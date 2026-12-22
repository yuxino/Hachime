/** Dedicated opt-in MySQL 8 database only; every table in this suite is isolated. */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import mysql, { type Pool } from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('../src/config/database', () => ({ ensureDataSourceInitialized: vi.fn() }));
import { parseVisitorQuery } from '../src/analytics/visitor';
import { BROWSER_DIRECTORY_BATCH_SIZE, parseBrowserDirectoryQuery, readBrowserDirectory } from '../src/analytics/browser-directory';
import { AnalyticsService } from '../src/analytics/service';
import { BEHAVIOR_DAILY_EVENT_LIMIT, BehaviorCapacityError, type BehaviorEvent, type BehaviorStep } from '../src/analytics/behavior';
import { UNKNOWN_DIMENSIONS } from '../src/analytics/dashboard';
import { normalizeAnalyticsReferrer } from '../src/analytics/privacy';
import { analyticsAcquisitionSource, normalizeAnalyticsLinkSource } from '../src/analytics/source';
import { migrateAnalytics } from '../src/migrations/analytics';
import { migrateAnalyticsDashboard } from '../src/migrations/analytics-dashboard';
import { migrateAnalyticsVisitors } from '../src/migrations/analytics-visitors';
import { ANALYTICS_EVENT_SCHEMA_SQL, assertAnalyticsBehaviorSchema, migrateAnalyticsBehavior } from '../src/migrations/analytics-behavior';

const enabled = process.env.MOFU_ANALYTICS_TEST_DATABASE === '1';
const NOW = new Date('2026-09-12T12:00:00Z');
const tables = ['page_view_aggregates', 'analytics_buckets', 'analytics_visitors', 'analytics_events', 'analytics_event_budgets'];
const suffix = '_behavior_' + randomBytes(4).toString('hex');
const rewrite = (sql: string) => tables.reduce((result, name) => result.replaceAll(name, name + suffix), sql);
const scope = (project: string, filters: Record<string, string> = {}) => ({ from: '2026-09-12', to: '2026-09-12', filters: { project, ...filters } });
const path = (value: string): BehaviorStep => ({ type: 'path', value });
const action = (value: string): BehaviorStep => ({ type: 'event', value });

describe.skipIf(!enabled)('disposable MySQL behavior integration', () => {
  let pool: Pool;
  let service: AnalyticsService;
  const query = async (sql: string, parameters?: unknown[]): Promise<any> => {
    const [rows] = await pool.query(rewrite(sql), parameters?.map(value => typeof value === 'string' && tables.includes(value) ? value + suffix : value));
    return rows;
  };
  beforeAll(async () => {
    pool = mysql.createPool({ host: '127.0.0.1', port: Number(process.env.MOFU_ANALYTICS_TEST_PORT || 3306), user: process.env.MOFU_ANALYTICS_TEST_USER || 'mofu_test', password: process.env.MOFU_ANALYTICS_TEST_PASSWORD || 'mofu_test_password', database: 'mofu_analytics_test', connectionLimit: 8 });
    await migrateAnalytics({ query }); await migrateAnalyticsDashboard({ query }); await migrateAnalyticsVisitors({ query }); await migrateAnalyticsBehavior({ query });
    service = new AnalyticsService(async () => ({ query, transaction: async work => {
      const connection = await pool.getConnection();
      try {
        await connection.beginTransaction();
        const result = await work({ query: async (sql, parameters) => { const [rows] = await connection.query(rewrite(sql), parameters); return rows; } });
        await connection.commit(); return result;
      } catch (error) { await connection.rollback(); throw error; }
      finally { connection.release(); }
    } }));
  });
  afterAll(async () => {
    if (!pool) return;
    try { for (const table of tables) await pool.query(`DROP TABLE IF EXISTS \`${table + suffix}\``); }
    finally { await pool.end(); }
  });
  function write(project: string, value: string, sessionId: string, sequence: number, offsetMinutes = sequence, type: BehaviorEvent['type'] = 'pageview', extra: Partial<BehaviorEvent> = {}, dimensions = UNKNOWN_DIMENSIONS) {
    const now = new Date(NOW.getTime() + offsetMinutes * 60000);
    const event: BehaviorEvent = { sessionId, eventId: randomUUID(), sequence, timestamp: now.getTime(), type, ...(type === 'event' ? { eventName: value } : {}), ...extra };
    return { event, pending: service.record(project, type === 'event' ? '/docs' : value, 'github.com', now, dimensions, 'b5212af3-bd94-40b1-ae3f-b6141dc0a8e2', event) };
  }

  it('validates both new tables after repeat migration without rebuilding existing data', async () => {
    await service.record('old-pv', '/docs', 'direct', NOW);
    await migrateAnalyticsBehavior({ query }); await migrateAnalyticsBehavior({ query }); await assertAnalyticsBehaviorSchema({ query });
    expect((await service.summary('old-pv', 7, NOW)).totalPageViews).toBe(1);
  });

  it('adds source evidence to existing tables without changing counters or legacy referrers', async () => {
    const id = randomUUID();
    await write('source-evidence', '/', id, 1, 0, 'pageview', { linkSource: { param: 'ref', value: 'producthunt.com' } }).pending;
    const stored = await query('SELECT `referrer`,`sourceParam`,`sourceValue`,`sourceEvidence` FROM `analytics_events` WHERE `project` = ?', ['source-evidence']);
    expect(stored).toEqual([{ referrer: 'github.com', sourceParam: 'ref', sourceValue: 'producthunt.com', sourceEvidence: 'tracker' }]);
    const before = (await service.dashboard(scope('source-evidence'), NOW)).metrics;
    await query("UPDATE `analytics_events` SET `sourceEvidence` = 'log_candidate' WHERE `project` = ?", ['source-evidence']);
    expect((await service.behavior(scope('source-evidence'), NOW)).recentVisits[0].context).toMatchObject({ referrer: 'github.com', sourceEvidence: 'log_candidate', sourceValue: 'producthunt.com' });
    expect((await service.dashboard(scope('source-evidence'), NOW)).metrics).toEqual(before);
    // Exercise the upgrade path as well as CREATE TABLE for the new fields.
    for (const field of ['sourceParam', 'sourceValue', 'sourceEvidence']) await query(`ALTER TABLE \`analytics_events\` DROP COLUMN \`${field}\``);
    await migrateAnalyticsBehavior({ query }); await migrateAnalyticsBehavior({ query });
    expect((await service.dashboard(scope('source-evidence'), NOW)).metrics).toEqual(before);
    expect((await query('SELECT `referrer`,`sourceEvidence` FROM `analytics_events` WHERE `project` = ?', ['source-evidence']))[0]).toEqual({ referrer: 'github.com', sourceEvidence: '' });
  });

  it('retains distinct Android app and UTM provenance through SQL aggregates, event contexts and exact filters', async () => {
    const project = 'app-source', linkSource = normalizeAnalyticsLinkSource({ param: 'utm_source', value: 'reddit' })!;
    const app = analyticsAcquisitionSource(normalizeAnalyticsReferrer('android-app://com.google.android.googlequicksearchbox/private?secret=value', 'site.example'), linkSource);
    const marker = analyticsAcquisitionSource('direct', linkSource);
    for (const referrer of ['direct', app, marker]) {
      await service.record(project, '/', referrer, NOW, UNKNOWN_DIMENSIONS, randomUUID(), { sessionId: randomUUID(), eventId: randomUUID(), sequence: 1, timestamp: NOW.getTime(), type: 'pageview', ...(referrer !== 'direct' ? { linkSource } : {}) });
    }
    const dashboard = await service.dashboard(scope(project), NOW);
    expect(dashboard.breakdowns.referrers.map(row => row.value).sort()).toEqual([app, 'direct', marker].sort());
    expect((await service.dashboard(scope(project, { referrer: app }), NOW)).metrics.pageViews).toBe(1);
    expect((await service.dashboard(scope(project, { referrer: 'google.com' }), NOW)).metrics.pageViews).toBe(0);
    const behavior = await service.behavior(scope(project, { referrer: app }), NOW);
    expect(behavior.recentVisits).toHaveLength(1);
    expect(behavior.recentVisits[0].context).toMatchObject({ referrer: app, sourceParam: 'utm_source', sourceValue: 'reddit.com', sourceEvidence: 'tracker' });
    const directory = await service.browserDirectory(parseBrowserDirectoryQuery({ ...scope(project).filters, from: '2026-09-12', to: '2026-09-12', referrer: app }, NOW), NOW);
    expect(directory.browsers).toHaveLength(1);
    expect(directory.browsers[0].sources).toEqual([app]);
    const stored = await query('SELECT `referrer`,`sourceValue` FROM `analytics_events` WHERE `project` = ?', [project]);
    expect(stored.some((row: { referrer: string }) => row.referrer === 'direct')).toBe(true);
    expect(JSON.stringify(stored)).not.toMatch(/private|secret|www\.google\.com/);
  });

  it('deduplicates concurrent retries across event, PV and UV accounting', async () => {
    const event: BehaviorEvent = { sessionId: randomUUID(), eventId: randomUUID(), sequence: 1, timestamp: NOW.getTime(), type: 'pageview' };
    await Promise.all(Array.from({ length: 16 }, () => service.record('dedup', '/', 'direct', NOW, UNKNOWN_DIMENSIONS, 'b5212af3-bd94-40b1-ae3f-b6141dc0a8e2', event)));
    const behavior = await service.behavior(scope('dedup'), NOW);
    expect(behavior.totals).toEqual({ visits: 1, pageViews: 1, events: 0 });
    expect((await service.dashboard(scope('dedup'), NOW)).metrics).toMatchObject({ pageViews: 1, uniqueVisitors: 1 });
    const rows = await query('SELECT `eventHash`,`sessionHash` FROM `analytics_events` WHERE `project` = ?', ['dedup']);
    expect(JSON.stringify(rows)).not.toContain(event.sessionId); expect(JSON.stringify(rows)).not.toContain(event.eventId);
    expect((await query('SELECT `storedEvents` FROM `analytics_event_budgets` WHERE `project` = ?', ['dedup']))[0].storedEvents).toBe(1);
    await service.record('another-project', '/', 'direct', NOW, UNKNOWN_DIMENSIONS, undefined, event);
    const other = await query('SELECT `sessionHash` FROM `analytics_events` WHERE `project` = ?', ['another-project']);
    expect(other[0].sessionHash).not.toBe(rows[0].sessionHash);
  });

  it('keeps custom events out of PV/UV and qualifies complete visits without stripping filtered steps', async () => {
    const id = randomUUID(), dimensions = { ...UNKNOWN_DIMENSIONS, country: 'CN', device: 'desktop', browser: 'chrome' };
    await write('paths', '/', id, 1, 0, 'pageview', {}, dimensions).pending;
    await write('paths', '/docs', id, 2, 1, 'pageview', {}, dimensions).pending;
    await write('paths', 'download', id, 3, 2, 'event', {}, dimensions).pending;
    await write('paths', '/', randomUUID(), 1, 3, 'pageview', {}, { ...dimensions, country: 'US' }).pending;
    const behavior = await service.behavior(scope('paths', { country: 'CN', path: '/docs' }), NOW);
    expect(behavior.totals).toEqual({ visits: 1, pageViews: 2, events: 1 });
    expect(behavior.journeys).toEqual([{ steps: [path('/'), path('/docs'), action('download')], visits: 1, continued: false }]);
    expect((await service.dashboard(scope('paths', { country: 'CN' }), NOW)).metrics.pageViews).toBe(2);
    const funnel = await service.funnel({ ...scope('paths', { country: 'CN', path: '/docs' }), steps: [path('/'), action('download')], windowMinutes: 30 }, NOW);
    expect(funnel.steps.map(step => step.visits)).toEqual([1, 1]);
  });

  it('stores sanitized targets, separates destinations in paths and applies exact-target funnels', async () => {
    const id = randomUUID(), other = randomUUID(), old = randomUUID();
    const a = 'https://github.com/acme-labs/lumen', b = 'https://cdn.example/Lumen_1.3.0_aarch64.dmg';
    await write('targets', '/', id, 1).pending;
    const original = write('targets', 'outbound', id, 2, 2, 'event', { target: a + '?token=private#fragment' }); await original.pending;
    await write('targets', 'download', id, 3, 3, 'event', { target: b }).pending;
    await write('targets', '/', other, 1).pending;
    await write('targets', 'outbound', other, 2, 2, 'event', { target: 'https://lumen.example.cn/' }).pending;
    await write('targets', '/', old, 1).pending;
    await write('targets', 'outbound', old, 2, 2, 'event').pending;
    await service.record('targets', '/docs', 'github.com', NOW, UNKNOWN_DIMENSIONS, undefined, { ...original.event, target: 'https://example.com/retry-must-not-change-target' });
    const result = await service.behavior(scope('targets'), NOW);
    expect(result.totals).toEqual({ visits: 3, pageViews: 3, events: 4 });
    expect(result.nodes.filter(node => node.value === 'outbound')).toHaveLength(3);
    expect(result.journeys).toHaveLength(3);
    expect(result.recentVisits.flatMap(visit => visit.steps).find(step => step.target === b)).toMatchObject({ type: 'event', value: 'download', path: '/docs' });
    expect(JSON.stringify(result)).not.toMatch(/private|fragment|retry-must/);
    expect((await service.funnel({ ...scope('targets'), steps: [path('/'), action('outbound')], windowMinutes: 30 }, NOW)).steps.map(step => step.visits)).toEqual([3, 3]);
    expect((await service.funnel({ ...scope('targets'), steps: [path('/'), { ...action('outbound'), target: a }, { ...action('download'), target: b }], windowMinutes: 30 }, NOW)).steps.map(step => step.visits)).toEqual([3, 1, 1]);
    expect((await service.dashboard(scope('targets'), NOW)).metrics.pageViews).toBe(3);
  });

  it('stores shared identities across projects and queries exact browser history on MySQL', async () => {
    const browserId = randomUUID(), visitorId = randomUUID();
    for (const [project, clientIp] of [['identity-one', '8.8.8.8'], ['identity-two', '1.1.1.1']]) {
      await service.record(project, '/', 'direct', NOW, { ...UNKNOWN_DIMENSIONS, country: 'CN', region: 'CN-GD', city: '深圳', geoSource: 'ipwhois', geoQueriedAt: '2026-09-19T13:00:00.123Z' }, visitorId, { sessionId: randomUUID(), eventId: randomUUID(), sequence: 1, timestamp: NOW.getTime(), type: 'pageview', browserId, sharedDomain: 'example.com', clientIp, pageUrl: `https://${project}.example.com/article-2026` });
    }
    const behavior = await service.behavior(scope('identity-one'), NOW);
    const visitor = await service.visitor(parseVisitorQuery({ visitorId: behavior.recentVisits[0].visitorId, from: '2026-09-12', to: '2026-09-12' }, NOW), NOW);
    expect(visitor.totals).toEqual({ projects: 2, visits: 2, pageViews: 2, events: 0 });
    expect(visitor.records.map(row => row.clientIp).sort()).toEqual(['1.1.1.1', '8.8.8.8']);
    expect(visitor.records.every(row => row.pageUrl?.endsWith('/article-2026'))).toBe(true);
    expect(visitor.records.every(row => row.geoSource === 'ipwhois' && row.geoQueriedAt === '2026-09-19T13:00:00.123Z')).toBe(true);
    expect(behavior.recentVisits[0].context).toMatchObject({ city: '深圳', geoSource: 'ipwhois', geoQueriedAt: '2026-09-19T13:00:00.123Z' });
    expect(JSON.stringify(visitor)).not.toContain(browserId);
    expect(JSON.stringify(visitor)).not.toContain(visitorId);
  });

  it('additively upgrades a pre-target table and runs the administrator SQL repeatedly on MySQL 8', async () => {
    const legacy = 'analytics_target_legacy_' + randomBytes(4).toString('hex');
    const schema = ANALYTICS_EVENT_SCHEMA_SQL.split('\n').filter(line => !['target', 'visitorHash', 'identityHash', 'identityScope', 'clientIp', 'pageUrl', 'IDX_analytics_event_identity'].some(name => line.includes('`' + name + '`'))).join('\n').replaceAll('analytics_events', legacy);
    const adapter = { query: async (sql: string, parameters?: unknown[]): Promise<any> => {
      const [rows] = await pool.query(sql.replaceAll('analytics_events', legacy).replaceAll('analytics_event_budgets', 'analytics_event_budgets' + suffix), parameters?.map(value => value === 'analytics_events' ? legacy : value === 'analytics_event_budgets' ? 'analytics_event_budgets' + suffix : value));
      return rows;
    } };
    await pool.query(schema);
    try {
      await write('legacy-target', 'outbound', randomUUID(), 1, 1, 'event').pending;
      const columns = ['project', 'eventHash', 'sessionHash', 'sequence', 'day', 'occurredAt', 'type', 'eventName', 'path', 'referrer', 'country', 'region', 'city', 'operator', 'device', 'browser', 'os', 'language'].map(column => '`' + column + '`').join(',');
      await pool.query(`INSERT INTO \`${legacy}\` (${columns}) SELECT ${columns} FROM \`analytics_events${suffix}\` WHERE project = 'legacy-target'`);
      await migrateAnalyticsBehavior(adapter); await migrateAnalyticsBehavior(adapter); await assertAnalyticsBehaviorSchema(adapter);
      const [rows] = await pool.query<mysql.RowDataPacket[]>(`SELECT target,eventName FROM \`${legacy}\``);
      expect(rows).toMatchObject([{ target: '', eventName: 'outbound' }]);
      await pool.query(`ALTER TABLE \`${legacy}\` DROP COLUMN target`);
      const sql = ['2026-09-13-analytics-event-target.sql', '2026-09-16-analytics-identity.sql'].map(file => readFileSync(new URL('../docs/sql/' + file, import.meta.url), 'utf8')).join('\n').replaceAll('analytics_events', legacy);
      const connection = await pool.getConnection();
      try { for (let attempt = 0; attempt < 2; attempt++) for (const statement of sql.split(';').map(value => value.trim()).filter(Boolean)) await connection.query(statement); }
      finally { connection.release(); }
      await assertAnalyticsBehaviorSchema(adapter);
      const [after] = await pool.query<mysql.RowDataPacket[]>(`SELECT target,eventName FROM \`${legacy}\``);
      expect(after).toMatchObject([{ target: '', eventName: 'outbound' }]);
    } finally { await pool.query(`DROP TABLE IF EXISTS \`${legacy}\``); }
  });

  it('orders delayed arrivals by sequence, excludes bots, and never reuses a repeated step', async () => {
    const sessionId = randomUUID();
    await write('order', '/download', sessionId, 3, 2).pending;
    await write('order', '/', sessionId, 1, 0).pending;
    await write('order', '/', sessionId, 2, 0).pending;
    await write('order', '/', randomUUID(), 1, 0, 'pageview', {}, { ...UNKNOWN_DIMENSIONS, device: 'bot', browser: 'bot' }).pending;
    const result = await service.behavior(scope('order'), NOW);
    expect(result.coverage.botEventsExcluded).toBe(1);
    expect(result.totals.pageViews).toBe(3);
    expect((await service.dashboard(scope('order'), NOW)).metrics.pageViews).toBe(4);
    expect((await service.funnel({ ...scope('order'), steps: [path('/'), path('/'), path('/download')], windowMinutes: 30 }, NOW)).steps.map(step => step.visits)).toEqual([1, 1, 1]);
    expect((await service.funnel({ ...scope('order'), steps: [path('/'), path('/'), path('/')], windowMinutes: 30 }, NOW)).steps.map(step => step.visits)).toEqual([1, 1, 0]);
  });

  it('reports zero matches safely and excludes an incomplete sequence from journeys and funnels', async () => {
    const id = randomUUID(); await write('missing', '/', id, 1).pending; await write('missing', '/docs', id, 3).pending;
    const result = await service.behavior(scope('missing'), NOW);
    expect(result.coverage.incompleteVisits).toBe(1); expect(result.journeys).toEqual([]);
    expect((await service.funnel({ ...scope('missing'), steps: [path('/'), path('/docs')], windowMinutes: 30 }, NOW)).steps).toEqual([{ ...path('/'), visits: 0, dropped: 0 }, { ...path('/docs'), visits: 0, dropped: 0 }]);
    expect((await service.behavior(scope('missing', { country: 'CN' }), NOW)).totals.visits).toBe(0);
  });

  it('atomically enforces daily capacity and flags rejected coverage without counting retries', async () => {
    await query('INSERT INTO `analytics_event_budgets` (`project`,`day`,`storedEvents`,`firstEventAt`) VALUES (?,?,?,?)', ['cap', '2026-09-12', BEHAVIOR_DAILY_EVENT_LIMIT - 1, NOW.getTime()]);
    const candidates = Array.from({ length: 8 }, () => write('cap', '/', randomUUID(), 1));
    const results = await Promise.allSettled(candidates.map(candidate => candidate.pending));
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1);
    expect(results.filter(result => result.status === 'rejected').every(result => result.status === 'rejected' && result.reason instanceof BehaviorCapacityError)).toBe(true);
    const accepted = candidates[results.findIndex(result => result.status === 'fulfilled')];
    await service.record('cap', '/', 'github.com', NOW, UNKNOWN_DIMENSIONS, undefined, accepted.event);
    expect((await service.summary('cap', 7, NOW)).totalPageViews).toBe(1);
    expect((await service.behavior(scope('cap'), NOW)).coverage.captureLimited).toBe(true);
  });

  it('honors Beijing date boundaries, client timestamp day and the 90-day event retention cutoff', async () => {
    const event: BehaviorEvent = { sessionId: randomUUID(), eventId: randomUUID(), sequence: 1, timestamp: Date.parse('2026-09-11T23:59:59Z'), type: 'pageview' };
    await service.record('clock-boundary', '/', 'direct', new Date('2026-09-12T00:00:01Z'), UNKNOWN_DIMENSIONS, undefined, event);
    expect((await service.behavior(scope('clock-boundary'), NOW)).totals.pageViews).toBe(1);
    expect((await query('SELECT DATE_FORMAT(`day`,"%Y-%m-%d") AS `day` FROM `analytics_events` WHERE `project` = ?', ['clock-boundary']))[0].day).toBe('2026-09-11');
    const old = { ...event, sessionId: randomUUID(), eventId: randomUUID(), timestamp: Date.parse('2026-06-14T12:00:00Z') };
    await service.record('expired', '/', 'direct', new Date(old.timestamp), UNKNOWN_DIMENSIONS, undefined, old);
    await service.record('cleanup', '/', 'direct', new Date(NOW.getTime() + 4 * 3600000));
    expect(await query('SELECT `eventHash` FROM `analytics_events` WHERE `project` = ?', ['expired'])).toEqual([]);
    expect(await query('SELECT `storedEvents` FROM `analytics_event_budgets` WHERE `project` = ?', ['expired'])).toEqual([]);
  });

  it('queries more than twenty historical browsers with server activity/search pagination and exact-ID cross-project counts', async () => {
    const identities = Array.from({ length: 30 }, () => randomUUID());
    const sessions = Array.from({ length: 30 }, () => randomUUID());
    for (let index = 0; index < 30; index++) await write('directory-history', index ? `/page-${index}` : '/older-page', sessions[index], 1, index, 'pageview', { browserId: identities[index], sharedDomain: 'example.test' }).pending;
    await write('directory-history', '/docs', sessions[0], 2, 1, 'pageview', { browserId: identities[0], sharedDomain: 'example.test' }).pending;
    await write('directory-history', 'download', sessions[0], 3, 2, 'event', { browserId: identities[0], sharedDomain: 'example.test', target: 'https://downloads.example.test/archive.dmg' }).pending;
    await write('directory-history', '/return', randomUUID(), 1, 60, 'pageview', { browserId: identities[0], sharedDomain: 'example.test' }).pending;
    const directoryScope = (extra: Record<string, string> = {}) => parseBrowserDirectoryQuery({ ...scope('directory-history').filters, from: '2026-09-12', to: '2026-09-12', ...extra }, NOW);
    const first = await service.browserDirectory(directoryScope({ limit: '25' }), NOW);
    expect(first.totals).toMatchObject({ browsers: 30, visits: 31, pageViews: 32, events: 1, repeatBrowsers: 1, multiPageBrowsers: 1, downloadBrowsers: 1, downloadClicks: 1 });
    expect(first.browsers).toHaveLength(25);
    const second = await service.browserDirectory(directoryScope({ offset: '25', limit: '25' }), NOW);
    expect(second.pagination.matched).toBe(30); expect(second.browsers).toHaveLength(5); expect(second.totals).toEqual(first.totals);
    const selected = await service.browserDirectory(directoryScope({ search: 'older-page', activity: 'download' }), NOW);
    expect(selected.pagination.matched).toBe(1); expect(selected.browsers[0]).toMatchObject({ visits: 2, pageViews: 3, downloadClicks: 1 });
    expect(selected.totals).toEqual(first.totals);
    for (const sort of ['visits', 'pageviews', 'downloads']) {
      const sorted = await service.browserDirectory(directoryScope({ sort, limit: '25' }), NOW);
      expect(sorted.pagination.sort).toBe(sort);
      expect(sorted.browsers[0].visitorId).toBe(selected.browsers[0].visitorId);
    }
    const selectedSession = (await query('SELECT `sessionHash` FROM `analytics_events` WHERE `project` = ? AND `path` = ?', ['directory-history', '/older-page']))[0].sessionHash;
    await query('UPDATE `analytics_events` SET `clientIp` = ?, `clientIpSource` = ? WHERE `project` = ? AND `sessionHash` = ?', ['192.0.2.10', 'aliyun-cdn', 'directory-history', selectedSession]);
    expect((await service.browserDirectory(directoryScope({ search: '192.0.2.10' }), NOW)).pagination.matched).toBe(1);
    await query('UPDATE `analytics_events` SET `clientIpSource` = ? WHERE `project` = ? AND `clientIp` = ?', ['cdn-node', 'directory-history', '192.0.2.10']);
    expect((await service.browserDirectory(directoryScope({ search: '192.0.2.10' }), NOW)).pagination.matched).toBe(0);
    await write('directory-cross-site', '/cross-site', randomUUID(), 1, 65, 'pageview', { browserId: identities[0], sharedDomain: 'example.test' }).pending;
    const fullId = 'shared:' + createHash('sha256').update(JSON.stringify(['shared', 'example.test', identities[0]])).digest('hex');
    const cross = await service.browserDirectory(parseBrowserDirectoryQuery({ from: '2026-09-12', to: '2026-09-12', search: fullId }, NOW), NOW);
    expect(cross.pagination.matched).toBe(1);
    expect(cross.browsers[0]).toMatchObject({ visitorId: fullId, visits: 3, projects: ['directory-cross-site', 'directory-history'] });
  });

  it('keeps full-ID sorting ties stable for every server sort', async () => {
    const project = 'directory-sort-ties';
    const identities = [randomUUID(), randomUUID(), randomUUID()];
    for (const browserId of identities) await write(project, '/', randomUUID(), 1, 0, 'pageview', { browserId, sharedDomain: 'example.test' }).pending;
    const expected = identities.map(id => 'shared:' + createHash('sha256').update(JSON.stringify(['shared', 'example.test', id])).digest('hex')).sort();
    for (const sort of ['recent', 'visits', 'pageviews', 'downloads']) {
      const result = await service.browserDirectory(parseBrowserDirectoryQuery({ project, from: '2026-09-12', to: '2026-09-12', sort }, NOW), NOW);
      expect(result.browsers.map(browser => browser.visitorId)).toEqual(expected);
      expect(result.pagination.sort).toBe(sort);
    }
  });

  it('reads all large-session batches, finds old evidence, and excludes bots without correlated scans', async () => {
    const project = 'directory-volume';
    const identity = randomUUID(); const session = randomUUID();
    const seed = write(project, '/oldest', session, 1, 0, 'pageview', { browserId: identity, sharedDomain: 'example.test', timestamp: NOW.getTime() - 86400000 });
    await seed.pending;
    const template = (await query('SELECT * FROM `analytics_events` WHERE `project` = ?', [project]))[0];
    const columns = Object.keys(template);
    for (let start = 0; start < 20000; start += 500) {
      const rows = Array.from({ length: 500 }, (_, offset) => {
        const index = start + offset;
        return { ...template, eventHash: createHash('sha256').update(`directory-volume-${index}`).digest('hex'), sequence: index + 2, day: '2026-09-12', occurredAt: NOW.getTime() + index, path: `/volume-${index}` };
      });
      await query(`INSERT INTO \`analytics_events\` (${columns.map(column => '\`' + column + '\`').join(',')}) VALUES ${rows.map(() => '(' + columns.map(() => '?').join(',') + ')').join(',')}`, rows.flatMap(row => columns.map(column => row[column])));
    }
    const captured: { sql: string; parameters?: unknown[] }[] = [];
    const adapter = { query: async (sql: string, parameters?: unknown[]) => { captured.push({ sql, parameters }); return query(sql, parameters); } };
    const directoryScope = parseBrowserDirectoryQuery({ project, from: '2026-09-11', to: '2026-09-12' }, NOW);
    const startedAt = Date.now();
    const result = await readBrowserDirectory(adapter, directoryScope, NOW);
    expect(Date.now() - startedAt).toBeLessThan(30000);
    expect(result.coverage).toMatchObject({ eventLimit: null, scannedEvents: 20001, truncated: false, partialVisits: 0 });
    expect(result.browsers[0]).toMatchObject({ pageViews: 20001, partialVisits: 0, recentVisit: { totalSteps: 20001, partial: false } });
    expect(result.browsers[0].recentVisit.trail.length).toBeLessThanOrEqual(5);
    const statement = captured.find(item => item.sql.startsWith('SELECT *'))!;
    const plan = await query('EXPLAIN ' + statement.sql, statement.parameters);
    expect(plan.some((row: { select_type: string }) => row.select_type.includes('DEPENDENT'))).toBe(false);
    expect(plan.some((row: { possible_keys?: string }) => row.possible_keys?.includes('IDX_analytics_event_range'))).toBe(true);
    expect(captured.filter(item => item.sql.startsWith('SELECT *'))).toHaveLength(21);
    await query('UPDATE `analytics_events` SET `country` = ? WHERE `project` = ? AND `sequence` = 1', ['CN', project]);
    expect((await readBrowserDirectory(adapter, { ...directoryScope, filters: { project, path: '/oldest', country: 'ZZ' } }, NOW)).totals.visits).toBe(0);
    expect((await readBrowserDirectory(adapter, { ...directoryScope, filters: { project, path: '/oldest', country: 'CN' } }, NOW)).totals.pageViews).toBe(20001);
    const oldest = await readBrowserDirectory(adapter, { ...directoryScope, search: '/oldest' }, NOW);
    expect(oldest.pagination.matched).toBe(1);
    expect(oldest.browsers[0].pageViews).toBe(20001);
    captured.length = 0;
    await readBrowserDirectory(adapter, parseBrowserDirectoryQuery({ from: '2026-09-11', to: '2026-09-12' }, NOW), NOW);
    const globalStatement = captured.find(item => item.sql.startsWith('SELECT *'))!;
    const globalPlan = await query('EXPLAIN ' + globalStatement.sql, globalStatement.parameters);
    expect(globalPlan.some((row: { select_type: string }) => row.select_type.includes('DEPENDENT'))).toBe(false);
    expect(globalPlan.some((row: { possible_keys?: string }) => row.possible_keys?.includes('IDX_analytics_event_retention'))).toBe(true);
    await query("UPDATE `analytics_events` SET `device` = 'bot' WHERE `project` = ? AND `sequence` = 20001", [project]);
    const bots = await readBrowserDirectory({ query }, directoryScope, NOW);
    expect(bots.browsers).toEqual([]); expect(bots.coverage.botEventsExcluded).toBe(20001);
  }, 60000);

  it('keeps one snapshot when a writer appends during a multi-batch read', async () => {
    const project = 'directory-snapshot';
    await write(project, '/first', randomUUID(), 1, 0, 'pageview', { browserId: randomUUID(), sharedDomain: 'example.test' }).pending;
    await query('UPDATE `analytics_events` SET `sessionHash` = ? WHERE `project` = ?', ['1'.repeat(64), project]);
    const template = (await query('SELECT * FROM `analytics_events` WHERE `project` = ?', [project]))[0];
    const columns = Object.keys(template);
    const rows = Array.from({ length: BROWSER_DIRECTORY_BATCH_SIZE - 1 }, (_, index) => ({ ...template, eventHash: createHash('sha256').update(`snapshot-${index}`).digest('hex'), sequence: index + 2, occurredAt: NOW.getTime() + index, path: '/continued' }));
    await query(`INSERT INTO \`analytics_events\` (${columns.map(column => '\`' + column + '\`').join(',')}) VALUES ${rows.map(() => '(' + columns.map(() => '?').join(',') + ')').join(',')}`, rows.flatMap(row => columns.map(column => row[column])));
    const tail = { ...template, eventHash: 'e'.repeat(64), sessionHash: 'f'.repeat(64), sequence: 1, occurredAt: NOW.getTime() + 20000, path: '/tail' };
    await query(`INSERT INTO \`analytics_events\` (${columns.map(column => '\`' + column + '\`').join(',')}) VALUES (${columns.map(() => '?').join(',')})`, columns.map(column => tail[column]));
    const connection = await pool.getConnection();
    let appended = false;
    try {
      await connection.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
      await connection.beginTransaction();
      const adapter = { query: async (sql: string, parameters?: unknown[]) => {
        const [result] = await connection.query(rewrite(sql), parameters);
        if (sql.startsWith('SELECT *') && !appended) {
          appended = true;
          const added = { ...template, eventHash: 'f'.repeat(64), sessionHash: '8'.repeat(64), sequence: 1, occurredAt: NOW.getTime() + 10000, path: '/concurrent' };
          await query(`INSERT INTO \`analytics_events\` (${columns.map(column => '\`' + column + '\`').join(',')}) VALUES (${columns.map(() => '?').join(',')})`, columns.map(column => added[column]));
        }
        return result;
      } };
      const result = await readBrowserDirectory(adapter, parseBrowserDirectoryQuery({ project, from: '2026-09-12', to: '2026-09-12' }, NOW), NOW);
      expect(result.coverage.scannedEvents).toBe(BROWSER_DIRECTORY_BATCH_SIZE + 1);
      expect(result.totals).toMatchObject({ visits: 2, pageViews: BROWSER_DIRECTORY_BATCH_SIZE + 1 });
      await connection.commit();
    } catch (error) { await connection.rollback(); throw error; }
    finally { connection.release(); }
    expect((await query('SELECT COUNT(*) AS `count` FROM `analytics_events` WHERE `project` = ?', [project]))[0].count).toBe(BROWSER_DIRECTORY_BATCH_SIZE + 2);
  });

  it('applies Beijing midnight directory bounds and suppresses historical CDN-node dimension matches', async () => {
    const project = 'directory-midnight';
    const times = ['2026-09-11T15:59:59Z', '2026-09-11T16:00:00Z', '2026-09-12T15:59:59Z', '2026-09-12T16:00:00Z'];
    for (const value of times) await write(project, '/', randomUUID(), 1, 0, 'pageview', { timestamp: Date.parse(value) }).pending;
    const result = await service.browserDirectory(parseBrowserDirectoryQuery({ project, from: '2026-09-12', to: '2026-09-12' }, NOW), NOW);
    expect(result.totals).toMatchObject({ browsers: 1, visits: 2, pageViews: 2 });
    expect(result.browsers[0]).toMatchObject({ firstEventAt: '2026-09-11T16:00:00.000Z', lastEventAt: '2026-09-12T15:59:59.000Z' });
    const cdn = 'directory-cdn';
    await write(cdn, '/', randomUUID(), 1, 0, 'pageview', { clientIpSource: 'cdn-node' }, { ...UNKNOWN_DIMENSIONS, country: 'CN', city: 'Shenzhen' }).pending;
    const filtered = await service.browserDirectory(parseBrowserDirectoryQuery({ project: cdn, from: '2026-09-12', to: '2026-09-12', country: 'CN' }, NOW), NOW);
    expect(filtered.totals.browsers).toBe(0);
  });
});
