// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { useState } from 'react';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AnalyticsBrowsers } from './AnalyticsBrowsers';
import { browserDirectoryFixture, browserDirectoryRow } from './browser-directory-fixture.test-data';
import { visitorFixture } from './visitor-fixture.test-data';
import { visitorLabel } from './visitor-records';
import type { BrowserDirectoryReport } from './browser-directory-types';
import type { AnalyticsDashboardFilters } from '../../types';

const browser = vi.hoisted(() => ({ identity: null as string | null, denied: false }));
vi.mock('./AnalyticsBrowserContext', () => ({ useAnalyticsBrowser: () => browser }));
const clients: QueryClient[] = [];
const filters = { from: '2026-10-06', to: '2026-10-12' };
const scroll = vi.fn();
const previousScroll = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
const response = (data: unknown) => new Response(JSON.stringify({ code: 0, data }));
afterEach(() => { browser.identity = null; browser.denied = false; cleanup(); clients.splice(0).forEach(client => client.clear()); vi.useRealTimers(); vi.unstubAllGlobals(); scroll.mockClear(); if (previousScroll) Object.defineProperty(Element.prototype, 'scrollIntoView', previousScroll); else delete (Element.prototype as Partial<Element>).scrollIntoView; });
function show(props: Partial<Parameters<typeof AnalyticsBrowsers>[0]> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  clients.push(client);
  const view = render(<QueryClientProvider client={client}><AnalyticsBrowsers filters={filters} pageSizeValue={25} {...props} /></QueryClientProvider>);
  return { client, ...view, update: (next: AnalyticsDashboardFilters, patch: Partial<Parameters<typeof AnalyticsBrowsers>[0]> = {}) => view.rerender(<QueryClientProvider client={client}><AnalyticsBrowsers filters={next} pageSizeValue={25} {...props} {...patch} /></QueryClientProvider>) };
}
function page(report: BrowserDirectoryReport, offset: number) {
  return { ...report, pagination: { ...report.pagination, offset }, browsers: Array.from({ length: Math.max(0, Math.min(25, report.pagination.matched - offset)) }, (_, index) => browserDirectoryRow(offset + index + 1)) };
}
const openRows = () => screen.getAllByRole('button', { name: /查看浏览器记录：/ });

it('pauses hidden directory polling and refreshes the retained page on return', async () => {
  vi.useFakeTimers();
  const fetch = vi.fn(async (url: string) => response(url.includes('/analytics/visitor?') ? visitorFixture() : browserDirectoryFixture(2)));
  vi.stubGlobal('fetch', fetch);
  const view = show();
  await act(async () => { await vi.advanceTimersByTimeAsync(10); });
  expect(openRows()).toHaveLength(2);
  fireEvent.click(openRows()[0]);
  await act(async () => { await vi.advanceTimersByTimeAsync(10); });
  fetch.mockClear();
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
    await view.client.invalidateQueries({ queryKey: ['analytics-browsers'] });
  });
  expect(fetch.mock.calls.some(([url]) => url.includes('/analytics/browsers?'))).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '返回访客目录' }));
  await act(async () => { await vi.advanceTimersByTimeAsync(10); });
  expect(fetch.mock.calls.filter(([url]) => url.includes('/analytics/browsers?'))).toHaveLength(1);
  expect(openRows()).toHaveLength(2);
  fetch.mockClear();
  view.update(filters, { active: false });
  await act(async () => {
    await vi.advanceTimersByTimeAsync(60_000);
    await view.client.invalidateQueries({ queryKey: ['analytics-browsers'] });
  });
  expect(fetch).not.toHaveBeenCalled();
  view.update(filters, { active: true });
  await act(async () => { await vi.advanceTimersByTimeAsync(10); });
  expect(fetch).toHaveBeenCalledTimes(1);
});
function openContentMenu(index = 0) {
  const summary = screen.getAllByText('筛选内容', { selector: 'summary' })[index];
  fireEvent.click(summary);
  expect(summary.closest('details')?.open).toBe(true);
}

