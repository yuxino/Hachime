import type { LinkSourceEvidence } from './analytics-source';
import type { AnalyticsDashboardFilters, AnalyticsDimension } from '../../types';

export type ClientIpEvidence = { clientIpSource?: 'direct' | 'aliyun-cdn' | 'legacy-unverified' | 'cdn-node'; connectionIp?: string | null };
export type GeoEvidence = { geoSource?: 'ipinfo' | 'ipwhois' | 'unknown'; geoQueriedAt?: string | null };

export type BehaviorStep = { type: 'path' | 'event'; value: string; target?: string };
export type RecentBehaviorVisit = {
  visitorId?: string | null;
  identityScope?: 'shared' | 'site' | null;
  visitId?: string;
  clientIps?: string[];
  clientIpSources?: NonNullable<ClientIpEvidence['clientIpSource']>[];
  connectionIps?: string[];
  identityCoverage?: 'complete' | 'partial' | 'none';
  firstEventAt: string;
  lastEventAt: string;
  totalSteps: number;
  startsMidVisit: boolean;
  context?: GeoEvidence & ClientIpEvidence & LinkSourceEvidence & { country: string; region: string; city: string; language: string; referrer?: string; device?: string; browser?: string; operator?: string };
  steps: (BehaviorStep & GeoEvidence & ClientIpEvidence & { occurredAt: string; path?: string; pageUrl?: string; clientIp?: string })[];
};
export type BehaviorScope = {
  enabled: boolean;
  timezone: 'Asia/Shanghai';
  range: { from: string; to: string };
  filters: Partial<Record<AnalyticsDimension, string>>;
  generatedAt: string;
  coverage: {
    firstEventAt: string | null;
    truncated: boolean;
    eventLimit: number;
    botEventsExcluded: number;
    captureLimited?: boolean;
    retentionFrom?: string;
    incompleteVisits?: number;
  };
};
export type BehaviorReport = BehaviorScope & {
  pageTitles?: Record<string, string>;
  activity?: { visits: number; singlePageVisits: number; multiPageVisits: number; eventVisits: number;
    pages: { path: string; visits: number; entries: number; lastObserved: number; next: (BehaviorStep & { visits: number })[] }[] };

  totals: { visits: number; pageViews: number; events: number };
  nodes: (BehaviorStep & { visits: number })[];
  journeys: { steps: BehaviorStep[]; visits: number; continued: boolean }[];
  recentVisits?: RecentBehaviorVisit[];
};
export type FunnelReport = BehaviorScope & {
  windowMinutes: number;
  steps: (BehaviorStep & { visits: number; dropped: number })[];
};
export type FunnelConfiguration = { steps: BehaviorStep[]; windowMinutes: number };
export type BehaviorFilters = AnalyticsDashboardFilters & { project: string };

export type VisitorFilters = { visitorId: string; from: string; to: string };
export type VisitorReport = {
  enabled: boolean;
  timezone: 'Asia/Shanghai';
  range: { from: string; to: string };
  visitorId: string;
  identityScope: 'shared' | 'site';
  generatedAt: string;
  coverage: { truncated: boolean; eventLimit: number };
  totals: { projects: number; visits: number; pageViews: number; events: number };
  records: (GeoEvidence & ClientIpEvidence & {
    project: string; visitorId: string; identityScope: 'shared' | 'site'; visitId: string;
    clientIp: string | null; pageUrl: string | null; occurredAt: string;
    type: 'pageview' | 'event'; path: string; eventName: string; target: string;
    context?: RecentBehaviorVisit['context'];
  })[];
};
