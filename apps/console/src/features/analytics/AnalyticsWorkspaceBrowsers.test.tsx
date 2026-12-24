// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { AnalyticsWorkspace } from './AnalyticsWorkspace';
import { browserDirectoryFixture, browserDirectoryRow } from './browser-directory-fixture.test-data';
import { parseAnalyticsSearch, parseAnalyticsView, rangeForDays } from './analytics-model';
import { visitorFixture } from './visitor-fixture.test-data';
import type { BrowserSort } from './browser-directory-types';

const clients: QueryClient[] = [];
afterEach(() => { cleanup(); clients.splice(0).forEach(c => c.clear()); vi.unstubAllGlobals(); localStorage.clear(); sessionStorage.clear(); });
function Location() {
  const navigate = useNavigate();
  return <nav aria-label="浏览历史">
    <output data-testid="directory-location">{useLocation().search}</output>
    <button onClick={() => navigate(-1)}>浏览历史后退</button>
    <button onClick={() => navigate(1)}>浏览历史前进</button>
  </nav>;
}
function show(initial = '/analytics?from=2026-10-06&to=2026-10-12', total = 136) {
  // These cases exercise the explicit visitor destination. The new default
  // overview has its own integration tests in AnalyticsWorkspace.test.tsx.
  const entry = new URL(initial, 'https://test.example');
  if (!entry.searchParams.has('section')) entry.searchParams.set('section', 'visitors');
  initial = `${entry.pathname}${entry.search}`;
  const fetch = vi.fn(async (input: string) => {
    const url = new URL(input, 'https://test.example');
    let data: unknown = [];
    if (url.pathname.endsWith('/analytics/browsers')) {
      const scope = parseAnalyticsSearch(url.search); const report = browserDirectoryFixture(total, scope);
      report.pagination.offset = Number(url.searchParams.get('offset') || 0);
      report.pagination.limit = Number(url.searchParams.get('limit') || 50);
      report.pagination.sort = (url.searchParams.get('sort') || 'recent') as BrowserSort;
      const shift = Date.parse(`${scope.from}T00:00:00Z`) - Date.parse('2026-10-06T00:00:00Z');
      report.browsers = Array.from({ length: Math.max(0, Math.min(report.pagination.limit, total - report.pagination.offset)) }, (_, index) => browserDirectoryRow(report.pagination.offset + index + 1, shift));
      data = report;
    }
    if (url.pathname.endsWith('/analytics/browser-context')) data = { sharedDomain: null, clientIp: null, network: { country: 'unknown', region: 'unknown', city: 'unknown', operator: 'unknown' } };
    if (url.pathname.endsWith('/analytics/visitor')) data = visitorFixture(url.searchParams.get('visitorId') || undefined);
    return new Response(JSON.stringify({ code: 0, data }));
  });
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }); clients.push(client);
  render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[initial]}><AnalyticsWorkspace /><Location /></MemoryRouter></QueryClientProvider>);
  return fetch;
}
const currentSearch = () => screen.getByTestId('directory-location').textContent || '';
const currentView = () => parseAnalyticsView(currentSearch());
const directory = () => screen.findByRole('list', { name: '日期范围内的浏览器列表' });

it('starts with the date-range directory without requesting hidden traffic snapshots', async () => {
  const fetch = show(); await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  expect(screen.getByRole('button', { name: '访客记录' }).getAttribute('aria-pressed')).toBe('true');
  expect(fetch.mock.calls.some(([url]) => /analytics\/(dashboard|project-trends)/.test(url))).toBe(false);
  expect(screen.getByRole('button', { name: '下一页' }).hasAttribute('disabled')).toBe(false);
  expect(within(await directory()).getAllByRole('listitem')).toHaveLength(50);
  expect(fetch.mock.calls.some(([url]) => new URL(url, 'https://test.example').searchParams.get('limit') === '50')).toBe(true);
});

