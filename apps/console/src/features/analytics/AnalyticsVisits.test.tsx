// @vitest-environment jsdom
import { createRef } from 'react';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { AnalyticsVisits } from './AnalyticsVisits';
import { behaviorFixture } from './behavior-fixture.test-data';
import { visitLocation, visitStepSummary } from './behavior-model';
import type { RecentBehaviorVisit } from './behavior-types';

afterEach(cleanup);
const fixture = () => behaviorFixture().recentVisits!;
function show(visits = fixture()) {
  const props = { available: visits.length, filtered: false, truncated: false, onFunnel: vi.fn(), headingRef: createRef<HTMLHeadingElement>() };
  return { ...render(<AnalyticsVisits {...props} visits={visits} />), update: (next: RecentBehaviorVisit[]) => <AnalyticsVisits {...props} visits={next} /> };
}

it('starts with compact summaries and expands each visit independently with focus restoration', () => {
  show();
  const summaries = screen.getAllByLabelText(/查看访问.*的经过/);
  expect(document.querySelectorAll('.behavior-visit[open]')).toHaveLength(0);
  expect(screen.queryByRole('list', { name: '本次访问时间线' })).toBeNull();
  fireEvent.click(summaries[0]);
  expect(summaries[0].parentElement?.hasAttribute('open')).toBe(true);
  expect(summaries[1].parentElement?.hasAttribute('open')).toBe(false);
  fireEvent.click(within(summaries[0].parentElement!).getByRole('button', { name: '收起这次访问' }));
  expect(summaries[0].parentElement?.hasAttribute('open')).toBe(false);
  expect(document.activeElement).toBe(summaries[0]);
});

it('preserves a deliberately opened visit when polling adds steps and prepends a newer visit', () => {
  const visits = fixture(); const view = show(visits);
  const summary = screen.getAllByLabelText(/查看访问.*的经过/)[0];
  fireEvent.click(summary);
  const newer = { ...visits[1], firstEventAt: '2026-09-14T00:00:00.000Z', lastEventAt: '2026-09-14T00:00:00.000Z', steps: [{ ...visits[1].steps[0], occurredAt: '2026-09-14T00:00:00.000Z' }] };
  const extended = { ...visits[0], totalSteps: 4, steps: [...visits[0].steps, { ...visits[0].steps[0], value: '/next' }] };
  view.rerender(view.update([newer, extended, visits[1]]));
  expect(screen.getAllByLabelText(/查看访问.*的经过/)[1]).toBe(summary);
  expect(summary.parentElement?.hasAttribute('open')).toBe(true);
  expect(within(summary).getByText('/next')).toBeTruthy();
  expect(screen.getAllByLabelText(/查看访问.*的经过/)[0].parentElement?.hasAttribute('open')).toBe(false);
  fireEvent.click(summary);
  expect(summary.parentElement?.hasAttribute('open')).toBe(false);
});

it('reveals more compact visits while preserving individual expansion state', () => {
  const visit = fixture()[0]; show(Array.from({ length: 11 }, () => visit));
  fireEvent.click(screen.getAllByLabelText(/查看访问.*的经过/)[0]);
  fireEvent.click(screen.getByRole('button', { name: '再看 1 次访问' }));
  const summaries = screen.getAllByLabelText(/查看访问.*的经过/);
  expect(summaries[0].parentElement?.hasAttribute('open')).toBe(true);
  expect(summaries[10].parentElement?.hasAttribute('open')).toBe(false);
  fireEvent.click(screen.getByRole('button', { name: '收起访问记录' }));
  expect(document.querySelectorAll('.behavior-visit')).toHaveLength(10);
  expect(document.querySelectorAll('.behavior-visit[open]')).toHaveLength(1);
  expect(document.activeElement).toBe(screen.getByRole('button', { name: '再看 1 次访问' }));
});

it('exposes the destination filename without changing the full link or redaction behavior', () => {
  const target = `https://downloads.example.test/${'long-directory/'.repeat(10)}releases/Lumen_1.0.0_aarch64.dmg`;
  const step = { type: 'event' as const, value: 'download', target };
  expect(visitStepSummary(step)).toEqual({ label: '点击下载 · downloads.example.test', detail: '…/releases/Lumen_1.0.0_aarch64.dmg' });
  const visit = fixture()[0];
  const view = show([{ ...visit, steps: [visit.steps[0], { ...step, occurredAt: visit.lastEventAt }] }]);
  fireEvent.click(screen.getByLabelText(/查看访问.*的经过/));
  expect(screen.getByRole('link', { name: /打开已记录目标/ }).getAttribute('href')).toBe(target);
  const redacted = { ...step, target: 'https://example.test/account/:id/guide.pdf' };
  view.rerender(view.update([{ ...visit, steps: [visit.steps[0], { ...redacted, occurredAt: visit.lastEventAt }] }]));
  expect(screen.getByRole('link', { name: /打开目标网站/ }).getAttribute('href')).toBe('https://example.test');
  expect(visitStepSummary({ type: 'event', value: 'outbound' }).label).toBe('点击外链 · 目标未记录');
});

it('keeps recorded geography visible with an English page and separates browser language from location', () => {
  const visit = fixture()[0];
  show([{ ...visit, steps: [...visit.steps, { type: 'path', value: '/en.html', occurredAt: visit.lastEventAt }] }]);
  const summary = screen.getByLabelText(/查看访问.*的经过/);
  expect(within(summary).getByText('中国 · 广州')).toBeTruthy();
  expect(within(summary).getByText('/en.html')).toBeTruthy();
  fireEvent.click(summary);
  expect(within(summary).getByText('中国 · 广州')).toBeTruthy();
  fireEvent.click(within(summary.parentElement!).getByRole('button', { name: '访问环境详情', hidden: true }));
  expect(screen.getByRole('tooltip').textContent).toContain('浏览器语言：中文');
});

