import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAnalyticsAttribution, getAnalyticsDashboard, getAnalyticsProjectTrends } from '../../utils/api';
import { dashboardFixture } from './analytics-fixture.test-data';
import { projectTrendsFixture } from './project-trends-fixture.test-data';
const empty = { pageViews: 0, uniqueVisitors: 0, identifiedPageViews: 0, uvComplete: true };
const traffic = { bots: { pageViews: 5, uniqueVisitors: null, identifiedPageViews: 0, uvComplete: false }, nonBots: empty, unclassified: empty };
function respond(data: unknown) { vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ code: 0, data }), { status: 200 }))); }
afterEach(() => vi.unstubAllGlobals());
describe('traffic API boundaries', () => {
  it('accepts missing identities and legacy reports without inventing group counts', async () => {
    const data = dashboardFixture({ traffic });
    respond(data);
    expect((await getAnalyticsDashboard(data.range)).traffic?.bots.uniqueVisitors).toBeNull();
    respond(dashboardFixture());
    expect((await getAnalyticsDashboard(data.range)).traffic).toBeUndefined();
  });
  it('rejects missing groups, invented zero UV and false coverage', async () => {
    for (const invalid of [{ bots: traffic.bots }, { ...traffic, bots: { ...traffic.bots, uniqueVisitors: 0 } }, { ...traffic, bots: { ...traffic.bots, uvComplete: true } }]) {
      respond({ ...dashboardFixture(), traffic: invalid });
      await expect(getAnalyticsDashboard(dashboardFixture().range)).rejects.toThrow('流量分类数据无效');
    }
  });
  it('keeps legacy attribution compatible and rejects invalid channel evidence', async () => {
    const range = dashboardFixture().range;
    const totals = { pageViews: 2, actions: 1, actionVisits: 1 };
    const report = { range, filters: {}, totals, event: null, enabled: true, packages: false,
      sources: [{ ...totals, referrer: 'direct' }], eventNames: [],
      coverage: { directViews: 2, directTagged: 1, directInApp: 0, captureLimited: false, moreSources: false } };
    respond(report);
    expect((await getAnalyticsAttribution(range, '')).evidence).toBeUndefined();
    const row = { ...totals, source: 'newsletter' };
    const evidence = { unknownActions: 1, taggedActions: 1, inAppActions: 1, moreChannels: false, channels: [row] };
    respond({ ...report, evidence });
    expect((await getAnalyticsAttribution(range, '')).evidence).toEqual(evidence);
    for (const change of [{ channels: [row, row] }, { channels: [{ ...row, source: 'https://invalid.test/?token' }] },
      { channels: [{ ...row, actions: 2 }] }, { unknownActions: 2 }, { taggedActions: 2 }, { inAppActions: -1 }]) {
      respond({ ...report, evidence: { ...evidence, ...change } });
      await expect(getAnalyticsAttribution(range, '')).rejects.toThrow('来源与操作数据无效');
    }
  });
  it('checks project classification as well as the overall classification', async () => {
    const data = projectTrendsFixture();
    respond({ ...data, traffic, projects: data.projects.map(project => ({ ...project, traffic: { ...traffic, bots: { ...traffic.bots, pageViews: -1 } } })) });
    await expect(getAnalyticsProjectTrends(data.range)).rejects.toThrow('流量分类数据无效');
  });
});
