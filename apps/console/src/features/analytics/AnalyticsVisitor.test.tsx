// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AnalyticsVisitor } from './AnalyticsVisitor';
import { visitorFixture } from './visitor-fixture.test-data';
import type { VisitorReport } from './behavior-types';
import { visitorLabel } from './visitor-records';

const clients: QueryClient[] = [];
const response = (data: VisitorReport) => new Response(JSON.stringify({ code: 0, data }));
function show(report = visitorFixture()) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } }); clients.push(client);
  const onBack = vi.fn();
  render(<QueryClientProvider client={client}><AnalyticsVisitor filters={{ ...report.range, visitorId: report.visitorId }} onBack={onBack} /></QueryClientProvider>);
  return { onBack };
}
afterEach(() => { cleanup(); clients.splice(0).forEach(client => client.clear()); vi.unstubAllGlobals(); sessionStorage.clear(); });
async function showTimeline() {
  await screen.findByLabelText('访客记录汇总');
  fireEvent.click(screen.getByRole('button', { name: '逐条时间线' }));
  return screen.getByRole('list', { name: '相同访客 ID 的时间线' });
}

it('shows the complete unique ID, auxiliary IP, and original links, and returns to visits', async () => {
  const report = visitorFixture();
  vi.stubGlobal('fetch', vi.fn(async () => response(report)));
  const { onBack } = show(report);
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: visitorLabel(report.visitorId) }));
  await showTimeline();
  expect(screen.getByText(report.visitorId)).toBeTruthy();
  expect(screen.queryByRole('tooltip')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '访客关联说明' }));
  expect(screen.getByText(/相同 IP 不会合并访客/)).toBeTruthy();
  expect(screen.getAllByText('IP：69.12.58.90')).toHaveLength(1);
  const page = screen.getByRole('link', { name: /打开已记录页面/ });
  expect(page.getAttribute('href')).toBe(report.records[1].pageUrl);
  expect(page.textContent).toBe(report.records[1].pageUrl);
  const target = screen.getByRole('link', { name: /打开已记录目标/ });
  expect(target.getAttribute('href')).toBe(report.records[0].target);
  expect(target.textContent).toBe(report.records[0].target);
  expect(screen.getByText(`发生页面：${report.records[0].pageUrl}`)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '返回访问记录' }));
  expect(onBack).toHaveBeenCalledOnce();
});

it('labels site-local identities without promising cross-site recognition', async () => {
  const report = visitorFixture(`site:prism:${'c'.repeat(64)}`);
  vi.stubGlobal('fetch', vi.fn(async () => response(report))); show(report);
  await screen.findByLabelText('访客记录汇总');
  expect(screen.getByRole('heading', { name: visitorLabel(report.visitorId) })).toBeTruthy();
  expect(screen.getByText('浏览器标识 · 仅本站')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '访客关联说明' }));
  expect(screen.getByText(/此 ID 仅用于本站/)).toBeTruthy();
});

it('shows loading, reports a failed request, and retries successfully', async () => {
  let reject!: (error: Error) => void;
  const pending = new Promise<Response>((_resolve, failure) => { reject = failure; });
  const fetch = vi.fn().mockReturnValueOnce(pending).mockImplementation(async () => response(visitorFixture()));
  vi.stubGlobal('fetch', fetch); show();
  expect(screen.getByRole('status').textContent).toContain('正在读取相同 ID');
  reject(new Error('offline'));
  expect((await screen.findByRole('alert')).textContent).toContain('访客记录暂时无法加载');
  expect(screen.queryByLabelText('访客记录汇总')).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '重试访客记录' }));
  await screen.findByLabelText('访客记录汇总');
  expect(fetch).toHaveBeenCalledTimes(2);
});

