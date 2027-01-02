// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, configure, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { AnalyticsDashboard } from '../../types';
import { AnalyticsWorkspace } from './AnalyticsWorkspace';
import { dashboardFixture } from './analytics-fixture.test-data';
import { explorationFilters, parseExploration } from './analytics-exploration';
import { projectTrendsFixture } from './project-trends-fixture.test-data';
import type { BehaviorStep } from './behavior-types';
import { behaviorFixture } from './behavior-fixture.test-data';
import { browserDirectoryFixture } from './browser-directory-fixture.test-data';
import { parseAnalyticsSearch, parseAnalyticsView, rangeForDays } from './analytics-model';

configure({ asyncUtilTimeout: 3000 });
function NavigationProbe() {
  const location = useLocation(),
    navigate = useNavigate();
  return (
    <>
      <output data-testid="location">{location.search}</output>
      <output data-testid="hash">{location.hash}</output>
      <button onClick={() => navigate(-1)}>Back test</button>
      <button onClick={() => navigate(1)}>Forward test</button>
    </>
  );
}
function show(search = '', project?: string) {
  if (search && !search.startsWith('?')) search = `?${search}`;
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[`/analytics${search}`]}>
        <AnalyticsWorkspace project={project} />
        <NavigationProbe />
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return client;
}
function showExploration(search = '', steps: { dimension: 'country' | 'project' | 'path' | 'referrer' | 'region' | 'city' | 'language'; value: string }[] = [{ dimension: 'country', value: 'CN' }]) {
  const params = new URLSearchParams(search);
  params.set('explore', JSON.stringify(steps));
  show(`?${params}`);
}
function response(data: unknown) {
  return new Response(JSON.stringify({ code: 0, data }), { headers: { 'Content-Type': 'application/json' } });
}
function failure(status = 503) {
  return new Response(JSON.stringify({ code: status, message: '统计服务暂不可用', data: null }), { status });
}
function mockApi(dashboard = dashboardFixture()) {
  const fetchMock = vi.fn().mockImplementation((url: string) => {
    if (url.includes('/analytics/browser-context')) return Promise.resolve(response({ sharedDomain: null, clientIp: null, network: { country: 'unknown', region: 'unknown', city: 'unknown', operator: 'unknown' } }));
    const params = new URL(url, 'https://qa.test').searchParams;
    if (url.includes('/analytics/browsers')) {
      const directory = browserDirectoryFixture(2, parseAnalyticsSearch(`?${params}`));
      directory.pagination.limit = Number(params.get('limit') || 50);
      if (params.has('project')) {
        for (const browser of directory.browsers) {
          browser.projects = [params.get('project')!];
          browser.recentVisit.project = params.get('project')!;
        }
      }
      return Promise.resolve(response(directory));
    }
    const scoped: AnalyticsDashboard = {
      ...dashboard,
      breakdownMetric: params.get('breakdownMetric') === 'uv' ? 'uv' : 'pv',
      range: { from: params.get('from') || dashboard.range.from, to: params.get('to') || dashboard.range.to },
      filters: Object.fromEntries([...params].filter(([key]) => !['from', 'to', 'breakdownMetric', 'steps', 'windowMinutes', 'explore'].includes(key))),
    };
    if (url.includes('/analytics/attribution')) {
      const { event, target, ...filters } = scoped.filters as Record<string, string>;
      const totals = { pageViews: 4, actions: target ? 1 : 2, actionVisits: 1 };
      return Promise.resolve(response({
        enabled: true, timezone: 'Asia/Shanghai', range: scoped.range, filters, event: event ?? null, packages: target === 'package',
        totals, sources: [{ ...totals, referrer: filters.referrer || 'news.example.org' }], eventNames: ['download'],
        evidence: { unknownActions: 0, taggedActions: 0, inAppActions: 0, moreChannels: false,
          channels: [{ ...totals, source: 'monthly-mail' }] },
        coverage: { directViews: 0, directTagged: 0, directInApp: 0, captureLimited: false, moreSources: false },
      }));
    }
    if (url.includes('/analytics/acquisition')) {
      return Promise.resolve(response({
        enabled: true, timezone: 'UTC', range: scoped.range, filters: scoped.filters,
        totals: { pageViews: 14, entries: 7, utmPageViews: 3, appContainerPageViews: 0, referrerUrlPageViews: 0, unknownReferrerPageViews: 2, overflowPageViews: 1 },
        utmSources: [], appContainers: [], referrerUrls: [],
        utmCampaigns: [{ source: 'newsletter', medium: 'email', campaign: 'launch', pageViews: 3, entries: 1 }],
      }));
    }
    const trends = projectTrendsFixture(scoped);
    if (url.includes('/analytics/funnel')) {
      const report = behaviorFixture({ ...scoped.range, ...scoped.filters, project: scoped.filters.project || 'lumen' });
      const steps = JSON.parse(params.get('steps')!) as BehaviorStep[];
      return Promise.resolve(response({ ...report, windowMinutes: Number(params.get('windowMinutes')), steps: steps.map((step, index) => ({ ...step, visits: [90, 60, 40][index], dropped: [0, 30, 20][index] })) }));
    }
    return Promise.resolve(
      response(
        url.includes('/analytics/dashboard')
          ? scoped
          : url.includes('/analytics/behavior')
            ? behaviorFixture({ ...scoped.range, ...scoped.filters, project: scoped.filters.project || 'lumen' })
          : url.includes('/analytics/project-trends')
            ? trends
            : [
                {
                  project: 'lumen',
                  displayName: 'Lumen',
                  liveUrl: 'https://lumen.example.com',
                  currentVersion: 4,
                  currentStatus: 'active',
                  latestAvailableVersion: 8,
                  latestAvailableUrl: 'https://lumen-v8.example.com/',
                },
                { project: 'atlas', displayName: 'Atlas' },
                { project: 'mofu', displayName: 'Hachime' },
              ],
      ),
    );
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
const locationParams = () => new URLSearchParams(screen.getByTestId('location').textContent || '');

it('stops refreshing hidden overview readers when switching to the visitor directory and resumes on return', async () => {
  const fetch = mockApi();
  const range = rangeForDays(7);
  show(`?from=${range.from}&to=${range.to}`, 'lumen');
  await screen.findByLabelText('总体访问趋势');
  fireEvent.click(screen.getByRole('button', { name: '访客记录' }));
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  fetch.mockClear();
  await ready('刷新访问统计');
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => url.includes('/analytics/browsers'))).toBe(true));
  expect(fetch.mock.calls.some(([url]) => /analytics\/(behavior|dashboard|project-trends|funnel|acquisition|attribution)/.test(url))).toBe(false);
  fetch.mockClear();
  fireEvent.click(screen.getByRole('button', { name: '概览' }));
  await screen.findByLabelText('总体访问趋势');
  expect(fetch.mock.calls.some(([url]) => /analytics\/(behavior|funnel)/.test(url))).toBe(false);
  await ready('查看访问路径与转化');
  await screen.findByLabelText('行为记录概览');
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => url.includes('/analytics/behavior'))).toBe(true));
});
async function ready(name: string) {
  const button = await (screen.queryByRole('dialog') ? within(screen.getByRole('dialog')) : screen).findByRole('button', { name });
  await waitFor(() => expect((button as HTMLButtonElement).disabled).toBe(false));
  fireEvent.click(button);
}
async function view(name: string) {
  fireEvent.click(await screen.findByRole('button', { name }));
}
async function jumpToSources() {
  fireEvent.click(await screen.findByRole('link', { name: '来源与流量' }));
  await screen.findByRole('region', { name: '流量构成' });
}
async function chooseDate(name: string) {
  fireEvent.click(await screen.findByRole('combobox', { name: '日期快捷选择' }));
  fireEvent.click(await screen.findByRole('option', { name }));
}
afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe('analytics workspace', () => {
  it('shows attribution, traffic and daily data without opening visitor records', async () => {
    const fetch = mockApi();
    show('', 'sample');
    await screen.findByLabelText('总体访问趋势');
    expect(screen.getByRole('region', { name: '流量构成' }).closest('details')).toBeNull();
    expect(screen.getByRole('table', { name: '每日访问明细' }).closest('details')).toBeNull();
    const channels = within(await screen.findByRole('region', { name: '渠道归因与打开环境' }));
    expect(channels.getByText('launch')).toBeTruthy();
    expect(channels.getByRole('button', { name: /UTM 活动.*3 PV/ }).getAttribute('aria-pressed')).toBe('true');
    expect(channels.getByText(/未识别 HTTP 来源/).textContent).toContain('2 PV');
    expect(channels.getByText(/合并/).textContent).toContain('1 PV');
    const attribution = within(await screen.findByRole('region', { name: '哪些来源带来了操作？' }));
    expect(await attribution.findByText('news.example.org')).toBeTruthy();
    const channelValues = () => within(attribution.getByRole('row', { name: /monthly-mail/ })).getAllByRole('cell').map(el => el.textContent);
    expect(channelValues()).toEqual(['4', '2', '1']);
    fireEvent.click(attribution.getByRole('combobox', { name: '按操作筛选' }));
    fireEvent.click(await screen.findByRole('option', { name: '应用包与 ZIP 点击' }));
    await attribution.findByText('news.example.org');
    expect(channelValues()).toEqual(['4', '1', '1']);
    const requests = fetch.mock.calls.filter(([url]) => url.includes('/analytics/attribution'));
    expect(requests).toHaveLength(2);
    const params = new URL(requests[1][0], 'https://qa.test').searchParams;
    expect(Object.fromEntries(params)).toMatchObject({ project: 'sample', event: 'download', target: 'package' });
    expect(fetch.mock.calls.filter(([url]) => url.includes('/analytics/acquisition'))).toHaveLength(1);
    expect(fetch.mock.calls.some(([url]) => /analytics\/(behavior|browsers|funnel|visitors)/.test(url))).toBe(false);
  });
  it('opens the readable overview by default without requesting the hidden visitor directory', async () => {
    const fetch = mockApi();
    show();
    expect(await screen.findByRole('table', { name: '各项目访问表现' })).toBeTruthy();
    expect(screen.getByRole('button', { name: '概览' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.getByRole('button', { name: '访客记录' }).getAttribute('aria-pressed')).toBe('false');
    expect(screen.queryByRole('group', { name: '统计指标' })).toBeNull();
    expect(screen.getByRole('group', { name: '趋势指标' })).toBeTruthy();
    expect(fetch.mock.calls.some(([url]) => url.includes('/analytics/browsers'))).toBe(false);
    expect(parseAnalyticsView(locationParams().toString()).section).toBe('projects');
  });
  it('takes a source directly to the filtered visitor list instead of opening a drilldown dialog', async () => {
    mockApi();
    show('?breakdownMetric=pv');
    await screen.findByRole('table', { name: '各项目访问表现' });
    await ready('查看相关访客：GitHub');
    expect(await screen.findByRole('list', { name: '日期范围内的浏览器列表' })).toBeTruthy();
    expect(locationParams().get('section')).toBe('visitors');
    expect(locationParams().get('referrer')).toBe('github.com');
    expect(screen.queryByRole('dialog', { name: '访问详情' })).toBeNull();
    expect(screen.getByRole('status', { name: '当前访客筛选' }).textContent).toContain('GitHub');
  });
  it('opens a project as a clear page destination rather than a modal', async () => {
    mockApi();
    show('?breakdownMetric=pv');
    const summary = within(await screen.findByRole('table', { name: '各项目访问表现' }));
    fireEvent.click(summary.getByRole('button', { name: '查看 Lumen 的访问统计' }));
    expect(await screen.findByRole('heading', { name: 'Lumen 的访问统计' })).toBeTruthy();
    expect(locationParams().get('project')).toBe('lumen');
    expect(locationParams().get('section')).toBe('trend');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('shows the selected country and project journeys inside the same detail panel', async () => {
    const fetchMock = mockApi(); showExploration('?breakdownMetric=pv');
    await ready('查看项目：Lumen');
    const modal = within(screen.getByRole('dialog'));
    expect(await modal.findByRole('region', { name: '最近访问' })).toBeTruthy();
    expect(modal.queryByRole('form', { name: '设置转化漏斗' })).toBeNull();
    fireEvent.click(modal.getByRole('button', { name: '查看汇总路径' }));
    expect(modal.getByRole('button', { name: '第 1 步：首页 /，90 次访问' })).toBeTruthy();
    const url = fetchMock.mock.calls.find(([url]) => url.includes('/analytics/behavior'))![0];
    const params = new URL(url, 'https://qa.test').searchParams;
    expect(params.get('country')).toBe('CN');
    expect(params.get('project')).toBe('lumen');
    expect(locationParams().get('project')).toBeNull();
    expect(locationParams().get('country')).toBeNull();
  });
  it('refreshes the open visit and funnel with the same country/project and offers working detail shortcuts', async () => {
    const fetchMock = mockApi(); showExploration();
    await ready('查看项目：Lumen');
    const modal = within(screen.getByRole('dialog'));
    const visits = await modal.findByRole('region', { name: '最近访问' });
    expect(modal.queryByRole('button', { name: '刷新访问路径' })).toBeNull();
    fireEvent.click(within(visits).getAllByLabelText(/查看访问.*的经过/)[0]);
    expect(visits.querySelector('details')?.open).toBe(true);
    fireEvent.click(within(visits).getAllByRole('button', { name: /用访问.*设置漏斗/ })[0]);
    await modal.findByLabelText('漏斗分析结果');
    fetchMock.mockClear();
    await ready('刷新详情');
    await waitFor(() => expect(fetchMock.mock.calls.filter(([url]) => url.includes('/analytics/'))).toHaveLength(2));
    // The funnel replaces the behavior reader; refresh only the visible readers.
    expect(fetchMock.mock.calls.map(([url]) => new URL(url, 'https://qa.test').pathname).sort()).toEqual(['/api/v1/analytics/dashboard', '/api/v1/analytics/funnel']);
    for (const [url] of fetchMock.mock.calls) {
      const params = new URL(url, 'https://qa.test').searchParams;
      expect(params.get('country')).toBe('CN');
      expect(params.get('project')).toBe('lumen');
    }
    fireEvent.click(modal.getByRole('button', { name: '每日趋势' }));
    const trend = modal.getByLabelText('每日趋势内容') as HTMLDetailsElement;
    expect(trend.open).toBe(true);
    expect(document.activeElement).toBe(trend);
    fireEvent.click(modal.getByRole('button', { name: '访客行为' }));
    expect(document.activeElement).toBe(modal.getByLabelText('访问记录内容'));
    fireEvent.click(modal.getByRole('button', { name: '返回访问记录' }));
    expect(visits.querySelector('details')?.open).toBe(true);
  });
  it('opens the location breakdown for unidentified networks with the same scope and no visitor lookup', async () => {
    const data = dashboardFixture();
    data.breakdowns.operators = [{ value: 'unknown', pageViews: 65 }, { value: 'Example Network', pageViews: 35 }];
    const requests = mockApi(data);
    const original = requests.getMockImplementation()!;
    requests.mockImplementation(async url => {
      const result = await original(url);
      if (!url.includes('/analytics/dashboard') || !url.includes('operator=unknown')) return result;
      const payload = await result.json();
      payload.data.breakdowns.countries = [{ value: 'CN', pageViews: 61 }, { value: 'ZZ', pageViews: 4 }];
      return response(payload.data);
    });
    const dates = rangeForDays(30);
    show(`?project=sample&referrer=github.com&from=${dates.from}&to=${dates.to}&geoView=city`);
    await jumpToSources();
    const networks = within(screen.getByRole('region', { name: '网络组织' }));
    expect(networks.getByRole('button', { name: '查看相关访客：未识别组织' })).toBeTruthy();
    expect(networks.getByText(/地区和访问来源/)).toBeTruthy();
    // A new filter chip increases the fixed header height before the resize callback.
    const toolbar = document.querySelector<HTMLElement>('.analytics-toolbar')!;
    vi.spyOn(toolbar, 'getBoundingClientRect').mockImplementation(() => new DOMRect(0, 0, 900,
      toolbar.querySelector('.analytics-active-filters') ? 96 : 50));
    fireEvent.click(networks.getByRole('button', { name: '查看地区分布' }));
    const geography = screen.getByRole('region', { name: '访问地区' });
    expect(await within(geography).findByText('61')).toBeTruthy();
    expect(within(geography).getByText('未知地区')).toBeTruthy();
    await waitFor(() => expect(document.activeElement).toBe(geography));
    expect(toolbar.parentElement?.style.getPropertyValue('--analytics-toolbar-height')).toBe('96px');
    expect(Object.fromEntries(locationParams())).toMatchObject({
      ...dates, project: 'sample', referrer: 'github.com', operator: 'unknown', geoView: 'country',
    });
    expect(requests.mock.calls.some(([url]) => /analytics\/(behavior|browsers|visitors)/.test(url))).toBe(false);
    await ready('Back test');
    expect(locationParams().has('operator')).toBe(false);
    expect(locationParams().get('geoView')).toBe('city');
    await ready('查看相关访客：未识别组织');
    expect(locationParams().get('section')).toBe('visitors');
    expect(locationParams().get('operator')).toBe('unknown');
    expect(locationParams().get('referrer')).toBe('github.com');
  });
  it('shows geography, client dimensions and network organizations without expansion', async () => {
    mockApi();
    show('?breakdownMetric=pv');
    const geography = await screen.findByRole('region', { name: '访问地区' });
    expect(within(geography).getByRole('button', { name: '查看相关访客：中国' })).toBeTruthy();
    fireEvent.click(within(screen.getByRole('group', { name: '客户端维度' })).getByRole('button', { name: '浏览器' }));
    expect(screen.getByRole('region', { name: '访问地区' })).toBe(geography);
    expect((await screen.findByRole('region', { name: '网络组织' })).closest('details')).toBeNull();
    expect(screen.queryByRole('button', { name: '查看地区分布' })).toBeNull();
    await ready('查看相关访客：中国');
    expect(await screen.findByRole('list', { name: '日期范围内的浏览器列表' })).toBeTruthy();
    expect(locationParams().get('country')).toBe('CN');
    expect(locationParams().get('section')).toBe('visitors');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('keeps the quality scope on drill-down and clears version when switching sites', async () => {
    const api = mockApi();
    const fallback = api.getMockImplementation()!;
    const scopes: URLSearchParams[] = [];
    api.mockImplementation((url: string) => {
      if (!url.includes('/analytics/quality?')) return fallback(url);
      const params = new URL(url, 'https://qa.test').searchParams;
      scopes.push(params);
      const { from, to, releaseVersion, ...filters } = Object.fromEntries(params);
      const metric = { samples: 1, p50: null, p75: 125, p95: null, goodRate: null };
      return Promise.resolve(response({
        enabled: true, timezone: 'UTC', range: { from, to }, filters,
        engagement: { pageViews: 9, engagementSamples: 0 },
        vitals: { ttfb: metric, fcp: { ...metric, p75: releaseVersion ? 640 : 850 },
          lcp: { ...metric, p75: 1900 }, cls: { ...metric, p75: 0 }, inp: { ...metric, samples: 0, p75: null } },
        pages: [{ path: '/docs', pageViews: 9, lcpP75: 1900 }], errors: [], viewports: [], colorSchemes: [],
      }));
    });
    show('?section=quality&project=lumen');
    expect(await screen.findByText('850ms')).toBeTruthy();
    expect(screen.getByText('125ms')).toBeTruthy();
    expect(screen.getByText('0.000')).toBeTruthy();
    const field = screen.getByLabelText('发布版本号');
    const apply = screen.getByRole('button', { name: '应用版本' });
    for (const value of ['0', '1e2', '1000001']) {
      fireEvent.change(field, { target: { value } });
      expect(apply.hasAttribute('disabled')).toBe(true);
    }
    expect(scopes).toHaveLength(1);
    fireEvent.change(field, { target: { value: '4' } });
    fireEvent.click(apply);
    expect(await screen.findByText('640ms')).toBeTruthy();
    expect(screen.queryByText('850ms')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '/docs' }));
    for (const [label, device] of [['手机', 'mobile'], ['电脑', 'desktop']]) {
      fireEvent.click(screen.getByRole('combobox', { name: '筛选设备' }));
      fireEvent.click(await screen.findByRole('option', { name: label }));
      await waitFor(() => expect(Object.fromEntries(scopes.at(-1)!)).toMatchObject({
        project: 'lumen', releaseVersion: '4', path: '/docs', device,
      }));
      expect(await screen.findByText(/异常报告不支持/)).toBeTruthy();
    }
    fireEvent.click(screen.getByRole('combobox', { name: '筛选项目' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Atlas' }));
    await waitFor(() => expect(scopes.at(-1)?.get('project')).toBe('atlas'));
    expect(scopes.at(-1)?.has('releaseVersion')).toBe(false);
    expect(screen.queryByText('640ms')).toBeNull();
    expect(api.mock.calls.some(([url]) => /analytics\/(visitor|browsers|collect|attribution)/.test(url))).toBe(false);
  });

  it('stays on the quality tab when switching projects or returning to all projects', async () => {
    mockApi();
    show('?section=quality');
    expect(screen.getByRole('button', { name: '体验与质量' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('combobox', { name: '筛选项目' }));
    fireEvent.click(await screen.findByRole('option', { name: 'Lumen' }));
    expect(locationParams().get('project')).toBe('lumen');
    expect(locationParams().get('section')).toBe('quality');
    expect(screen.getByRole('button', { name: '体验与质量' }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.click(screen.getByRole('button', { name: '全部项目' }));
    expect(locationParams().has('project')).toBe(false);
    expect(locationParams().get('section')).toBe('quality');
    expect(screen.getByRole('button', { name: '体验与质量' }).getAttribute('aria-pressed')).toBe('true');
  });
  it('uses one local trend metric and keeps advanced project search and sorting local', async () => {
    const fetchMock = mockApi();
    show();
    await screen.findByRole('table', { name: '各项目访问表现' });
    expect(within(screen.getByRole('group', { name: '趋势指标' })).getByRole('button', { name: '浏览次数' }).getAttribute('aria-pressed')).toBe('true');
    expect(screen.queryByRole('tooltip')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '访客数说明' }));
    expect(screen.getByRole('tooltip').textContent).toContain('各项目分别去重，同一浏览器跨项目会重复');
    fireEvent.keyDown(screen.getByRole('button', { name: '访客数说明' }), { key: 'Escape' });
    expect(screen.getByRole('region', { name: '总体访问趋势' }).closest('details')).toBeNull();
    expect(screen.queryByRole('navigation', { name: '统计视图' })).toBeNull();
    expect(screen.queryByRole('option', { name: 'Hachime' })).toBeNull();
    await jumpToSources();
    const calls = fetchMock.mock.calls.length;
    fireEvent.change(screen.getByLabelText('搜索全部项目趋势'), { target: { value: 'Lumen' } });
    fireEvent.click(screen.getByLabelText('项目趋势排序'));
    fireEvent.click(screen.getByRole('option', { name: 'PV 从高到低' }));
    expect(screen.getByRole('region', { name: '总体访问趋势' }).closest('details')).toBeNull();
    expect(await screen.findByRole('button', { name: '查看相关访客：GitHub' })).toBeTruthy();
    expect(fetchMock.mock.calls.length).toBe(calls);
  });
  it('refreshes dashboard and project reports together on metric switch and totals exactly the project snapshot', async () => {
    const fetchMock = mockApi(),
      original = fetchMock.getMockImplementation()!;
    let visits = 10;
    fetchMock.mockImplementation(async (url: string) => {
      if (url.includes('/analytics/project-trends')) {
        const data = await (await original(url)).json();
        data.data.projects.forEach((project: { pageViews: number; uniqueVisitors: number }) => {
          project.pageViews = visits;
          project.uniqueVisitors = visits;
        });
        return response(data.data);
      }
      if (url.includes('/analytics/dashboard')) {
        const data = await (await original(url)).json();
        data.data.metrics.pageViews = 999;
        return response(data.data);
      }
      return original(url);
    });
    show('?breakdownMetric=pv');
    await screen.findByRole('table', { name: '各项目访问表现' });
    expect(screen.getByLabelText('访问概览指标').textContent).toContain('30');
    visits = 13;
    fireEvent.click(within(screen.getByRole('group', { name: '趋势指标' })).getByRole('button', { name: '访客数' }));
    await waitFor(() => expect(screen.getByLabelText('访问概览指标').textContent).toContain('39'));
    expect(fetchMock.mock.calls.filter(([url]) => url.includes('/analytics/project-trends'))).toHaveLength(2);
    expect(fetchMock.mock.calls.filter(([url]) => url.includes('/analytics/dashboard'))).toHaveLength(2);
    expect(screen.getByLabelText('访问概览指标').textContent).not.toContain('999');
  });
  it('uses the same project report for overall bot counts and keeps daily values visible', async () => {
    const fetchMock = mockApi(), original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(async (url: string) => {
      const result = await original(url);
      if (!url.includes('/analytics/dashboard') && !url.includes('/analytics/project-trends')) return result;
      const payload = await result.json();
      const bots = url.includes('project-trends') ? 8 : 59;
      payload.data.traffic = {
        bots: { pageViews: 60, uniqueVisitors: bots, identifiedPageViews: 60, uvComplete: true },
        nonBots: { pageViews: 40, uniqueVisitors: 20, identifiedPageViews: 40, uvComplete: true },
        unclassified: { pageViews: 0, uniqueVisitors: 0, identifiedPageViews: 0, uvComplete: true },
      };
      return response(payload.data);
    });
    show();
    const bots = within(await screen.findByLabelText('已识别机器人'));
    expect(bots.getByText('8')).toBeTruthy();
    expect(bots.queryByText('59')).toBeNull();
    expect(screen.getByRole('table', { name: '每日访问明细' }).closest('details')).toBeNull();
  });
  it('keeps available project statistics and official links when only the distribution report fails', async () => {
    const fetchMock = mockApi(),
      original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation((url) =>
      url.includes('/analytics/dashboard') ? Promise.resolve(failure()) : original(url),
    );
    show('?country=CN&path=%2Fdocs');
    const summary = within(await screen.findByRole('table', { name: '各项目访问表现' }));
    const link = await summary.findByRole('link', { name: '打开官网：Lumen（新标签页）' });
    expect(link.getAttribute('href')).toBe('https://lumen.example.com/');
    expect(screen.getByText(/访问分布暂时无法加载/)).toBeTruthy();
  });
  it('loads a scoped project and returns to the project list with the same dimensions and date', async () => {
    const fetchMock = mockApi();
    show('?project=lumen&country=CN&path=%2Fdocs&section=trend');
    await screen.findByRole('heading', { name: 'Lumen 的访问统计' });
    expect(locationParams().get('section')).toBe('trend');
    expect(locationParams().get('country')).toBe('CN');
    await screen.findByRole('slider');
    expect(screen.queryByRole('table', { name: '各项目访问表现' })).toBeNull();
    expect(screen.getByRole('link', { name: '返回项目' }).getAttribute('href')).toBe('/projects/lumen');
    await view('全部项目');
    expect(locationParams().has('project')).toBe(false);
    expect(locationParams().get('path')).toBe('/docs');
    expect(await screen.findByRole('table', { name: '各项目访问表现' })).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([url]) => url.includes('/analytics/project-trends'))).toHaveLength(1);
  });
  it('keeps fixed project scope and never requests a whole-project report there', async () => {
    const fetchMock = mockApi();
    show('?project=atlas&country=CN', 'lumen');
    await screen.findByRole('slider');
    expect(screen.queryByRole('combobox', { name: '筛选项目' })).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => url.includes('project=lumen'))).toBe(true);
    expect(fetchMock.mock.calls.some(([url]) => url.includes('/analytics/project-trends'))).toBe(false);
  });
  it('explores country, project, page and source together without changing the overview and supports history', async () => {
    const fetchMock = mockApi();
    showExploration('?breakdownMetric=pv');
    const modal = await screen.findByRole('dialog', { name: '访问详情' });
    await ready('查看项目：Lumen');
    await ready('查看访问页面：/docs');
    await ready('查看访问来源：github.com');
    const scope = () => explorationFilters({ from: '', to: '' }, parseExploration(screen.getByTestId('location').textContent || ''));
    expect(scope()).toMatchObject({ country: 'CN', project: 'lumen', path: '/docs', referrer: 'github.com' });
    expect(locationParams().has('country')).toBe(false);
    expect(locationParams().has('project')).toBe(false);
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url.includes('country=CN') && url.includes('project=lumen') && url.includes('referrer=github.com'))).toBe(true));
    fireEvent.click(screen.getByText('Back test'));
    expect(scope().referrer).toBeUndefined();
    fireEvent.click(screen.getByText('Forward test'));
    expect(scope().referrer).toBe('github.com');
    fireEvent.click(within(modal).getByRole('button', { name: '关闭访问详情' }));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(document.body.style.overflow).not.toBe('hidden');
  });
  it('starts from a source or project and keeps safe external links separate from exploration', async () => {
    mockApi();
    showExploration('?breakdownMetric=pv');
    const external = await screen.findByRole('link', { name: '访问来源：github.com' });
    expect(external.getAttribute('href')).toBe('https://github.com/');
    await ready('查看访问来源：github.com');
    await ready('查看项目：Lumen');
    expect((await within(screen.getByRole('dialog')).findByRole('link', { name: '访问页面：/docs' })).getAttribute('href')).toBe('https://lumen.example.com/docs');
    await ready('关闭访问详情');
    expect(screen.queryByRole('dialog')).toBeNull();
  });
  it('keeps country, raw city and language conditions distinct inside details', async () => {
    const data = dashboardFixture();
    data.breakdowns.cities = [{ value: 'Hangzhou', pageViews: 100 }];
    const fetchMock = mockApi(data);
    showExploration('?breakdownMetric=pv');
    await ready('查看省 / 州：北京 · CN-BJ');
    await ready('查看城市：杭州');
    await ready('查看语言：中文');
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => url.includes('city=Hangzhou') && url.includes('language=zh'))).toBe(true));
  });
  it('restores the previous detail scroll position when returning a level', async () => {
    mockApi();
    showExploration('?breakdownMetric=pv');
    await within(screen.getByRole('dialog')).findByRole('button', { name: '查看省 / 州：北京 · CN-BJ' });
    const scroller = screen.getByRole('dialog').querySelector('.overflow-y-auto')!;
    scroller.scrollTop = 450;
    fireEvent.scroll(scroller);
    await ready('查看省 / 州：北京 · CN-BJ');
    expect(scroller.scrollTop).toBe(0);
    await ready('返回上一层');
    expect(scroller.scrollTop).toBe(450);
  });
  it('retains project results when detail distributions fail and supports retry', async () => {
    const fetchMock = mockApi();
    const original = fetchMock.getMockImplementation()!;
    fetchMock.mockImplementation(url => url.includes('/analytics/dashboard') && url.includes('country=CN') ? Promise.resolve(failure()) : original(url));
    showExploration('?breakdownMetric=pv');
    const modal = within(screen.getByRole('dialog'));
    expect(await modal.findByRole('button', { name: '查看项目：Lumen' })).toBeTruthy();
    expect(modal.getByText(/地区、来源和页面暂时无法加载/)).toBeTruthy();
    fetchMock.mockImplementation(original);
    await ready('重试分布');
    expect(await modal.findByRole('button', { name: '查看访问页面：/docs' })).toBeTruthy();
  });
  it('shows available PV when UV is missing and switches detail metric without altering overview', async () => {
    mockApi(dashboardFixture({ metrics: { ...dashboardFixture().metrics, uniqueVisitors: null } }));
    showExploration('?project=lumen&breakdownMetric=uv');
    const modal = within(screen.getByRole('dialog'));
    expect(await modal.findByText(/暂无 UV，可切换 PV/)).toBeTruthy();
    expect(modal.getAllByText(/PV · 暂无 UV/).length).toBeGreaterThan(0);
    fireEvent.click(within(modal.getByRole('group', { name: '详情统计指标' })).getByRole('button', { name: /^(全部)?浏览量 PV/ }));
    await waitFor(() => expect(modal.queryByText(/PV · 暂无 UV/)).toBeNull());
    expect(locationParams().get('breakdownMetric')).toBe('uv');
  });
  it('rejects invalid URL dates without analytics requests, validates custom dates and moves equal periods', async () => {
    const fetchMock = mockApi();
    show('?from=invalid&to=2026-09-07');
    expect(await screen.findByText('日期范围需要调整')).toBeTruthy();
    expect(fetchMock.mock.calls.some(([url]) => url.includes('/analytics/') && !url.includes('/analytics/browser-context'))).toBe(false);
    await view('恢复近 7 天');
    await screen.findByRole('table', { name: '各项目访问表现' });
    await chooseDate('近 30 天');
    expect(screen.getByRole('combobox', { name: '日期快捷选择' }).textContent).toContain('近 30 天');
    await view('前一个等长周期');
    const range = locationParams();
    expect((Date.parse(range.get('to')!) - Date.parse(range.get('from')!)) / 86400000).toBe(29);
    await chooseDate('自定义日期…');
    fireEvent.change(screen.getByLabelText('开始日期'), { target: { value: '' } });
    await view('应用日期');
    expect(screen.getByRole('alert').textContent).toContain('有效的起止日期');
  });
  it('shows disabled, empty and unconfigured states without inventing chart values', async () => {
    mockApi(dashboardFixture({ enabled: false }));
    show();
    expect(await screen.findByText('访问统计尚未启用')).toBeTruthy();
    expect(screen.queryByRole('slider')).toBeNull();
    cleanup();
    mockApi(
      dashboardFixture({
        geography: { configured: false, available: false },
        metrics: { pageViews: 0, previousPageViews: 0, changePercent: null, activeProjects: 0, knownCountries: 0 },
      }),
    );
    show('?section=distribution&distribution=geography');
    expect(await screen.findByText(/当前范围内暂无访问记录/)).toBeTruthy();
    expect(screen.getByText(/IP 查询未配置/)).toBeTruthy();
  });
  it.each([401, 403])('hides cached data on permission failure %s from either report', async (status) => {
    const fetchMock = mockApi(),
      original = fetchMock.getMockImplementation()!;
    show();
    await screen.findByRole('table', { name: '各项目访问表现' });
    fetchMock.mockImplementation((url) =>
      url.includes('/analytics/project-trends') ? Promise.resolve(failure(status)) : original(url),
    );
    await ready('刷新访问统计');
    expect(await screen.findByText('访问统计暂时无法加载')).toBeTruthy();
    expect(screen.queryByRole('table')).toBeNull();
    expect(screen.queryByLabelText('访问概览指标')).toBeNull();
    fireEvent.click(screen.getByRole('combobox', { name: '筛选项目' }));
    expect(screen.queryByRole('option', { name: 'Lumen' })).toBeNull();
    expect(screen.queryByRole('region', { name: '本浏览器核对' })).toBeNull();
  });
  it('retains a labeled stale result after a network failure', async () => {
    const fetchMock = mockApi();
    show('?section=trend');
    await screen.findByRole('slider');
    fetchMock.mockImplementation(() => Promise.resolve(failure()));
    await ready('刷新访问统计');
    expect(await screen.findByText('刷新失败，保留上次成功读取的数据')).toBeTruthy();
    expect(screen.getByRole('slider')).toBeTruthy();
  });
  it('shows first-load failures without a fabricated empty chart', async () => {
    const fetchMock = mockApi();
    fetchMock.mockImplementation(() => Promise.resolve(failure()));
    show();
    expect(await screen.findByText('访问统计暂时无法加载')).toBeTruthy();
    expect(screen.queryByRole('slider')).toBeNull();
    expect(screen.queryByText(/当前范围内暂无访问记录/)).toBeNull();
  });
  it('shows loading for a new detail scope instead of old results, and can close pending requests', async () => {
    const fetchMock = mockApi();
    const original = fetchMock.getMockImplementation()!;
    let complete!: (value: Response) => void;
    fetchMock.mockImplementation((url) => url.includes('/analytics/dashboard') && url.includes('path=') ? new Promise<Response>(resolve => { complete = resolve; }) : original(url));
    showExploration('?breakdownMetric=pv', [{ dimension: 'path', value: '/docs' }]);
    expect(await within(screen.getByRole('dialog')).findByText('正在读取所选范围的访问数据…')).toBeTruthy();
    expect(within(screen.getByRole('dialog')).queryByRole('button', { name: '查看项目：Lumen' })).toBeNull();
    await ready('关闭访问详情');
    await act(async () => complete(response(dashboardFixture({ filters: { path: '/docs' } }))));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(locationParams().has('path')).toBe(false);
  });

});

