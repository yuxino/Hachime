// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it } from 'vitest';
import { AnalyticsVisitorSessions } from './AnalyticsVisitorSessions';
import { visitorSessions } from './visitor-records';
import { visitorFixture } from './visitor-fixture.test-data';
import type { ProjectOverview } from '../../types';

afterEach(cleanup);
const project = (id: string): ProjectOverview => ({
  project: id, displayName: `${id.toUpperCase()} 官网`, description: null, routingMode: 'history',
  indexFile: 'index.html', accessPolicy: 'public', liveDomain: `${id}.example.cn`,
  liveUrl: `https://${id}.example.cn/`, iconUrl: `https://${id}.example.cn/icon.png`,
  currentVersion: 2, currentVersionDomain: `${id}-v2.example.cn`, currentVersionUrl: `https://${id}-v2.example.cn/`,
  currentStatus: 'active', lastBuildVersion: 2, lastBuildStatus: 'active', lastBuildAt: null,
});

it('keeps interleaved records in actual visit groups, with one readable project and page preview per visit', () => {
  const base = visitorFixture().records[1];
  const records = [
    { ...base, path: '/download', occurredAt: '2026-09-16T02:53:00.000Z' },
    { ...base, project: 'atlas', path: '/', occurredAt: '2026-09-16T02:52:00.000Z' },
    { ...base, path: '/', occurredAt: '2026-09-16T02:51:00.000Z' },
    { ...base, visitId: 'c'.repeat(64), path: '/other', occurredAt: '2026-09-16T02:50:00.000Z' },
  ];
  render(<AnalyticsVisitorSessions sessions={visitorSessions(records)} limit={10} projects={[project('prism'), project('atlas')]} pageNames={{ project: 'prism', titles: { '/': 'Prism 首页', '/download': '下载' } }} />);
  const list = screen.getByRole('list', { name: '此浏览器的访问列表' });
  expect(within(list).getAllByRole('listitem')).toHaveLength(3);
  const summaries = within(list).getAllByRole('button', { name: /查看访问/ });
  expect(summaries[0].getAttribute('aria-expanded')).toBe('false');
  expect(summaries[0].textContent).toContain('Prism 首页→下载');
  expect(summaries[0].textContent).toContain('2 页面浏览');
  expect(summaries[0].textContent).toContain('10:51:00 → 10:53:00');
  expect(summaries[1].textContent).toContain('首页');
  expect(summaries[1].textContent).not.toContain('Prism 首页');
  expect(within(list).getAllByRole('link', { name: '打开官网：PRISM 官网（新标签页）' })[0].getAttribute('href')).toBe(project('prism').liveUrl);
  expect(list.querySelector('img')?.src).toBe(project('prism').iconUrl);
  expect(screen.queryByRole('list', { name: '相同访客 ID 的时间线' })).toBeNull();
});

it('expands a visit in chronological order without losing original destinations or per-record network changes', () => {
  const report = visitorFixture();
  const base = report.records[1];
  const records = [
    { ...report.records[0], clientIp: '192.0.2.20', clientIpSource: 'direct' as const },
    { ...base, clientIp: '192.0.2.10', clientIpSource: 'direct' as const },
  ];
  render(<AnalyticsVisitorSessions sessions={visitorSessions(records)} limit={10} projects={[]} />);
  const summary = screen.getByRole('button', { name: /查看访问/ });
  fireEvent.click(summary);
  const timeline = screen.getByRole('list', { name: '相同访客 ID 的时间线' });
  expect([...timeline.querySelectorAll('time')].map(time => time.dateTime)).toEqual(records.map(record => record.occurredAt).reverse());
  expect(within(timeline).getByRole('link', { name: /打开已记录页面/ }).getAttribute('href')).toBe(base.pageUrl);
  expect(within(timeline).getByRole('link', { name: /打开已记录目标/ }).getAttribute('href')).toBe(report.records[0].target);
  expect(timeline.textContent).toContain('此条网络 · IP：192.0.2.20');
  fireEvent.click(screen.getByRole('button', { name: '本次访问说明：prism' }));
  expect(screen.getByRole('tooltip').textContent).toContain(base.visitId);
  expect(screen.getByRole('tooltip').textContent).toContain('不是停留时长');
  fireEvent.click(screen.getByRole('button', { name: '收起这次访问' }));
  expect(document.activeElement).toBe(summary);
  expect(summary.getAttribute('aria-expanded')).toBe('false');
  expect(screen.queryByRole('list', { name: '相同访客 ID 的时间线' })).toBeNull();
});

