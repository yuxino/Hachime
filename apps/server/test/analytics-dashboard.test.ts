import express from 'express';
import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
vi.mock('../src/config/database', () => ({ ensureDataSourceInitialized: vi.fn() }));
vi.mock('../src/config/env', () => ({ getEnvironment: () => ({ analyticsEnabled: true }) }));
vi.mock('../src/analytics/enrichment', () => ({ enrichAnalyticsRequest: vi.fn(), getAnalyticsGeoStatus: async () => ({ configured: false, available: false }), getAnalyticsAsnStatus: async () => ({ configured: false, available: false }) }));
import { parseDashboardQuery, emptyDashboard, readDashboard } from '../src/analytics/dashboard';
import { parseAttributionQuery, readAttribution } from '../src/analytics/attribution';
import { createAnalyticsRouter } from '../src/analytics/routes';
import { createControlPlaneAuth } from '../src/middleware/control-plane-auth';
import { AnalyticsService } from '../src/analytics/service';
import { ANALYTICS_BUCKET_SCHEMA_SQL, ANALYTICS_BUCKET_ENRICHMENT_ALTERS, assertAnalyticsDashboardSchema, migrateAnalyticsDashboard } from '../src/migrations/analytics-dashboard';
const NOW = new Date('2026-09-07T12:00:00Z');

