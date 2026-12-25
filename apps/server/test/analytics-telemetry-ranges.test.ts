import { describe, expect, it, vi } from 'vitest';
import { parseDashboardQuery } from '../src/analytics/dashboard';
import { normalizeAnalyticsReleaseVersion } from '../src/analytics/telemetry';
import {
  readAcquisitionReport, readProjectRecentAnalyticsMap, readQualityReport, readReleaseComparison,
} from '../src/analytics/telemetry-service';

const day = '2026-09-07';
const now = new Date('2026-09-07T16:30:00Z'); // 00:30 on Sep 8 in Beijing.
const scope = { from: day, to: day, project: 'docs' };
const dashboard = {
  from: day, to: day,
  filters: { project: 'docs', path: '/help', referrer: 'direct', device: 'desktop', browser: 'firefox' },
};

describe('daily telemetry reporting boundaries', () => {
  it('uses the UTC default window before 08:00 Beijing and accepts explicit shared picker dates', () => {
    expect(parseDashboardQuery({}, now, 'UTC')).toMatchObject({ from: '2026-09-01', to: day });
    expect(parseDashboardQuery({}, now)).toMatchObject({ from: '2026-09-02', to: '2026-09-08' });
    const selected = { from: '2026-09-08', to: '2026-09-08' };
    expect(parseDashboardQuery(selected, now, 'UTC')).toMatchObject(selected);
  });

  it('does not coerce booleans, arrays or alternate number formats into a release', () => {
    for (const bad of [true, [1], '0x10', '2e1', '12.0']) expect(normalizeAnalyticsReleaseVersion(bad)).toBeNull();
    expect(normalizeAnalyticsReleaseVersion('12')).toBe(12);
    expect(normalizeAnalyticsReleaseVersion(12)).toBe(12);
  });

  it('reads one whole stored UTC day and reports only the filters actually applied', async () => {
    const db = { query: vi.fn().mockResolvedValue([]) };
    const acquisition = await readAcquisitionReport(db, dashboard, now);
    const quality = await readQualityReport(db, dashboard, now);
    const comparison = await readReleaseComparison(db, scope, now);
    expect(db.query.mock.calls.map(([, args]) => args)).toEqual([
      [day, day, 'docs', 'direct'],
      [day, day, 'docs', '/help', 'desktop'],
      ['docs', day, day],
      ['docs', day, day],
    ]);
    for (const data of [acquisition, quality, comparison]) {
      expect(data).toMatchObject({ enabled: true, timezone: 'UTC', range: { from: day, to: day } });
      expect(data).not.toHaveProperty('unavailableReason');
    }
    expect(acquisition.filters).toEqual({ project: 'docs', referrer: 'direct' });
    expect(quality.errorsUnavailable).toBe(true);
    expect(quality.filters).toEqual({ project: 'docs', path: '/help', device: 'desktop' });
  });

  it.each(['ER_NO_SUCH_TABLE', 'ER_BAD_FIELD_ERROR'])('distinguishes %s from a zero-traffic period', async code => {
    const db = { query: vi.fn().mockRejectedValue({ code }) };
    const unavailable = { enabled: false, unavailableReason: 'schema' };
    await expect(readAcquisitionReport(db, dashboard)).resolves.toMatchObject(unavailable);
    await expect(readQualityReport(db, dashboard)).resolves.toMatchObject(unavailable);
    await expect(readReleaseComparison(db, scope)).resolves.toMatchObject(unavailable);
    db.query.mockRejectedValue(new Error('connection refused'));
    await expect(readQualityReport(db, dashboard)).rejects.toThrow('connection refused');
  });

  it('keeps preview, historical cohorts and their errors out of a scoped rollout comparison', async () => {
    const rows = [
      { releaseVersion: 10, rolloutVariant: 'stable', pageViews: 30 },
      { releaseVersion: 10, rolloutVariant: 'candidate', pageViews: 5 },
      { releaseVersion: 11, rolloutVariant: 'candidate', pageViews: 7 },
      { releaseVersion: 11, rolloutVariant: 'preview', pageViews: 100 },
    ];
    const errors = [
      { releaseVersion: 10, rolloutVariant: 'candidate', occurrences: 5 },
      { releaseVersion: 11, rolloutVariant: 'candidate', occurrences: 1 },
      { releaseVersion: 11, rolloutVariant: 'preview', occurrences: 33 },
    ];
    const db = { query: vi.fn().mockResolvedValueOnce(rows).mockResolvedValueOnce(errors) };
    const scoped = await readReleaseComparison(db, { ...scope, stableVersion: 10, candidateVersion: 11 });
    expect(scoped.stable).toMatchObject({ version: 10, pageViews: 30, errorOccurrences: 0 });
    expect(scoped.candidate).toMatchObject({ version: 11, pageViews: 7, errorOccurrences: 1 });
    expect(scoped.versions[0]).toMatchObject({ version: 11, pageViews: 107, errorOccurrences: 34 });
    db.query.mockResolvedValueOnce(rows).mockResolvedValueOnce(errors);
    const unscoped = await readReleaseComparison(db, scope);
    expect(unscoped.candidate).toMatchObject({ version: null, pageViews: 12, errorOccurrences: 6 });
  });

  it('does not call a historical average a percentile when no samples were retained', async () => {
    const db = { query: vi.fn().mockResolvedValueOnce([
      { path: '/', lcpCount: 4, lcpSum: 4000, lcpGood: 3, vitalsSamples: null },
    ]).mockResolvedValueOnce([]) };
    const quality = await readQualityReport(db, dashboard);
    expect(quality.vitals.lcp).toEqual({ samples: 4, goodRate: 75, p50: null, p75: null, p95: null });
    expect(quality.pages[0].lcpP75).toBeNull();
  });

  it('separates Beijing bucket membership from the UTC error days on the project list', async () => {
    const db = { query: vi.fn()
      .mockResolvedValueOnce([{ project: 'docs', bjDay: '2026-09-08', pv: 4, identified: 0 }])
      .mockResolvedValueOnce([]).mockRejectedValueOnce({ code: 'ER_NO_SUCH_TABLE' }) };
    const results = await readProjectRecentAnalyticsMap(db, ['docs'], 1, now);
    expect(db.query.mock.calls[1][0]).toContain('analytics_buckets');
    expect(db.query.mock.calls[2][1]).toEqual(['docs', day, day]);
    expect(results.docs).toEqual({ days: 1, pageViews: 4, uniqueVisitors: null, errorCount: null, daily: [4] });
  });
});