it('opens all retained dates by default and labels the same scope on desktop and mobile', async () => {
  const fetch = show('/analytics');
  await directory();
  expect(screen.getByRole('combobox', { name: '日期快捷选择' }).textContent).toContain('留存 90 天');
  const request = fetch.mock.calls.find(([url]) => url.includes('/analytics/browsers'))![0];
  expect(parseAnalyticsSearch(new URL(request, 'https://test.example').search)).toEqual(rangeForDays(90));
  fireEvent.click(screen.getByRole('combobox', { name: '日期快捷选择' }));
  expect(screen.getByRole('option', { name: '留存 90 天' }).getAttribute('aria-selected')).toBe('true');
});

it.each(['全部项目', 'project-select'] as const)('keeps the directory question when clearing project via %s without redundant project chip', async (mode) => {
  show('/analytics?from=2026-10-06&to=2026-10-12&project=orbit&path=%2Fdownload&browserActivity=download&browserSearch=github');
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  expect(screen.queryByRole('button', { name: '移除项目筛选' })).toBeNull();
  if (mode === '全部项目') {
    fireEvent.click(screen.getByRole('button', { name: '全部项目' }));
  } else {
    fireEvent.click(screen.getByRole('combobox', { name: '筛选项目' }));
    fireEvent.click(await screen.findByRole('option', { name: '全部项目' }));
  }
  await waitFor(() => expect(new URLSearchParams(screen.getByTestId('directory-location').textContent || '').has('project')).toBe(false));
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  expect(screen.getByRole('button', { name: '访客记录' }).getAttribute('aria-pressed')).toBe('true');
  const params = new URLSearchParams(screen.getByTestId('directory-location').textContent || '');
  expect(params.get('browserActivity')).toBe('download'); expect(params.get('browserSearch')).toBe('github'); expect(params.get('path')).toBe('/download');
});

it('makes browser Back close detail without losing the directory question', async () => {
  show(); await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  fireEvent.click(screen.getByRole('button', { name: '点过下载' }));
  await waitFor(() => expect(screen.getByTestId('directory-location').textContent).toContain('browserActivity=download'));
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  fireEvent.click(screen.getAllByRole('button', { name: /^查看浏览器记录：/ })[0]);
  await screen.findByRole('button', { name: '返回访客目录' });
  expect(screen.getByTestId('directory-location').textContent).toContain('browserVisitor=');
  fireEvent.click(screen.getByRole('button', { name: '浏览历史后退' }));
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  expect(screen.queryByRole('button', { name: '返回访客目录' })).toBeNull();
  expect(screen.getByRole('button', { name: '点过下载' }).getAttribute('aria-pressed')).toBe('true');
  expect(screen.getByTestId('directory-location').textContent).not.toContain('browserVisitor=');
});

it('preserves the download question and committed search when narrowing to a source', async () => {
  const fetch = show(); await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  fireEvent.click(screen.getByRole('button', { name: '点过下载' }));
  await waitFor(() => expect(screen.getByTestId('directory-location').textContent).toContain('browserActivity=download'));
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  fireEvent.change(screen.getByRole('searchbox', { name: '搜索日期范围内的访客' }), { target: { value: 'github' } });
  await waitFor(() => expect(screen.getByTestId('directory-location').textContent).toContain('browserSearch=github'));
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  fireEvent.click(screen.getAllByRole('button', { name: '查看来源相关访问：GitHub' })[0]);
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  const params = new URLSearchParams(screen.getByTestId('directory-location').textContent || '');
  expect(params.get('referrer')).toBe('github.com'); expect(params.get('browserActivity')).toBe('download'); expect(params.get('browserSearch')).toBe('github');
  expect(screen.getByRole('button', { name: '点过下载' }).getAttribute('aria-pressed')).toBe('true');
  expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('github');
  expect(fetch.mock.calls.some(([url]) => { const p = new URL(url, 'https://test.example').searchParams; return p.get('referrer') === 'github.com' && p.get('activity') === 'download' && p.get('search') === 'github'; })).toBe(true);
});