it('paginates beyond the old twenty-visit sample across the selected range and focuses the new page', async () => {
  const report = browserDirectoryFixture(30);
  Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, value: scroll });
  const fetch = vi.fn(async (value: string) => response(page(report, Number(new URL(value, 'https://example.test').searchParams.get('offset')))));
  vi.stubGlobal('fetch', fetch); show();
  await screen.findByText('1–25 / 30 个浏览器');
  expect(openRows()).toHaveLength(25);
  expect(screen.queryByText(/最近.*次访问样本/)).toBeNull();
  const next = screen.getByRole('button', { name: '下一页' });
  next.focus(); fireEvent.click(next);
  await screen.findByText('26–30 / 30 个浏览器');
  expect(openRows()).toHaveLength(5);
  expect(document.activeElement).toBe(openRows()[0]);
  expect(scroll).toHaveBeenCalledWith({ behavior: 'instant', block: 'start' });
  expect(scroll.mock.instances.at(-1)).toBe(openRows()[0]);
  expect(screen.getByRole('button', { name: '下一页' }).hasAttribute('disabled')).toBe(true);
  expect(fetch.mock.calls.some(([url]) => new URL(url, 'https://example.test').searchParams.get('offset') === '25')).toBe(true);
});

it('keeps task totals scoped before activity pagination and sends action filters to the server', async () => {
  const report = browserDirectoryFixture(30);
  report.totals = { ...report.totals, repeatBrowsers: 7, multiPageBrowsers: 6, downloadBrowsers: 8, downloadClicks: 10, outboundBrowsers: 5, outboundClicks: 10 };
  const fetch = vi.fn(async (value: string) => {
    const params = new URL(value, 'https://example.test').searchParams;
    return response(params.get('activity') === 'download' ? { ...report, pagination: { offset: 0, limit: 25, matched: 8 }, browsers: Array.from({ length: 8 }, (_, index) => browserDirectoryRow(index + 1)) } : report);
  });
  vi.stubGlobal('fetch', fetch); show();
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  expect(screen.getByRole('button', { name: '多次访问' }).textContent).toContain('多次访问7');
  expect(screen.getByRole('button', { name: '继续浏览' }).textContent).toContain('继续浏览6');
  fireEvent.click(screen.getByRole('button', { name: '点过下载' }));
  await screen.findByText('8 个匹配浏览器 · 上方数字仍为所选范围');
  expect(screen.getByRole('button', { name: '全部浏览器' }).textContent).toContain('全部浏览器30');
  expect(screen.getByRole('button', { name: '外链点击' }).textContent).toContain('外链点击5');
  expect(openRows()).toHaveLength(8);
  fireEvent.click(screen.getByRole('button', { name: '访客目录统计说明' }));
  expect(screen.getByRole('tooltip').textContent).toContain('只证明链接点击');
  expect(screen.getByRole('tooltip').textContent).toContain('不能判断是否首次来访');
});

it('keeps page controls mounted and disabled while a new server page is loading', async () => {
  const report = browserDirectoryFixture(30);
  let resolveNext!: (value: Response) => void;
  const pending = new Promise<Response>(resolve => { resolveNext = resolve; });
  vi.stubGlobal('fetch', vi.fn(async (value: string) => new URL(value, 'https://example.test').searchParams.get('offset') === '25' ? pending : response(report)));
  show();
  await screen.findByText('1–25 / 30 个浏览器');
  const next = screen.getByRole('button', { name: '下一页' });
  next.focus(); fireEvent.click(next);
  expect(screen.getByRole('button', { name: '下一页' })).toBe(next);
  expect(next.hasAttribute('disabled')).toBe(true);
  expect(screen.getByRole('button', { name: '上一页' }).hasAttribute('disabled')).toBe(true);
  expect(screen.queryByRole('list', { name: '日期范围内的浏览器列表' })).toBeNull();
  resolveNext(response(page(report, 25)));
  await screen.findByText('26–30 / 30 个浏览器');
  expect(document.activeElement).toBe(openRows()[0]);
});

it('keeps source and page selections as upstream scope actions rather than silently filtering local rows', async () => {
  const report = browserDirectoryFixture();
  const onSource = vi.fn(), onPage = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => response(report))); show({ onSource, onPage });
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  fireEvent.click(screen.getAllByRole('button', { name: '查看来源相关访问：GitHub' })[0]);
  expect(onSource).toHaveBeenCalledWith('github.com');
  openContentMenu();
  fireEvent.click(screen.getAllByRole('button', { name: '查看页面相关访问：orbit /download' })[0]);
  expect(onPage).toHaveBeenCalledWith('orbit', '/download');
  expect(openRows()).toHaveLength(3);
});

