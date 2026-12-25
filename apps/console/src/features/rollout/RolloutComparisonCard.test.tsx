// @vitest-environment jsdom
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { setLocale } from '../../i18n/locale';
import type { AnalyticsReleaseComparisonReport, AnalyticsReleaseVariantMetrics } from '../../types';
import { RolloutComparisonCard } from './RolloutComparisonCard';

const baseline: AnalyticsReleaseVariantMetrics = {
  variant: 'stable', version: 3, pageViews: 250, engagementSamples: 65, avgActiveDurationMs: 15000,
  avgScrollDepth: 61, bounceRate: 17, errorOccurrences: 1, affectedSessions: 1, errorRate: 0.4,
  vitals: { ttfbP75: null, fcpP75: null, lcpP75: 1400, clsP75: null, inpP75: null, lcpGoodRate: null },
};
const report: AnalyticsReleaseComparisonReport = {
  enabled: true, project: 'sora', timezone: 'UTC', range: { from: '2026-12-14', to: '2026-12-20' },
  generatedAt: '2026-12-20T09:34:59.000Z', stable: baseline, versions: [],
  candidate: { ...baseline, variant: 'candidate', version: 4, pageViews: 5,
    engagementSamples: 2, errorOccurrences: 9, errorRate: 180 },
};

function show(props: Partial<React.ComponentProps<typeof RolloutComparisonCard>> = {}) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false, gcTime: 0 } } });
  render(<QueryClientProvider client={client}>
    <RolloutComparisonCard project="sora" stableVersion={3} candidateVersion={4}
      stableLabel="Dawn" candidateLabel="Noon" initialData={report} {...props} />
  </QueryClientProvider>);
}
afterEach(() => { cleanup(); vi.unstubAllGlobals(); setLocale('zh-CN'); });

it('does not request aggregate history without both versions or when they alias the same build', () => {
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  for (const candidateVersion of [null, 3]) {
    show({ initialData: undefined, candidateVersion });
    expect(screen.queryByRole('table')).toBeNull();
    cleanup();
  }
  expect(request).not.toHaveBeenCalled();
});

it('shows the UTC observation window and counts per 100 PV, including repeated errors on one page', () => {
  show();
  expect(screen.getByRole('alert').textContent).toContain('体验与质量');
  expect(screen.getByText(/2026-12-14.*2026-12-20/)).toBeTruthy();
  expect(screen.getByText('09:34').getAttribute('datetime')).toBe(report.generatedAt);
  expect(screen.getByText(/调整比例前/)).toBeTruthy();
  const table = within(screen.getByRole('table'));
  expect(table.getByRole('row', { name: /浏览量/ }).textContent).toContain('250');
  expect(table.getByRole('row', { name: /每 100 PV/ }).textContent).toContain('180');
  expect(table.getByRole('row', { name: /每 100 PV/ }).textContent).not.toContain('%');
  expect(table.getByRole('row', { name: /参与度样本/ }).textContent).toContain('65');
  fireEvent.click(screen.getByRole('button', { name: '参与度详情', expanded: true }));
  expect(table.queryByRole('row', { name: /参与度样本/ })).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: '参与度详情', expanded: false }));
  expect(table.getByRole('row', { name: /参与度样本/ }).textContent).toContain('65');
  act(() => setLocale('en'));
  expect(document.body.textContent).not.toMatch(/[\u4e00-\u9fff]/);
  expect(screen.getByRole('alert').textContent).toContain('Analytics');
});

it('preserves reported errors when PV is missing and makes no comparison', () => {
  show({ initialData: { ...report, candidate: { ...report.candidate, pageViews: 0, errorRate: null } } });
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByText(/无法比较/).textContent).toContain('实际访问');
  expect(screen.getByRole('row', { name: /每 100 PV/ }).textContent).toContain('—');
  expect(screen.getByRole('row', { name: /JS 异常次数/ }).textContent).toContain('9');
});

it('identifies historical data when the rollout is paused without recommending a promotion', () => {
  show({ rolloutActive: false });
  expect(screen.getByText(/仅供回顾/)).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
  expect(screen.getByRole('table')).toBeTruthy();
});

it('does not interpret missing error collection as a healthy release', () => {
  show({ analyticsConfig: { enabled: true, collectErrors: false, collectVitals: true,
    collectEngagement: true, collectAutoEvents: false } });
  expect(screen.getByText(/未开启 JS 异常采集/)).toBeTruthy();
  expect(screen.queryByText('异常偏高')).toBeNull();
  expect(screen.queryByRole('row', { name: /每 100 PV/ })).toBeNull();
  expect(screen.getByRole('row', { name: /P75 LCP/ }).textContent).toContain('1.40s');
});

it('rejects a report with the right version numbers but swapped traffic cohorts', () => {
  show({ initialData: { ...report, candidate: { ...report.candidate, variant: 'stable' } } });
  expect(screen.getByRole('alert').textContent).toContain('不一致');
  expect(screen.queryByRole('table')).toBeNull();
});

it('distinguishes disabled project tracking from an unavailable service or missing tables', () => {
  const request = vi.fn();
  vi.stubGlobal('fetch', request);
  show({ initialData: undefined, analyticsConfig: { enabled: false, collectErrors: true, collectVitals: true,
    collectEngagement: true, collectAutoEvents: false } });
  expect(screen.getByText(/项目未开启数据采集/)).toBeTruthy();
  expect(request).not.toHaveBeenCalled();
  cleanup();
  show({ initialData: { ...report, enabled: false } });
  expect(screen.getByText(/服务端统计未启用/)).toBeTruthy();
  cleanup();
  show({ initialData: { ...report, enabled: false, unavailableReason: 'schema' } });
  expect(screen.getByRole('alert').textContent).toContain('统计表');
  expect(screen.queryByRole('table')).toBeNull();
});

it('does not declare success or suggest promotion based on zero observed errors', () => {
  show({ initialData: { ...report, candidate: { ...report.candidate, errorOccurrences: 0, errorRate: 0 } } });
  expect(screen.getByText(/少量样本或零报错/)).toBeTruthy();
  expect(screen.queryByRole('alert')).toBeNull();
});
