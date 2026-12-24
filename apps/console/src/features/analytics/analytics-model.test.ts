import { describe, expect, it } from 'vitest';
import { analyticsTimestamp, beijingToday, analyticsPageUrl, analyticsReferrerUrl, analyticsSearch, analyticsViewSearch, dashboardMatchesFilters, dimensionValue, parseAnalyticsSearch, parseAnalyticsView, rangeForDays, validateRange } from './analytics-model';
import { dashboardFixture } from './analytics-fixture.test-data';

const now = new Date('2026-09-07T12:00:00Z');
const browserReadingDefaults = { browserPage: 1, browserPageSize: 50, browserSort: 'recent', browserDensity: 'compact' } as const;

describe('analytics date and URL model', () => {
  it('switches today at Beijing midnight, including year boundaries', () => {
    expect(beijingToday(new Date('2026-09-08T15:59:59Z'))).toBe('2026-09-08');
    const midnight = new Date('2026-09-08T16:00:00Z');
    expect(rangeForDays(1, midnight)).toEqual({ from: '2026-09-09', to: '2026-09-09' });
    expect(validateRange('2026-09-09', '2026-09-09', midnight)).toBeNull();
    expect(beijingToday(new Date('2026-12-31T16:00:00Z'))).toBe('2027-01-01');
    expect(analyticsTimestamp('2026-09-08T16:06:00Z')).toBe('2026-09-09 00:06:00 北京时间');
  });
  it('uses 北京时间 inclusive periods and rejects invalid, future and retained-out dates', () => {
    expect(rangeForDays(7, now)).toEqual({ from: '2026-09-01', to: '2026-09-07' });
    expect(validateRange('2026-09-01', '2026-09-07', now)).toBeNull();
    expect(validateRange('2026-02-30', '2026-09-07', now)).toBeTruthy();
    expect(validateRange('2026-09-07', '2026-09-01', now)).toBeTruthy();
    expect(validateRange('2026-09-01', '2026-09-08', now)).toBeTruthy();
    expect(validateRange('2026-01-01', '2026-09-07', now)).toBeTruthy();
  });
  it('round trips all joint filters and preserves unrelated search while fixed project wins', () => {
    const filters = parseAnalyticsSearch('?country=CN&path=%2Fdocs&project=atlas&referrer=github.com&device=mobile&keep=yes', 'mofu', now);
    expect(filters).toMatchObject({ project: 'mofu', country: 'CN', path: '/docs', device: 'mobile' });
    const search = analyticsSearch('?keep=yes&project=atlas', filters, 'mofu');
    expect(new URLSearchParams(search).get('keep')).toBe('yes');
    expect(new URLSearchParams(search).has('project')).toBe(false);
    expect(parseAnalyticsSearch(search, 'mofu', now)).toEqual(filters);
  });
  it('keeps invalid shared ranges visible for an explicit error instead of silently changing scope', () => {
    expect(parseAnalyticsSearch('?from=broken&to=2026-09-07', undefined, now).from).toBe('broken');
  });
  it('restores view state independently of data filters and validates unknown view values', () => {
    const view = { geoView: 'city', techView: 'language', compare: false, breakdownMetric: 'uv', section: 'distribution', distribution: 'geography' } as const;
    const search = analyticsViewSearch('?country=CN&keep=yes', view);
    expect(parseAnalyticsView(search)).toEqual({ ...view, ...browserReadingDefaults });
    expect(new URLSearchParams(search).get('keep')).toBe('yes');
    expect(parseAnalyticsSearch(search, undefined, now)).toEqual({ ...rangeForDays(7, now), country: 'CN' });
    expect(parseAnalyticsView('?geoView=invalid&techView=invalid&breakdownMetric=invalid&region=CN-BJ&browser=safari')).toEqual({ geoView: 'city', techView: 'browser', compare: false, breakdownMetric: 'pv', section: 'projects', distribution: 'referrer', ...browserReadingDefaults });
  });
  it('defaults to the concise overview and preserves explicit visitor deep links', () => {
    expect(parseAnalyticsView('')).toMatchObject({ section: 'projects', breakdownMetric: 'pv', compare: false });
    expect(parseAnalyticsView('?project=orbit-web').section).toBe('projects');
    expect(parseAnalyticsView('?section=trend&project=orbit-web').section).toBe('trend');
    expect(parseAnalyticsView('?section=visitors&country=CN').section).toBe('visitors');
  });
  it('starts visitors at all retained dates while explicit overview links retain a week', () => {
    expect(parseAnalyticsSearch('?section=visitors', undefined, now)).toMatchObject(rangeForDays(90, now));
    for (const search of ['', '?project=orbit', '?section=projects', '?section=trend', '?section=distribution', '?section=invalid']) {
      expect(parseAnalyticsSearch(search, undefined, now)).toMatchObject(rangeForDays(7, now));
    }
    expect(parseAnalyticsSearch('?from=2026-09-03&to=2026-09-05', undefined, now)).toEqual({ from: '2026-09-03', to: '2026-09-05' });
  });
  it('round trips directory reading position with filters and detail state', () => {
    const parsed = parseAnalyticsView('?browserPage=3&browserPageSize=100&browserSort=downloads&browserDensity=comfortable&browserVisitor=shared%3Aabc');
    expect(parsed).toMatchObject({ browserPage: 3, browserPageSize: 100, browserSort: 'downloads', browserDensity: 'comfortable', browserVisitor: 'shared:abc' });
    const search = analyticsViewSearch('?country=CN&keep=yes', parsed);
    expect(parseAnalyticsView(search)).toEqual(parsed);
    expect(new URLSearchParams(search).get('country')).toBe('CN');
    expect(new URLSearchParams(search).get('keep')).toBe('yes');
    const closed = parseAnalyticsView(analyticsViewSearch(search, { ...parsed, browserVisitor: undefined }));
    expect(closed).toMatchObject({ browserPage: 3, browserPageSize: 100, browserSort: 'downloads', browserDensity: 'comfortable' });
    expect(closed.browserVisitor).toBeUndefined();
  });
  it('validates shared reading values and removes defaults from copied links', () => {
    expect(parseAnalyticsView('?browserPage=0&browserPageSize=75&browserSort=oldest&browserDensity=wide')).toMatchObject(browserReadingDefaults);
    for (const page of ['-1', '1.5', '1e3', 'Infinity', '100000001', '9007199254740993', 'broken']) {
      expect(parseAnalyticsView(`?browserPage=${page}`).browserPage).toBe(1);
    }
    expect(parseAnalyticsView('?browserPage=100000000').browserPage).toBe(100_000_000);
    for (const pageSize of [25, 50, 100]) expect(parseAnalyticsView(`?browserPageSize=${pageSize}`).browserPageSize).toBe(pageSize);
    for (const sort of ['recent', 'visits', 'pageviews', 'downloads']) expect(parseAnalyticsView(`?browserSort=${sort}`).browserSort).toBe(sort);
    const search = new URLSearchParams(analyticsViewSearch('?browserPage=8&browserPageSize=100&browserSort=visits&browserDensity=comfortable', { ...parseAnalyticsView(''), ...browserReadingDefaults }));
    for (const key of Object.keys(browserReadingDefaults)) expect(search.has(key)).toBe(false);
  });
  it('round-trips directory questions independently from data scope and keeps filters', () => {
    const parsed = parseAnalyticsView('?section=visitors&browserActivity=download&browserSearch=GitHub&country=CN');
    expect(parsed.browserActivity).toBe('download'); expect(parsed.browserSearch).toBe('GitHub');
    const result = new URLSearchParams(analyticsViewSearch('?country=CN', parsed));
    expect(result.get('country')).toBe('CN'); expect(result.get('browserActivity')).toBe('download');
    expect(result.get('browserSearch')).toBe('GitHub');
    const cleared = new URLSearchParams(analyticsViewSearch(result.toString(), { ...parsed, browserActivity: 'all', browserSearch: '' }));
    expect(cleared.has('browserActivity')).toBe(false); expect(cleared.has('browserSearch')).toBe(false);
    expect(parseAnalyticsView('?browserActivity=invalid').browserActivity).toBeUndefined();
  });
  it('keeps a copied full site browser ID and bounds Unicode search state', () => {
    const browserId = `site:${'a'.repeat(128)}:${'b'.repeat(64)}`;
    const parsed = parseAnalyticsView(`?browserSearch=${browserId}`);
    expect(parsed.browserSearch).toBe(browserId);
    expect(parseAnalyticsView(analyticsViewSearch('', parsed)).browserSearch).toBe(browserId);
    expect(Array.from(parseAnalyticsView(`?browserSearch=${'😀'.repeat(257)}`).browserSearch || '')).toHaveLength(256);
  });
  it('requires both dates and every dimension to match before a snapshot can be exported', () => {
    const data = dashboardFixture({ filters: { country: 'CN', path: '/docs' } });
    const filters = { ...data.range, ...data.filters };
    expect(dashboardMatchesFilters(data, filters)).toBe(true);
    expect(dashboardMatchesFilters(data, { ...filters, from: '2026-01-01' })).toBe(false);
    expect(dashboardMatchesFilters(data, { ...filters, country: 'US' })).toBe(false);
    expect(dashboardMatchesFilters(data, { ...filters, browser: 'safari' })).toBe(false);
  });
  it('only offers distinct visit actions for exact public paths and source hostnames', () => {
    expect(analyticsPageUrl('https://hachime.example.com', '/docs')).toBe('https://hachime.example.com/docs');
    for (const path of ['//evil.example', '/:other', '/users/:id', '/[redacted]', '/foo*', '/foo?token=x', '/foo#bar', '/\\evil.example']) {
      expect(analyticsPageUrl('https://hachime.example.com', path)).toBeUndefined();
    }
    expect(analyticsPageUrl(undefined, '/docs')).toBeUndefined();
    expect(analyticsPageUrl('https://user:password@hachime.example.com', '/docs')).toBeUndefined();
    expect(analyticsReferrerUrl('github.com')).toBe('https://github.com/');
    for (const host of ['direct', 'internal', 'unknown', 'other', 'https://github.com', 'user@github.com', 'github.com/foo']) expect(analyticsReferrerUrl(host)).toBeUndefined();
  });
  it('labels actual unknown geography without guessing a place', () => {
    expect(dimensionValue('country', 'ZZ')).toBe('未知地区');
    expect(dimensionValue('region', 'unknown')).toBe('未知');
    expect(dimensionValue('region', 'CN-BJ')).toContain('北京');
    expect(dimensionValue('region', 'CN-31')).toBe('上海 · CN-31');
    expect(dimensionValue('city', '杭州市')).toBe('杭州市');
    expect(dimensionValue('city', 'Hangzhou', 'CN')).toBe('杭州');
    expect(dimensionValue('city', 'Jinan', 'CN')).toBe('济南');
    expect(dimensionValue('city', 'Hangzhou')).toBe('杭州');
    expect(dimensionValue('city', 'Suzhou', 'CN')).toBe('Suzhou');
    expect(dimensionValue('project', 'mobile')).toBe('mobile');
  });
});

it('uses UTC for quality day buckets across a Beijing midnight, retaining explicit comparison dates', () => {
  const boundary = new Date('2026-01-01T17:30:00Z');
  expect(parseAnalyticsSearch('?section=quality', 'sora', boundary)).toEqual({
    project: 'sora', from: '2025-12-26', to: '2026-01-01',
  });
  expect(parseAnalyticsSearch('?section=quality&from=2026-01-02&to=2026-01-02', undefined, boundary))
    .toEqual({ from: '2026-01-02', to: '2026-01-02' });
  expect(parseAnalyticsSearch('', undefined, boundary).to).toBe('2026-01-02');
  expect(validateRange('2025-10-04', '2026-01-01', boundary, 'UTC')).toBeNull();
  expect(validateRange('2025-10-04', '2026-01-01', boundary)).toContain('90 天');
});