it('debounces search, resets its server page, hides old search results and restores clear-search focus', async () => {
  const report = browserDirectoryFixture(30);
  const fetch = vi.fn(async (value: string) => {
    const params = new URL(value, 'https://example.test').searchParams;
    if (params.get('search')) return response({ ...report, pagination: { offset: 0, limit: 25, matched: 1 }, browsers: [browserDirectoryRow(99)] });
    return response(page(report, Number(params.get('offset'))));
  });
  vi.stubGlobal('fetch', fetch); show();
  await screen.findByText('1–25 / 30 个浏览器');
  fireEvent.click(screen.getByRole('button', { name: '下一页' }));
  await screen.findByText('26–30 / 30 个浏览器');
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '  GitHub  ' } });
  expect(screen.queryByRole('list', { name: '日期范围内的浏览器列表' })).toBeNull();
  await screen.findByText('1–1 / 1 个浏览器');
  expect(fetch.mock.calls.some(([url]) => {
    const params = new URL(url, 'https://example.test').searchParams;
    return params.get('search') === 'GitHub' && params.get('offset') === '0';
  })).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '清除访客搜索' }));
  expect(document.activeElement).toBe(screen.getByRole('searchbox'));
  await screen.findByText('1–25 / 30 个浏览器');
});

it('resets page, task and search on an upstream scope change without showing cached records from the previous scope', async () => {
  const report = browserDirectoryFixture(30);
  let resolveNext!: (value: Response) => void;
  const waiting = new Promise<Response>(resolve => { resolveNext = resolve; });
  const fetch = vi.fn(async (value: string) => {
    const params = new URL(value, 'https://example.test').searchParams;
    return params.get('project') === 'atlas' ? waiting : response(page(report, Number(params.get('offset'))));
  });
  vi.stubGlobal('fetch', fetch); const view = show();
  await screen.findByText('1–25 / 30 个浏览器');
  fireEvent.click(screen.getByRole('button', { name: '下一页' }));
  await screen.findByText('26–30 / 30 个浏览器');
  view.update({ ...filters, project: 'atlas' });
  expect(screen.queryByRole('list', { name: '日期范围内的浏览器列表' })).toBeNull();
  const next = browserDirectoryFixture(1, { ...filters, project: 'atlas' });
  next.browsers[0].projects = ['atlas']; next.browsers[0].recentVisit.project = 'atlas';
  resolveNext(response(next));
  await screen.findByText('1–1 / 1 个浏览器');
  expect(screen.getByRole('button', { name: '全部浏览器' }).getAttribute('aria-pressed')).toBe('true');
});

it('distinguishes this browser by exact ID and separates missing identities and partial records', async () => {
  const report = browserDirectoryFixture(2);
  browser.identity = report.browsers[0].visitorId;
  report.coverage.missingIdentityEvents = 3; report.coverage.partialVisits = 1; report.coverage.scannedEvents = 11;
  report.unidentified = { visits: 2, pageViews: 2, events: 1 };
  report.browsers[0].partialVisits = 1; report.browsers[0].recentVisit.partial = true;
  report.browsers[1].latestContext = { ...report.browsers[1].latestContext!, clientIpSource: 'cdn-node', connectionIp: '59.83.224.43' };
  vi.stubGlobal('fetch', vi.fn(async () => response(report))); show();
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  expect(screen.getAllByText('本浏览器')).toHaveLength(1);
  expect(screen.getByLabelText('未关联身份的记录').textContent).toContain('2 次访问包含未关联身份的记录');
  expect(openRows()[0].textContent).toContain('部分访问不完整');
  expect(openRows()[1].textContent).toContain('IP 推测地区：未知地区');
  expect(openRows()[1].textContent).not.toContain('南京');
  expect(openRows()[1].textContent).not.toContain('59.83.224.43');
  expect(screen.queryByText(report.browsers[0].visitorId)).toBeNull();
});

