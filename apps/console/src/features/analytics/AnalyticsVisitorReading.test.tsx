// @vitest-environment jsdom
import { createRef } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AnalyticsVisitor } from './AnalyticsVisitor';
import { AnalyticsVisits } from './AnalyticsVisits';
import { visitorFixture } from './visitor-fixture.test-data';
import { behaviorFixture } from './behavior-fixture.test-data';
import type { VisitorReport } from './behavior-types';
import type { ProjectOverview } from '../../types';
import type { VisitorPageNames } from './AnalyticsVisitorTimeline';

const browser = vi.hoisted(() => ({ identity: null as string | null }));
vi.mock('./AnalyticsBrowserContext', () => ({ useAnalyticsBrowser: () => browser }));
const clients: QueryClient[] = [];
afterEach(() => { browser.identity = null; cleanup(); clients.splice(0).forEach(client => client.clear()); vi.unstubAllGlobals(); });
function show(report: VisitorReport, projects: ProjectOverview[] = [], pageNames?: VisitorPageNames) {
  report.totals = { projects: new Set(report.records.map(record => record.project)).size,
    visits: new Set(report.records.map(record => `${record.project}:${record.visitId}`)).size,
    pageViews: report.records.filter(record => record.type === 'pageview').length,
    events: report.records.filter(record => record.type === 'event').length };
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  clients.push(client);
  vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 0, data: report }))));
  render(<QueryClientProvider client={client}><AnalyticsVisitor projects={projects} pageNames={pageNames} filters={{ ...report.range, visitorId: report.visitorId }} onBack={vi.fn()} /></QueryClientProvider>);
}
async function showTimeline() {
  await screen.findByLabelText('访客记录汇总');
  fireEvent.click(screen.getByRole('button', { name: '逐条时间线' }));
  return screen.getByRole('list', { name: '相同访客 ID 的时间线' });
}

it('reads across projects chronologically, switches order, and marks separate visits with the same ID', async () => {
  const report = visitorFixture();
  const page = report.records[1];
  report.records = [
    { ...page, visitId: 'd'.repeat(64), occurredAt: '2026-09-16T02:51:00.000Z', path: '/return', pageUrl: 'https://prism.example.cn/return' },
    { ...page, project: 'atlas', occurredAt: '2026-09-16T02:50:00.000Z', pageUrl: 'https://atlas.example.cn/' },
    ...report.records,
  ];
  show(report);
  const timeline = await showTimeline();
  const times = () => [...timeline.querySelectorAll('time')].map(time => time.dateTime);
  expect(times()).toEqual(report.records.map(record => record.occurredAt));
  expect(timeline.querySelectorAll('[data-visitor-segment]')).toHaveLength(3);
  fireEvent.change(screen.getByLabelText('阅读顺序'), { target: { value: 'oldest' } });
  expect(times()).toEqual(report.records.map(record => record.occurredAt).reverse());
  fireEvent.change(screen.getByLabelText('项目筛选'), { target: { value: 'prism' } });
  expect(within(timeline).getAllByRole('listitem')).toHaveLength(3);
  expect(timeline.querySelectorAll('[data-visitor-segment="prism"]')).toHaveLength(2);
  expect(within(timeline).queryByText('atlas')).toBeNull();
  expect(screen.getByText(/上方汇总仍为全部项目/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '访问记录与网络说明' }));
  expect(screen.getByText(/最后记录不代表离站，外链点击不证明/)).toBeTruthy();
});

it('resets the preview after filtering or changing order without removing pagination', async () => {
  const report = visitorFixture();
  report.records = Array.from({ length: 55 }, (_, index) => ({ ...report.records[1], project: index ? 'prism' : 'atlas' }));
  show(report);
  const timeline = await showTimeline();
  fireEvent.click(screen.getByRole('button', { name: '再看 5 条记录' }));
  expect(within(timeline).getAllByRole('listitem')).toHaveLength(55);
  fireEvent.change(screen.getByLabelText('阅读顺序'), { target: { value: 'oldest' } });
  expect(within(timeline).getAllByRole('listitem')).toHaveLength(50);
  fireEvent.change(screen.getByLabelText('项目筛选'), { target: { value: 'atlas' } });
  expect(within(timeline).getAllByRole('listitem')).toHaveLength(1);
  expect(screen.queryByRole('button', { name: /再看.*条记录/ })).toBeNull();
  fireEvent.change(screen.getByLabelText('项目筛选'), { target: { value: '' } });
  expect(within(timeline).getAllByRole('listitem')).toHaveLength(50);
});