describe('compact date picker', () => {
  it('can reopen a previously applied custom date range', async () => {
    mockApi();
    show();
    await screen.findByRole('table', { name: '各项目访问表现' });
    fireEvent.click(screen.getByLabelText('日期快捷选择'));
    fireEvent.click(screen.getByRole('option', { name: '自定义日期…' }));
    const yesterday = new Date(Date.now() - 86400000).toISOString().slice(0, 10);
    fireEvent.change(screen.getByLabelText('结束日期'), { target: { value: yesterday } });
    await view('应用日期');
    expect(locationParams().get('to')).toBe(yesterday);
    expect(screen.getByLabelText('日期快捷选择').textContent).toContain('已选日期范围');
    fireEvent.click(screen.getByLabelText('日期快捷选择'));
    fireEvent.click(screen.getByRole('option', { name: '自定义日期…' }));
    expect((screen.getByLabelText('结束日期') as HTMLInputElement).value).toBe(yesterday);
  });
});

it('refreshes the visible quality report without showing the overview timestamp or fetching the overview', async () => {
  const fetch = mockApi();
  show('?project=lumen');
  await screen.findByLabelText('总体访问趋势');
  await view('体验与质量');
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => url.includes('/analytics/quality'))).toBe(true));
  expect(screen.queryByText(/^更新于 /)).toBeNull();
  fetch.mockClear();
  await ready('刷新访问统计');
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => url.includes('/analytics/quality'))).toBe(true));
  expect(fetch.mock.calls.some(([url]) => /analytics\/(behavior|dashboard|project-trends|funnel|acquisition|attribution)/.test(url))).toBe(false);
});
