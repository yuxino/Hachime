import { afterEach, expect, it, vi } from 'vitest';
import { getAnalyticsBrowsers } from '../../utils/api';
import { browserDirectoryFixture } from './browser-directory-fixture.test-data';
import type { BrowserDirectoryReport } from './browser-directory-types';

const filters = { from: '2026-10-06', to: '2026-10-12', limit: 25 as const };
const respond = (data: unknown, status = 200) => new Response(JSON.stringify({ code: status === 200 ? 0 : status, data }), { status });
afterEach(() => { vi.unstubAllGlobals(); });

it('reads a date-wide server-paged directory and forwards the cancellation signal', async () => {
  const report = browserDirectoryFixture(36);
  const fetch = vi.fn(async () => respond(report)); vi.stubGlobal('fetch', fetch);
  const controller = new AbortController();
  expect(await getAnalyticsBrowsers({ ...filters, activity: 'download', search: 'GitHub' }, controller.signal)).toEqual(report);
});

it('keeps page counts distinct from all matching browsers and encodes filters without a project requirement', async () => {
  const report = browserDirectoryFixture(36); report.pagination.offset = 25; report.browsers = report.browsers.slice(0, 11);
  const fetch = vi.fn(async () => respond(report)); vi.stubGlobal('fetch', fetch);
  const controller = new AbortController();
  const result = await getAnalyticsBrowsers({ ...filters, activity: 'download', search: '/essays/a b', offset: 25 }, controller.signal);
  expect(result.pagination.matched).toBe(36); expect(result.browsers).toHaveLength(11);
  const [url, options] = fetch.mock.calls[0] as unknown as [string, RequestInit];
  const params = new URL(url, 'https://test.example').searchParams;
  expect(params.get('search')).toBe('/essays/a b'); expect(params.get('activity')).toBe('download');
  expect(params.get('offset')).toBe('25'); expect(params.has('project')).toBe(false);
  expect(options.signal?.aborted).toBe(false);
  controller.abort();
  expect(options.signal?.aborted).toBe(true);
  expect(options.cache).toBe('no-store');
});

it.each([
  (r: BrowserDirectoryReport) => { r.range.from = '2026-10-01'; },
  (r: BrowserDirectoryReport) => { r.filters.country = 'CN'; },
  (r: BrowserDirectoryReport) => { r.pagination.limit = 50; },
  (r: BrowserDirectoryReport) => { r.browsers[0].visitorId = 'invalid'; },
  (r: BrowserDirectoryReport) => { r.browsers[0].recentVisit.totalSteps = 0; },
  (r: BrowserDirectoryReport) => { r.browsers[0].recentVisit.trail[0].pageUrl = 'javascript:alert(1)'; },
  (r: BrowserDirectoryReport) => { r.browsers[0].downloadClicks = r.browsers[0].events + 1; },
  (r: BrowserDirectoryReport) => { r.coverage.eventLimit = 20001; },
  (r: BrowserDirectoryReport) => { r.browsers[0].lastEventAt = '2026-10-13T03:00:00Z'; },
  (r: BrowserDirectoryReport) => { r.browsers[1].visitorId = r.browsers[0].visitorId; },
  (r: BrowserDirectoryReport) => { r.browsers[0].projects = ['mofu']; },
])('rejects inconsistent scope, counts, identity, links and bounds', async corrupt => {
  const report = browserDirectoryFixture(3); corrupt(report); vi.stubGlobal('fetch', vi.fn(async () => respond(report)));
  await expect(getAnalyticsBrowsers(filters)).rejects.toThrow(/浏览器目录/);
});

it('does not attach a site identity to another project', async () => {
  const report = browserDirectoryFixture(1); report.browsers[0].visitorId = `site:demo-blog:${'a'.repeat(64)}`; report.browsers[0].identityScope = 'site';
  vi.stubGlobal('fetch', vi.fn(async () => respond(report)));
  await expect(getAnalyticsBrowsers(filters)).rejects.toThrow(/浏览器目录/);
});

it('rejects a row from another project in a project-scoped directory', async () => {
  const report = browserDirectoryFixture(1); report.filters.project = 'demo-blog';
  vi.stubGlobal('fetch', vi.fn(async () => respond(report)));
  await expect(getAnalyticsBrowsers({ ...filters, project: 'demo-blog' })).rejects.toThrow(/浏览器目录/);
});


it('accepts a complete retained-scope read beyond the legacy event cap', async () => {
  const report = browserDirectoryFixture(6000);
  report.coverage.eventLimit = null;
  expect(report.coverage.scannedEvents).toBe(24000);
  vi.stubGlobal('fetch', vi.fn(async () => respond(report)));
  expect((await getAnalyticsBrowsers(filters)).pagination.matched).toBe(6000);
  report.coverage.truncated = true;
  await expect(getAnalyticsBrowsers(filters)).rejects.toThrow(/浏览器目录/);
});

it('requires the requested server sort and descending values before showing metric-ranked rows', async () => {
  const report = browserDirectoryFixture(3);
  report.pagination.sort = 'visits';
  report.browsers.forEach((row, index) => { row.visits = 3 - index; });
  const fetch = vi.fn<(input: string) => Promise<Response>>(async () => respond(report));
  vi.stubGlobal('fetch', fetch);
  const result = await getAnalyticsBrowsers({ ...filters, sort: 'visits' });
  expect(result.browsers.map(row => row.visits)).toEqual([3, 2, 1]);
  expect(new URL(fetch.mock.calls[0][0] as unknown as string, 'https://test.example').searchParams.get('sort')).toBe('visits');
  await expect(getAnalyticsBrowsers({ ...filters, sort: 'downloads' })).rejects.toThrow(/浏览器目录/);
  report.browsers.reverse();
  await expect(getAnalyticsBrowsers({ ...filters, sort: 'visits' })).rejects.toThrow(/浏览器目录/);
});
