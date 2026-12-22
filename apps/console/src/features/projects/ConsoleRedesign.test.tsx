// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  AnalyticsAcquisitionReport,
  AnalyticsQualityReport,
  AnalyticsReleaseComparisonReport,
  ProjectOverview,
} from '../../types';
import { ProjectListPage } from './ProjectListPage';
import { ProjectSubNav } from './ProjectSubNav';
import { RolloutComparisonCard } from '../rollout/RolloutComparisonCard';
import { AnalyticsAcquisitionPanel } from '../analytics/AnalyticsAcquisitionPanel';
import { AnalyticsQualityPanel } from '../analytics/AnalyticsQualityPanel';
import { AnalyticsSettingsPanel } from '../settings/AnalyticsSettingsPanel';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function wrap(node: React.ReactNode) {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}>{node}</QueryClientProvider>);
}

describe('Console redesign components and Telemetry v2 views', () => {
  it('renders first-class project tabs with active rollout badge and hides analytics for mofu', () => {
    const onSelect = vi.fn();
    const { rerender } = render(
      <ProjectSubNav project="demo-blog" active="release" rolloutActive rolloutCandidateVersion={19} onSelect={onSelect} />,
    );
    expect(screen.getByRole('button', { name: /发布/ }).getAttribute('aria-current')).toBe('page');
    expect(screen.getByRole('button', { name: /灰度.*v19/ })).toBeTruthy();
    expect(screen.getByRole('button', { name: '统计' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /灰度/ }));
    expect(onSelect).toHaveBeenCalledWith('rollout');

    rerender(<ProjectSubNav project="mofu" active="release" onSelect={onSelect} />);
    expect(screen.queryByRole('button', { name: '统计' })).toBeNull();
  });

  it('surfaces active rollout badge and 7-day analytics pulse inside project rows', () => {
    const onOpenRollout = vi.fn();
    const onAnalytics = vi.fn();
    const project: ProjectOverview = {
      project: 'demo-blog',
      displayName: 'demo-blog',
      description: 'Personal blog',
      routingMode: 'history',
      indexFile: 'index.html',
      accessPolicy: 'public',
      liveDomain: 'demo-blog.example.cn',
      liveUrl: 'https://demo-blog.example.cn',
      iconUrl: null,
      currentVersion: 18,
      currentVersionDomain: 'demo-blog-v18.example.cn',
      currentVersionUrl: 'https://demo-blog-v18.example.cn',
      currentStatus: 'active',
      lastBuildVersion: 19,
      lastBuildStatus: 'uploaded',
      lastBuildAt: '2026-12-20T10:00:00Z',
      buildMode: 'stage',
      rolloutEnabled: true,
      rolloutCandidateVersion: 19,
      recentAnalytics: { days: 7, pageViews: 420, uniqueVisitors: 180, errorCount: 2, daily: [30, 50, 45, 70, 80, 65, 80] },
    };
    render(
      <ProjectListPage
        projects={[project]}
        counts={{ all: 1, healthy: 0, attention: 1 }}
        query=""
        filter="all"
        sort="recent"
        page={1}
        totalPages={1}
        matchedCount={1}
        error={null}
        pendingProjects={null}
        hasPendingProjects={false}
        pinned={[]}
        onQueryChange={vi.fn()}
        onFilterChange={vi.fn()}
        onSortChange={vi.fn()}
        onPageChange={vi.fn()}
        onTogglePin={vi.fn()}
        onOpen={vi.fn()}
        onOpenRollout={onOpenRollout}
        onAnalytics={onAnalytics}
        onAllAnalytics={vi.fn()}
        onRetry={vi.fn()}
        onCreate={vi.fn()}
        repositoryUrl={() => null}
        renderAvatar={() => null}
      />,
    );

    fireEvent.click(screen.getByRole('button', { name: /灰度 v19/ }));
    expect(onOpenRollout).toHaveBeenCalledWith('demo-blog');

    fireEvent.click(screen.getByRole('button', { name: 'demo-blog 近 7 天 420 浏览，查看统计' }));
    expect(onAnalytics).toHaveBeenCalledWith('demo-blog');
  });

  it('displays stable vs candidate comparison and highlights elevated candidate JS error rates', () => {
    const report: AnalyticsReleaseComparisonReport = {
      enabled: true,
      timezone: 'Asia/Shanghai',
      project: 'demo-blog',
      range: { from: '2026-12-14', to: '2026-12-20' },
      generatedAt: '2026-12-20T12:00:00Z',
      stable: {
        version: 18,
        variant: 'stable',
        pageViews: 300,
        engagementSamples: 150,
        avgActiveDurationMs: 24000,
        avgScrollDepth: 72,
        bounceRate: 18.5,
        vitals: { ttfbP75: 180, fcpP75: 620, lcpP75: 1450, clsP75: 0.03, inpP75: 90, lcpGoodRate: 92 },
        errorOccurrences: 0,
        affectedSessions: 0,
        errorRate: 0,
      },
      candidate: {
        version: 19,
        variant: 'candidate',
        pageViews: 50,
        engagementSamples: 25,
        avgActiveDurationMs: 18000,
        avgScrollDepth: 60,
        bounceRate: 24,
        vitals: { ttfbP75: 190, fcpP75: 640, lcpP75: 1620, clsP75: 0.04, inpP75: 110, lcpGoodRate: 88 },
        errorOccurrences: 4,
        affectedSessions: 3,
        errorRate: 8,
      },
      versions: [],
    };
    wrap(<RolloutComparisonCard project="demo-blog" stableVersion={18} candidateVersion={19} initialData={report} />);
    expect(screen.getByText('近 7 天线上质量对比')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('候选版本检测到高于稳定版的 JS 异常率');
    expect(screen.getByText('异常偏高')).toBeTruthy();
  });

  it('renders App WebView containers, UTM campaigns, and sanitized Referrer URLs in AnalyticsAcquisitionPanel', async () => {
    const acq: AnalyticsAcquisitionReport = {
      enabled: true,
      timezone: 'Asia/Shanghai',
      range: { from: '2026-12-14', to: '2026-12-20' },
      filters: {},
      generatedAt: '2026-12-20T12:00:00Z',
      totals: { pageViews: 30, entries: 12, utmPageViews: 10, appContainerPageViews: 14, referrerUrlPageViews: 8, overflowPageViews: 0 },
      utmSources: [{ source: 'x.com', pageViews: 10, entries: 5 }],
      utmCampaigns: [{ source: 'x.com', medium: 'social', campaign: 'launch-v2', pageViews: 10, entries: 5 }],
      referrerUrls: [{ url: 'https://github.com/acme-labs/mofu', host: 'github.com', pageViews: 8, entries: 4 }],
      appContainers: [{ container: 'wechat', pageViews: 14, entries: 7, unknownReferrerPageViews: 12 }],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 0, data: acq }), { headers: { 'Content-Type': 'application/json' } })));
    const onSelectReferrer = vi.fn();
    wrap(<AnalyticsAcquisitionPanel filters={{ from: '2026-12-14', to: '2026-12-20' }} onSelectReferrer={onSelectReferrer} />);

    expect(await screen.findByText('微信内打开')).toBeTruthy();
    expect(screen.getByText(/其中 12 次无 HTTP Referrer/)).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /UTM 活动/ }));
    expect(screen.getByText('launch-v2')).toBeTruthy();

    fireEvent.click(screen.getByRole('button', { name: /具体来源页/ }));
    expect(screen.getByText('github.com/acme-labs/mofu')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '查看访客' }));
    expect(onSelectReferrer).toHaveBeenCalledWith('github.com');
  });

  it('renders reading engagement, Core Web Vitals, and runtime JS errors in AnalyticsQualityPanel', async () => {
    const quality: AnalyticsQualityReport = {
      enabled: true,
      timezone: 'Asia/Shanghai',
      range: { from: '2026-12-14', to: '2026-12-20' },
      filters: { project: 'demo-blog' },
      generatedAt: '2026-12-20T12:00:00Z',
      engagement: { pageViews: 200, engagementSamples: 100, avgActiveDurationMs: 32000, avgScrollDepth: 68, scroll50Rate: 74, scroll90Rate: 31, bounceRate: 22 },
      vitals: {
        ttfb: { samples: 80, p50: 140, p75: 220, p95: 480, goodRate: 96 },
        fcp: { samples: 80, p50: 520, p75: 780, p95: 1300, goodRate: 94 },
        lcp: { samples: 80, p50: 1100, p75: 1650, p95: 2800, goodRate: 90 },
        cls: { samples: 80, p50: 0.01, p75: 0.03, p95: 0.09, goodRate: 97 },
        inp: { samples: 40, p50: 60, p75: 110, p95: 210, goodRate: 92 },
      },
      pages: [{ path: '/posts/mofu', pageViews: 120, engagementSamples: 60, avgActiveDurationMs: 45000, avgScrollDepth: 81, bounceRate: 14, lcpP75: 1500 }],
      viewports: [{ bucket: 'lg', pageViews: 140 }],
      colorSchemes: [{ scheme: 'dark', pageViews: 110 }],
      errors: [{
        fingerprint: 'fp1',
        project: 'demo-blog',
        releaseVersion: 19,
        rolloutVariant: 'candidate',
        errorName: 'TypeError',
        errorMessage: 'Cannot read properties of undefined',
        sourcePath: '/assets/app.js',
        line: 88,
        col: 14,
        samplePath: '/posts/mofu',
        occurrences: 5,
        affectedSessions: 3,
        firstSeenAt: '2026-12-20T01:00:00Z',
        lastSeenAt: '2026-12-20T03:00:00Z',
      }],
    };
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(JSON.stringify({ code: 0, data: quality }), { headers: { 'Content-Type': 'application/json' } })));
    wrap(<AnalyticsQualityPanel filters={{ project: 'demo-blog', from: '2026-12-14', to: '2026-12-20' }} />);

    expect(await screen.findByText('阅读参与度')).toBeTruthy();
    expect(screen.getByText('32s')).toBeTruthy();
    expect(screen.getByText('68%')).toBeTruthy();
    expect(screen.getByText('Cannot read properties of undefined')).toBeTruthy();
    expect(screen.getByText('桌面宽屏 (≥1440px)')).toBeTruthy();
  });

  it('saves updated per-project telemetry toggles cleanly in AnalyticsSettingsPanel', async () => {
    const onSave = vi.fn().mockResolvedValue(undefined);
    render(<AnalyticsSettingsPanel busy={false} onSave={onSave} />);
    const errorsToggle = screen.getByLabelText(/轻量前端 JS 异常/);
    fireEvent.click(errorsToggle);
    fireEvent.click(screen.getByRole('button', { name: '保存采集设置' }));
    expect(onSave).toHaveBeenCalledWith({
      enabled: true,
      collectEngagement: true,
      collectVitals: true,
      collectErrors: false,
      collectAutoEvents: true,
    });
  });
});
