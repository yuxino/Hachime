// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { visitorLabel } from './visitor-records';
import { AnalyticsBehavior } from './AnalyticsBehavior';
import { behaviorFixture } from './behavior-fixture.test-data';
import { visitorFixture } from './visitor-fixture.test-data';

afterEach(() => { cleanup(); localStorage.clear(); vi.unstubAllGlobals(); });
it('opens a unique-ID timeline, drops unrelated filters, and restores the expanded visit and trigger focus', async () => {
  const report = visitorFixture();
  const filters = { ...report.range, project: 'prism', country: 'CN', path: '/docs' };
  const behavior = behaviorFixture(filters);
  Object.assign(behavior.recentVisits![0], { visitorId: report.visitorId, identityScope: 'shared', visitId: 'b'.repeat(64), clientIps: ['69.12.58.90'], identityCoverage: 'complete' });
  const fetch = vi.fn(async (url: string) => new Response(JSON.stringify({ code: 0, data: url.includes('/analytics/visitor?') ? report : behavior })));
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const view = render(<QueryClientProvider client={client}><AnalyticsBehavior filters={filters} /></QueryClientProvider>);
  const visits = await screen.findByRole('region', { name: '最近访问' });
  expect(visits.querySelector('details')?.open).toBe(false);
  fireEvent.click(within(visits).getAllByLabelText(/查看访问.*的经过/)[0]);
  expect(visits.querySelector('details')?.open).toBe(true);
  const opener = within(visits).getByRole('button', { name: '查看此访客的跨站记录' });
  fireEvent.click(opener);
  await screen.findByLabelText('访客记录汇总');
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: visitorLabel(report.visitorId) }));
  expect(screen.queryByRole('region', { name: '最近访问' })).toBeNull();
  const visitorUrl = fetch.mock.calls.find(([url]) => url.includes('/analytics/visitor?'))![0];
  expect(Object.fromEntries(new URL(visitorUrl, 'https://mofu.test').searchParams)).toEqual({ ...report.range, visitorId: report.visitorId });
  fireEvent.click(screen.getByRole('button', { name: '返回访问记录' }));
  expect(document.activeElement).toBe(opener);
  expect(visits.querySelector('details')?.open).toBe(true);
  expect(screen.queryByRole('region', { name: '访客关联记录' })).toBeNull();
  view.unmount(); client.clear();
});

it('does not resurrect a prior visitor timeline when filters change and then return to their original values', async () => {
  const report = visitorFixture();
  const original = { ...report.range, project: 'prism' };
  const changed = { ...original, country: 'US' };
  const fetch = vi.fn(async (url: string) => {
    if (url.includes('/analytics/visitor?')) return new Response(JSON.stringify({ code: 0, data: report }));
    const params = new URL(url, 'https://mofu.test').searchParams;
    const behavior = behaviorFixture(params.has('country') ? changed : original);
    Object.assign(behavior.recentVisits![0], { visitorId: report.visitorId, identityScope: 'shared', visitId: 'b'.repeat(64), identityCoverage: 'complete' });
    return new Response(JSON.stringify({ code: 0, data: behavior }));
  });
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  const content = (filters: typeof original) => <QueryClientProvider client={client}><AnalyticsBehavior filters={filters} /></QueryClientProvider>;
  const view = render(content(original));
  const visits = await screen.findByRole('region', { name: '最近访问' });
  expect(visits.querySelector('details')?.open).toBe(false);
  fireEvent.click(within(visits).getByRole('button', { name: '查看此访客的跨站记录' }));
  await screen.findByLabelText('访客记录汇总');
  view.rerender(content(changed));
  await screen.findByRole('region', { name: '最近访问' });
  expect(screen.queryByRole('region', { name: '访客关联记录' })).toBeNull();
  view.rerender(content(original));
  await screen.findByRole('region', { name: '最近访问' });
  expect(screen.queryByRole('region', { name: '访客关联记录' })).toBeNull();
  expect(fetch.mock.calls.filter(([url]) => url.includes('/analytics/visitor?'))).toHaveLength(1);
  view.unmount(); client.clear();
});
