import { describe, expect, it, vi } from 'vitest';
import { emptyDashboard, parseDashboardQuery } from '../src/analytics/dashboard';
import { emptyProjectTrends, type ProjectTrend } from '../src/analytics/project-trends';
import { checkAnalyticsReadiness } from '../src/scripts/check-analytics-readiness';

const now = new Date('2026-09-08T00:00:00.000Z');
const environment = { PORT: '2003', MOFU_ADMIN_TOKEN: 'test-authorization-never-log' };

function fixture() {
  const query = parseDashboardQuery({}, now);
  const dashboard = emptyDashboard(query, true, now);
  const trends = emptyProjectTrends(query, true, now);
  function project(name: string, pv: number, identified: number, uv: number | null): ProjectTrend {
    return {
      project: name, displayName: name, description: null, firstRecordedDate: pv ? query.from : null,
      pageViews: pv, previousPageViews: 0, uniqueVisitors: uv, previousUniqueVisitors: 0, changePercent: null,
      daily: dashboard.daily.map((day, index) => ({ ...day, pageViews: index === 0 ? pv : 0, uniqueVisitors: index === 0 ? uv : 0 })),
      coverage: { ...trends.coverage, identifiedPageViews: identified, uvComplete: identified === pv },
      breakdowns: { referrers: [], pages: [], countries: [], devices: [] },
    };
  }
  trends.projects = [project('lumen', 5, 5, 2), project('atlas', 4, 0, null), project('sandbox', 0, 0, 0)];
  trends.coverage.identifiedPageViews = 5;
  trends.coverage.uvComplete = false;
  Object.assign(dashboard.metrics, { pageViews: 9, uniqueVisitors: 2, activeProjects: 2 });
  Object.assign(dashboard.coverage, { identifiedPageViews: 5, uvComplete: false });
  Object.assign(dashboard.daily[0], { pageViews: 9, uniqueVisitors: 2 });
  dashboard.breakdowns.projects = [{ value: 'lumen', pageViews: 5 }, { value: 'atlas', pageViews: 4 }];
  return { dashboard, trends };
}
function mockRequests(data = fixture()) {
  return vi.fn<typeof fetch>().mockResolvedValueOnce(Response.json({ code: 0, data: data.dashboard }))
    .mockResolvedValueOnce(Response.json({ code: 0, data: data.trends }));
}

describe('read-only analytics activation readiness', () => {
  it('checks both local GETs with one explicit UTC range and accepts mixed full, historical and zero UV', async () => {
    const fetchImpl = mockRequests();
    await expect(checkAnalyticsReadiness({ environment, now, fetchImpl })).resolves.toEqual({ projects: 3, activeProjects: 2, dashboardPageViews: 9, projectPageViews: 9 });
    expect(fetchImpl).toHaveBeenCalledTimes(2);
    fetchImpl.mock.calls.forEach(([input, init], index) => {
      expect(String(input)).toBe(`http://127.0.0.1:2003/api/v1/analytics/${index ? 'project-trends' : 'dashboard'}?from=2026-09-02&to=2026-09-08`);
      expect(init?.method).toBe('GET');
      expect(init?.redirect).toBe('error');
      expect(init?.signal).toBeInstanceOf(AbortSignal);
      expect(init?.body).toBeUndefined();
      expect(new Headers(init?.headers).get('Authorization')).toBe(`Bearer ${environment.MOFU_ADMIN_TOKEN}`);
    });
  });

  it('permits new visits between requests instead of requiring equal independent PV or UV snapshots', async () => {
    const data = fixture();
    data.trends.projects[0].pageViews += 2;
    data.trends.projects[0].daily[0].pageViews += 2;
    data.trends.projects[0].coverage.uvComplete = false;
    await expect(checkAnalyticsReadiness({ environment, now, fetchImpl: mockRequests(data) })).resolves.toMatchObject({ dashboardPageViews: 9, projectPageViews: 11 });
  });

  it.each([
    ['dashboard exclusion', (data: ReturnType<typeof fixture>) => { data.dashboard.excludedProjects = []; }],
    ['Hachime returned', (data: ReturnType<typeof fixture>) => { data.trends.projects[0].project = 'mofu'; }],
    ['missing UV field', (data: ReturnType<typeof fixture>) => { delete (data.dashboard.metrics as Partial<typeof data.dashboard.metrics>).uniqueVisitors; }],
    ['fabricated historical zero UV', (data: ReturnType<typeof fixture>) => { data.trends.projects[1].uniqueVisitors = 0; }],
    ['missing coverage field', (data: ReturnType<typeof fixture>) => { delete (data.trends.coverage as Partial<typeof data.trends.coverage>).previousUvComplete; }],
    ['truncated project directory', (data: ReturnType<typeof fixture>) => { data.trends.projects = [data.trends.projects[0]]; }],
    ['inconsistent single-response daily total', (data: ReturnType<typeof fixture>) => { data.dashboard.daily[0].pageViews += 1; }],
  ] as const)('fails closed for %s', async (_label, mutate) => {
    const data = fixture(); mutate(data);
    await expect(checkAnalyticsReadiness({ environment, now, fetchImpl: mockRequests(data) })).rejects.toThrow();
  });

  it('sanitizes transport failures and rejects HTTP failures without reading or logging response bodies', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockRejectedValueOnce(new Error(`private request ${environment.MOFU_ADMIN_TOKEN}`));
    await expect(checkAnalyticsReadiness({ environment, now, fetchImpl })).rejects.toThrow('dashboard: request failed');
    const response = new Response('private service error', { status: 503 });
    const json = vi.spyOn(response, 'json');
    fetchImpl.mockResolvedValueOnce(response);
    await expect(checkAnalyticsReadiness({ environment, now, fetchImpl })).rejects.toThrow('dashboard: HTTP 503');
    expect(json).not.toHaveBeenCalled();
  });

  it('rejects invalid API envelopes and authorization configuration before making dependent requests', async () => {
    const fetchImpl = vi.fn<typeof fetch>().mockResolvedValue(Response.json({ code: 401, message: 'private body' }));
    await expect(checkAnalyticsReadiness({ environment, now, fetchImpl })).rejects.toThrow('dashboard: API request failed');
    expect(fetchImpl).toHaveBeenCalledTimes(1);
    fetchImpl.mockClear();
    await expect(checkAnalyticsReadiness({ environment: { PORT: '2003' }, now, fetchImpl })).rejects.toThrow('Missing readiness admin authorization');
    await expect(checkAnalyticsReadiness({ environment: { ...environment, PORT: '2003/remote' }, now, fetchImpl })).rejects.toThrow('Invalid readiness port');
    expect(fetchImpl).not.toHaveBeenCalled();
  });
});