it('does not use CDN-node geography as a visitor location, and leaves lookup evidence available on expansion', () => {
  const base = visitorFixture().records[1];
  const record = { ...base, clientIp: '59.83.224.43', clientIpSource: 'cdn-node' as const, connectionIp: '59.83.224.43',
    context: { country: 'CN', region: 'CN-JS', city: 'Nanjing', language: 'zh', device: 'desktop', browser: 'chrome', referrer: 'github.com' } };
  render(<AnalyticsVisitorSessions sessions={visitorSessions([record])} limit={10} projects={[]} />);
  const summary = screen.getByRole('button', { name: /查看访问/ });
  expect(summary.textContent).toContain('电脑 · Chrome');
  expect(summary.textContent).toContain('来源：GitHub');
  expect(summary.textContent).toContain('IP 推测地区：未知地区');
  expect(summary.textContent).toContain('访客 IP 未记录');
  expect(summary.textContent).not.toContain('南京');
  expect(summary.textContent).not.toContain('59.83.224.43');
  fireEvent.click(summary);
  fireEvent.click(screen.getByRole('button', { name: 'IP 来源与查询详情' }));
  expect(screen.getByRole('tooltip').textContent).toContain('59.83.224.43');
  expect(screen.getByRole('tooltip').textContent).toContain('CDN 回源节点 IP');
});

it('reads event-only visits, bot evidence and truncated record boundaries without inventing a landing page', () => {
  const event = visitorFixture().records[0];
  event.context = { country: 'unknown', region: 'unknown', city: 'unknown', language: 'unknown', browser: 'bot' };
  render(<AnalyticsVisitorSessions sessions={visitorSessions([event])} limit={10} projects={[]} truncated />);
  const summary = screen.getByRole('button', { name: /查看访问/ });
  expect(summary.textContent).toContain('仅记录操作 · 点击外链');
  expect(summary.textContent).toContain('0 页面浏览');
  expect(summary.textContent).toContain('1 次操作');
  expect(summary.textContent).toContain('已识别机器人');
  expect(summary.textContent).toContain('片段可能不完整');
  expect(summary.textContent).toContain('仅一条记录');
  expect(summary.textContent).not.toContain('首页');
});

it('paginates visits independently from their bounded expanded record preview', () => {
  const base = visitorFixture().records[1];
  const large = Array.from({ length: 55 }, (_, index) => ({ ...base, path: `/page-${index}` }));
  const records = [...large, { ...base, visitId: 'c'.repeat(64) }];
  render(<AnalyticsVisitorSessions sessions={visitorSessions(records)} limit={1} projects={[]} />);
  expect(screen.getAllByRole('button', { name: /查看访问/ })).toHaveLength(1);
  fireEvent.click(screen.getByRole('button', { name: /查看访问/ }));
  const timeline = screen.getByRole('list', { name: '相同访客 ID 的时间线' });
  expect(within(timeline).getAllByRole('listitem')).toHaveLength(50);
  expect(screen.getByText('已显示 50 / 55 条已返回记录 · 按先后顺序')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '再看 5 条本次访问记录' }));
  expect(within(timeline).getAllByRole('listitem')).toHaveLength(55);
  expect(screen.getByText('已显示 55 / 55 条已返回记录 · 按先后顺序')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '收起这次访问' }));
  fireEvent.click(screen.getByRole('button', { name: /查看访问/ }));
  expect(within(screen.getByRole('list', { name: '相同访客 ID 的时间线' })).getAllByRole('listitem')).toHaveLength(50);
});

it('keeps pagination focus through intermediate batches and returns it to the visit summary after the final batch', () => {
  const base = visitorFixture().records[1];
  const records = Array.from({ length: 105 }, (_, index) => ({ ...base, path: `/page-${index}` }));
  render(<AnalyticsVisitorSessions sessions={visitorSessions(records)} limit={10} projects={[]} />);
  const summary = screen.getByRole('button', { name: /查看访问/ });
  fireEvent.click(summary);
  const more = screen.getByRole('button', { name: '再看 50 条本次访问记录' });
  more.focus();
  fireEvent.click(more);
  expect(screen.getByRole('button', { name: '再看 5 条本次访问记录' })).toBe(more);
  expect(document.activeElement).toBe(more);
  expect(within(screen.getByRole('list', { name: '相同访客 ID 的时间线' })).getAllByRole('listitem')).toHaveLength(100);
  fireEvent.click(more);
  expect(screen.queryByRole('button', { name: /条本次访问记录/ })).toBeNull();
  expect(document.activeElement).toBe(summary);
  expect(summary.getAttribute('aria-expanded')).toBe('true');
  expect(within(screen.getByRole('list', { name: '相同访客 ID 的时间线' })).getAllByRole('listitem')).toHaveLength(105);
});
