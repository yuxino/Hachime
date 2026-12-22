import { describe, expect, it } from 'vitest';
import {
  explorationFilters,
  explorationSearch,
  parseExploration,
} from './analytics-exploration';

describe('exploration scope', () => {
  it('inherits scope, clears dependent geography and preserves unrelated conditions', () => {
    const base = {
      from: '2026-09-01',
      to: '2026-09-07',
      country: 'CN',
      region: 'CN-BJ',
      city: 'Beijing',
      referrer: 'github.com',
    };
    expect(
      explorationFilters(base, [
        { dimension: 'country', value: 'US' },
        { dimension: 'project', value: 'lumen' },
      ]),
    ).toEqual({
      from: base.from,
      to: base.to,
      country: 'US',
      project: 'lumen',
      referrer: 'github.com',
    });
    expect(base.city).toBe('Beijing');
  });
  it('round trips raw values and preserves the overview search', () => {
    const steps = [{ dimension: 'path' as const, value: '/a?x=中文' }];
    const search = explorationSearch('?keep=yes&country=CN', steps);
    expect(parseExploration(search)).toEqual(steps);
    expect(explorationSearch(search, [])).toBe('keep=yes&country=CN');
  });
  it('rejects malformed paths and invalid dimensions', () => {
    for (const value of [
      '{',
      '{}',
      '[null,2,"x"]',
      '[{"dimension":"from","value":"bad"}]',
      '[{"dimension":"project","value":"mofu"}]',
    ]) {
      expect(
        parseExploration(new URLSearchParams({ explore: value }).toString()),
      ).toEqual([]);
    }
  });
});