it('opens existing complete browser detail and restores the selected page, task and row focus on return', async () => {
  const report = browserDirectoryFixture(30);
  const fetch = vi.fn(async (value: string) => {
    const params = new URL(value, 'https://example.test').searchParams;
    if (value.includes('/analytics/visitor?')) {
      const detail = visitorFixture(params.get('visitorId')!); detail.range = { ...filters };
      detail.records = detail.records.map(record => ({ ...record, project: 'orbit', occurredAt: '2026-10-12T03:00:00.000Z' }));
      return response(detail);
    }
    return response(page(report, Number(params.get('offset'))));
  });
  vi.stubGlobal('fetch', fetch); show();
  await screen.findByText('1–25 / 30 个浏览器');
  fireEvent.click(screen.getByRole('button', { name: '多次访问' }));
  await screen.findByText('30 个匹配浏览器 · 上方数字仍为所选范围');
  fireEvent.click(screen.getByRole('button', { name: '下一页' }));
  await screen.findByText('26–30 / 30 个浏览器');
  const selectedId = browserDirectoryRow(26).visitorId;
  fireEvent.click(openRows()[0]);
  await screen.findByLabelText('访客记录汇总');
  expect(screen.queryByRole('list', { name: '日期范围内的浏览器列表' })).toBeNull();
  expect(screen.getByRole('heading', { name: visitorLabel(selectedId) })).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '返回访客目录' }));
  await screen.findByText('26–30 / 30 个浏览器');
  expect(screen.getByRole('button', { name: '多次访问' }).getAttribute('aria-pressed')).toBe('true');
  expect(document.activeElement).toBe(openRows()[0]);
});

it.each([401, 403])('removes previously loaded sensitive directory content after a %s response', async status => {
  const fetch = vi.fn().mockResolvedValueOnce(response(browserDirectoryFixture()))
    .mockResolvedValueOnce(new Response(JSON.stringify({ code: status, message: 'expired' }), { status }));
  vi.stubGlobal('fetch', fetch); show();
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  fireEvent.click(screen.getByRole('button', { name: '刷新访客目录' }));
  expect((await screen.findByRole('alert')).textContent).toContain('管理会话已失效');
  expect(screen.queryByRole('list', { name: '日期范围内的浏览器列表' })).toBeNull();
  expect(screen.queryByText('来源：GitHub')).toBeNull();
  expect(screen.queryByLabelText('所选范围浏览器汇总')).toBeNull();
  expect(screen.queryByRole('button', { name: '重试访客目录' })).toBeNull();
});

it('retains a successful same-scope directory and focus after a temporary refresh failure', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(response(browserDirectoryFixture())).mockRejectedValueOnce(new Error('offline'));
  vi.stubGlobal('fetch', fetch); show();
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  const refresh = screen.getByRole('button', { name: '刷新访客目录' });
  refresh.focus(); fireEvent.click(refresh);
  expect((await screen.findByRole('alert')).textContent).toContain('保留上次成功读取的访客目录');
  expect(openRows()).toHaveLength(3);
  expect(document.activeElement).toBe(refresh);
});

it('also clears cached directory rows when the shared browser context reports authorization failure', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => response(browserDirectoryFixture())));
  const view = show();
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  browser.denied = true;
  view.update({ ...filters });
  expect(screen.getByRole('alert').textContent).toContain('管理会话已失效');
  expect(screen.queryByRole('list', { name: '日期范围内的浏览器列表' })).toBeNull();
  expect(screen.queryByRole('button', { name: '重试访客目录' })).toBeNull();
});

it('reports an unsupported service and retries without inventing a zero-browser result', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(new Response(JSON.stringify({ code: 404, message: 'not found' }), { status: 404 }))
    .mockResolvedValueOnce(response(browserDirectoryFixture()));
  vi.stubGlobal('fetch', fetch); show();
  expect((await screen.findByRole('alert')).textContent).toContain('请更新服务后重试');
  expect(screen.queryByText(/0 个匹配浏览器/)).toBeNull();
  expect(screen.getByRole('button', { name: '全部浏览器' }).textContent).toContain('—');
  fireEvent.click(screen.getByRole('button', { name: '重试访客目录' }));
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
});

it('recovers a now-empty final page after the server result count shrinks on refresh', async () => {
  const report = browserDirectoryFixture(30);
  let calls = 0;
  const fetch = vi.fn(async (value: string) => {
    const offset = Number(new URL(value, 'https://example.test').searchParams.get('offset'));
    calls++;
    const current = calls >= 3 ? { ...report, pagination: { ...report.pagination, matched: 25 } } : report;
    return response(page(current, offset));
  });
  vi.stubGlobal('fetch', fetch); show();
  await screen.findByText('1–25 / 30 个浏览器');
  fireEvent.click(screen.getByRole('button', { name: '下一页' }));
  await screen.findByText('26–30 / 30 个浏览器');
  fireEvent.click(screen.getByRole('button', { name: '刷新访客目录' }));
  await screen.findByText('1–25 / 25 个浏览器');
  expect(screen.queryByText('26–25 / 25 个浏览器')).toBeNull();
  expect(openRows()).toHaveLength(25);
  await waitFor(() => expect(document.activeElement).toBe(openRows()[0]));
});

