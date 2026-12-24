/** Opt-in integration checks against a disposable, dedicated local MySQL service only. */
import mysql, { type Pool } from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';

// Importing the service must never initialize the application's production database/env.
vi.mock('../src/config/database', () => ({ ensureDataSourceInitialized: vi.fn() }));
import { AnalyticsService } from '../src/analytics/service';
import { assertAnalyticsSchema, migrateAnalytics } from '../src/migrations/analytics';
import { migrateAnalyticsDashboard, assertAnalyticsDashboardSchema, ANALYTICS_BUCKET_SCHEMA_SQL } from '../src/migrations/analytics-dashboard';
import { migrateAnalyticsVisitors, assertAnalyticsVisitorsSchema } from '../src/migrations/analytics-visitors';
import { migrateAnalyticsTelemetry } from '../src/migrations/analytics-telemetry';

const enabled = process.env.MOFU_ANALYTICS_TEST_DATABASE === '1';
const NOW = new Date('2026-09-07T12:00:00Z');

describe.skipIf(!enabled)('disposable MySQL analytics integration', () => {
  let pool: Pool;
  let service: AnalyticsService;
  beforeAll(async () => {
    // Host and database are intentionally fixed. Never fall back to DB_* app credentials.
    pool = mysql.createPool({
      host: '127.0.0.1', port: Number(process.env.MOFU_ANALYTICS_TEST_PORT || 3306),
      user: process.env.MOFU_ANALYTICS_TEST_USER || 'mofu_test',
      password: process.env.MOFU_ANALYTICS_TEST_PASSWORD || 'mofu_test_password',
      database: 'mofu_analytics_test', connectionLimit: 8,
    });
    await migrateAnalytics(pool);
    await migrateAnalyticsDashboard(pool);
    await migrateAnalyticsVisitors(pool);
    await migrateAnalyticsTelemetry(pool);
    await pool.query('TRUNCATE TABLE `analytics_visitors`');
    await pool.query('TRUNCATE TABLE `page_view_aggregates`');
    await pool.query('TRUNCATE TABLE `analytics_buckets`');
    service = new AnalyticsService(async () => ({
      query: async (sql, parameters) => { const [rows] = await pool.query(sql, parameters); return rows; },
      transaction: async (work) => {
        const connection = await pool.getConnection();
        try {
          await connection.beginTransaction();
          const result = await work({ query: async (sql, parameters) => { const [rows] = await connection.query(sql, parameters); return rows; } });
          await connection.commit();
          return result;
        } catch (error) { await connection.rollback(); throw error; }
        finally { connection.release(); }
      },
    }));
  });
  afterAll(async () => { if (pool) await pool.end(); });

  it('applies/checks migration twice and preserves concurrent atomic PV writes', async () => {
    await migrateAnalytics(pool);
    await migrateAnalyticsDashboard(pool);
    await migrateAnalyticsVisitors(pool);
    await assertAnalyticsSchema(pool);
    await assertAnalyticsVisitorsSchema(pool);
    await Promise.all(Array.from({ length: 16 }, () => service.record('concurrency', '/docs', 'search.example', NOW)));
    const summary = await service.summary('concurrency', 7, NOW);
    expect(summary.totalPageViews).toBe(16);
    expect(summary.daily[summary.daily.length - 1]).toEqual({ date: '2026-09-07', pageViews: 16 });
    expect(summary.pages).toEqual([{ path: '/docs', pageViews: 16 }]);
    expect(summary.referrers).toEqual([{ host: 'search.example', pageViews: 16 }]);
  });

  it('bounds new dimensions under concurrent writes and deletes only expired aggregates', async () => {
    const values = [
      ...Array.from({ length: 500 }, (_, index) => ['path', `/page-${index}`]),
      ...Array.from({ length: 100 }, (_, index) => ['referrer', `source-${index}.example`]),
    ];
    await pool.query('INSERT INTO `page_view_aggregates` (`day`,`project`,`dimension`,`valueHash`,`value`,`pageViews`) VALUES ?', [values.map(([dimension, value]) => ['2026-09-07', 'budget', dimension, createHash('sha256').update(value).digest('hex'), value, 0])]);
    const hash = createHash('sha256').update('').digest('hex');
    await pool.query('INSERT INTO `page_view_aggregates` (`day`,`project`,`dimension`,`valueHash`,`value`,`pageViews`) VALUES ?', [[
      ['2026-06-09', 'retention', 'total', hash, '', 1],
      ['2026-06-10', 'retention', 'total', hash, '', 1],
    ]]);
    // Advance the hourly retention window so this test exercises cleanup.
    const originalNow = new Date(NOW.getTime() + 3600000);
    await Promise.all(Array.from({ length: 8 }, (_, index) => service.record('budget', `/new-${index}`, `new-${index}.example`, originalNow)));
    const summary = await service.summary('budget', 7, NOW);
    expect(summary.totalPageViews).toBe(8);
    expect(summary.pages[0]).toEqual({ path: '/:other', pageViews: 8 });
    expect(summary.referrers[0]).toEqual({ host: 'other', pageViews: 8 });
    const [counts] = await pool.query<mysql.RowDataPacket[]>('SELECT `dimension`, COUNT(*) AS `count` FROM `page_view_aggregates` WHERE `project` = ? GROUP BY `dimension`', ['budget']);
    expect(Object.fromEntries(counts.map((row) => [row.dimension, Number(row.count)]))).toEqual({ total: 1, path: 501, referrer: 101 });
    const [retained] = await pool.query<mysql.RowDataPacket[]>("SELECT DATE_FORMAT(`day`, '%Y-%m-%d') AS `day` FROM `page_view_aggregates` WHERE `project` = 'retention'");
    expect(retained.map((row) => row.day)).toEqual(['2026-06-10']);
  });

  it('reads real combined filters, project totals, dates, geography and comparison in one dashboard', async () => {
    await assertAnalyticsDashboardSchema(pool);
    const mobile = { country: 'CN', region: 'CN-BJ', city: '北京市', operator: 'China Mobile', device: 'mobile', browser: 'safari', os: 'ios', language: 'zh' };
    const desktop = { country: 'US', region: 'US-CA', city: 'Los Angeles', operator: 'Example Network', device: 'desktop', browser: 'chrome', os: 'windows', language: 'en' };
    await service.record('dashboard-a', '/docs', 'search.example', new Date('2026-09-07T09:00:00Z'), mobile);
    await service.record('dashboard-a', '/docs', 'search.example', new Date('2026-09-07T09:30:00Z'), mobile);
    await service.record('dashboard-a', '/docs', 'direct', new Date('2026-09-07T10:00:00Z'), desktop);
    await service.record('dashboard-b', '/about', 'direct', new Date('2026-09-07T11:00:00Z'), mobile);
    await service.record('dashboard-a', '/docs', 'search.example', new Date('2026-09-06T09:00:00Z'), mobile);
    const result = await service.dashboard({ from: '2026-09-07', to: '2026-09-07', filters: { project: 'dashboard-a', path: '/docs', country: 'CN', device: 'mobile' } }, NOW);
    expect(result.metrics).toEqual({ pageViews: 2, previousPageViews: 1, uniqueVisitors: null, previousUniqueVisitors: null, changePercent: 100, activeProjects: 1, knownCountries: 1 });
    expect(result.daily).toEqual([{ date: '2026-09-07', pageViews: 2, previousPageViews: 1, uniqueVisitors: null, previousUniqueVisitors: null }]);
    expect(result.hours[17].pageViews).toBe(2);
    expect(result.breakdowns.regions).toEqual([{ value: 'CN-BJ', pageViews: 2 }]);
    expect(result.breakdowns.referrers).toEqual([{ value: 'search.example', pageViews: 2 }]);
    expect(result.breakdowns.cities).toEqual([{ value: '北京市', pageViews: 2 }]);
    expect(result.breakdowns.operators).toEqual([{ value: 'China Mobile', pageViews: 2 }]);
    const city = await service.dashboard({ from: '2026-09-07', to: '2026-09-07', filters: { project: 'dashboard-a', country: 'CN', region: 'CN-BJ', city: '北京市', operator: 'China Mobile' } }, NOW);
    expect(city.metrics.pageViews).toBe(2);
    const noMatch = await service.dashboard({ from: '2026-09-07', to: '2026-09-07', filters: { project: 'dashboard-a', city: '北京市', operator: 'Example Network' } }, NOW);
    expect(noMatch.metrics.pageViews).toBe(0);
    expect(result.coverage).toMatchObject({ geoPageViews: 2, unknownGeoPageViews: 0, overflowPageViews: 0 });
    const all = await service.dashboard({ from: '2026-09-07', to: '2026-09-07', filters: { country: 'CN', language: 'zh' } }, NOW);
    expect(all.metrics.pageViews).toBe(3);
    expect(all.metrics.activeProjects).toBe(2);
    expect(all.breakdowns.pages).toEqual([{ value: '/docs', pageViews: 2 }, { value: '/about', pageViews: 1 }]);
  });

  it('serializes the joint capacity limit without dropping total or hourly overflow PV', async () => {
    const seeds = Array.from({ length: 2000 }, (_, index) => ['2026-09-07', 12, 'joint-budget', createHash('sha256').update(`seed-${index}`).digest('hex'), `/seed-${index}`, 'direct', 'ZZ', 'unknown', 'desktop', 'chrome', 'linux', 'en', 0, 0]);
    await pool.query('INSERT INTO `analytics_buckets` (`day`,`hour`,`project`,`bucketHash`,`path`,`referrer`,`country`,`region`,`device`,`browser`,`os`,`language`,`isOverflow`,`pageViews`) VALUES ?', [seeds]);
    await Promise.all(Array.from({ length: 8 }, (_, index) => service.record('joint-budget', `/new-${index}`, 'direct', NOW, undefined, 'b5212af3-bd94-40b1-ae3f-b6141dc0a8e2')));
    const [counts] = await pool.query<mysql.RowDataPacket[]>('SELECT COUNT(*) AS count, SUM(`pageViews`) AS pageViews, SUM(IF(`isOverflow` = 1, `pageViews`, 0)) AS overflowPageViews FROM `analytics_buckets` WHERE `project` = ?', ['joint-budget']);
    expect(Number(counts[0].count)).toBe(2001);
    expect(Number(counts[0].pageViews)).toBe(8);
    expect(Number(counts[0].overflowPageViews)).toBe(8);
    const result = await service.dashboard({ from: '2026-09-07', to: '2026-09-07', filters: { project: 'joint-budget' } }, NOW);
    expect(result.metrics.pageViews).toBe(8);
    expect(result.hours[20].pageViews).toBe(8);
    expect(result.coverage.overflowPageViews).toBe(8);
    expect(result.coverage.scopeOverflowPageViews).toBe(8);
    expect(result.metrics.uniqueVisitors).toBe(1);
    expect(result.coverage.identifiedPageViews).toBe(8);
    expect(result.coverage.uvComplete).toBe(true);
    const exact = await service.dashboard({ from: '2026-09-07', to: '2026-09-07', filters: { project: 'joint-budget', path: '/new-zero', country: 'CN' } }, NOW);
    expect(exact.metrics.pageViews).toBe(0);
    expect(exact.coverage.overflowPageViews).toBe(0);
    expect(exact.coverage.scopeOverflowPageViews).toBe(8);
    expect(exact.metrics.uniqueVisitors).toBe(0);
    const differentProject = await service.dashboard({ from: '2026-09-07', to: '2026-09-07', filters: { project: 'dashboard-a', path: '/docs' } }, NOW);
    expect(differentProject.coverage.scopeOverflowPageViews).toBe(0);
    expect((await service.summary('joint-budget', 7, NOW)).totalPageViews).toBe(8);
  });

  it('additively upgrades a pre-city table while preserving aggregate counts and bucket identity', async () => {
    const table = `analytics_buckets_legacy_${Date.now()}`;
    const visitorTable = `analytics_visitors_legacy_${Date.now()}`;
    const legacySchema = ANALYTICS_BUCKET_SCHEMA_SQL.split('\n').filter((line) => !/`(?:city|operator)`/.test(line)).join('\n').replaceAll('analytics_buckets', table);
    await pool.query(legacySchema);
    const hash = createHash('sha256').update(JSON.stringify([12, '/legacy', 'direct', 'ZZ', 'unknown', 'unknown', 'unknown', 'unknown', 'unknown'])).digest('hex');
    await pool.query(`INSERT INTO \`${table}\` (\`day\`,\`hour\`,\`project\`,\`bucketHash\`,\`path\`,\`referrer\`,\`country\`,\`region\`,\`device\`,\`browser\`,\`os\`,\`language\`,\`pageViews\`) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`, ['2026-09-07', 12, 'legacy', hash, '/legacy', 'direct', 'ZZ', 'unknown', 'unknown', 'unknown', 'unknown', 'unknown', 5]);
    const adapter = { query: (sql: string, parameters?: unknown[]) => pool.query(sql.replaceAll('analytics_buckets', table).replaceAll('analytics_visitors', visitorTable), parameters?.map((value) => value === 'analytics_buckets' ? table : value === 'analytics_visitors' ? visitorTable : value)) };
    await migrateAnalyticsDashboard(adapter);
    await migrateAnalyticsDashboard(adapter);
    await migrateAnalyticsVisitors(adapter);
    await migrateAnalyticsVisitors(adapter);
    const [rows] = await pool.query<mysql.RowDataPacket[]>(`SELECT \`bucketHash\`,\`city\`,\`operator\`,\`pageViews\`,\`identifiedPageViews\` FROM \`${table}\``);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ bucketHash: hash, city: 'unknown', operator: 'unknown', pageViews: 5, identifiedPageViews: 0 });
    const [visitors] = await pool.query<mysql.RowDataPacket[]>(`SELECT COUNT(*) AS count FROM \`${visitorTable}\``);
    expect(Number(visitors[0].count)).toBe(0);
    await pool.query(`DROP TABLE \`${visitorTable}\``);
    await pool.query(`DROP TABLE \`${table}\``);
  });

  it('deduplicates concurrent anonymous browsers across real buckets without turning old PV into UV', async () => {
    const visitorA = 'b5212af3-bd94-40b1-ae3f-b6141dc0a8e2';
    const visitorB = '94bedb7a-f05a-46d2-8455-8cdd8ccaa555';
    await Promise.all(Array.from({ length: 16 }, () => service.record('visitor-one', '/docs', 'direct', NOW, undefined, visitorA)));
    await service.record('visitor-one', '/docs', 'direct', NOW);
    await service.record('visitor-one', '/docs', 'direct', NOW, undefined, visitorB);
    await service.record('visitor-one', '/about', 'direct', new Date('2026-09-06T13:00:00Z'), undefined, visitorA);
    await service.record('visitor-two', '/docs', 'direct', NOW, undefined, visitorA);
    const [buckets] = await pool.query<mysql.RowDataPacket[]>('SELECT SUM(pageViews) AS pv,SUM(identifiedPageViews) AS identified FROM analytics_buckets WHERE project = ?', ['visitor-one']);
    expect(Number(buckets[0].pv)).toBe(19);
    expect(Number(buckets[0].identified)).toBe(18);
    const [visits] = await pool.query<mysql.RowDataPacket[]>('SELECT project,visitorHash,COUNT(*) AS memberships FROM analytics_visitors WHERE project IN (?,?) GROUP BY project,visitorHash', ['visitor-one', 'visitor-two']);
    const hashA = createHash('sha256').update(JSON.stringify(['visitor-one', visitorA])).digest('hex');
    const ownVisitors = visits.filter(row => row.project === 'visitor-one');
    expect(ownVisitors).toHaveLength(2);
    expect(Number(ownVisitors.find(row => row.visitorHash === hashA)?.memberships)).toBe(2);
    expect(visits.find(row => row.project === 'visitor-two')?.visitorHash).not.toBe(hashA);
    expect(JSON.stringify(visits)).not.toContain(visitorA);
    const [filtered] = await pool.query<mysql.RowDataPacket[]>('SELECT COUNT(DISTINCT v.visitorHash) AS uv FROM analytics_buckets b JOIN analytics_visitors v ON v.project=b.project AND v.day=b.day AND v.bucketHash=b.bucketHash WHERE b.project=? AND b.path=?', ['visitor-one', '/about']);
    expect(Number(filtered[0].uv)).toBe(1);
    const dashboard = await service.dashboard({ from: '2026-09-06', to: '2026-09-07', filters: { project: 'visitor-one' } }, NOW);
    expect(dashboard.metrics).toMatchObject({ pageViews: 19, uniqueVisitors: 2 });
    expect(dashboard.coverage).toMatchObject({ identifiedPageViews: 18, uvComplete: false });
    // One browser appears on both days: the period's UV is not the sum of daily UV.
    expect(dashboard.daily.map(row => row.uniqueVisitors)).toEqual([1, 2]);
    const exact = await service.dashboard({ from: '2026-09-06', to: '2026-09-07', filters: { project: 'visitor-one', path: '/about' } }, NOW);
    expect(exact.metrics).toMatchObject({ pageViews: 1, uniqueVisitors: 1 });
    expect(exact.coverage.uvComplete).toBe(true);
    await pool.query('INSERT INTO analytics_visitors (project,day,bucketHash,visitorHash) VALUES ?', [[
      ['visitor-retention', '2026-06-09', 'a'.repeat(64), 'b'.repeat(64)],
      ['visitor-retention', '2026-06-10', 'a'.repeat(64), 'b'.repeat(64)],
    ]]);
    await service.record('visitor-cleanup', '/', 'direct', new Date('2026-09-07T16:00:00Z'));
    const [retained] = await pool.query<mysql.RowDataPacket[]>("SELECT DATE_FORMAT(day,'%Y-%m-%d') AS day FROM analytics_visitors WHERE project='visitor-retention'");
    expect(retained.map(row => row.day)).toEqual(['2026-06-10']);
  });

  it('separates Beijing visitor windows, UTC telemetry days and preview traffic across a rollout', async () => {
    const project = 'midnight-cohorts';
    for (const table of ['analytics_acquisition_daily', 'analytics_quality_daily', 'analytics_error_groups']) {
      await pool.query(`DELETE FROM \`${table}\` WHERE project = ?`, [project]);
    }
    const a = 'b5212af3-bd94-40b1-ae3f-b6141dc0a8e2';
    const b = '94bedb7a-f05a-46d2-8455-8cdd8ccaa555';
    const c = 'e1c77a1e-8a50-4f3e-bde2-31a4311f7e22';
    const dimensions = {
      country: 'CN', region: 'CN-BJ', city: '北京市', operator: 'Example Network',
      device: 'mobile', browser: 'safari', os: 'ios', language: 'zh',
    };
    for (const [time, visitor, releaseVersion, rolloutVariant] of [
      ['2026-09-06T15:59:59Z', a, 1, 'stable'],
      ['2026-09-06T16:00:00Z', b, 1, 'stable'],
      ['2026-09-07T00:00:00Z', b, 2, 'candidate'],
      ['2026-09-07T01:00:00Z', c, 2, 'preview'],
      ['2026-09-07T02:00:00Z', c, 1, 'candidate'],
      ['2026-09-07T16:00:00Z', a, 3, 'stable'],
    ] as const) {
      await service.record(project, '/guide', 'direct', new Date(time), dimensions, visitor, undefined, {
        releaseVersion, rolloutVariant, utm: { source: 'newsletter' },
      });
    }
    const day = '2026-09-07';
    await service.recordSignal({
      project, day, path: '/guide', occurredAt: Date.parse('2026-09-07T01:00:05Z'),
      device: 'mobile', releaseVersion: 2, rolloutVariant: 'preview', viewportBucket: 'unknown', colorScheme: 'unknown',
      vitals: { lcp: 1450 },
      error: { name: 'TypeError', message: 'Test only', fingerprint: 'f'.repeat(64), firstInSession: true },
    });
    const filters = { from: day, to: day, filters: { project } };
    const dashboard = await service.dashboard(filters, NOW);
    expect(dashboard.metrics).toMatchObject({ pageViews: 4, uniqueVisitors: 2 });
    expect(dashboard.breakdowns.cities).toEqual([{ value: '北京市', pageViews: 4 }]);
    const recent = await service.recentProjectStats([project], 1, NOW);
    expect(recent[project]).toEqual({ days: 1, pageViews: 4, uniqueVisitors: 2, daily: [4], errorCount: 1 });
    const acquisition = await service.acquisition(filters, NOW);
    expect(acquisition.totals).toMatchObject({ pageViews: 4, utmPageViews: 4 });
    const quality = await service.quality({ ...filters, releaseVersion: 2 }, NOW);
    expect(quality.engagement.pageViews).toBe(2);
    expect(quality.vitals.lcp.p75).toBe(1450);
    expect(quality.errors[0]).toMatchObject({ rolloutVariant: 'preview', occurrences: 1 });
    const comparison = await service.releaseComparison({
      project, from: day, to: day, stableVersion: 3, candidateVersion: 2,
    }, NOW);
    expect(comparison.stable).toMatchObject({ pageViews: 1, errorOccurrences: 0 });
    expect(comparison.candidate).toMatchObject({ pageViews: 1, errorOccurrences: 0, vitals: { lcpP75: null } });
  });

  it('reports the synthetic sora SPA rollout using only live cohort denominators', async () => {
    const project = 'sora';
    const now = new Date();
    const from = new Date(now.getTime() - 6 * 86_400_000).toISOString().slice(0, 10);
    const to = now.toISOString().slice(0, 10);
    for (const table of ['analytics_acquisition_daily', 'analytics_quality_daily', 'analytics_error_groups']) {
      await pool.query(`DELETE FROM \`${table}\` WHERE project = ?`, [project]);
    }
    const dimensions = {
      country: 'CN', region: 'CN-SH', city: '上海市', operator: 'Example Network',
      device: 'desktop', browser: 'chrome', os: 'macos', language: 'zh',
    };
    for (const [rolloutVariant, releaseVersion, count] of [
      ['stable', 3, 90], ['candidate', 4, 10], ['preview', 4, 1],
    ] as const) {
      for (let i = 0; i < count; i++) {
        // Two paths keep each sample bucket below the reservoir's 64-value limit.
        const path = i % 2 === 0 ? '/' : '/pricing';
        const context = { releaseVersion, rolloutVariant, viewportBucket: 'lg', colorScheme: 'light' } as const;
        await service.record(project, path, 'direct', now, dimensions, undefined, undefined, context);
        const stable = rolloutVariant === 'stable';
        const preview = rolloutVariant === 'preview';
        const bounced = !stable && !preview && i < 2;
        const lcp = stable ? (i < 60 ? 1650 : i < 80 ? 1900 : 3000) : preview ? 7000 : i < 6 ? 2000 : 3400;
        const signal = { project, path, day: to, occurredAt: now.getTime(), device: dimensions.device, ...context };
        await service.recordSignal({
          ...signal,
          engagement: {
            activeDurationMs: stable ? 42_000 : bounced ? 4000 : 19_000,
            maxScrollDepth: stable ? 70 : 40,
            bounced,
          },
          vitals: { ttfb: stable ? 260 : 350, fcp: stable ? 900 : 1250, lcp, cls: stable ? 0.04 : 0.12, inp: stable ? 135 : 245 },
        });
        if (bounced || preview) {
          await service.recordSignal({
            ...signal,
            error: { name: 'TypeError', message: 'Synthetic test', fingerprint: 'a'.repeat(64), firstInSession: true },
          });
        }
      }
    }
    const report = await service.releaseComparison({ project, from, to, stableVersion: 3, candidateVersion: 4 }, now);
    expect(report.stable).toMatchObject({
      version: 3, pageViews: 90, engagementSamples: 90, avgActiveDurationMs: 42_000, bounceRate: 0,
      errorOccurrences: 0, errorRate: 0, vitals: { lcpP75: 1900, lcpGoodRate: 88.9, inpP75: 135 },
    });
    expect(report.candidate).toMatchObject({
      version: 4, pageViews: 10, engagementSamples: 10, avgActiveDurationMs: 16_000, bounceRate: 20,
      errorOccurrences: 2, errorRate: 20, vitals: { lcpP75: 3400, lcpGoodRate: 60, inpP75: 245 },
    });
    expect(report.versions[0]).toMatchObject({ version: 4, pageViews: 11, errorOccurrences: 3 });
    console.log('SPA report ' + JSON.stringify(report));
  }, 30_000);
});
