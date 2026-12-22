import type { AnalyticsDashboard } from '../../types';
import { rangeForDays } from './analytics-model';

export function dashboardFixture(overrides: Partial<AnalyticsDashboard> = {}): AnalyticsDashboard {
  const range = rangeForDays(7);
  const previousFrom = new Date(Date.parse(range.from) - 7 * 86400000).toISOString().slice(0, 10);
  return {
    enabled: true, timezone: 'Asia/Shanghai', range,
    previousRange: { from: previousFrom, to: new Date(Date.parse(range.from) - 86400000).toISOString().slice(0, 10) },
    filters: {}, metrics: { pageViews: 100, previousPageViews: 80, changePercent: 25, activeProjects: 2, knownCountries: 2 },
    daily: Array.from({ length: 7 }, (_, index) => ({ date: new Date(Date.parse(range.from) + index * 86400000).toISOString().slice(0, 10), pageViews: index === 6 ? 40 : 10, previousPageViews: index === 6 ? 20 : 10 })),
    hours: Array.from({ length: 24 }, (_, hour) => ({ hour, pageViews: hour === 12 ? 100 : 0 })),
    breakdowns: {
      projects: [{ value: 'lumen', pageViews: 60 }, { value: 'atlas', pageViews: 40 }],
      pages: [{ value: '/docs', pageViews: 60 }, { value: '/', pageViews: 40 }],
      referrers: [{ value: 'github.com', pageViews: 60 }, { value: 'direct', pageViews: 40 }],
      countries: [{ value: 'CN', pageViews: 60 }, { value: 'US', pageViews: 30 }, { value: 'ZZ', pageViews: 10 }],
      regions: [{ value: 'CN-BJ', pageViews: 50 }, { value: 'unknown', pageViews: 50 }],
      cities: [{ value: '北京市', pageViews: 50 }, { value: 'unknown', pageViews: 50 }],
      operators: [{ value: 'China Telecom', pageViews: 60 }, { value: 'Cloudflare, Inc.', pageViews: 40 }],
      devices: [{ value: 'desktop', pageViews: 70 }, { value: 'mobile', pageViews: 30 }],
      browsers: [{ value: 'safari', pageViews: 50 }, { value: 'chrome', pageViews: 50 }],
      os: [{ value: 'macos', pageViews: 50 }, { value: 'windows', pageViews: 50 }],
      languages: [{ value: 'zh', pageViews: 60 }, { value: 'en', pageViews: 40 }],
    },
    network: { configured: true, available: true },
    geography: { configured: true, available: true },
    coverage: { geoPageViews: 90, unknownGeoPageViews: 10, overflowPageViews: 0, scopeOverflowPageViews: 0, comparisonComplete: true },
    generatedAt: new Date().toISOString(), ...overrides,
  };
}