it('labels IP geography and bots as evidence rather than assigning a person', async () => {
  const report = visitorFixture();
  report.records[0].context = { country: 'CN', region: 'CN-JS', city: '南京', language: 'zh', device: 'bot', browser: 'other' };
  show(report);
  await showTimeline();
  await screen.findByText('已识别机器人');
  expect(screen.getByText('中国 · 南京')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '访客关联说明' }));
  expect(screen.getByRole('tooltip').textContent).toContain('未标记机器人不等于已确认真人');
  expect(screen.getByRole('tooltip').textContent).toContain('标识不代表具体个人');
});

it('puts browser identity before IP geography in visit summaries while retaining focus restoration', () => {
  const visit = { ...behaviorFixture().recentVisits![0], visitorId: `shared:${'a'.repeat(64)}`, identityScope: 'shared' as const };
  render(<AnalyticsVisits visits={[visit]} available={1} filtered={false} truncated={false} headingRef={createRef<HTMLHeadingElement>()} onFunnel={vi.fn()} />);
  const summary = screen.getByLabelText(/查看访问.*的经过/);
  const geography = within(summary).getByTitle('地区由 IP API 推测，不能确认实际位置');
  const identity = within(summary).getByTitle(visit.visitorId);
  expect(identity.compareDocumentPosition(geography) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(summary.textContent).toContain('浏览器');
  expect(summary.closest('details')?.open).toBe(false);
  fireEvent.click(summary);
  expect(summary.closest('details')?.open).toBe(true);
  fireEvent.click(screen.getByRole('button', { name: '访问时间线说明' }));
  expect(screen.getByText(/无后续记录不代表已经离站/)).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '收起这次访问' }));
  expect(document.activeElement).toBe(summary);
});

it('copies the complete browser identity and leaves it selectable if clipboard access fails', async () => {
  const report = visitorFixture();
  const writeText = vi.fn().mockResolvedValueOnce(undefined).mockRejectedValueOnce(new Error('denied'));
  vi.stubGlobal('navigator', { clipboard: { writeText } });
  show(report);
  fireEvent.click(screen.getByRole('button', { name: '复制完整 ID' }));
  await screen.findByText('已复制完整标识');
  expect(writeText).toHaveBeenCalledWith(report.visitorId);
  fireEvent.click(screen.getByRole('button', { name: '复制完整 ID' }));
  await screen.findByText('未能复制，可选中下方完整标识复制');
  expect(screen.getByText(report.visitorId)).toBeTruthy();
});

it('summarizes returned time range and distinct IPs while retaining every network change', async () => {
  const report = visitorFixture();
  const page = report.records[1];
  report.records = [
    { ...page, clientIp: '192.0.2.20', occurredAt: '2026-09-16T02:52:00.000Z' },
    { ...page, clientIp: '192.0.2.20', occurredAt: '2026-09-16T02:51:00.000Z' },
    { ...page, clientIp: '192.0.2.10', occurredAt: '2026-09-16T02:50:00.000Z' },
    { ...page, clientIp: null, occurredAt: '2026-09-16T02:49:00.000Z' },
  ];
  show(report);
  const timeline = await showTimeline();
  expect(screen.getByLabelText('访客记录汇总').textContent).toContain('2 个已记录 IP');
  expect(screen.getByText('范围内首次记录').nextElementSibling?.textContent).toContain('10:49:00');
  expect(screen.getByText('范围内最近记录').nextElementSibling?.textContent).toContain('10:52:00');
  const rows = within(timeline).getAllByRole('listitem');
  expect(rows[0].textContent).toContain('IP：192.0.2.20');
  expect(rows[1].textContent).not.toContain('IP：');
  expect(rows[2].textContent).toContain('此条网络 · IP：192.0.2.10');
  expect(rows[3].textContent).toContain('IP：未记录');
  expect(rows[3].textContent).toContain('IP推测地区：未记录');
  fireEvent.change(screen.getByLabelText('阅读顺序'), { target: { value: 'oldest' } });
  expect(within(timeline).getAllByRole('listitem')[0].textContent).toContain('IP：未记录');
});


