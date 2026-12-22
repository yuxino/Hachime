// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnalyticsBehavior } from './AnalyticsBehavior';
import { behaviorFixture, downloadTargetFixture } from './behavior-fixture.test-data';
import type { BehaviorFilters, BehaviorStep } from './behavior-types';
import { rangeForDays } from './analytics-model';

const filters: BehaviorFilters = { ...rangeForDays(7), project: 'lumen', country: 'CN' };
const response = (data: unknown) => new Response(JSON.stringify({ code: 0, data }), { headers: { 'Content-Type': 'application/json' } });
function mockApi() {
  const fetchMock = vi.fn(async (url: string) => {
    const params = new URL(url, 'https://qa.test').searchParams;
    const scope = Object.fromEntries([...params].filter(([key]) => !['steps', 'windowMinutes'].includes(key))) as BehaviorFilters;
    const report = behaviorFixture(scope);
    if (url.includes('/analytics/funnel')) {
      const steps = JSON.parse(params.get('steps')!) as BehaviorStep[];
      return response({ ...report, windowMinutes: Number(params.get('windowMinutes')), steps: steps.map((step, index) => ({ ...step, visits: [90, 60, 40, 20, 10][index], dropped: [0, 30, 20, 20, 10][index] })) });
    }
    return response(report);
  });
  vi.stubGlobal('fetch', fetchMock);
  return fetchMock;
}
function show(scope = filters) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><AnalyticsBehavior filters={scope} /></QueryClientProvider>);
}
afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });

describe('visit paths and funnels', () => {
  it('walks a path, clears future steps on back, and seeds a scoped funnel from the path', async () => {
    const fetchMock = mockApi(); show();
    fireEvent.click(await screen.findByRole('button', { name: '查看汇总路径' }));
    fireEvent.click(screen.getByRole('button', { name: '第 1 步：首页 /，90 次访问' }));
    fireEvent.click(screen.getByRole('button', { name: '第 2 步：/docs，60 次访问' }));
    expect(within(screen.getByLabelText('已选访问路径')).getByText('60 次访问')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '上一步' }));
    expect(within(screen.getByLabelText('已选访问路径')).queryByText('2. /docs')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '清除路径' }));
    fireEvent.click(screen.getByText(/常见完整路径/));
    fireEvent.click(screen.getByRole('button', { name: '分析路径 1 的转化' }));
    await screen.findByLabelText('漏斗分析结果');
    expect(screen.queryByRole('form', { name: '设置转化漏斗' })).toBeNull();
    const call = fetchMock.mock.calls.find(([url]) => url.includes('/analytics/funnel'))![0];
    const params = new URL(call, 'https://qa.test').searchParams;
    expect(params.get('country')).toBe('CN');
    expect(params.get('project')).toBe('lumen');
    expect(JSON.parse(params.get('steps')!)).toEqual(behaviorFixture().journeys[0].steps);
    expect(localStorage.getItem('mofu:analytics:funnel:v1:lumen')).toContain('download');
    fireEvent.click(screen.getByRole('button', { name: '调整步骤' }));
    fireEvent.change(screen.getByLabelText('第 2 步页面'), { target: { value: '/pricing' } });
    expect(screen.queryByLabelText('漏斗分析结果')).toBeNull();
    expect(screen.getByRole('status').textContent).toContain('步骤已修改');
    fireEvent.click(within(screen.getByRole('form', { name: '设置转化漏斗' })).getByRole('button', { name: '分析转化' }));
    await screen.findByLabelText('漏斗分析结果');
    expect(screen.queryByRole('form', { name: '设置转化漏斗' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '调整步骤' }));
    fireEvent.click(screen.getByRole('button', { name: '上移第 3 步' }));
    expect((screen.getByLabelText('第 2 步事件') as HTMLInputElement).value).toBe('download');
    fireEvent.click(screen.getByRole('button', { name: '删除第 3 步' }));
    expect(screen.queryByLabelText('第 3 步类型')).toBeNull();
  });
  it('keeps saved funnels closed, restores the opened visit on return, and retains an unfinished draft', async () => {
    const fetchMock = mockApi();
    localStorage.setItem('mofu:analytics:funnel:v1:lumen', JSON.stringify({ steps: behaviorFixture().journeys[0].steps, windowMinutes: 30 }));
    show();
    const visits = await screen.findByRole('region', { name: '最近访问' });
    expect(screen.queryByRole('form', { name: '设置转化漏斗' })).toBeNull();
    expect(fetchMock.mock.calls.some(([url]) => url.includes('/analytics/funnel'))).toBe(false);
    fireEvent.click(within(visits).getAllByLabelText(/查看访问.*的经过/)[0]);
    expect(visits.querySelector('details')?.open).toBe(true);
    const opener = within(visits).getAllByRole('button', { name: /用访问.*设置漏斗/ })[0];
    fireEvent.click(opener);
    await screen.findByRole('region', { name: '转化漏斗' });
    expect(screen.queryByRole('region', { name: '最近访问' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '调整步骤' }));
    fireEvent.change(screen.getByLabelText('第 2 步页面'), { target: { value: '/unfinished-draft' } });
    fireEvent.click(screen.getByRole('button', { name: '返回访问记录' }));
    expect(document.activeElement).toBe(opener);
    expect(visits.querySelector('details')?.open).toBe(true);
    fireEvent.click(screen.getByRole('button', { name: '自定义转化漏斗' }));
    expect((screen.getByLabelText('第 2 步页面') as HTMLInputElement).value).toBe('/unfinished-draft');
  });
  it('does not present historical totals as a reconstructed journey', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => response({ ...behaviorFixture(filters), totals: { visits: 0, pageViews: 0, events: 0 }, journeys: [], nodes: [], recentVisits: [] })));
    show();
    expect(await screen.findByText('这里将显示新的访问路径')).toBeTruthy();
    expect(screen.queryByLabelText('路径第 1 步')).toBeNull();
  });
  it('rejects another scope and provides a working retry', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(response(behaviorFixture({ ...filters, country: 'US' }))).mockImplementation(async () => response(behaviorFixture(filters)));
    vi.stubGlobal('fetch', fetchMock); show();
    expect(await screen.findByRole('alert')).toBeTruthy();
    expect(screen.queryByLabelText('行为记录概览')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '重试访问路径' }));
    await screen.findByLabelText('行为记录概览');
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(2));
  });
  it('shows Beijing visit times, links path selection to recent visits, and seeds a funnel without timestamp properties', async () => {
    const fetchMock = mockApi(); show();
    const visits = await screen.findByRole('region', { name: '最近访问' });
    expect(screen.queryByRole('form', { name: '设置转化漏斗' })).toBeNull();
    expect(screen.queryByRole('button', { name: '第 1 步：首页 /，90 次访问' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '查看汇总路径' }));
    fireEvent.click(screen.getByRole('button', { name: '查看访问时间' }));
    expect(document.activeElement).toBe(within(visits).getByRole('heading', { name: '最近访问' }));
    fireEvent.click(within(visits).getByRole('button', { name: '返回路径图' }));
    expect(document.activeElement?.textContent).toContain('浏览路径');
    expect(within(visits).getByText('08:00:00', { selector: 'strong' })).toBeTruthy();
    expect(within(visits).getByText('08:00:10', { selector: 'strong' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '第 2 步：/docs，60 次访问' }));
    const filtered = screen.getByRole('region', { name: '最近访问' });
    expect(within(filtered).getByText('符合条件的最近访问')).toBeTruthy();
    expect(within(filtered).queryByText('08:00:10')).toBeNull();
    fireEvent.click(within(filtered).getByLabelText(/查看访问.*的经过/));
    expect(within(filtered).getByRole('list', { name: '本次访问时间线' })).toBeTruthy();
    expect(filtered.querySelector('details')?.open).toBe(true);
    expect(within(filtered).getByRole('link', { name: /打开已记录目标/ }).getAttribute('href')).toBe(downloadTargetFixture);
    expect(within(filtered).getByText('发生页面：/docs')).toBeTruthy();
    expect(within(filtered).getByText('30 秒后')).toBeTruthy();
    fireEvent.click(within(filtered).getByRole('button', { name: /用访问.*设置漏斗/ }));
    await screen.findByLabelText('漏斗分析结果');
    expect(screen.queryByRole('form', { name: '设置转化漏斗' })).toBeNull();
    const url = fetchMock.mock.calls.find(([url]) => url.includes('/analytics/funnel'))![0];
    expect(JSON.parse(new URL(url, 'https://qa.test').searchParams.get('steps')!)).toEqual(behaviorFixture().journeys[0].steps);
    expect((screen.getByLabelText('第 3 步目标链接') as HTMLSelectElement).value).toBe(downloadTargetFixture);
    fireEvent.click(screen.getByRole('button', { name: '调整步骤' }));
    fireEvent.change(screen.getByLabelText('第 3 步目标链接'), { target: { value: '' } });
    expect(screen.queryByLabelText('漏斗分析结果')).toBeNull();
    fireEvent.click(within(screen.getByRole('form', { name: '设置转化漏斗' })).getByRole('button', { name: '分析转化' }));
    await screen.findByLabelText('漏斗分析结果');
    expect(screen.queryByRole('form', { name: '设置转化漏斗' })).toBeNull();
    const latest = fetchMock.mock.calls.filter(([url]) => url.includes('/analytics/funnel')).at(-1)![0];
    expect(JSON.parse(new URL(latest, 'https://qa.test').searchParams.get('steps')!)[2]).toEqual({ type: 'event', value: 'download' });
    fireEvent.click(screen.getByRole('button', { name: '返回访问记录' }));
    fireEvent.click(screen.getByRole('button', { name: '清除路径' }));
    expect(within(screen.getByRole('region', { name: '最近访问' })).getByText('08:00:10', { selector: 'strong' })).toBeTruthy();
  });
  it('keeps paths usable while an older server has no visit times', async () => {
    const report = behaviorFixture(filters); delete report.recentVisits;
    vi.stubGlobal('fetch', vi.fn(async () => response(report))); show();
    await screen.findByLabelText('路径第 1 步');
    expect(screen.queryByRole('region', { name: '最近访问' })).toBeNull();
  });
});
