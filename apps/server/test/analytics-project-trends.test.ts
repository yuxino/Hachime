import express from 'express';
import request from 'supertest';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/config/database', () => ({ ensureDataSourceInitialized: vi.fn() }));
vi.mock('../src/config/env', () => ({ getEnvironment: () => ({ analyticsEnabled: true }) }));
vi.mock('../src/analytics/enrichment', () => ({ enrichAnalyticsRequest: vi.fn(), getAnalyticsGeoStatus: vi.fn(), getAnalyticsAsnStatus: vi.fn() }));
import { parseDashboardQuery } from '../src/analytics/dashboard';
import { emptyProjectTrends, readProjectTrends } from '../src/analytics/project-trends';
import { AnalyticsService } from '../src/analytics/service';
import { createAnalyticsRouter } from '../src/analytics/routes';
import { createControlPlaneAuth } from '../src/middleware/control-plane-auth';

const NOW = new Date('2026-09-07T12:00:00Z');
const catalog = (project: string, date: string | null = null) => ({ kind: 'project' as const, project, displayName: `Name ${project}`, description: 'Project description', date, pageViews: 0, overflowPageViews: 0, scopeOverflowPageViews: 0, dimension: null, value: null });
const daily = (project: string, date: string, pageViews: number, overflowPageViews = 0, scopeOverflowPageViews = overflowPageViews) => ({
  kind: 'daily' as const, project, displayName: null, description: null, date, pageViews: String(pageViews), overflowPageViews: String(overflowPageViews), scopeOverflowPageViews: String(scopeOverflowPageViews), dimension: null, value: null,
});
afterEach(() => { vi.useRealTimers(); vi.clearAllMocks(); });