it.each(['matching', 'different', 'same-short-prefix', 'missing'] as const)('labels this browser only on exact identity match: %s', async match => {
  const report = visitorFixture();
  browser.identity = match === 'matching' ? report.visitorId
    : match === 'different' ? `shared:${'b'.repeat(64)}`
      : match === 'same-short-prefix' ? `shared:${'a'.repeat(63)}b` : null;
  show(report);
  await screen.findByLabelText('访客记录汇总');
  expect(Boolean(screen.queryByText('本浏览器', { exact: true }))).toBe(match === 'matching');
  fireEvent.click(screen.getByRole('button', { name: '访问记录与网络说明' }));
  expect(screen.getByText(/地区来自原 IP 查询/)).toBeTruthy();
});


it('does not use a later IP to explain the first record location', () => {
  const visit = { ...behaviorFixture().recentVisits![0], clientIps: ['192.0.2.20'] };
  visit.context = { country: 'CN', region: 'CN-JS', city: 'Nanjing', language: 'zh' };
  visit.steps = visit.steps.map((step, index) => ({ ...step, clientIp: index ? '192.0.2.20' : undefined }));
  render(<AnalyticsVisits visits={[visit]} available={1} filtered={false} truncated={false} headingRef={createRef<HTMLHeadingElement>()} onFunnel={vi.fn()} />);
  fireEvent.click(screen.getByLabelText(/查看访问.*的经过/));
  fireEvent.click(screen.getByRole('button', { name: 'IP 来源与查询详情' }));
  expect(screen.getByText(/当时 IP 未保存/)).toBeTruthy();
  expect(screen.queryByText(/服务器用这个网络地址/)).toBeNull();
});
it('does not show a historical CDN node city as the visitor location', async () => {
  const report = visitorFixture();
  report.records = [{ ...report.records[0], clientIp: null, clientIpSource: 'cdn-node', connectionIp: '59.83.224.43', geoSource: 'ipwhois', geoQueriedAt: '2026-09-19T01:02:03.000Z', context: { country: 'CN', region: 'CN-JS', city: 'Nanjing', operator: 'CDN network', language: 'zh' } }];
  show(report); const timeline = await showTimeline();
  expect(within(timeline).queryByText('59.83.224.43')).toBeNull();
  fireEvent.click(within(timeline).getByRole('button', { name: 'IP 来源与查询详情' }));
  expect(screen.getByRole('tooltip').textContent).toContain('59.83.224.43');
  expect(within(timeline).getAllByText(/访客 IP 未记录/).length).toBeGreaterThan(0);
  expect(timeline.textContent).not.toContain('南京');
  expect(timeline.textContent).not.toContain('CDN network');
  expect(screen.queryByRole('link', { name: '在 ipwho.is 核对这个 IP', hidden: true })).toBeNull();
});
it('keeps a later CDN-only step visible when the visit started directly', () => {
  const visit = behaviorFixture().recentVisits![0];
  visit.context = { ...visit.context!, clientIpSource: 'direct' };
  visit.steps[1] = { ...visit.steps[1], clientIp: undefined, clientIpSource: 'cdn-node', connectionIp: '59.83.224.43' };
  render(<AnalyticsVisits visits={[visit]} available={1} filtered={false} truncated={false} headingRef={createRef<HTMLHeadingElement>()} onFunnel={vi.fn()} />);
  fireEvent.click(screen.getByLabelText(/查看访问.*的经过/));
  const timeline = screen.getByRole('list', { name: '本次访问时间线' });
  fireEvent.click(within(timeline).getAllByRole('button', { name: '此条 IP 来源详情' })[0]);
  expect(screen.getByRole('tooltip').textContent).toContain('59.83.224.43');
  expect(within(timeline).getByText(/访客 IP 未记录/)).toBeTruthy();
});
it('excludes a later CDN node from a mixed visit header while retaining its diagnostic evidence', () => {
  const visit = behaviorFixture().recentVisits![0];
  visit.context = { ...visit.context!, clientIpSource: 'direct' };
  visit.clientIps = ['27.38.171.100', '59.83.224.43'];
  visit.steps[0] = { ...visit.steps[0], clientIp: '27.38.171.100', clientIpSource: 'direct' };
  visit.steps[1] = { ...visit.steps[1], clientIp: '59.83.224.43', clientIpSource: 'cdn-node', connectionIp: '59.83.224.43' };
  render(<AnalyticsVisits visits={[visit]} available={1} filtered={false} truncated={false} headingRef={createRef<HTMLHeadingElement>()} onFunnel={vi.fn()} />);
  fireEvent.click(screen.getByLabelText(/查看访问.*的经过/));
  const header = screen.getByText('27.38.171.100').parentElement!;
  expect(header.textContent).toContain('27.38.171.100');
  expect(header.textContent).not.toContain('59.83.224.43');
  fireEvent.click(within(screen.getByRole('list', { name: '本次访问时间线' })).getAllByRole('button', { name: '此条 IP 来源详情' })[0]);
  expect(screen.getByRole('tooltip').textContent).toContain('59.83.224.43');
});