it('marks omitted middle records as a preview and separates the download outcome from success', async () => {
  const report = browserDirectoryFixture(1); report.browsers[0].recentVisit.totalSteps = 8;
  report.browsers[0].pageViews = 8; report.totals.pageViews = 8; report.coverage.scannedEvents = 9;
  vi.stubGlobal('fetch', vi.fn(async () => response(report))); show();
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  expect(openRows()[0].textContent).toContain('8 条记录的片段');
  expect(openRows()[0].textContent).toContain(' … ');
  expect(openRows()[0].textContent).toContain('点过下载 · 1 次点击');
  expect(openRows()[0].textContent).not.toContain('下载成功');
  expect(within(screen.getByRole('list', { name: '日期范围内的浏览器列表' })).getAllByRole('listitem')).toHaveLength(1);
});

it('distinguishes preserved actual page URLs behind merged paths while keeping upstream filters on the recorded path', async () => {
  const report = browserDirectoryFixture(1);
  report.browsers[0].recentVisit.trail = [
    { type: 'path', value: '/essays/:id', pageUrl: 'https://demo-blog.example.cn/essays/first-article' },
    { type: 'path', value: '/essays/:id', pageUrl: 'https://demo-blog.example.cn/essays/second-article' },
  ];
  const onPage = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => response(report))); show({ onPage });
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  expect(openRows()[0].textContent).toContain('/essays/first-article');
  expect(openRows()[0].textContent).toContain('/essays/second-article');
  openContentMenu();
  fireEvent.click(screen.getByRole('button', { name: '查看合并历史页面相关访问：orbit /essays/:id' }));
  expect(onPage).toHaveBeenCalledWith('orbit', '/essays/:id');
});

it('prefers the project catalog title for recorded pages', async () => {
  const report = browserDirectoryFixture(1);
  report.browsers[0].recentVisit.trail[0] = { type: 'path', value: '/', pageUrl: 'https://orbit.example.cn/', title: 'Orbit 实时字幕' };
  vi.stubGlobal('fetch', vi.fn(async () => response(report))); show();
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  expect(openRows()[0].textContent).toContain('Orbit 实时字幕');
});

it('preserves controlled activity and search across upstream scope changes and synchronizes history updates', async () => {
  let resolveHistory!: (value: Response) => void;
  const history = new Promise<Response>(resolve => { resolveHistory = resolve; });
  const fetch = vi.fn(async (value: string) => {
    const params = new URL(value, 'https://example.test').searchParams;
    const scope = { ...filters, ...(params.get('referrer') ? { referrer: params.get('referrer')! } : {}) };
    if (params.get('search') === 'history') return history;
    return response(browserDirectoryFixture(2, scope));
  });
  const onActivityChange = vi.fn(), onSearchChange = vi.fn();
  vi.stubGlobal('fetch', fetch);
  const view = show({ activityValue: 'download', searchValue: 'GitHub', onActivityChange, onSearchChange });
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  expect(screen.getByRole('button', { name: '点过下载' }).getAttribute('aria-pressed')).toBe('true');
  expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('GitHub');
  view.update({ ...filters, referrer: 'github.com' });
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  const scopedUrl = new URL(fetch.mock.calls.at(-1)![0], 'https://example.test');
  expect(scopedUrl.searchParams.get('activity')).toBe('download');
  expect(scopedUrl.searchParams.get('search')).toBe('GitHub');
  expect(screen.getByRole('button', { name: '点过下载' }).getAttribute('aria-pressed')).toBe('true');
  fireEvent.click(screen.getByRole('button', { name: '多次访问' }));
  expect(onActivityChange).toHaveBeenCalledWith('repeat');
  view.update({ ...filters, referrer: 'github.com' }, { activityValue: 'repeat', searchValue: 'history' });
  expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('history');
  expect(screen.queryByRole('list', { name: '日期范围内的浏览器列表' })).toBeNull();
  expect(screen.getByRole('button', { name: '多次访问' }).getAttribute('aria-pressed')).toBe('true');
  resolveHistory(response(browserDirectoryFixture(1, { ...filters, referrer: 'github.com' })));
  await screen.findByText('1–1 / 1 个浏览器');
  expect(onSearchChange).not.toHaveBeenCalled();
});

