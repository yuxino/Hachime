import { describe, expect, it } from 'vitest';
import { uvCoverage, uvValue } from './analytics-uv';

describe('visitor count evidence', () => {
  it('distinguishes unavailable, partial, complete and genuinely empty counts', () => {
    expect(uvValue(null)).toBe('—');
    expect(uvValue(undefined)).toBe('—');
    expect(uvValue(30, false)).toBe('≥30');
    expect(uvValue(30, true)).toBe('30');
    expect(uvValue(0, true)).toBe('0');
    expect(uvCoverage(40, 100)).toBe('40% 的 PV 支持去重');
    expect(uvCoverage(undefined, 100)).toBe('历史记录暂无 UV 数据');
  });
  it('does not round incomplete identity coverage to 100 percent or tiny coverage to zero', () => {
    expect(uvCoverage(881, 882)).toBe('99.9% 的 PV 支持去重');
    expect(uvCoverage(9999, 10000)).toBe('>99.9% 的 PV 支持去重');
    expect(uvCoverage(1, 10000)).toBe('<0.1% 的 PV 支持去重');
    expect(uvCoverage(10000, 10000)).toBe('100% 的 PV 支持去重');
  });
});