it('uses project names, icons and official links while keeping page titles scoped to their project', async () => {
  const report = visitorFixture();
  report.records = [
    { ...report.records[1], project: 'prism', path: '/', pageUrl: 'https://prism.example.cn/' },
    { ...report.records[1], project: 'atlas', path: '/', pageUrl: 'https://atlas.example.cn/' },
  ];
  const projects: ProjectOverview[] = ['prism', 'atlas'].map(project => ({
    project, displayName: `${project.toUpperCase()} 官网`, description: null, routingMode: 'history',
    indexFile: 'index.html', accessPolicy: 'public', liveDomain: `${project}.example.cn`,
    liveUrl: `https://${project}.example.cn/`, iconUrl: `https://${project}.example.cn/icon.png`,
    currentVersion: 2, currentVersionDomain: `${project}-v2.example.cn`,
    currentVersionUrl: `https://${project}-v2.example.cn/`, currentStatus: 'active',
    lastBuildVersion: 2, lastBuildStatus: 'active', lastBuildAt: null,
  }));
  show(report, projects, { project: 'prism', titles: { '/': 'Prism 视频工具' } });
  const timeline = await showTimeline();
  const rows = within(timeline).getAllByRole('listitem');
  expect(within(rows[0]).getByRole('heading', { name: 'PRISM 官网' })).toBeTruthy();
  expect(rows[0].querySelector('img')?.src).toBe(projects[0].iconUrl);
  expect(within(rows[0]).getByRole('link', { name: '打开官网：PRISM 官网（新标签页）' }).getAttribute('href')).toBe(projects[0].liveUrl);
  expect(within(rows[0]).getByText('Prism 视频工具')).toBeTruthy();
  expect(within(rows[1]).queryByText('Prism 视频工具')).toBeNull();
  expect(within(rows[1]).getByText('首页')).toBeTruthy();
  expect(screen.getByRole('option', { name: 'ATLAS 官网' }).getAttribute('value')).toBe('atlas');
  expect(screen.queryByText(report.records[0].visitId)).toBeNull();
  fireEvent.click(within(rows[0]).getByRole('button', { name: '访问片段详情：PRISM 官网' }));
  expect(screen.getByRole('tooltip').textContent).toContain(report.records[0].visitId);
  expect(fetch).toHaveBeenCalledOnce();
});

it('keeps CDN node and lookup changes in the per-record tip without repeating an unchanged visitor network', async () => {
  const report = visitorFixture();
  const base = { ...report.records[1], clientIpSource: 'aliyun-cdn' as const, geoSource: 'ipwhois' as const };
  report.records = [
    { ...base, connectionIp: '192.0.2.1', geoQueriedAt: '2026-09-19T01:02:03.000Z' },
    { ...base, connectionIp: '192.0.2.2', geoQueriedAt: '2026-09-19T01:02:04.000Z' },
  ];
  show(report);
  const timeline = await showTimeline();
  expect(within(timeline).getAllByText(`IP：${base.clientIp}`)).toHaveLength(1);
  expect(timeline.textContent).not.toContain('此条网络');
  expect(timeline.textContent).not.toContain('192.0.2.2');
  const second = within(timeline).getAllByRole('listitem')[1];
  fireEvent.click(within(second).getByRole('button', { name: 'IP 来源与查询详情' }));
  const tip = screen.getByRole('tooltip');
  expect(tip.textContent).toContain(base.clientIp);
  expect(tip.textContent).toContain('192.0.2.2');
  expect(tip.textContent).toContain('2026-09-19 09:02:04');
});