it('debounces controlled search callbacks while keeping uncommitted results hidden', async () => {
  const onSearchChange = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => response(browserDirectoryFixture())));
  const view = show({ searchValue: '', onSearchChange });
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '  Orbit  ' } });
  expect(onSearchChange).not.toHaveBeenCalled();
  expect(screen.queryByRole('list', { name: '日期范围内的浏览器列表' })).toBeNull();
  await waitFor(() => expect(onSearchChange).toHaveBeenCalledWith('Orbit'));
  view.update(filters, { searchValue: 'Orbit' });
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('Orbit');
});

it('places source actions outside the record button and keeps readable content filters inside a closed menu', async () => {
  const report = browserDirectoryFixture(1);
  report.browsers[0].recentVisit.trail[0].title = 'Orbit 实时字幕';
  vi.stubGlobal('fetch', vi.fn(async () => response(report))); show({ onSource: vi.fn(), onPage: vi.fn(), title: '浏览器活动', showRefresh: false, showRange: false });
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  expect(screen.getByRole('heading', { name: '浏览器活动' })).toBeTruthy();
  expect(screen.queryByRole('button', { name: '刷新访客目录' })).toBeNull();
  expect(screen.queryByText(`${filters.from} 至 ${filters.to} · 北京时间`)).toBeNull();
  expect(screen.getByRole('button', { name: '查看来源相关访问：GitHub' }).closest('.browser-directory-open')).toBeNull();
  expect(openRows()[0].querySelector('button')).toBeNull();
  expect(screen.getByText('筛选内容', { selector: 'summary' }).closest('details')?.open).toBe(false);
  openContentMenu();
  expect(screen.getByRole('button', { name: '查看页面相关访问：orbit /' }).textContent).toContain('Orbit 实时字幕');
});

it('searches a full copied site ID with the maximum project-key length without clipping it', async () => {
  const project = 'a'.repeat(128);
  const id = `site:${project}:${'b'.repeat(64)}`;
  const report = browserDirectoryFixture(1);
  report.browsers[0] = { ...report.browsers[0], visitorId: id, identityScope: 'site', projects: [project], recentVisit: { ...report.browsers[0].recentVisit, project } };
  const fetch = vi.fn(async (value: string) => response(new URL(value, 'https://example.test').searchParams.get('search') === id ? report : browserDirectoryFixture(1)));
  vi.stubGlobal('fetch', fetch); show();
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: id } });
  expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe(id);
  await waitFor(() => expect(fetch.mock.calls.some(([url]) => new URL(url, 'https://example.test').searchParams.get('search') === id)).toBe(true));
  await screen.findByRole('button', { name: `查看浏览器记录：${visitorLabel(id)}` });
});

it('caps search at 256 Unicode characters while preserving complete supplementary characters', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => response(browserDirectoryFixture()))); show();
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: '🙂'.repeat(257) } });
  expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('🙂'.repeat(256));
});

it('closes controlled detail on browser history return and restores its directory page, task, search and row focus', async () => {
  const report = browserDirectoryFixture(30);
  vi.stubGlobal('fetch', vi.fn(async (value: string) => {
    const params = new URL(value, 'https://example.test').searchParams;
    if (value.includes('/analytics/visitor?')) {
      const detail = visitorFixture(params.get('visitorId')!); detail.range = { ...filters };
      detail.records = detail.records.map(record => ({ ...record, occurredAt: '2026-10-12T03:00:00.000Z' }));
      return response(detail);
    }
    return response(page(report, Number(params.get('offset'))));
  }));
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }); clients.push(client);
  function HistoryHarness() {
    const [visitor, setVisitor] = useState<string | null>(null);
    return <><button type="button" onClick={() => setVisitor(null)}>浏览器历史返回</button><AnalyticsBrowsers filters={filters} pageSizeValue={25} activityValue="repeat" searchValue="GitHub" visitorValue={visitor} onVisitorChange={setVisitor} /></>;
  }
  render(<QueryClientProvider client={client}><HistoryHarness /></QueryClientProvider>);
  await screen.findByText('1–25 / 30 个浏览器');
  fireEvent.click(screen.getByRole('button', { name: '下一页' }));
  await screen.findByText('26–30 / 30 个浏览器');
  const selectedId = browserDirectoryRow(26).visitorId;
  fireEvent.click(openRows()[0]);
  await screen.findByLabelText('访客记录汇总');
  expect(screen.getByRole('heading', { name: visitorLabel(selectedId) })).toBeTruthy();
  expect(screen.getByText(/此浏览器在日期范围内的全部记录.*目录筛选不用于下方详情/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '浏览器历史返回' }));
  await screen.findByText('26–30 / 30 个浏览器');
  expect(screen.queryByLabelText('访客记录汇总')).toBeNull();
  expect(screen.getByRole('button', { name: '多次访问' }).getAttribute('aria-pressed')).toBe('true');
  expect((screen.getByRole('searchbox') as HTMLInputElement).value).toBe('GitHub');
  expect(document.activeElement).toBe(openRows()[0]);
});