describe('analytics dashboard ranges and filters', () => {
  it('defaults to 7 UTC dates and aligns the previous period', () => {
    const query = parseDashboardQuery({}, NOW);
    expect(query).toEqual({ from: '2026-09-01', to: '2026-09-07', filters: {} });
    const result = emptyDashboard(query, true, NOW);
    expect(result.previousRange).toEqual({ from: '2026-08-25', to: '2026-08-31' });
    expect(result.daily).toHaveLength(7);
    expect(result.hours).toHaveLength(24);
    expect(result.coverage.comparisonComplete).toBe(true);
    expect(result.excludedProjects).toEqual(['mofu']);
  });
  it.each([
    { from: '2026-02-30' }, { from: '2026-09-08' }, { from: '2026-09-07', to: '2026-09-01' },
    { from: '2026-06-09', to: '2026-09-07' }, { from: ['2026-09-01'] }, { country: ['US', 'CN'] },
    { unexpected: 'value' }, { project: '../admin' }, { path: '/docs?token=secret' },
  ])('rejects malformed or unbounded query %j', (input) => {
    expect(() => parseDashboardQuery(input, NOW)).toThrow();
  });
  it('does not show a fabricated growth rate when the comparison exceeds retention', () => {
    const query = parseDashboardQuery({ from: '2026-06-10', to: '2026-09-07' }, NOW);
    const result = emptyDashboard(query, true, NOW);
    expect(result.coverage.comparisonComplete).toBe(false);
    expect(result.metrics.changePercent).toBeNull();
  });
  it('combines exact filters with parameters in one consistent SQL statement', async () => {
    const query = parseDashboardQuery({ project: 'site', from: '2026-09-01', to: '2026-09-07', path: '/docs', country: 'CN', device: 'mobile' }, NOW);
    const database = { query: vi.fn().mockResolvedValue([
      { kind: 'metric', value: 'pageViews', pageViews: '12' },
      { kind: 'metric', value: 'previousPageViews', pageViews: '8' },
      { kind: 'metric', value: 'activeProjects', pageViews: '1' },
      { kind: 'metric', value: 'knownCountries', pageViews: '1' },
      { kind: 'daily', value: '2026-09-01', pageViews: '12' },
      { kind: 'previous', value: '2026-08-25', pageViews: '8' },
      { kind: 'hours', value: '12', pageViews: '12' },
      { kind: 'countries', value: 'CN', pageViews: '12' },
      { kind: 'coverage', value: 'geoPageViews', pageViews: '12' },
    ]) };
    const result = await readDashboard(database, query, NOW);
    expect(database.query).toHaveBeenCalledTimes(1);
    const [sql, parameters] = database.query.mock.calls[0];
    expect(sql).toContain('WITH bounds AS');
    expect(sql).toContain('scope AS (SELECT * FROM localized WHERE `day` BETWEEN (SELECT rangeFrom FROM bounds) AND (SELECT rangeTo FROM bounds) AND `project` = ?)');
    expect(sql).toContain("filtered AS (SELECT *, CASE WHEN isOverflow = 1 THEN 'unclassified' WHEN device = 'bot' OR browser = 'bot' THEN 'bots' ELSE 'nonBots' END trafficClass FROM scope WHERE `path` = ? AND `country` = ? AND `device` = ?)");
    expect(sql).not.toContain('/docs');
    expect(parameters).toEqual(['2026-09-01', '2026-08-25', '2026-09-07', 'site', '/docs', 'CN', 'mobile']);
    expect(result.metrics.changePercent).toBe(50);
    expect(result.daily[0]).toEqual({ date: '2026-09-01', pageViews: 12, previousPageViews: 8, uniqueVisitors: null, previousUniqueVisitors: null });
    expect(result.hours[12].pageViews).toBe(12);
    expect(result.breakdowns.countries).toEqual([{ value: 'CN', pageViews: 12 }]);
  });
  it('keeps scope overflow visible under exact filters without inflating accurate PV', async () => {
    const query = parseDashboardQuery({ project: 'site', path: '/docs', country: 'CN' }, NOW);
    const database = { query: vi.fn().mockResolvedValue([
      { kind: 'metric', value: 'pageViews', pageViews: '2' },
      { kind: 'coverage', value: 'overflowPageViews', pageViews: '0' },
      { kind: 'coverage', value: 'scopeOverflowPageViews', pageViews: '8' },
    ]) };
    const result = await readDashboard(database, query, NOW);
    expect(result.metrics.pageViews).toBe(2);
    expect(result.coverage.overflowPageViews).toBe(0);
    expect(result.coverage.scopeOverflowPageViews).toBe(8);
    expect(database.query).toHaveBeenCalledTimes(1);
    expect(database.query.mock.calls[0][0]).toContain("'scopeOverflowPageViews', COALESCE(SUM(pageViews),0) FROM scope WHERE");
  });
  it('ranks UV independently of PV and preserves missing and partial visitor coverage', async () => {
    const query = parseDashboardQuery({ breakdownMetric: 'uv', country: 'CN' }, NOW);
    expect(query).toMatchObject({ breakdownMetric: 'uv', filters: { country: 'CN' } });
    for (const breakdownMetric of ['visits', '', ['uv']]) expect(() => parseDashboardQuery({ breakdownMetric }, NOW)).toThrow();
    const database = { query: vi.fn().mockResolvedValue([
      { kind: 'pages', value: '/repeat', pageViews: 100, identifiedPageViews: 100, uniqueVisitors: 1 },
      { kind: 'pages', value: '/new', pageViews: 4, identifiedPageViews: 3, uniqueVisitors: 3 },
      { kind: 'pages', value: '/old', pageViews: 50, identifiedPageViews: 0, uniqueVisitors: null },
      { kind: 'hours', value: '12', pageViews: 154 },
      { kind: 'hoursUv', value: '12', pageViews: 3 },
      { kind: 'hoursIdentified', value: '12', pageViews: 103 },
    ]) };
    const result = await readDashboard(database, query, NOW);
    expect(result.breakdownMetric).toBe('uv');
    expect(result.excludedProjects).toEqual(['mofu']);
    expect(result.breakdowns.pages).toEqual([
      { value: '/new', pageViews: 4, uniqueVisitors: 3, identifiedPageViews: 3, uvComplete: false },
      { value: '/repeat', pageViews: 100, uniqueVisitors: 1, identifiedPageViews: 100, uvComplete: true },
      { value: '/old', pageViews: 50, uniqueVisitors: null, identifiedPageViews: 0, uvComplete: false },
    ]);
    expect(result.hours[12]).toEqual({ hour: 12, pageViews: 154, uniqueVisitors: 3, identifiedPageViews: 103, uvComplete: false });
    expect(result.hours[0]).toEqual({ hour: 0, pageViews: 0, uniqueVisitors: 0, identifiedPageViews: 0, uvComplete: true });
    expect(database.query).toHaveBeenCalledOnce();
  });
  it('excludes Hachime in the shared default SQL scope but allows an explicit project query', async () => {
    const database = { query: vi.fn().mockResolvedValue([]) };
    const result = await readDashboard(database, parseDashboardQuery({ path: '/docs' }, NOW), NOW);
    expect(result.excludedProjects).toEqual(['mofu']);
    expect(database.query.mock.calls[0][0]).toContain('scope AS (SELECT * FROM localized WHERE `day` BETWEEN (SELECT rangeFrom FROM bounds) AND (SELECT rangeTo FROM bounds) AND `project` NOT IN (?))');
    expect(database.query.mock.calls[0][1]).toEqual(['2026-09-01', '2026-08-25', '2026-09-07', 'mofu', '/docs']);
    database.query.mockClear();
    const explicit = await readDashboard(database, parseDashboardQuery({ project: 'mofu' }, NOW), NOW);
    expect(explicit.excludedProjects).toEqual([]);
    expect(database.query.mock.calls[0][0]).toContain('scope AS (SELECT * FROM localized WHERE `day` BETWEEN (SELECT rangeFrom FROM bounds) AND (SELECT rangeTo FROM bounds) AND `project` = ?)');
    expect(database.query.mock.calls[0][0]).not.toContain('NOT IN (?)');
    expect(database.query.mock.calls[0][1]).toEqual(['2026-09-01', '2026-08-25', '2026-09-07', 'mofu']);
  });
  it.each([
    { pageViews: 0, identified: 0, count: 0, expected: 0, complete: true },
    { pageViews: 7, identified: 0, count: 0, expected: null, complete: false },
    { pageViews: 7, identified: 4, count: 2, expected: 2, complete: false },
    { pageViews: 7, identified: 7, count: 2, expected: 2, complete: true },
  ])('distinguishes absent, partial and complete UV coverage: %j', async ({ pageViews, identified, count, expected, complete }) => {
    const database = { query: vi.fn().mockResolvedValue([
      { kind: 'metric', value: 'pageViews', pageViews },
      { kind: 'metric', value: 'uniqueVisitors', pageViews: count },
      { kind: 'coverage', value: 'identifiedPageViews', pageViews: identified },
      { kind: 'daily', value: '2026-09-07', pageViews },
      { kind: 'dailyUv', value: '2026-09-07', pageViews: count },
      { kind: 'dailyIdentified', value: '2026-09-07', pageViews: identified },
    ]) };
    const result = await readDashboard(database, parseDashboardQuery({ project: 'site' }, NOW), NOW);
    expect(result.metrics.uniqueVisitors).toBe(expected);
    expect(result.daily[6].uniqueVisitors).toBe(expected);
    expect(result.coverage).toMatchObject({ identifiedPageViews: identified, uvComplete: complete });
    expect(result.metrics.previousUniqueVisitors).toBe(0);
    expect(result.coverage.previousUvComplete).toBe(true);
    expect(database.query).toHaveBeenCalledOnce();
    const [sql] = database.query.mock.calls[0];
    expect(sql).toContain('COUNT(DISTINCT project,visitorHash) FROM matched_visitors');
    expect(sql).toContain('FROM filtered JOIN analytics_visitors visitors ON visitors.project = filtered.project AND visitors.day = filtered.utcDay AND visitors.bucketHash = filtered.bucketHash');
  });
  it('keeps period UV independent of the daily sum and reports incomplete retained comparison', async () => {
    const database = { query: vi.fn().mockResolvedValue([
      { kind: 'metric', value: 'pageViews', pageViews: 6 }, { kind: 'metric', value: 'uniqueVisitors', pageViews: 2 },
      { kind: 'coverage', value: 'identifiedPageViews', pageViews: 6 },
      { kind: 'daily', value: '2026-09-06', pageViews: 3 }, { kind: 'daily', value: '2026-09-07', pageViews: 3 },
      { kind: 'dailyIdentified', value: '2026-09-06', pageViews: 3 }, { kind: 'dailyIdentified', value: '2026-09-07', pageViews: 3 },
      { kind: 'dailyUv', value: '2026-09-06', pageViews: 2 }, { kind: 'dailyUv', value: '2026-09-07', pageViews: 2 },
      { kind: 'metric', value: 'previousPageViews', pageViews: 4 }, { kind: 'metric', value: 'previousUniqueVisitors', pageViews: 1 },
      { kind: 'coverage', value: 'previousIdentifiedPageViews', pageViews: 4 },
    ]) };
    const result = await readDashboard(database, parseDashboardQuery({ from: '2026-07-10', to: '2026-09-07' }, NOW), NOW);
    expect(result.metrics).toMatchObject({ pageViews: 6, uniqueVisitors: 2, previousUniqueVisitors: 1 });
    expect(result.daily.slice(-2).map(day => day.uniqueVisitors)).toEqual([2, 2]);
    expect(result.coverage).toMatchObject({ uvComplete: true, previousIdentifiedPageViews: 4, previousUvComplete: false, comparisonComplete: false });
  });
  it('binds city and network organization as exact joint filters and returns their rankings', async () => {
    const query = parseDashboardQuery({ country: 'CN', region: 'CN-BJ', city: '北京市', operator: 'China Mobile' }, NOW);
    const database = { query: vi.fn().mockResolvedValue([
      { kind: 'cities', value: '北京市', pageViews: '3' },
      { kind: 'operators', value: 'China Mobile', pageViews: '3' },
    ]) };
    const result = await readDashboard(database, query, NOW);
    expect(result.breakdowns.cities).toEqual([{ value: '北京市', pageViews: 3 }]);
    expect(result.breakdowns.operators).toEqual([{ value: 'China Mobile', pageViews: 3 }]);
    expect(database.query.mock.calls[0][0]).toContain('`country` = ? AND `region` = ? AND `city` = ? AND `operator` = ?');
    expect(database.query.mock.calls[0][1].slice(-4)).toEqual(['CN', 'CN-BJ', '北京市', 'China Mobile']);
    expect(() => parseDashboardQuery({ city: ['北京市', '上海市'] }, NOW)).toThrow();
    expect(() => parseDashboardQuery({ operator: 'x'.repeat(129) }, NOW)).toThrow();
  });
});

