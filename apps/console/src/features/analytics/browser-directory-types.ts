import type { AnalyticsDashboardFilters, AnalyticsDimension } from '../../types';
import type { BehaviorStep, RecentBehaviorVisit } from './behavior-types';

export type BrowserActivity = 'all' | 'repeat' | 'multi' | 'download' | 'outbound';
export type BrowserSort = 'recent' | 'visits' | 'pageviews' | 'downloads';
export type BrowserReading = { page: number; pageSize: 25 | 50 | 100; sort: BrowserSort; density: 'compact' | 'comfortable' };
export type BrowserDirectoryFilters = AnalyticsDashboardFilters & {
  activity?: BrowserActivity; search?: string; offset?: number; limit?: 25 | 50 | 100; sort?: BrowserSort;
};
export type BrowserDirectoryRow = {
  visitorId: string;
  identityScope: 'shared' | 'site';
  firstEventAt: string;
  lastEventAt: string;
  projects: string[];
  visits: number;
  partialVisits: number;
  pageViews: number;
  events: number;
  multiPageVisits: number;
  downloadClicks: number;
  outboundClicks: number;
  sources: string[];
  latestContext?: RecentBehaviorVisit['context'];
  recentVisit: {
    project: string; visitId: string; firstEventAt: string; lastEventAt: string; partial: boolean; totalSteps: number;
    trail: (BehaviorStep & { pageUrl?: string; title?: string })[];
  };
};
export type BrowserDirectoryReport = {
  enabled: boolean;
  timezone: 'Asia/Shanghai';
  range: { from: string; to: string };
  filters: Partial<Record<AnalyticsDimension, string>>;
  excludedProjects: string[];
  generatedAt: string;
  coverage: {
    eventLimit: number | null; scannedEvents: number; truncated: boolean; captureLimited: boolean;
    botEventsExcluded: number; missingIdentityEvents: number; partialVisits: number;
  };
  totals: {
    browsers: number; visits: number; pageViews: number; events: number;
    repeatBrowsers: number; multiPageBrowsers: number; downloadBrowsers: number;
    downloadClicks: number; outboundBrowsers: number; outboundClicks: number;
  };
  unidentified: { visits: number; pageViews: number; events: number };
  pagination: { offset: number; limit: number; matched: number; sort?: BrowserSort };
  browsers: BrowserDirectoryRow[];
};
