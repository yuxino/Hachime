import type { AnalyticsDashboard } from '../../types';
import { dashboardFixture } from './analytics-fixture.test-data';
import type { AnalyticsProjectTrends } from './project-trends-types';

export function projectTrendsFixture(dashboard: AnalyticsDashboard = dashboardFixture()): AnalyticsProjectTrends {
  return {
    enabled: dashboard.enabled, timezone: 'Asia/Shanghai', range: dashboard.range, previousRange: dashboard.previousRange,
    filters: dashboard.filters, comparisonComplete: dashboard.coverage.comparisonComplete, generatedAt: dashboard.generatedAt,
    coverage: { overflowPageViews: dashboard.coverage.overflowPageViews, scopeOverflowPageViews: dashboard.coverage.scopeOverflowPageViews },
    excludedProjects: ['mofu'],
    projects: [{ project: 'lumen', displayName: 'Lumen', weight: 0.6 }, { project: 'atlas', displayName: 'Atlas', weight: 0.4 }, { project: 'sandbox', displayName: '空项目', weight: 0 }].map(({ project, displayName, weight }) => ({ project, displayName, pageViews: dashboard.metrics.pageViews * weight, previousPageViews: dashboard.metrics.previousPageViews * weight, changePercent: weight ? dashboard.metrics.changePercent : null, firstRecordedDate: weight ? dashboard.range.from : null, daily: dashboard.daily.map((day) => ({ ...day, pageViews: day.pageViews * weight, previousPageViews: day.previousPageViews * weight })), breakdowns: { referrers: weight ? [{ value: 'github.com', pageViews: dashboard.metrics.pageViews * weight * 0.6 }, { value: 'direct', pageViews: dashboard.metrics.pageViews * weight * 0.4 }] : [], pages: weight ? [{ value: '/docs', pageViews: dashboard.metrics.pageViews * weight * 0.6 }, { value: '/', pageViews: dashboard.metrics.pageViews * weight * 0.4 }] : [], countries: weight ? [{ value: 'CN', pageViews: dashboard.metrics.pageViews * weight }] : [], devices: weight ? [{ value: 'desktop', pageViews: dashboard.metrics.pageViews * weight }] : [] } })),
  };
}
