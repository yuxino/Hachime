import type { AnalyticsDashboard, AnalyticsDashboardFilters, AnalyticsTraffic } from '../../types';

export type AnalyticsProjectTrend = {
  traffic?: AnalyticsTraffic;
  project: string;
  displayName: string | null;
  description?: string | null;
  pageViews: number;
  previousPageViews: number;
  uniqueVisitors?: number | null;
  previousUniqueVisitors?: number | null;
  changePercent: number | null;
  daily: (AnalyticsDashboard['daily'][number] & { uniqueVisitors?: number | null; previousUniqueVisitors?: number | null })[];
  firstRecordedDate?: string | null;
  breakdowns?: Pick<AnalyticsDashboard['breakdowns'], 'referrers' | 'pages' | 'countries' | 'devices'>;
  coverage?: { overflowPageViews: number; scopeOverflowPageViews: number; identifiedPageViews?: number; previousIdentifiedPageViews?: number; uvComplete?: boolean; previousUvComplete?: boolean };
};

export type AnalyticsProjectTrends = {
  traffic?: AnalyticsTraffic;
  enabled: boolean;
  timezone: 'Asia/Shanghai';
  range: AnalyticsDashboard['range'];
  previousRange: AnalyticsDashboard['previousRange'];
  filters: Omit<AnalyticsDashboardFilters, 'from' | 'to'>;
  comparisonComplete: boolean;
  generatedAt: string;
  projects: AnalyticsProjectTrend[];
  coverage?: { overflowPageViews: number; scopeOverflowPageViews: number; identifiedPageViews?: number; previousIdentifiedPageViews?: number; uvComplete?: boolean; previousUvComplete?: boolean };
  excludedProjects?: string[];
};