it('makes observed additional projects explicit without treating cross-site ID capability as observed visits', async () => {
  const report = browserDirectoryFixture(2);
  report.browsers[0].projects = ['orbit', 'demo-blog'];
  vi.stubGlobal('fetch', vi.fn(async () => response(report))); show();
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  expect(screen.getAllByText('可跨站关联')).toHaveLength(2);
  expect(screen.getAllByText('· 另1个项目')).toHaveLength(1);
  expect(screen.getByText('· 另1个项目').getAttribute('title')).toContain('demo-blog');
});

it.each([false, true])('shows an unknown source without a duplicated prefix, with source action %s', async interactive => {
  const report = browserDirectoryFixture(1); report.browsers[0].sources = ['direct'];
  const onSource = vi.fn();
  vi.stubGlobal('fetch', vi.fn(async () => response(report))); show({ onSource: interactive ? onSource : undefined });
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  expect(screen.getByText('来源未知', { exact: true })).toBeTruthy();
  expect(screen.queryByText('来源：来源未知')).toBeNull();
  if (interactive) {
    const action = screen.getByRole('button', { name: '查看来源相关访问：来源未知' });
    expect(action.textContent).toBe('来源未知');
    fireEvent.click(action);
    expect(onSource).toHaveBeenCalledWith('direct');
  }
});

it('summarizes a real GitHub APK by filename while preserving its full target in hover and complete detail', async () => {
  const target = 'https://github.com/example/Orbit/releases/download/v1.5.24/orbit_1.5.24_android.apk';
  const report = browserDirectoryFixture(1); report.browsers[0].recentVisit.trail[2].target = target;
  vi.stubGlobal('fetch', vi.fn(async (value: string) => {
    if (value.includes('/analytics/visitor?')) {
      const detail = visitorFixture(report.browsers[0].visitorId); detail.range = { ...filters };
      detail.records = detail.records.map(record => ({ ...record, occurredAt: '2026-10-12T03:00:00.000Z', ...(record.type === 'event' ? { eventName: 'download', target } : {}) }));
      return response(detail);
    }
    return response(report);
  })); show();
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  expect(openRows()[0].textContent).toContain('点击下载 · orbit_1.5.24_android.apk');
  expect(openRows()[0].textContent).not.toContain('/example/Orbit/releases/download/');
  expect(openRows()[0].querySelector('[title]')?.getAttribute('title')).toBe(target);
  fireEvent.click(openRows()[0]);
  await screen.findByLabelText('访客记录汇总');
  fireEvent.click(screen.getByRole('button', { name: /查看访问 prism/ }));
  const recordedTarget = screen.getByRole('link', { name: `打开已记录目标：${target}（新标签页）` });
  expect(recordedTarget.getAttribute('href')).toBe(target);
  expect(recordedTarget.textContent).toBe(target);
});

it.each([
  ['https://downloads.example.test/', 'downloads.example.test'],
  ['https://downloads.example.test/%E5%92%AA%E5%92%AA_%E5%AE%89%E5%8D%93.apk', '咪咪_安卓.apk'],
  ['https://downloads.example.test/orbit_%E0%A4.apk', 'orbit_%E0%A4.apk'],
])('keeps download summaries meaningful for %s', async (target, label) => {
  const report = browserDirectoryFixture(1); report.browsers[0].recentVisit.trail[2].target = target;
  vi.stubGlobal('fetch', vi.fn(async () => response(report))); show();
  await screen.findByRole('list', { name: '日期范围内的浏览器列表' });
  expect(openRows()[0].textContent).toContain(`点击下载 · ${label}`);
  expect(openRows()[0].querySelector('[title]')?.getAttribute('title')).toBe(target);
});
