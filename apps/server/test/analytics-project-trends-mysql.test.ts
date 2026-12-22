/** Opt-in only: a dedicated local test database, with uniquely named disposable tables. */
import mysql, { type Connection } from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readProjectTrends } from '../src/analytics/project-trends';
import { parseDashboardQuery, readDashboard } from '../src/analytics/dashboard';
import { ANALYTICS_BUCKET_SCHEMA_SQL } from '../src/migrations/analytics-dashboard';
import { ANALYTICS_IDENTIFIED_PAGE_VIEWS_ALTER, ANALYTICS_VISITOR_SCHEMA_SQL } from '../src/migrations/analytics-visitors';

const enabled = process.env.MOFU_ANALYTICS_TEST_DATABASE === '1';
const NOW = new Date('2026-09-07T12:00:00Z');
type TrendRows = Awaited<ReturnType<Parameters<typeof readProjectTrends>[0]['query']>>;

describe.skipIf(!enabled)('all-project trends on disposable MySQL', () => {
  let connection: Connection;
  const suffix = `${process.pid}_${Date.now()}`;
  const tables = { project_runtime_configs: `trends_runtime_${suffix}`, build_releases: `trends_builds_${suffix}`, analytics_buckets: `trends_buckets_${suffix}`, analytics_visitors: `trends_visitors_${suffix}` };
  const rewrite = (sql: string) => Object.entries(tables).reduce((text, [source, target]) => text.replaceAll(source, target), sql);

  beforeAll(async () => {
    connection = await mysql.createConnection({
      host: '127.0.0.1', port: Number(process.env.MOFU_ANALYTICS_TEST_PORT || 3306),
      user: process.env.MOFU_ANALYTICS_TEST_USER || 'mofu_test',
      password: process.env.MOFU_ANALYTICS_TEST_PASSWORD || 'mofu_test_password',
      database: 'mofu_analytics_test',
    });
    await connection.query(rewrite('CREATE TABLE project_runtime_configs (project varchar(100) PRIMARY KEY, displayName varchar(120), description text) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci'));
    await connection.query(rewrite('CREATE TABLE build_releases (project varchar(100), version int, PRIMARY KEY(project,version)) CHARACTER SET utf8mb4 COLLATE utf8mb4_general_ci'));
    await connection.query(rewrite(ANALYTICS_BUCKET_SCHEMA_SQL));
    await connection.query(rewrite(ANALYTICS_IDENTIFIED_PAGE_VIEWS_ALTER));
    await connection.query(rewrite(ANALYTICS_VISITOR_SCHEMA_SQL));
    await connection.query(rewrite('INSERT INTO project_runtime_configs (project,displayName,description) VALUES ?'), [[...Array.from({ length: 61 }, (_, index) => [`site-${String(index).padStart(2, '0')}`, `网站 ${index}`, `项目说明 ${index}`]), ['mofu', '控制台', '仍然保留的项目']]]);
    await connection.query(rewrite('INSERT INTO build_releases (project,version) VALUES ?'), [[['site-00', 1], ['site-00', 2], ['build-only', 1], ['mofu', 1]]]);
    const samples = [
      ['2026-09-07', 'site-00', '/docs', 'CN', 'mobile', 0, 3],
      ['2026-09-07', 'site-00', '/docs', 'US', 'desktop', 0, 2],
      ['2026-09-06', 'site-00', '/docs', 'CN', 'mobile', 0, 1],
      ['2026-09-07', 'site-00', '/:other', 'ZZ', 'other', 1, 8],
      ['2026-09-07', 'site-60', '/docs', 'CN', 'mobile', 0, 4],
      ['2026-09-06', 'historical', '/docs', 'CN', 'mobile', 0, 2],
      ['2026-07-01', 'site-00', '/older-page', 'DE', 'desktop', 0, 9],
      ['2026-06-10', 'retained-only', '/old', 'US', 'desktop', 0, 6],
      ['2026-06-09', 'expired-only', '/old', 'US', 'desktop', 0, 6],
      ['2026-09-08', 'future-only', '/future', 'US', 'desktop', 0, 6],
      ['2026-09-07', 'mofu', '/docs', 'CN', 'mobile', 0, 100],
      ['2026-09-07', 'mofu', '/:other', 'ZZ', 'other', 1, 9],
      ['2026-09-06', 'mofu', '/docs', 'CN', 'mobile', 0, 50],
    ];
    const countries = ['CN', 'DE', 'FR', 'GB', 'JP', 'KR', 'US'];
    const devices = ['desktop', 'mobile', 'tablet', 'unknown', 'other', 'mobile', 'desktop'];
    for (const [project, counts] of [['rank-a', [8, 8, 6, 5, 4, 3, 2]], ['rank-b', [2, 2, 1, 1, 1, 1, 1]]] as const) {
      counts.forEach((count, index) => samples.push(['2026-09-07', project, `/rank/${index}`, countries[index], devices[index], 0, count, `host-${index}.example`]));
    }
    await connection.query(rewrite('INSERT INTO analytics_buckets (day,hour,project,bucketHash,path,referrer,country,region,device,browser,os,language,isOverflow,pageViews) VALUES ?'), [samples.map(([day, project, path, country, device, isOverflow, pageViews, referrer], index) => [day, 12, project, createHash('sha256').update(String(index)).digest('hex'), path, referrer ?? 'direct', country, 'unknown', device, 'unknown', 'unknown', 'unknown', isOverflow, pageViews])]);
    const visitors: (string | number)[][] = [];
    for (const [index, [day, project, , country, , , pageViews]] of samples.entries()) {
      if (index > 2 && project !== 'site-60' && project !== 'mofu') continue;
      const bucketHash = createHash('sha256').update(String(index)).digest('hex');
      await connection.query(rewrite('UPDATE analytics_buckets SET identifiedPageViews = ? WHERE project = ? AND day = ? AND bucketHash = ?'), [pageViews, project, day, bucketHash]);
      // Reusing the same hash across dates, buckets and projects checks every distinct boundary.
      const identities = index === 0 && country === 'CN' ? ['returning-browser', 'second-browser'] : ['returning-browser'];
      identities.forEach(identity => visitors.push([project, day, bucketHash, createHash('sha256').update(identity).digest('hex')]));
    }
    await connection.query(rewrite('INSERT INTO analytics_visitors (project,day,bucketHash,visitorHash) VALUES ?'), [visitors]);
  });
  afterAll(async () => {
    if (!connection) return;
    try { for (const table of Object.values(tables)) await connection.query(`DROP TABLE IF EXISTS \`${table}\``); }
    finally { await connection.end(); }
  });

  it('executes one SQL read across mixed catalog collations, both periods, zero visits and exact filters', async () => {
    const query = vi.fn(async (sql: string, parameters?: unknown[]) => { const [rows] = await connection.query(rewrite(sql), parameters); return rows as TrendRows; });
    const all = await readProjectTrends({ query }, parseDashboardQuery({ from: '2026-09-07', to: '2026-09-07' }, NOW), NOW);
    expect(query).toHaveBeenCalledOnce();
    expect(all.projects).toHaveLength(66);
    expect(all.excludedProjects).toEqual(['mofu']);
    expect(all.projects.find(project => project.project === 'site-00')).toMatchObject({ displayName: '网站 0', firstRecordedDate: '2026-07-01', pageViews: 13, previousPageViews: 1, changePercent: 1200, breakdowns: { referrers: [{ value: 'direct', pageViews: 13 }] } });
    expect(all.projects.find(project => project.project === 'site-59')?.daily).toEqual([{ date: '2026-09-07', pageViews: 0, previousPageViews: 0, uniqueVisitors: 0, previousUniqueVisitors: 0 }]);
    expect(all.projects.find(project => project.project === 'build-only')?.pageViews).toBe(0);
    expect(all.coverage).toEqual({ overflowPageViews: 8, scopeOverflowPageViews: 8, identifiedPageViews: 9, previousIdentifiedPageViews: 1, uvComplete: false, previousUvComplete: false });

    query.mockClear();
    const exact = await readProjectTrends({ query }, parseDashboardQuery({ from: '2026-09-07', to: '2026-09-07', project: 'site-00', path: '/docs', referrer: 'direct', country: 'CN', region: 'unknown', city: 'unknown', operator: 'unknown', device: 'mobile', browser: 'unknown', os: 'unknown', language: 'unknown' }, NOW), NOW);
    expect(query).toHaveBeenCalledOnce();
    expect(exact.projects).toHaveLength(1);
    expect(exact.projects[0].daily).toEqual([{ date: '2026-09-07', pageViews: 3, previousPageViews: 1, uniqueVisitors: 2, previousUniqueVisitors: 1 }]);
    expect(exact.coverage).toEqual({ overflowPageViews: 0, scopeOverflowPageViews: 8, identifiedPageViews: 3, previousIdentifiedPageViews: 1, uvComplete: true, previousUvComplete: true });
    expect(exact.projects[0].changePercent).toBe(200);
    expect(exact.excludedProjects).toEqual([]);
    expect(exact.projects[0].firstRecordedDate).toBe('2026-07-01');
    expect(exact.projects[0].breakdowns).toEqual({
      referrers: [{ value: 'direct', pageViews: 3 }], pages: [{ value: '/docs', pageViews: 3 }],
      countries: [{ value: 'CN', pageViews: 3 }], devices: [{ value: 'mobile', pageViews: 3 }],
    });
  });

  it('takes five values independently for every project and dimension, with deterministic ties', async () => {
    const query = vi.fn(async (sql: string, parameters?: unknown[]) => { const [rows] = await connection.query(rewrite(sql), parameters); return rows as TrendRows; });
    const result = await readProjectTrends({ query }, parseDashboardQuery({ from: '2026-09-07', to: '2026-09-07' }, NOW), NOW);
    expect(query).toHaveBeenCalledOnce();
    const larger = result.projects.find(project => project.project === 'rank-a')!;
    const smaller = result.projects.find(project => project.project === 'rank-b')!;
    for (const [project, counts] of [[larger, [8, 8, 6, 5, 4]], [smaller, [2, 2, 1, 1, 1]]] as const) {
      expect(project.breakdowns.referrers).toEqual(counts.map((pageViews, index) => ({ value: `host-${index}.example`, pageViews })));
      expect(project.breakdowns.pages).toEqual(counts.map((pageViews, index) => ({ value: `/rank/${index}`, pageViews })));
      expect(project.breakdowns.countries).toEqual(counts.map((pageViews, index) => ({ value: ['CN', 'DE', 'FR', 'GB', 'JP'][index], pageViews })));
      expect(project.breakdowns.devices).toHaveLength(5);
    }
    expect(larger.breakdowns.devices).toEqual([{ value: 'mobile', pageViews: 11 }, { value: 'desktop', pageViews: 10 }, { value: 'tablet', pageViews: 6 }, { value: 'unknown', pageViews: 5 }, { value: 'other', pageViews: 4 }]);
  });

  it('keeps the full retained catalog and first date when the range or detail filter has no traffic', async () => {
    const query = vi.fn(async (sql: string, parameters?: unknown[]) => { const [rows] = await connection.query(rewrite(sql), parameters); return rows as TrendRows; });
    const result = await readProjectTrends({ query }, parseDashboardQuery({ from: '2026-09-07', to: '2026-09-07', path: '/no-match', country: 'CN' }, NOW), NOW);
    expect(result.projects).toHaveLength(66);
    expect(result.projects.every(project => project.pageViews === 0 && Object.values(project.breakdowns).every(values => values.length === 0))).toBe(true);
    expect(result.projects.find(project => project.project === 'retained-only')).toMatchObject({ firstRecordedDate: '2026-06-10', pageViews: 0 });
    expect(result.projects.find(project => project.project === 'site-00')?.firstRecordedDate).toBe('2026-07-01');
    expect(result.projects.find(project => project.project === 'site-59')?.firstRecordedDate).toBeNull();
    expect(result.projects.find(project => project.project === 'build-only')?.firstRecordedDate).toBeNull();
    expect(result.projects.some(project => ['expired-only', 'future-only', 'mofu'].includes(project.project))).toBe(false);
    const earlier = await readProjectTrends({ query }, parseDashboardQuery({ from: '2026-08-01', to: '2026-08-01', project: 'rank-a' }, NOW), NOW);
    expect(earlier.projects[0]).toMatchObject({ pageViews: 0, firstRecordedDate: '2026-09-07' });
  });

  it('uses the same default exclusion for totals, daily, rankings and coverage, without deleting Hachime data', async () => {
    const query = vi.fn(async (sql: string, parameters?: unknown[]) => { const [rows] = await connection.query(rewrite(sql), parameters); return rows as TrendRows; });
    const filters = parseDashboardQuery({ from: '2026-09-07', to: '2026-09-07' }, NOW);
    const trends = await readProjectTrends({ query }, filters, NOW);
    const dashboard = await readDashboard({ query }, filters, NOW);
    expect(dashboard.excludedProjects).toEqual(['mofu']);
    expect(dashboard.metrics).toMatchObject({ pageViews: 62, previousPageViews: 3, activeProjects: 4, uniqueVisitors: 3, previousUniqueVisitors: 1 });
    expect(trends.projects.reduce((total, project) => total + project.pageViews, 0)).toBe(dashboard.metrics.pageViews);
    expect(trends.projects.reduce((total, project) => total + project.previousPageViews, 0)).toBe(dashboard.metrics.previousPageViews);
    expect(dashboard.daily).toEqual([{ date: '2026-09-07', pageViews: 62, previousPageViews: 3, uniqueVisitors: 3, previousUniqueVisitors: 1 }]);
    expect(dashboard.hours[20].pageViews).toBe(62);
    expect(dashboard.breakdowns.projects.some(project => project.value === 'mofu')).toBe(false);
    for (const dimension of ['pages', 'referrers', 'countries', 'devices'] as const) {
      expect(dashboard.breakdowns[dimension].reduce((total, item) => total + item.pageViews, 0)).toBe(62);
    }
    expect(dashboard.coverage).toMatchObject({ overflowPageViews: 8, scopeOverflowPageViews: 8 });

    const exact = parseDashboardQuery({ from: filters.from, to: filters.to, project: 'mofu' }, NOW);
    const ownTrends = await readProjectTrends({ query }, exact, NOW);
    const ownDashboard = await readDashboard({ query }, exact, NOW);
    expect(ownTrends.excludedProjects).toEqual([]);
    expect(ownDashboard.excludedProjects).toEqual([]);
    expect(ownTrends.projects).toHaveLength(1);
    expect(ownTrends.projects[0]).toMatchObject({ project: 'mofu', pageViews: 109, previousPageViews: 50, uniqueVisitors: 1, previousUniqueVisitors: 1 });
    expect(ownDashboard.metrics).toMatchObject({ pageViews: 109, previousPageViews: 50, uniqueVisitors: 1, previousUniqueVisitors: 1 });
    expect(ownDashboard.coverage).toMatchObject({ overflowPageViews: 9, scopeOverflowPageViews: 9, identifiedPageViews: 109, previousIdentifiedPageViews: 50, uvComplete: true, previousUvComplete: true });
    const [stored] = await connection.query(rewrite("SELECT SUM(pageViews) pageViews FROM analytics_buckets WHERE project = 'mofu'"));
    expect(Number((stored as { pageViews: string }[])[0].pageViews)).toBe(159);
  });

  it('deduplicates dimension and hourly UV across days, buckets and projects without including Hachime', async () => {
    const query = vi.fn(async (sql: string, parameters?: unknown[]) => { const [rows] = await connection.query(rewrite(sql), parameters); return rows as TrendRows; });
    const all = await readDashboard({ query }, parseDashboardQuery({ from: '2026-09-06', to: '2026-09-07', breakdownMetric: 'uv' }, NOW), NOW);
    expect(query).toHaveBeenCalledOnce();
    expect(all.metrics).toMatchObject({ pageViews: 65, uniqueVisitors: 3 });
    expect(all.breakdowns.projects.some(item => item.value === 'mofu')).toBe(false);
    expect(all.breakdowns.pages.find(item => item.value === '/docs')).toEqual({ value: '/docs', pageViews: 12, uniqueVisitors: 3, identifiedPageViews: 10, uvComplete: false });
    expect(all.hours[20]).toEqual({ hour: 20, pageViews: 65, uniqueVisitors: 3, identifiedPageViews: 10, uvComplete: false });
    const exact = await readDashboard({ query }, parseDashboardQuery({ from: '2026-09-06', to: '2026-09-07', project: 'site-00', path: '/docs', breakdownMetric: 'uv' }, NOW), NOW);
    expect(exact.metrics).toMatchObject({ pageViews: 6, uniqueVisitors: 2 });
    expect(exact.breakdowns.pages).toEqual([{ value: '/docs', pageViews: 6, uniqueVisitors: 2, identifiedPageViews: 6, uvComplete: true }]);
    expect(exact.breakdowns.countries).toEqual([
      { value: 'CN', pageViews: 4, uniqueVisitors: 2, identifiedPageViews: 4, uvComplete: true },
      { value: 'US', pageViews: 2, uniqueVisitors: 1, identifiedPageViews: 2, uvComplete: true },
    ]);
    expect(exact.hours[20]).toMatchObject({ uniqueVisitors: 2, uvComplete: true });
  });

  it('takes the UV top 50 from the full dimension rather than the PV top 50', async () => {
    const project = 'uv-ranking-test';
    const hashes = Array.from({ length: 52 }, (_, index) => createHash('sha256').update(`uv-ranking-${index}`).digest('hex'));
    const samples = hashes.map((hash, index) => ['2026-09-07', 12, project, hash, index === 51 ? '/many-visitors' : `/repeat-${String(index).padStart(2, '0')}`, 'direct', 'CN', 'unknown', 'desktop', 'unknown', 'unknown', 'unknown', 0, index === 51 ? 2 : 100, index === 51 ? 2 : 100]);
    try {
      await connection.query(rewrite('INSERT INTO analytics_buckets (day,hour,project,bucketHash,path,referrer,country,region,device,browser,os,language,isOverflow,pageViews,identifiedPageViews) VALUES ?'), [samples]);
      const visitors = hashes.flatMap((hash, index) => (index === 51 ? ['new-a', 'new-b'] : ['returning']).map(id => [project, '2026-09-07', hash, createHash('sha256').update(id).digest('hex')]));
      await connection.query(rewrite('INSERT INTO analytics_visitors (project,day,bucketHash,visitorHash) VALUES ?'), [visitors]);
      const query = vi.fn(async (sql: string, parameters?: unknown[]) => { const [rows] = await connection.query(rewrite(sql), parameters); return rows as TrendRows; });
      const scope = { project, from: '2026-09-07', to: '2026-09-07' };
      const pv = await readDashboard({ query }, parseDashboardQuery(scope, NOW), NOW);
      const uv = await readDashboard({ query }, parseDashboardQuery({ ...scope, breakdownMetric: 'uv' }, NOW), NOW);
      expect(pv.breakdowns.pages).toHaveLength(50);
      expect(pv.breakdowns.pages.some(item => item.value === '/many-visitors')).toBe(false);
      expect(uv.breakdowns.pages).toHaveLength(50);
      expect(uv.breakdowns.pages[0]).toEqual({ value: '/many-visitors', pageViews: 2, uniqueVisitors: 2, identifiedPageViews: 2, uvComplete: true });
      expect(uv.metrics).toMatchObject({ pageViews: 5102, uniqueVisitors: 3 });
      expect(uv.hours[20]).toMatchObject({ pageViews: 5102, uniqueVisitors: 3, uvComplete: true });
    } finally {
      await connection.query(rewrite('DELETE FROM analytics_visitors WHERE project = ?'), [project]);
      await connection.query(rewrite('DELETE FROM analytics_buckets WHERE project = ?'), [project]);
    }
  });

  it('deduplicates real visitor rows across the whole period without inflating PV through joins', async () => {
    const query = vi.fn(async (sql: string, parameters?: unknown[]) => { const [rows] = await connection.query(rewrite(sql), parameters); return rows as TrendRows; });
    const filters = parseDashboardQuery({ from: '2026-09-06', to: '2026-09-07', project: 'site-00' }, NOW);
    const trends = await readProjectTrends({ query }, filters, NOW);
    expect(query).toHaveBeenCalledOnce();
    expect(trends.projects[0]).toMatchObject({ pageViews: 14, uniqueVisitors: 2, previousUniqueVisitors: 0, coverage: { identifiedPageViews: 6, uvComplete: false } });
    expect(trends.projects[0].daily.map(day => day.uniqueVisitors)).toEqual([1, 2]);
    const dashboard = await readDashboard({ query }, filters, NOW);
    expect(dashboard.metrics).toMatchObject({ pageViews: 14, uniqueVisitors: 2, previousUniqueVisitors: 0 });
    expect(dashboard.daily.map(day => day.uniqueVisitors)).toEqual([1, 2]);
    expect(dashboard.coverage).toMatchObject({ identifiedPageViews: 6, uvComplete: false });

    const old = await readProjectTrends({ query }, parseDashboardQuery({ from: '2026-09-07', to: '2026-09-07', project: 'rank-a' }, NOW), NOW);
    expect(old.projects[0]).toMatchObject({ pageViews: 36, uniqueVisitors: null, previousUniqueVisitors: 0, coverage: { identifiedPageViews: 0, uvComplete: false } });
    expect(old.projects[0].daily[0].uniqueVisitors).toBeNull();
    const noMatch = await readDashboard({ query }, parseDashboardQuery({ from: '2026-09-07', to: '2026-09-07', project: 'site-00', referrer: 'missing.example' }, NOW), NOW);
    expect(noMatch.metrics).toMatchObject({ pageViews: 0, uniqueVisitors: 0 });
    expect(noMatch.coverage).toMatchObject({ identifiedPageViews: 0, uvComplete: true });
  });
  it('rebuckets historical UTC hours at Beijing midnight and joins UV on original UTC keys', async () => {
    const project = 'beijing-boundary';
    const previous = '2026-09-08', current = '2026-09-09';
    const samples = [[previous, 15, 11], [previous, 16, 2], [previous, 23, 3], [current, 0, 5], [current, 15, 7], [current, 16, 13]] as const;
    const visitorHash = createHash('sha256').update('same-browser-across-utc-midnight').digest('hex');
    try {
      for (const [index, [day, hour, pageViews]] of samples.entries()) {
        const bucketHash = createHash('sha256').update(`beijing-${index}`).digest('hex');
        await connection.query(rewrite("INSERT INTO analytics_buckets (day,hour,project,bucketHash,path,referrer,country,region,device,browser,os,language,isOverflow,pageViews,identifiedPageViews) VALUES (?,?,?,?, '/midnight','direct','CN','unknown','desktop','unknown','unknown','zh',0,?,?)"), [day, hour, project, bucketHash, pageViews, pageViews]);
        await connection.query(rewrite('INSERT INTO analytics_visitors (project,day,bucketHash,visitorHash) VALUES (?,?,?,?)'), [project, day, bucketHash, visitorHash]);
      }
      const query = async (sql: string, parameters?: unknown[]) => { const [rows] = await connection.query(rewrite(sql), parameters); return rows as TrendRows; };
      const now = new Date('2026-09-09T15:59:59Z');
      const filters = parseDashboardQuery({ from: current, to: current, project, path: '/midnight', breakdownMetric: 'uv' }, now);
      const dashboard = await readDashboard({ query }, filters, now);
      expect(dashboard.timezone).toBe('Asia/Shanghai');
      expect(dashboard.metrics).toMatchObject({ pageViews: 17, previousPageViews: 11, uniqueVisitors: 1 });
      expect(dashboard.daily).toEqual([{ date: current, pageViews: 17, previousPageViews: 11, uniqueVisitors: 1, previousUniqueVisitors: 1 }]);
      expect(dashboard.hours.filter(hour => hour.pageViews)).toEqual([
        { hour: 0, pageViews: 2, uniqueVisitors: 1, identifiedPageViews: 2, uvComplete: true },
        { hour: 7, pageViews: 3, uniqueVisitors: 1, identifiedPageViews: 3, uvComplete: true },
        { hour: 8, pageViews: 5, uniqueVisitors: 1, identifiedPageViews: 5, uvComplete: true },
        { hour: 23, pageViews: 7, uniqueVisitors: 1, identifiedPageViews: 7, uvComplete: true },
      ]);
      const trends = await readProjectTrends({ query }, filters, now);
      expect(trends.projects).toHaveLength(1);
      expect(trends.projects[0]).toMatchObject({ pageViews: 17, previousPageViews: 11, uniqueVisitors: 1, firstRecordedDate: previous, daily: dashboard.daily });
      // Earliest allowed local day overlaps data already outside UTC retention.
      const partial = await readDashboard({ query }, parseDashboardQuery({ from: '2026-06-13', to: '2026-06-13', project }, now), now);
      expect(partial.coverage.comparisonComplete).toBe(false);
    } finally {
      await connection.query(rewrite('DELETE FROM analytics_visitors WHERE project = ?'), [project]);
      await connection.query(rewrite('DELETE FROM analytics_buckets WHERE project = ?'), [project]);
    }
  });

  it('counts bot identities across dates and buckets, intersects filters and isolates capacity buckets in both endpoints', async () => {
    const samples: [string,string,string,string,string,number,number,number,string[]][] = [
      ['traffic-a','2026-09-06','bot','chrome','/traffic',0,2,2,['same']],
      ['traffic-a','2026-09-07','desktop','bot','/traffic',0,3,2,['same','second']],
      ['traffic-a','2026-09-07','bot','bot','/other-traffic',0,1,0,[]],
      ['traffic-a','2026-09-07','desktop','chrome','/traffic',0,1,1,['same']],
      ['traffic-a','2026-09-07','unknown','unknown','/traffic',0,1,0,[]],
      ['traffic-a','2026-09-07','other','other','/:other',1,4,2,['same']],
      ['traffic-b','2026-09-07','bot','bot','/traffic',0,1,1,['same']],
    ];
    for (const [index, [project,day,device,browser,path,overflow,pv,identified,ids]] of samples.entries()) {
      const hash = createHash('sha256').update('traffic-' + index).digest('hex');
      await connection.query(rewrite('INSERT INTO analytics_buckets (day,hour,project,bucketHash,path,referrer,country,region,device,browser,os,language,isOverflow,pageViews,identifiedPageViews) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)'), [day,12,project,hash,path,'direct','ZZ','unknown',device,browser,'unknown','unknown',overflow,pv,identified]);
      for (const id of ids) await connection.query(rewrite('INSERT INTO analytics_visitors (project,day,bucketHash,visitorHash) VALUES (?,?,?,?)'), [project,day,hash,createHash('sha256').update(id).digest('hex')]);
    }
    const database = { query: vi.fn(async (sql: string, params?: unknown[]) => { const [rows] = await connection.query(rewrite(sql),params); return rows as TrendRows; }) };
    const q = { from: '2026-09-06', to: '2026-09-07', filters: { project: 'traffic-a' } };
    const dashboard = await readDashboard(database,q,NOW), trends = await readProjectTrends(database,q,NOW);
    expect(database.query).toHaveBeenCalledTimes(2);
    expect(dashboard.traffic).toEqual({ bots: { pageViews: 6, identifiedPageViews: 4, uniqueVisitors: 2, uvComplete: false }, nonBots: { pageViews: 2, identifiedPageViews: 1, uniqueVisitors: 1, uvComplete: false }, unclassified: { pageViews: 4, identifiedPageViews: 2, uniqueVisitors: 1, uvComplete: false } });
    expect(trends.traffic).toEqual(dashboard.traffic); expect(trends.projects[0].traffic).toEqual(dashboard.traffic);
    expect(dashboard.metrics).toMatchObject({ pageViews: 12, uniqueVisitors: 2 });
    const both = { ...q, filters: { path: '/traffic' } };
    const all = await readDashboard(database,both,NOW), allTrends = await readProjectTrends(database,both,NOW);
    expect(all.traffic.bots).toEqual({ pageViews: 6, identifiedPageViews: 5, uniqueVisitors: 3, uvComplete: false });
    expect(allTrends.traffic).toEqual(all.traffic);
    const botFilter = { ...q, filters: { project: 'traffic-a', device: 'bot', path: '/traffic' } };
    const filtered = await readDashboard(database,botFilter,NOW), filteredTrends = await readProjectTrends(database,botFilter,NOW);
    expect(filtered.traffic.bots).toEqual({ pageViews: 2, identifiedPageViews: 2, uniqueVisitors: 1, uvComplete: true });
    expect(filtered.traffic.nonBots.pageViews).toBe(0); expect(filtered.traffic.unclassified.pageViews).toBe(0);
    expect(filtered.coverage.scopeOverflowPageViews).toBe(4); expect(filteredTrends.traffic).toEqual(filtered.traffic);
    const overflow = await readDashboard(database,{ ...q, filters: { project: 'traffic-a', device: 'other' } },NOW);
    expect(overflow.traffic.unclassified.uniqueVisitors).toBe(1); expect(overflow.traffic.nonBots.pageViews).toBe(0);
  });

});
