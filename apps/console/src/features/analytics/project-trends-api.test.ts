import { afterEach, describe, expect, it, vi } from 'vitest';
import { getAnalyticsProjectTrends } from '../../utils/api';
import { projectTrendsFixture } from './project-trends-fixture.test-data';

afterEach(() => vi.unstubAllGlobals());
describe('project trend aggregate API', () => {
  it('makes one authenticated API request for the full filtered range', async () => {
    const data = projectTrendsFixture();
    const fetch = vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 0, data })));
    vi.stubGlobal('fetch', fetch);
    const result = await getAnalyticsProjectTrends({ ...data.range, country: 'CN', path: '/docs' });
    expect(result.projects).toHaveLength(3);
    expect(fetch).toHaveBeenCalledOnce();
    const url = new URL(String(fetch.mock.calls[0][0]), 'https://mofu.test');
    expect(url.pathname).toBe('/api/v1/analytics/project-trends');
    expect(Object.fromEntries(url.searchParams)).toEqual({ ...data.range, country: 'CN', path: '/docs' });
  });
  it('rejects a successful HTTP response with missing or invalid daily data instead of showing zero', async () => {
    const data = projectTrendsFixture();
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 0, data: { ...data, projects: [{ ...data.projects[0], daily: null }] } }))));
    await expect(getAnalyticsProjectTrends(data.range)).rejects.toThrow('全部项目趋势数据格式无效');
  });
});