it('preserves the reading position through detail, refresh, browser history and a copied link', async () => {
  const fetch = show('/analytics?from=2026-10-06&to=2026-10-12&browserPage=3&browserPageSize=25&browserSort=downloads&browserDensity=comfortable&browserActivity=download&browserSearch=github');
  await directory();
  const pagination = () => within(screen.getByRole('navigation', { name: '访客目录分页' }));
  const reading = { browserPage: 3, browserPageSize: 25, browserSort: 'downloads', browserDensity: 'comfortable', browserActivity: 'download', browserSearch: 'github' };
  expect(currentView()).toMatchObject(reading);
  expect(pagination().getByText('51–75 / 136 个浏览器')).toBeTruthy();
  fireEvent.click(pagination().getByRole('button', { name: '下一页' }));
  await waitFor(() => expect(currentView().browserPage).toBe(4));
  const list = await directory();
  expect(pagination().getByText('76–100 / 136 个浏览器')).toBeTruthy();
  const firstRow = within(list).getAllByRole('listitem')[0];
  fireEvent.click(within(firstRow).getByRole('button', { name: /^查看浏览器记录：/ }));
  const back = await screen.findByRole('button', { name: '返回访客目录' });
  expect(currentView()).toMatchObject({ ...reading, browserPage: 4 });
  fireEvent.click(back);
  await directory();
  expect(currentView()).toMatchObject({ ...reading, browserPage: 4 });
  fetch.mockClear();
  fireEvent.click(screen.getByRole('button', { name: '刷新访问统计' }));
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => {
    const request = new URL(url, 'https://test.example');
    return request.pathname.endsWith('/analytics/browsers') && request.searchParams.get('offset') === '75' && request.searchParams.get('sort') === 'downloads';
  })).toBe(true));
  expect(currentView()).toMatchObject({ ...reading, browserPage: 4 });
  const history = within(screen.getByRole('navigation', { name: '浏览历史' }));
  fireEvent.click(history.getByRole('button', { name: '浏览历史后退' }));
  await directory();
  expect(currentView()).toMatchObject(reading);
  fireEvent.click(history.getByRole('button', { name: '浏览历史前进' }));
  await directory();
  expect(currentView()).toMatchObject({ ...reading, browserPage: 4 });
  const copiedSearch = currentSearch();
  cleanup();
  show(`/analytics${copiedSearch}`);
  await directory();
  expect(pagination().getByText('76–100 / 136 个浏览器')).toBeTruthy();
  expect((screen.getByRole('combobox', { name: '每页访客数量' }) as HTMLSelectElement).value).toBe('25');
  expect((screen.getByRole('combobox', { name: '访客排序' }) as HTMLSelectElement).value).toBe('downloads');
  const density = within(screen.getByRole('group', { name: '访客列表密度' }));
  expect(density.getByRole('button', { name: '详细' }).getAttribute('aria-pressed')).toBe('true');
  expect(currentView()).toMatchObject({ ...reading, browserPage: 4 });
});

it.each(['date', 'source', 'activity', 'search', 'sort', 'pageSize', 'clear'] as const)('returns to the first page after changing %s and preserves the other reading preferences', async (change) => {
  show('/analytics?from=2026-10-06&to=2026-10-12&country=CN&browserPage=3&browserPageSize=25&browserSort=visits&browserDensity=comfortable');
  await directory();
  if (change === 'date') {
    fireEvent.click(screen.getByRole('combobox', { name: '日期快捷选择' }));
    fireEvent.click(await screen.findByRole('option', { name: '近 30 天' }));
  }
  if (change === 'source') fireEvent.click(screen.getAllByRole('button', { name: '查看来源相关访问：GitHub' })[0]);
  if (change === 'activity') fireEvent.click(screen.getByRole('button', { name: '点过下载' }));
  if (change === 'search') fireEvent.change(screen.getByRole('searchbox', { name: '搜索日期范围内的访客' }), { target: { value: 'github' } });
  if (change === 'sort') fireEvent.change(screen.getByRole('combobox', { name: '访客排序' }), { target: { value: 'pageviews' } });
  if (change === 'pageSize') fireEvent.change(screen.getByRole('combobox', { name: '每页访客数量' }), { target: { value: '100' } });
  if (change === 'clear') fireEvent.click(screen.getByRole('button', { name: '清空筛选' }));
  await waitFor(() => expect(currentView().browserPage).toBe(1));
  await directory();
  expect(currentView()).toMatchObject({ browserPageSize: change === 'pageSize' ? 100 : 25, browserSort: change === 'sort' ? 'pageviews' : 'visits', browserDensity: 'comfortable' });
  expect(new URLSearchParams(currentSearch()).has('browserPage')).toBe(false);
});

