import type { AnalyticsDashboardFilters } from '../../types';
import type { BrowserDirectoryReport, BrowserDirectoryRow } from './browser-directory-types';

export function browserDirectoryRow(index = 1, shift = 0): BrowserDirectoryRow {
  const at = (value: string) => new Date(Date.parse(value) + shift).toISOString();
  return {
    visitorId: `shared:${index.toString(16).padStart(64, '0')}`, identityScope: 'shared',
    firstEventAt: at('2026-10-06T03:00:00.000Z'), lastEventAt: at('2026-10-12T03:20:00.000Z'),
    projects: ['orbit'], visits: 2, partialVisits: 0, pageViews: 3, events: 1,
    multiPageVisits: 1, downloadClicks: 1, outboundClicks: 0, sources: ['github.com'],
    latestContext: { country: 'CN', region: 'CN-JS', city: 'Nanjing', language: 'zh', device: 'desktop', browser: 'chrome', clientIpSource: 'direct' },
    recentVisit: { project: 'orbit', visitId: index.toString(16).padStart(64, 'a'),
      firstEventAt: at('2026-10-12T03:00:00.000Z'), lastEventAt: at('2026-10-12T03:20:00.000Z'), partial: false, totalSteps: 3,
      trail: [{ type: 'path', value: '/' }, { type: 'path', value: '/download' }, { type: 'event', value: 'download', target: 'https://downloads.example.test/Orbit_1.5.24_aarch64.dmg' }] },
  };
}

export function browserDirectoryFixture(count = 3, filters: AnalyticsDashboardFilters = { from: '2026-10-06', to: '2026-10-12' }): BrowserDirectoryReport {
  const dimensions = Object.fromEntries(Object.entries(filters).filter(([key]) => !['from', 'to'].includes(key)));
  const shift = Date.parse(`${filters.from}T00:00:00Z`) - Date.parse('2026-10-06T00:00:00Z');
  const at = (value: string) => new Date(Date.parse(value) + shift).toISOString();
  const row = (index: number): BrowserDirectoryRow => browserDirectoryRow(index, shift);
  return {
    enabled: true, timezone: 'Asia/Shanghai', range: { from: filters.from, to: filters.to }, filters: dimensions,
    excludedProjects: ['mofu'], generatedAt: at('2026-10-12T04:00:00.000Z'),
    coverage: { eventLimit: 20000, scannedEvents: count * 4, truncated: false, captureLimited: false, botEventsExcluded: 0, missingIdentityEvents: 0, partialVisits: 0 },
    totals: { browsers: count, visits: count * 2, pageViews: count * 3, events: count,
      repeatBrowsers: count, multiPageBrowsers: count, downloadBrowsers: count, downloadClicks: count, outboundBrowsers: 0, outboundClicks: 0 },
    unidentified: { visits: 0, pageViews: 0, events: 0 },
    pagination: { offset: 0, limit: 25, matched: count }, browsers: Array.from({ length: Math.min(count, 25) }, (_, index) => row(index + 1)),
  };
}
