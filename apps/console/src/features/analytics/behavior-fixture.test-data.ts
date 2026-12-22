import type { BehaviorFilters, BehaviorReport } from './behavior-types';
import { rangeForDays } from './analytics-model';

export const downloadTargetFixture = 'https://downloads.example.test/Lumen_1.0.0_aarch64.dmg';

export function behaviorFixture(filters: BehaviorFilters = { ...rangeForDays(7), project: 'lumen' }): BehaviorReport {
  const { from, to, ...scope } = filters;
  return {
    enabled: true, timezone: 'Asia/Shanghai', range: { from, to }, filters: scope, generatedAt: new Date().toISOString(),
    coverage: { firstEventAt: `${from}T00:00:00Z`, truncated: false, eventLimit: 20000, botEventsExcluded: 8 },
    totals: { visits: 100, pageViews: 190, events: 45 },
    recentVisits: [
      { firstEventAt: `${to}T00:00:00.000Z`, lastEventAt: `${to}T00:01:30.000Z`, totalSteps: 3, startsMidVisit: false,
        context: { country: 'CN', region: 'CN-GD', city: 'Guangzhou', language: 'zh' },
        steps: [{ type: 'path', value: '/', occurredAt: `${to}T00:00:00.000Z` }, { type: 'path', value: '/docs', occurredAt: `${to}T00:01:00.000Z` }, { type: 'event', value: 'download', target: downloadTargetFixture, path: '/docs', occurredAt: `${to}T00:01:30.000Z` }] },
      { firstEventAt: `${to}T00:00:10.000Z`, lastEventAt: `${to}T00:00:10.000Z`, totalSteps: 1, startsMidVisit: false,
        context: { country: 'US', region: 'US-CA', city: 'San Francisco', language: 'en' },
        steps: [{ type: 'path', value: '/', occurredAt: `${to}T00:00:10.000Z` }] },
    ],
    nodes: [{ type: 'path', value: '/', visits: 90 }, { type: 'path', value: '/docs', visits: 70 }, { type: 'event', value: 'download', target: downloadTargetFixture, visits: 40 }, { type: 'path', value: '/pricing', visits: 15 }, { type: 'event', value: 'outbound', visits: 5 }],
    journeys: [
      { steps: [{ type: 'path', value: '/' }, { type: 'path', value: '/docs' }, { type: 'event', value: 'download', target: downloadTargetFixture }], visits: 40, continued: false },
      { steps: [{ type: 'path', value: '/' }], visits: 25, continued: false },
      { steps: [{ type: 'path', value: '/' }, { type: 'path', value: '/docs' }], visits: 15, continued: false },
      { steps: [{ type: 'path', value: '/docs' }, { type: 'path', value: '/pricing' }], visits: 10, continued: false },
      { steps: [{ type: 'path', value: '/' }, { type: 'path', value: '/pricing' }, { type: 'event', value: 'outbound' }], visits: 5, continued: false },
      { steps: [{ type: 'path', value: '/' }, { type: 'path', value: '/docs' }, { type: 'path', value: '/docs/install' }, { type: 'path', value: '/docs/usage' }, { type: 'path', value: '/docs/faq' }], visits: 5, continued: true },
    ],
  };
}