it('changes density without losing its page or requesting the same data again', async () => {
  const fetch = show('/analytics?from=2026-10-06&to=2026-10-12&browserPage=3&browserPageSize=25');
  await directory();
  fetch.mockClear();
  fireEvent.click(screen.getByRole('button', { name: '详细' }));
  await waitFor(() => expect(currentView().browserDensity).toBe('comfortable'));
  expect(currentView().browserPage).toBe(3);
  expect(screen.getByText('51–75 / 136 个浏览器')).toBeTruthy();
  expect(fetch.mock.calls.some(([url]) => url.includes('/analytics/browsers'))).toBe(false);
});

it('restores the earlier page and activity together when going back across a filter change', async () => {
  show('/analytics?from=2026-10-06&to=2026-10-12&browserPage=3&browserPageSize=25');
  await directory();
  fireEvent.click(screen.getByRole('button', { name: '点过下载' }));
  await directory();
  expect(currentView()).toMatchObject({ browserPage: 1, browserActivity: 'download' });
  fireEvent.click(screen.getByRole('button', { name: '浏览历史后退' }));
  await directory();
  expect(currentView().browserPage).toBe(3);
  expect(currentView().browserActivity).toBeUndefined();
  expect(screen.getByText('51–75 / 136 个浏览器')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '浏览历史前进' }));
  await directory();
  expect(currentView()).toMatchObject({ browserPage: 1, browserActivity: 'download' });
  expect(screen.getByText('1–25 / 136 个浏览器')).toBeTruthy();
});

it('shows invalid directory dates with a recovery action instead of an empty view', async () => {
  const fetch = show('/analytics?from=broken&to=2026-10-12&browserPage=3&browserPageSize=25');
  expect(screen.getByText('日期范围需要调整')).toBeTruthy();
  expect(screen.queryByRole('list', { name: '日期范围内的浏览器列表' })).toBeNull();
  expect(fetch.mock.calls.some(([url]) => url.includes('/analytics/browsers'))).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '恢复全部留存（90 天）' }));
  await directory();
  expect(parseAnalyticsSearch(currentSearch())).toEqual(rangeForDays(90));
  expect(currentView().browserPage).toBe(1);
  expect(currentView().browserPageSize).toBe(25);
});


it('jumps directly to the last and numbered pages, then resizes without keeping an invalid page', async () => {
  show(); await directory();
  const pagination = within(screen.getByRole('navigation', { name: '访客目录分页' }));
  fireEvent.click(pagination.getByRole('button', { name: '末页' }));
  await pagination.findByText('101–136 / 136 个浏览器');
  expect(currentView().browserPage).toBe(3);
  expect(screen.getByLabelText('下一页访客').hasAttribute('disabled')).toBe(true);
  const input = pagination.getByRole('spinbutton', { name: '访客页码' });
  fireEvent.change(input, { target: { value: '2' } });
  fireEvent.submit(input.closest('form')!);
  await pagination.findByText('51–100 / 136 个浏览器');
  expect(currentView().browserPage).toBe(2);
  fireEvent.change(screen.getByLabelText('每页访客数量'), { target: { value: '100' } });
  await pagination.findByText('1–100 / 136 个浏览器');
  expect(currentView()).toMatchObject({ browserPage: 1, browserPageSize: 100 });
  fireEvent.click(pagination.getByRole('button', { name: '末页' }));
  await pagination.findByText('101–136 / 136 个浏览器');
  fireEvent.click(pagination.getByRole('button', { name: '首页' }));
  await pagination.findByText('1–100 / 136 个浏览器');
});