it('retains earlier records on a transient refresh failure', async () => {
  const fetch = vi.fn().mockResolvedValueOnce(response(visitorFixture())).mockRejectedValueOnce(new Error('offline'));
  vi.stubGlobal('fetch', fetch); show(); await screen.findByLabelText('访客记录汇总');
  fireEvent.click(screen.getByRole('button', { name: '刷新访客记录' }));
  expect((await screen.findByRole('alert')).textContent).toContain('保留上次成功读取');
  expect(screen.getByLabelText('访客记录汇总')).toBeTruthy();
});

it.each([401, 403])('hides previously loaded records after authorization fails with %s', async status => {
  const fetch = vi.fn().mockResolvedValueOnce(response(visitorFixture()))
    .mockResolvedValueOnce(new Response(JSON.stringify({ code: status, message: 'session expired' }), { status }));
  vi.stubGlobal('fetch', fetch); show(); await showTimeline();
  expect(screen.getByText('IP：69.12.58.90')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '刷新访客记录' }));
  expect((await screen.findByRole('alert')).textContent).toContain('管理会话已失效');
  expect(screen.queryByLabelText('访客记录汇总')).toBeNull();
  expect(screen.queryByText('IP：69.12.58.90')).toBeNull();
  expect(screen.queryByRole('button', { name: '重试访客记录' })).toBeNull();
});

it('paginates a truncated sample without presenting its counts as complete', async () => {
  const report = visitorFixture();
  report.records = Array.from({ length: 51 }, () => ({ ...report.records[1] }));
  report.totals = { projects: 1, visits: 1, pageViews: 51, events: 0 };
  report.coverage = { truncated: true, eventLimit: 51 };
  vi.stubGlobal('fetch', vi.fn(async () => response(report))); show(report);
  const timeline = await showTimeline();
  expect(within(timeline).getAllByRole('listitem')).toHaveLength(50);
  expect(screen.getByText(/上方数字仅统计已返回记录，部分访问可能不完整/)).toBeTruthy();
  screen.getByRole('button', { name: '再看 1 条记录' }).focus();
  fireEvent.click(screen.getByRole('button', { name: '再看 1 条记录' }));
  expect(document.activeElement).toBe(within(timeline).getAllByRole('listitem')[50]);
  expect(within(timeline).getAllByRole('listitem')).toHaveLength(51);
  expect(screen.queryByRole('button', { name: /再看.*条记录/ })).toBeNull();
});

it('distinguishes an empty range from disabled collection', async () => {
  const report = visitorFixture(); report.records = []; report.totals = { projects: 0, visits: 0, pageViews: 0, events: 0 };
  const fetch = vi.fn().mockResolvedValueOnce(response(report)).mockImplementation(async () => response({ ...report, enabled: false }));
  vi.stubGlobal('fetch', fetch); show(report);
  await screen.findByText(/当前日期内没有相同 ID 的记录/);
  fireEvent.click(screen.getByRole('button', { name: '刷新访客记录' }));
  await screen.findByText('访客记录采集尚未启用。');
  await waitFor(() => expect(screen.queryByText(/当前日期内没有相同 ID 的记录/)).toBeNull());
});

it('paginates grouped visits and preserves a meaningful focus target after the final batch', async () => {
  const report = visitorFixture();
  report.records = Array.from({ length: 11 }, (_, index) => ({ ...report.records[1], visitId: String(index).padStart(64, '0') }));
  report.totals = { projects: 1, visits: 11, pageViews: 11, events: 0 };
  vi.stubGlobal('fetch', vi.fn(async () => response(report))); show(report);
  const list = await screen.findByRole('list', { name: '此浏览器的访问列表' });
  expect(within(list).getAllByRole('listitem')).toHaveLength(10);
  const more = screen.getByRole('button', { name: '再看 1 次访问' }); more.focus(); fireEvent.click(more);
  expect(within(list).getAllByRole('listitem')).toHaveLength(11);
  expect(document.activeElement).toBe(within(list).getAllByRole('button', { name: /查看访问/ })[10]);
  fireEvent.change(screen.getByLabelText('阅读顺序'), { target: { value: 'oldest' } });
  expect(within(list).getAllByRole('listitem')).toHaveLength(10);
});
