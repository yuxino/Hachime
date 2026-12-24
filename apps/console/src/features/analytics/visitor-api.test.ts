// @vitest-environment jsdom
import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAnalyticsVisitor } from '../../utils/api';
import { ADMIN_TOKEN_STORAGE_KEY } from '../../utils/admin-session';
import type { VisitorReport } from './behavior-types';
import { visitorFixture } from './visitor-fixture.test-data';

afterEach(() => { vi.unstubAllGlobals(); sessionStorage.clear(); });
function serve(data: VisitorReport) {
  const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 0, data })));
  vi.stubGlobal('fetch', fetch);
  return fetch;
}
describe('unique visitor identity API', () => {
  it('requests only the unique ID and date range, with authentication and cancellation', async () => {
    const report = visitorFixture(); const fetch = serve(report);
    sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, 'test-admin-token');
    const controller = new AbortController();
    const signal = controller.signal;
    expect(await getAnalyticsVisitor({ ...report.range, visitorId: report.visitorId }, signal)).toEqual(report);
    const [url, options] = fetch.mock.calls[0];
    expect(new URL(url, 'https://mofu.test').pathname).toBe('/api/v1/analytics/visitor');
    expect(Object.fromEntries(new URL(url, 'https://mofu.test').searchParams)).toEqual({ ...report.range, visitorId: report.visitorId });
    expect(options.signal.aborted).toBe(false);
    controller.abort();
    expect(options.signal.aborted).toBe(true);
    expect(options.headers.get('Authorization')).toBe('Bearer test-admin-token');
  });
  it('associates a shared ID across projects and IP changes, counting same session hashes separately per project', async () => {
    const report = visitorFixture();
    report.records[1] = { ...report.records[1], project: 'lumen', clientIp: '2001:db8::1234', pageUrl: 'https://lumen.example.cn/' };
    report.totals.projects = 2; report.totals.visits = 2; serve(report);
    expect((await getAnalyticsVisitor({ ...report.range, visitorId: report.visitorId })).records).toHaveLength(2);
  });
  it('accepts a site-scoped ID only in its own project', async () => {
    const report = visitorFixture(`site:prism:${'c'.repeat(64)}`); serve(report);
    expect((await getAnalyticsVisitor({ ...report.range, visitorId: report.visitorId })).identityScope).toBe('site');
    report.records[0].project = 'lumen'; serve(report);
    await expect(getAnalyticsVisitor({ ...report.range, visitorId: report.visitorId })).rejects.toThrow();
  });
  const invalid: [string, (report: VisitorReport) => void][] = [
    ['another report ID', r => { r.visitorId = `shared:${'d'.repeat(64)}`; }],
    ['another record ID despite identical IP', r => { r.records[0].visitorId = `shared:${'d'.repeat(64)}`; }],
    ['another identity scope', r => { r.identityScope = 'site'; }],
    ['another record scope', r => { r.records[0].identityScope = 'site'; }],
    ['another date range', r => { r.range.from = '2026-09-15'; }],
    ['record before Beijing midnight', r => { r.records[1].occurredAt = '2026-09-15T15:59:59.999Z'; }],
    ['record at next Beijing midnight', r => { r.records[0].occurredAt = '2026-09-16T16:00:00.000Z'; }],
    ['records out of order', r => { r.records.reverse(); }],
    ['unsafe page URL', r => { r.records[0].pageUrl = 'javascript:alert(1)'; }],
    ['unsafe outbound URL', r => { r.records[0].target = 'data:text/html,test'; }],
    ['wrong project sample count', r => { r.totals.projects = 2; }],
    ['wrong visit sample count', r => { r.totals.visits = 2; }],
    ['wrong page sample count', r => { r.totals.pageViews = 2; }],
    ['wrong operation sample count', r => { r.totals.events = 2; }],
    ['sample larger than coverage limit', r => { r.coverage.eventLimit = 1; }],
  ];
  it.each(invalid)('rejects %s', async (_name, mutate) => {
    const report = visitorFixture(); const filters = { ...report.range, visitorId: report.visitorId };
    mutate(report); serve(report);
    await expect(getAnalyticsVisitor(filters)).rejects.toThrow();
  });
  it('rejects an IP as the association key before making a request', async () => {
    const fetch = serve(visitorFixture());
    await expect(getAnalyticsVisitor({ from: '2026-09-16', to: '2026-09-16', visitorId: '69.12.58.90' })).rejects.toThrow('访客 ID 格式无效');
    expect(fetch).not.toHaveBeenCalled();
  });
});