describe('all-project daily trends', () => {
  it('returns more than 50 projects including zero visits, aligns both periods, and performs one batch read', async () => {
    const query = vi.fn().mockResolvedValue([
      ...Array.from({ length: 72 }, (_, index) => catalog(`site-${String(index).padStart(2, '0')}`)),
      daily('site-00', '2026-09-01', 7), daily('site-00', '2026-09-07', 5),
      daily('site-00', '2026-08-25', 4), daily('site-00', '2026-08-31', 4),
      daily('site-71', '2026-09-07', 1), daily('historical-project', '2026-08-26', 3),
    ]);
    const database = vi.fn().mockResolvedValue({ query, transaction: vi.fn() });
    const result = await new AnalyticsService(database).projectTrends(parseDashboardQuery({}, NOW), NOW);
    expect(database).toHaveBeenCalledOnce();
    expect(query).toHaveBeenCalledOnce();
    expect(result.projects).toHaveLength(73);
    expect(result.timezone).toBe('Asia/Shanghai');
    expect(result.excludedProjects).toEqual(['mofu']);
    expect(result.previousRange).toEqual({ from: '2026-08-25', to: '2026-08-31' });
    const first = result.projects.find(item => item.project === 'site-00')!;
    expect(first).toMatchObject({ displayName: 'Name site-00', description: 'Project description', pageViews: 12, previousPageViews: 8, changePercent: 50 });
    expect(first.daily[0]).toEqual({ date: '2026-09-01', pageViews: 7, previousPageViews: 4, uniqueVisitors: null, previousUniqueVisitors: null });
    expect(first.daily[6]).toEqual({ date: '2026-09-07', pageViews: 5, previousPageViews: 4, uniqueVisitors: null, previousUniqueVisitors: null });
    expect(first.daily[3]).toEqual({ date: '2026-09-04', pageViews: 0, previousPageViews: 0, uniqueVisitors: 0, previousUniqueVisitors: 0 });
    expect(result.projects.find(item => item.project === 'site-70')).toMatchObject({ pageViews: 0, previousPageViews: 0, changePercent: null, firstRecordedDate: null, breakdowns: { referrers: [], pages: [], countries: [], devices: [] } });
    expect(result.projects.find(item => item.project === 'site-71')?.pageViews).toBe(1);
    expect(result.projects.find(item => item.project === 'historical-project')).toMatchObject({ displayName: null, pageViews: 0, previousPageViews: 3, changePercent: -100 });
    expect(result.projects.every(item => item.daily.length === 7)).toBe(true);
    const [sql, parameters] = query.mock.calls[0];
    expect(sql).not.toMatch(/\bLIMIT\b/i);
    expect(sql).toContain('GROUP BY project,day');
    expect(sql).toContain('FROM project_runtime_configs');
    expect(sql).toContain('FROM build_releases');
    expect(sql).toContain('retained AS (SELECT * FROM localized WHERE `day` BETWEEN (SELECT rangeFrom FROM bounds) AND (SELECT rangeTo FROM bounds) AND `project` NOT IN (?))');
    expect(sql).toContain('WHERE catalog.project NOT IN (?)');
    expect(sql).not.toMatch(/\b(ip|userAgent|visitorId|sessionId)\b/i);
    expect(parameters).toEqual(['2026-09-01', '2026-06-10', '2026-09-07', 'mofu', '2026-08-25', '2026-09-07', 'mofu']);
  });

  it('binds every joint filter and reports scope overflow without attributing unknown traffic to exact results', async () => {
    const filters = { project: 'site', path: '/docs', referrer: "quote'host", country: 'CN', region: 'CN-BJ', city: '北京市', operator: 'China Mobile', device: 'mobile', browser: 'safari', os: 'ios', language: 'zh' };
    const query = vi.fn().mockResolvedValue([catalog('site'), daily('site', '2026-09-07', 2, 0, 8), daily('site', '2026-08-31', 1, 0, 9)]);
    const result = await readProjectTrends({ query }, parseDashboardQuery(filters, NOW), NOW);
    expect(result.projects[0]).toMatchObject({ pageViews: 2, previousPageViews: 1, changePercent: 100, coverage: { overflowPageViews: 0, scopeOverflowPageViews: 8 } });
    expect(result.coverage).toEqual({ overflowPageViews: 0, scopeOverflowPageViews: 8, identifiedPageViews: 0, previousIdentifiedPageViews: 0, uvComplete: false, previousUvComplete: false });
    expect(result.excludedProjects).toEqual([]);
    const [sql, parameters] = query.mock.calls[0];
    expect(sql).toContain('retained AS (SELECT * FROM localized WHERE `day` BETWEEN (SELECT rangeFrom FROM bounds) AND (SELECT rangeTo FROM bounds) AND `project` = ?)');
    expect(sql).toContain('scope AS (SELECT * FROM retained WHERE day BETWEEN ? AND ?)');
    expect(sql).toContain("filtered AS (SELECT *, CASE WHEN isOverflow = 1 THEN 'unclassified' WHEN device = 'bot' OR browser = 'bot' THEN 'bots' ELSE 'nonBots' END trafficClass FROM scope WHERE `path` = ? AND `referrer` = ? AND `country` = ? AND `region` = ? AND `city` = ? AND `operator` = ? AND `device` = ? AND `browser` = ? AND `os` = ? AND `language` = ?)");
    expect(sql).toContain('WHERE catalog.project = ?');
    expect(sql).not.toContain(filters.referrer);
    expect(parameters).toEqual(['2026-09-01', '2026-06-10', '2026-09-07', 'site', '2026-08-25', '2026-09-07', ...Object.values(filters).slice(1), 'site']);
    expect(query).toHaveBeenCalledOnce();
  });

  it('bounds a 90-day response and database scan to retained UTC dates, without fabricating a comparison', async () => {
    const query = vi.fn().mockResolvedValue([catalog('zero'), catalog('active'), daily('active', '2026-09-07', 1)]);
    const result = await readProjectTrends({ query }, parseDashboardQuery({ from: '2026-06-10', to: '2026-09-07' }, NOW), NOW);
    expect(result.projects).toHaveLength(2);
    expect(result.projects.every(project => project.daily.length === 90)).toBe(true);
    expect(query.mock.calls[0][1]).toEqual(['2026-06-10', '2026-06-10', '2026-09-07', 'mofu', '2026-06-10', '2026-09-07', 'mofu']);
    expect(result.comparisonComplete).toBe(false);
    expect(result.projects.every(project => project.changePercent === null)).toBe(true);
  });

  it('preserves partial previous counts but suppresses growth when that period crosses retention', async () => {
    const query = vi.fn().mockResolvedValue([catalog('site'), daily('site', '2026-09-07', 10), daily('site', '2026-06-10', 2)]);
    const result = await readProjectTrends({ query }, parseDashboardQuery({ from: '2026-07-10', to: '2026-09-07' }, NOW), NOW);
    expect(result.comparisonComplete).toBe(false);
    expect(result.projects[0].previousPageViews).toBe(2);
    expect(result.projects[0].changePercent).toBeNull();
    expect(query.mock.calls[0][1][4]).toBe('2026-06-10');
  });

  it('returns retained first dates separately from filtered counts, and stably sorts each project breakdown', async () => {
    const query = vi.fn().mockResolvedValue([
      catalog('site', '2026-06-10'), catalog('quiet', '2026-07-01'),
      { ...daily('site', '2026-09-07', 7), kind: 'breakdown', dimension: 'referrers', value: 'z.example' },
      { ...daily('site', '2026-09-07', 7), kind: 'breakdown', dimension: 'referrers', value: 'a.example' },
      { ...daily('site', '2026-09-07', 14), kind: 'breakdown', dimension: 'pages', value: '/docs' },
      daily('site', '2026-09-07', 14),
    ]);
    const result = await readProjectTrends({ query }, parseDashboardQuery({ path: '/docs' }, NOW), NOW);
    const site = result.projects.find(project => project.project === 'site')!;
    expect(site).toMatchObject({ firstRecordedDate: '2026-06-10', pageViews: 14 });
    expect(site.breakdowns.referrers).toEqual([{ value: 'a.example', pageViews: 7 }, { value: 'z.example', pageViews: 7 }]);
    expect(site.breakdowns.pages).toEqual([{ value: '/docs', pageViews: 14 }]);
    expect(result.projects[0]).toMatchObject({ project: 'quiet', firstRecordedDate: '2026-07-01', pageViews: 0, breakdowns: { pages: [] } });
    const [sql] = query.mock.calls[0];
    expect(sql).toContain('first_recorded AS (SELECT project, MIN(day) firstRecordedDate FROM retained GROUP BY project)');
    expect(sql).toContain('PARTITION BY project,dimension ORDER BY pageViews DESC,value ASC');
    expect(sql).toContain('FROM ranked_breakdowns WHERE rowRank <= 5');
    expect(sql.match(/FROM filtered WHERE day >= \(SELECT currentFrom FROM bounds\) GROUP BY project,/g)).toHaveLength(5);
    expect(query).toHaveBeenCalledOnce();
  });

  it('keeps explicit Hachime queries available without default exclusions', async () => {
    const query = vi.fn().mockResolvedValue([catalog('mofu', '2026-09-01'), daily('mofu', '2026-09-07', 3)]);
    const result = await readProjectTrends({ query }, parseDashboardQuery({ project: 'mofu' }, NOW), NOW);
    expect(result.excludedProjects).toEqual([]);
    expect(result.projects[0]).toMatchObject({ project: 'mofu', pageViews: 3, firstRecordedDate: '2026-09-01' });
    expect(query.mock.calls[0][0]).not.toContain('NOT IN');
    expect(query.mock.calls[0][1]).toEqual(['2026-09-01', '2026-06-10', '2026-09-07', 'mofu', '2026-08-25', '2026-09-07', 'mofu']);
  });

  it('aligns one-day periods at UTC midnight and leaves empty catalog/zero baselines unambiguous', async () => {
    const now = new Date('2026-09-07T00:30:00+08:00');
    const parsed = parseDashboardQuery({ from: '2026-09-06', to: '2026-09-06' }, now);
    const empty = await readProjectTrends({ query: vi.fn().mockResolvedValue([]) }, parsed, now);
    expect(empty.projects).toEqual([]);
    expect(empty.previousRange).toEqual({ from: '2026-09-05', to: '2026-09-05' });
    const result = await readProjectTrends({ query: vi.fn().mockResolvedValue([catalog('new'), daily('new', '2026-09-06', 5)]) }, parsed, now);
    expect(result.projects[0].daily).toEqual([{ date: '2026-09-06', pageViews: 5, previousPageViews: 0, uniqueVisitors: null, previousUniqueVisitors: 0 }]);
    expect(result.projects[0].changePercent).toBeNull();
  });

  it('preserves distinct period UV, daily UV and identified coverage independently', async () => {
    const query = vi.fn().mockResolvedValue([
      { ...catalog('site'), uniqueVisitors: '2', previousUniqueVisitors: '1' }, catalog('legacy'), catalog('quiet'),
      { ...daily('site', '2026-09-06', 4), identifiedPageViews: '4', uniqueVisitors: '2' },
      { ...daily('site', '2026-09-07', 3), identifiedPageViews: '2', uniqueVisitors: '1' },
      { ...daily('site', '2026-08-31', 1), identifiedPageViews: '1', uniqueVisitors: '1' },
      daily('legacy', '2026-09-07', 5),
    ]);
    const result = await readProjectTrends({ query }, parseDashboardQuery({}, NOW), NOW);
    const site = result.projects.find(project => project.project === 'site')!;
    expect(site).toMatchObject({ pageViews: 7, uniqueVisitors: 2, previousPageViews: 1, previousUniqueVisitors: 1,
      coverage: { identifiedPageViews: 6, previousIdentifiedPageViews: 1, uvComplete: false, previousUvComplete: true } });
    expect(site.daily.slice(-2).map(day => day.uniqueVisitors)).toEqual([2, 1]);
    expect(site.daily[6].previousUniqueVisitors).toBe(1);
    expect(result.projects.find(project => project.project === 'legacy')).toMatchObject({ uniqueVisitors: null, coverage: { uvComplete: false } });
    expect(result.projects.find(project => project.project === 'quiet')).toMatchObject({ uniqueVisitors: 0, coverage: { uvComplete: true } });
    expect(result.coverage).toMatchObject({ identifiedPageViews: 6, previousIdentifiedPageViews: 1, uvComplete: false, previousUvComplete: true });
    expect(query).toHaveBeenCalledOnce();
    const [sql] = query.mock.calls[0];
    expect(sql).toContain('COUNT(DISTINCT IF(day >= (SELECT currentFrom FROM bounds),visitorHash,NULL))');
    expect(sql).toContain('COUNT(DISTINCT IF(day < (SELECT currentFrom FROM bounds),visitorHash,NULL))');
    expect(sql).toContain('FROM filtered JOIN analytics_visitors visitors ON visitors.project = filtered.project AND visitors.day = filtered.utcDay AND visitors.bucketHash = filtered.bucketHash');
    expect(sql).toContain('visitor_daily AS (SELECT project, day, COUNT(DISTINCT visitorHash) uniqueVisitors FROM matched_visitors GROUP BY project,day)');
  });
});