describe('dashboard HTTP authorization', () => {
  const service = { attribution: vi.fn().mockResolvedValue({ enabled: true }), record: vi.fn(), summary: vi.fn(), dashboard: vi.fn().mockResolvedValue({ enabled: true }), projectTrends: vi.fn() };
  function app(enabled = true) {
    const app = express();
    app.use(createControlPlaneAuth({ adminToken: 'admin-secret', releaseToken: 'release-secret', adminAuthEnabled: true }));
    app.use('/api/v1/analytics', createAnalyticsRouter({ enabled: () => enabled, service, resolveProject: async () => 'site', canAccessProject: async () => true }));
    return app;
  }
  it('protects aggregate attribution and validates download scope before reading events', async () => {
    const endpoint = '/api/v1/analytics/attribution';
    const admin = (suffix = '', enabled = true) => request(app(enabled)).get(endpoint + suffix).set('Authorization', 'Bearer admin-secret');
    await request(app()).get(endpoint).expect(401);
    await request(app()).get(endpoint).set('Authorization', 'Bearer release-secret').expect(403);
    for (const query of ['?event=one&event=two', '?event=bad%3F', '?event=x&target=package', '?event=download&target=other']) {
      await admin(query).expect(400);
    }
    const disabled = await admin('', false).expect(200);
    expect(disabled.body.data.enabled).toBe(false);
    expect(service.attribution).not.toHaveBeenCalled();
    const result = await admin('?project=demo&event=download&target=package').expect(200);
    expect(result.headers['cache-control']).toContain('no-store');
    expect(service.attribution).toHaveBeenCalledWith(expect.objectContaining({ filters: { project: 'demo' }, event: 'download', packages: true }));
  });
  it('distinguishes missing event tables from an actual database error', async () => {
    const scope = parseAttributionQuery({}, NOW);
    const query = vi.fn().mockRejectedValueOnce({ code: 'ER_NO_SUCH_TABLE' }).mockRejectedValueOnce({ code: 'ER_BAD_FIELD_ERROR' }).mockRejectedValueOnce({ code: 'ETIMEDOUT' });
    for (let i = 0; i < 2; i++) {
      await expect(readAttribution({ query }, scope)).resolves.toMatchObject({ enabled: false, unavailableReason: 'schema' });
    }
    await expect(readAttribution({ query }, scope)).rejects.toMatchObject({ code: 'ETIMEDOUT' });
  });
  it('requires admin before accepting filters or returning dimensions', async () => {
    await request(app()).get('/api/v1/analytics/dashboard').expect(401);
    await request(app()).get('/api/v1/analytics/dashboard').set('Authorization', 'Bearer release-secret').expect(403);
    expect(service.dashboard).not.toHaveBeenCalled();
    const result = await request(app()).get('/api/v1/analytics/dashboard?country=CN').set('Authorization', 'Bearer admin-secret').expect(200);
    expect(result.headers['cache-control']).toContain('no-store');
    expect(result.body.data.geography).toEqual({ configured: false, available: false });
    expect(result.body.data.network).toEqual({ configured: false, available: false });
    expect(service.dashboard).toHaveBeenCalledWith(expect.objectContaining({ filters: { country: 'CN' } }));
    await request(app()).get('/api/v1/analytics/dashboard?project[]=site').set('Authorization', 'Bearer admin-secret').expect(400);
  });
  it('returns disabled zero values without database queries', async () => {
    service.dashboard.mockClear();
    const result = await request(app(false)).get('/api/v1/analytics/dashboard').set('Authorization', 'Bearer admin-secret').expect(200);
    expect(result.body.data.enabled).toBe(false);
    expect(result.body.data.metrics.pageViews).toBe(0);
    expect(result.body.data.excludedProjects).toEqual(['mofu']);
    expect(service.dashboard).not.toHaveBeenCalled();
  });
});