it('discloses missing geography from older responses and uses a known region when city is missing', () => {
  const visit = fixture()[0];
  show([{ ...visit, context: undefined }]);
  expect(within(screen.getByLabelText(/查看访问.*的经过/)).getByText('未知地区')).toBeTruthy();
  expect(visitLocation({ country: 'CN', region: 'CN-GD', city: 'unknown', language: 'en' }).label).toBe('中国 · 广东');
  expect(visitLocation({ country: 'ZZ', region: 'unknown', city: 'unknown', language: 'en' }).label).toBe('未知地区');
});

it('shows the full unique ID and IP, opens ID-based association, and preserves exact public links', () => {
  const visitorId = `shared:${'a'.repeat(64)}`;
  const onVisitor = vi.fn();
  const visit = { ...fixture()[0], visitorId, identityScope: 'shared' as const, clientIps: ['192.0.2.10'], identityCoverage: 'complete' as const,
    steps: [{ type: 'path' as const, value: '/article/:id', pageUrl: 'https://prism.example.cn/article/123456789', occurredAt: fixture()[0].firstEventAt }] };
  render(<AnalyticsVisits visits={[visit]} available={1} filtered={false} truncated={false} headingRef={createRef<HTMLHeadingElement>()} onFunnel={vi.fn()} onVisitor={onVisitor} />);
  fireEvent.click(screen.getByLabelText(/查看访问.*的经过/));
  expect(screen.getByText(visitorId)).toBeTruthy();
  expect(screen.getByText('192.0.2.10')).toBeTruthy();
  expect(screen.getByRole('link', { name: /打开已记录页面/ }).getAttribute('href')).toBe('https://prism.example.cn/article/123456789');
  const button = screen.getByRole('button', { name: '查看此访客的跨站记录' });
  fireEvent.click(button);
  expect(onVisitor).toHaveBeenCalledWith(visitorId, button);
});

it('lists dual-stack IPs once and only annotates a later network change', () => {
  const visit = {
    ...fixture()[0],
    clientIps: ['192.0.2.10', '2001:db8::10'],
    steps: [
      { type: 'path' as const, value: '/', clientIp: '192.0.2.10', occurredAt: fixture()[0].firstEventAt },
      { type: 'path' as const, value: '/docs', clientIp: '192.0.2.10', occurredAt: fixture()[0].lastEventAt },
      { type: 'path' as const, value: '/pricing', clientIp: '2001:db8::10', occurredAt: fixture()[0].lastEventAt },
    ],
  };
  render(<AnalyticsVisits visits={[visit]} available={1} filtered={false} truncated={false} headingRef={createRef<HTMLHeadingElement>()} onFunnel={vi.fn()} />);
  fireEvent.click(screen.getByLabelText(/查看访问.*的经过/));
  expect(screen.getByText('IPv4 192.0.2.10 · IPv6 2001:db8::10')).toBeTruthy();
  expect(screen.queryByText('IP：192.0.2.10')).toBeNull();
  expect(screen.getByText('网络变为 2001:db8::10')).toBeTruthy();
});

it('groups exact full browser IDs without combining shared IPs or missing identities', () => {
  const base = fixture()[0];
  const ids = [`shared:${'a'.repeat(64)}`, `shared:${'b'.repeat(64)}`];
  show([0, 1, 2, 3, 4].map(index => ({ ...base, visitId: String(index), visitorId: index < 2 ? ids[0] : index === 2 ? ids[1] : null, clientIps: ['192.0.2.1'] })));
  fireEvent.click(screen.getByRole('button', { name: '按浏览器' }));
  expect(document.querySelectorAll('.visitor-browser-group')).toHaveLength(4);
  expect(screen.getByText('样本内 2 次访问')).toBeTruthy();
  expect(screen.getAllByText('样本内 1 次访问 · 无法关联')).toHaveLength(2);
  fireEvent.change(screen.getByRole('searchbox'), { target: { value: ids[1] } });
  expect(document.querySelectorAll('.behavior-visit')).toHaveLength(1);
  expect(screen.getByRole('status').textContent).toContain('找到 1 次访问');
  screen.getByRole('button', { name: '清除访问搜索' }).focus();
  fireEvent.click(screen.getByRole('button', { name: '清除访问搜索' }));
  expect(document.activeElement).toBe(screen.getByRole('searchbox'));
  expect(document.querySelectorAll('.behavior-visit')).toHaveLength(5);
});

it('opens the browser directly from a collapsed row without opening its visit', () => {
  const visitorId = `shared:${'c'.repeat(64)}`; const onVisitor = vi.fn();
  render(<AnalyticsVisits visits={[{ ...fixture()[0], visitorId, identityScope: 'shared' }]} available={1} filtered={false} truncated={false} headingRef={createRef<HTMLHeadingElement>()} onFunnel={vi.fn()} onVisitor={onVisitor} />);
  const button = screen.getByRole('button', { name: '查看此访客的跨站记录' });
  fireEvent.click(button);
  expect(onVisitor).toHaveBeenCalledWith(visitorId, button);
  expect(document.querySelector('.behavior-visit')?.hasAttribute('open')).toBe(false);
});

it('shows a no-match search state without claiming the full history is empty', () => {
  show(); fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'not-in-sample' } });
  expect(screen.getByText(/当前样本没有匹配的访问/)).toBeTruthy();
  expect(screen.getByText(/最近 2 次访问样本/)).toBeTruthy();
});