describe('project trend HTTP boundaries', () => {
  function app(enabled = true) {
    const service = { record: vi.fn(), summary: vi.fn().mockResolvedValue({ project: 'trends' }), dashboard: vi.fn(), projectTrends: vi.fn().mockResolvedValue(emptyProjectTrends(parseDashboardQuery({}, NOW), true, NOW)) };
    const app = express();
    app.use(createControlPlaneAuth({ adminToken: 'admin-test', releaseToken: 'release-test', adminAuthEnabled: true }));
    const router = createAnalyticsRouter({ enabled: () => enabled, service, resolveProject: async () => null, canAccessProject: async () => false });
    app.use('/api/v1/analytics', router);
    app.use('/analytics', router);
    return { app, service };
  }

  it('requires admin, rejects the unversioned alias, and keeps private no-store responses', async () => {
    const { app: server, service } = app();
    await request(server).get('/api/v1/analytics/project-trends?invalid=1').expect(401);
    await request(server).get('/api/v1/analytics/project-trends').set('Authorization', 'Bearer release-test').expect(403);
    await request(server).get('/analytics/project-trends').set('Authorization', 'Bearer admin-test').expect(404);
    expect(service.projectTrends).not.toHaveBeenCalled();
    const response = await request(server).get('/api/v1/analytics/project-trends?country=CN&path=%2Fdocs').set('Authorization', 'Bearer admin-test').expect(200);
    expect(response.headers['cache-control']).toContain('no-store');
    expect(service.projectTrends).toHaveBeenCalledOnce();
    expect(service.projectTrends).toHaveBeenCalledWith(expect.objectContaining({ filters: { country: 'CN', path: '/docs' } }));
    expect(service.record).not.toHaveBeenCalled();
    expect(service.summary).not.toHaveBeenCalled();
  });

  it('does not shadow the pre-existing summary endpoint for a project named trends', async () => {
    const { app: server, service } = app();
    const response = await request(server).get('/api/v1/analytics/projects/trends?days=7').set('Authorization', 'Bearer admin-test').expect(200);
    expect(response.body.data.project).toBe('trends');
    expect(service.summary).toHaveBeenCalledWith('trends', 7);
    expect(service.projectTrends).not.toHaveBeenCalled();
  });

  it.each(['from=2026-02-30', 'from=2026-06-09&to=2026-09-07', 'from=2026-09-08', 'from=2026-09-07&to=2026-09-01', 'project[]=site', 'country[]=CN', 'limit=50', 'path=%2Fdocs%3Ftoken%3Dx'])('rejects malformed or unbounded filters: %s', async search => {
    vi.useFakeTimers({ toFake: ['Date'] });
    vi.setSystemTime(NOW);
    const { app: server, service } = app();
    await request(server).get(`/api/v1/analytics/project-trends?${search}`).set('Authorization', 'Bearer admin-test').expect(400);
    expect(service.projectTrends).not.toHaveBeenCalled();
  });

  it('returns an explicit disabled response without reading any project directory or aggregates', async () => {
    const { app: server, service } = app(false);
    const response = await request(server).get('/api/v1/analytics/project-trends').set('Authorization', 'Bearer admin-test').expect(200);
    expect(response.body.data.enabled).toBe(false);
    expect(response.body.data.projects).toEqual([]);
    expect(response.body.data.excludedProjects).toEqual(['mofu']);
    expect(service.projectTrends).not.toHaveBeenCalled();
  });
});