describe('joint aggregate budget and migration', () => {
  it('reuses pre-city bucket identity when both new dimensions are unknown', async () => {
    const query = vi.fn().mockResolvedValue([]);
    const database = { query, transaction: vi.fn(async (work) => work({ query })) };
    await new AnalyticsService(async () => database).record('site', '/legacy', 'direct', NOW);
    const joint = query.mock.calls.find(([sql]) => sql.startsWith('INSERT INTO `analytics_buckets`'));
    const oldHash = createHash('sha256').update(JSON.stringify([12, '/legacy', 'direct', 'ZZ', 'unknown', 'unknown', 'unknown', 'unknown', 'unknown'])).digest('hex');
    expect(joint?.[1][3]).toBe(oldHash);
  });
  it('holds the old total lock while dual-writing the bounded joint bucket', async () => {
    const query = vi.fn(async (sql: string) => sql.includes('FROM `analytics_buckets`') && sql.startsWith('SELECT') ? [{ count: 2000, existing: 0 }] : []);
    const database = { query, transaction: vi.fn(async (work) => work({ query })) };
    await new AnalyticsService(async () => database).record('site', '/docs', 'direct', NOW, { country: 'CN', region: 'CN-BJ', city: '北京市', operator: 'China Mobile', device: 'mobile', browser: 'safari', os: 'ios', language: 'zh' });
    expect(query.mock.calls[0][0]).toContain('INSERT INTO `page_view_aggregates`');
    const joint = query.mock.calls.find(([sql]) => sql.startsWith('INSERT INTO `analytics_buckets`'));
    expect(joint?.[1]).toEqual(['2026-09-07', 12, 'site', expect.any(String), '/:other', 'other', 'ZZ', 'unknown', 'other', 'other', 'other', 'other', 'unknown', 'unknown', 1, 0]);
  });
  const types = { day: 'date', hour: 'tinyint unsigned', project: 'varchar(128)', bucketHash: 'char(64)', path: 'varchar(255)', referrer: 'varchar(255)', country: 'varchar(16)', region: 'varchar(128)', city: 'varchar(128)', operator: 'varchar(128)', device: 'varchar(32)', browser: 'varchar(32)', os: 'varchar(32)', language: 'varchar(32)', isOverflow: 'tinyint unsigned', pageViews: 'bigint unsigned' };
  const columns = Object.entries(types).map(([Field, Type]) => ({ Field, Type, Null: 'NO', Collation: ['path', 'referrer', 'region', 'city', 'operator'].includes(Field) ? 'utf8mb4_bin' : 'ascii_bin' }));
  const indexes = [...['project', 'day', 'bucketHash'].map((Column_name, index) => ({ Column_name, Key_name: 'PRIMARY', Seq_in_index: index + 1, Non_unique: 0 })), { Column_name: 'day', Key_name: 'IDX_analytics_bucket_day', Seq_in_index: 1, Non_unique: 1 }];
  it('validates explicit compatible InnoDB schema and rejects drift', async () => {
    const query = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce([columns, []]).mockResolvedValueOnce([columns, []]).mockResolvedValueOnce([indexes, []]).mockResolvedValueOnce([[{ ENGINE: 'InnoDB' }], []]);
    await migrateAnalyticsDashboard({ query });
    expect(query.mock.calls[0][0]).toBe(ANALYTICS_BUCKET_SCHEMA_SQL);
    await expect(assertAnalyticsDashboardSchema({ query: vi.fn().mockResolvedValueOnce(columns).mockResolvedValueOnce(indexes).mockResolvedValueOnce([{ ENGINE: 'MyISAM' }]) })).rejects.toThrow('InnoDB');
    await expect(assertAnalyticsDashboardSchema({ query: vi.fn().mockResolvedValueOnce(columns).mockResolvedValueOnce([]) })).rejects.toThrow('primary key');
    const wrongCollation = columns.map((row) => row.Field === 'path' ? { ...row, Collation: 'utf8mb4_general_ci' } : row);
    await expect(assertAnalyticsDashboardSchema({ query: vi.fn().mockResolvedValueOnce(wrongCollation) })).rejects.toThrow('binary path');
  });
  it('adds missing city/operator columns explicitly without deleting or rewriting old counters', async () => {
    const oldColumns = columns.filter((column) => !['city', 'operator'].includes(column.Field));
    const query = vi.fn().mockResolvedValueOnce([]).mockResolvedValueOnce(oldColumns)
      .mockResolvedValueOnce([]).mockResolvedValueOnce([])
      .mockResolvedValueOnce(columns).mockResolvedValueOnce(indexes).mockResolvedValueOnce([{ ENGINE: 'InnoDB' }]);
    await migrateAnalyticsDashboard({ query });
    expect(query.mock.calls.map(([sql]) => sql).filter((sql) => sql.startsWith('ALTER'))).toEqual(Object.values(ANALYTICS_BUCKET_ENRICHMENT_ALTERS));
    expect(query.mock.calls.every(([sql]) => !/\b(DROP|DELETE|UPDATE)\b/i.test(sql))).toBe(true);
  });
});

it('accepts the new Beijing day at midnight and keeps the previous day before it', () => {
  expect(parseDashboardQuery({}, new Date('2026-09-08T15:59:59Z')).to).toBe('2026-09-08');
  expect(parseDashboardQuery({}, new Date('2026-09-08T16:00:00Z')).to).toBe('2026-09-09');
  expect(parseDashboardQuery({}, new Date('2026-12-31T16:00:00Z')).to).toBe('2027-01-01');
  const now = new Date('2026-09-08T16:00:00Z');
  const query = parseDashboardQuery({ from: '2026-09-09', to: '2026-09-09' }, now);
  expect(emptyDashboard(query, true, now)).toMatchObject({ timezone: 'Asia/Shanghai', range: { from: '2026-09-09', to: '2026-09-09' } });
});
