// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { AnalyticsWorkspace } from './AnalyticsWorkspace';
import { dashboardFixture } from './analytics-fixture.test-data';
import { projectTrendsFixture } from './project-trends-fixture.test-data';
import { visitorFixture } from './visitor-fixture.test-data';
import { visitorLabel } from './visitor-records';
import { rangeForDays } from './analytics-model';
vi.mock('./browser-context', async importOriginal => ({ ...await importOriginal<object>(), browserVisitorId: async () => visitorFixture().visitorId }));
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });
it('opens own records for exactly the current ID and dates, hides aggregate controls, and restores the source on return', async () => {
  const range = rangeForDays(7);
  const report = visitorFixture();
  report.range = range;
  report.generatedAt = new Date().toISOString();
  report.records = report.records.map((record, index) => ({ ...record, occurredAt: `${range.to}T02:${index === 0 ? '49' : '48'}:00.000Z` }));
  const dashboard = dashboardFixture({ range });
  vi.stubGlobal('location', { hostname: 'hachime.example.com', protocol: 'https:' });
  const fetch = vi.fn(async (url: string) => new Response(JSON.stringify({ code: 0, data:
    url.includes('/analytics/browser-context') ? { sharedDomain: 'example.com', clientIp: '192.0.2.1', network: { country: 'CN', region: 'CN-JS', city: 'Nanjing', operator: 'Example' } } :
    url.includes('/analytics/visitor?') ? report :
    url.includes('/analytics/dashboard') ? dashboard :
    url.includes('/analytics/project-trends') ? projectTrendsFixture(dashboard) : [] })));
  vi.stubGlobal('fetch', fetch);
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const view = render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[`/analytics?from=${report.range.from}&to=${report.range.to}`]}><AnalyticsWorkspace /></MemoryRouter></QueryClientProvider>);
  const source = await screen.findByRole('button', { name: '查看本浏览器记录' });
  fireEvent.click(source);
  await screen.findByLabelText('访客记录汇总');
  expect(screen.queryByRole('combobox', { name: '筛选项目' })).toBeNull();
  expect(screen.queryByRole('region', { name: '本浏览器核对' })).toBeNull();
  expect(screen.queryByRole('heading', { name: '项目访问统计' })).toBeNull();
  expect(screen.queryByRole('list', { name: '项目表现概览' })).toBeNull();
  expect(document.activeElement).toBe(screen.getByRole('heading', { name: visitorLabel(report.visitorId) }));
  expect(within(screen.getByRole('region', { name: '访客关联记录' })).getByText('本浏览器', { exact: true })).toBeTruthy();
  const url = fetch.mock.calls.find(([url]) => url.includes('/analytics/visitor?'))![0];
  expect(Object.fromEntries(new URL(url, 'https://hachime.example.com').searchParams)).toEqual({ ...report.range, visitorId: report.visitorId });
  // A network refresh with unchanged browser storage must not unmount the record reader.
  await act(() => client.refetchQueries({ queryKey: ['analytics-browser-context'] }));
  expect(screen.getByLabelText('访客记录汇总')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: '返回统计' }));
  await waitFor(() => expect(document.activeElement).toBe(source));
  expect(screen.queryByLabelText('访客记录汇总')).toBeNull();
  expect(screen.getByRole('button', { name: '查看本浏览器记录' })).toBe(source);
  view.unmount(); client.clear();
});
