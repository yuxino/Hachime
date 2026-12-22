import { describe, expect, it } from 'vitest';
import { dimensionValue } from './analytics-model';

describe('Chinese geography labels', () => {
  it('localizes worldwide subdivision codes while retaining the original value for filters', () => {
    expect(dimensionValue('region', 'US-CA')).toBe('加利福尼亚州 · US-CA');
    expect(dimensionValue('region', 'JP-13')).toMatch(/東京都.*JP-13/);
    expect(dimensionValue('region', 'CA-ON')).toContain('安大略');
    expect(dimensionValue('region', 'US:California')).toBe('加利福尼亚州 · US:California');
    expect(dimensionValue('region', 'CN-31')).toBe('上海 · CN-31');
  });
  it('translates known city names without guessing their country and retains unrecognized names', () => {
    expect(dimensionValue('city', 'San Francisco')).toBe('旧金山');
    expect(dimensionValue('city', 'Tokyo', 'JP')).toBe('东京');
    expect(dimensionValue('city', 'Hangzhou')).toBe('杭州');
    expect(dimensionValue('city', 'Somewhere')).toBe('Somewhere');
    expect(dimensionValue('region', 'XX-ABC')).toBe('XX-ABC');
  });
});
