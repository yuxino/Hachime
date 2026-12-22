import { describe, expect, it } from 'vitest';
import { summarizeActivity } from '../src/analytics/activity';
import { normalizeAnalyticsPath } from '../src/analytics/privacy';
import { analyticsPublicPages } from '../src/analytics/public-pages';
import type { StoredBehaviorEvent } from '../src/analytics/behavior';
const view = (path: string, sequence = 1): StoredBehaviorEvent => ({ path, sequence, type: 'pageview' } as StoredBehaviorEvent);
const click = (value: string, target: string): StoredBehaviorEvent => ({ type: 'event', eventName: value, target } as StoredBehaviorEvent);

describe('activity from complete sequences', () => {
  it('ignores repeated refreshes as destinations, counts returns separately and keeps exact external targets', () => {
    const result = summarizeActivity([
      [view('/'), view('/', 2), view('/article', 3), view('/', 4), view('/article', 5), click('outbound', 'https://github.com/a')],
      [view('/article'), view('/article', 2)],
      [view('/article'), click('outbound', 'https://github.com/b')],
      [view('/clipped', 4)],
    ]);
    expect(result).toMatchObject({ visits: 4, singlePageVisits: 3, multiPageVisits: 1, eventVisits: 2 });
    expect(result.pages.find(page => page.path === '/')).toEqual({ path: '/', visits: 1, entries: 1, lastObserved: 0, next: [{ type: 'path', value: '/article', visits: 1 }] });
    expect(result.pages.find(page => page.path === '/article')).toMatchObject({ visits: 3, entries: 2, lastObserved: 1, next: expect.arrayContaining([{ type: 'event', value: 'outbound', target: 'https://github.com/a', visits: 1 }, { type: 'event', value: 'outbound', target: 'https://github.com/b', visits: 1 }]) });
    expect(result.pages.find(page => page.path === '/clipped')?.entries).toBe(0);
  });
  it('uses records beyond the old five-step and twenty-visit previews', () => {
    const result = summarizeActivity(Array.from({ length: 25 }, () => Array.from({ length: 8 }, (_, i) => view(`/page-${i}`, i + 1))));
    expect(result.multiPageVisits).toBe(25);
    expect(result.pages.find(page => page.path === '/page-6')?.next).toEqual([{ type: 'path', value: '/page-7', visits: 25 }]);
  });
});

describe('explicit public route catalog', () => {
  it('ships no project-specific public page catalog and keeps privacy protections', () => {
    const paths = Object.keys(analyticsPublicPages('demo-blog'));
    expect(paths).toEqual([]);
    for (const path of ['/essays/example-post', '/essays/another-post']) {
      expect(normalizeAnalyticsPath(path + '/?email=private@example.com#secret', paths)).toBe(path);
      expect(normalizeAnalyticsPath(path)).toBe(path);
    }
    expect(analyticsPublicPages('another-site')).toEqual({});
    expect(normalizeAnalyticsPath('/users/alice', paths)).toBe('/users/:id');
    expect(normalizeAnalyticsPath('/essays/customer-12345', paths)).toBe('/essays/:id');
    expect(normalizeAnalyticsPath('/essays/example-post/private-123', paths)).toBe('/essays/example-post/:id');
    expect(normalizeAnalyticsPath('/essays/:id', paths)).toBe('/essays/:id');
  });
});
