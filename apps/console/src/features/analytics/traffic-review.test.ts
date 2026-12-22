import { expect, it } from 'vitest';
import { repeatedTraffic } from './traffic-review';
import type { RecentBehaviorVisit } from './behavior-types';

export function visitsFixture(): RecentBehaviorVisit[] {
  return Array.from({ length: 6 }, (_, index) => {
    const at = new Date(Date.UTC(2026, 8, 20, 9, index)).toISOString();
    return { visitId: `visit-${index}`, visitorId: `browser-${index}`, firstEventAt: at, lastEventAt: at,
      totalSteps: 2, startsMidVisit: false,
      steps: [0, 1].map(() => ({ type: 'path', value: '/', occurredAt: at })) };
  });
}

it('finds a burst across different identities without network evidence', () => {
  const visits = visitsFixture();
  const [result] = repeatedTraffic(visits.reverse());
  expect(result.pageViews).toBe(12);
  expect(result.visits).toHaveLength(6);
  expect(result.to - result.from).toBe(5 * 60_000);
  expect(visits[0].visitId).toBe('visit-5');
});

it('requires both the minimum visit and pageview counts', () => {
  expect(repeatedTraffic(visitsFixture().slice(0, 4))).toEqual([]);
  expect(repeatedTraffic(visitsFixture().map(v => ({ ...v, totalSteps: 1, steps: v.steps.slice(0, 1) })))).toEqual([]);
});

it('does not count duplicate, clipped, eventful, mixed-page or merged-path visits', () => {
  const visits = visitsFixture().slice(0, 4);
  const base = visitsFixture()[5];
  for (const extra of [visits[0], { ...base, startsMidVisit: true }, { ...base, totalSteps: 3 },
    { ...base, steps: [{ ...base.steps[0], type: 'event' as const }, base.steps[1]] },
    { ...base, steps: [base.steps[0], { ...base.steps[1], value: '/about' }] }]) {
    expect(repeatedTraffic([...visits, extra])).toEqual([]);
  }
  expect(repeatedTraffic(visitsFixture().map(v => ({ ...v, steps: v.steps.map(s => ({ ...s, value: '/tags/:id' })) })))).toEqual([]);
});

it('does not stretch the ten-minute window or accept invalid event times', () => {
  const spread = visitsFixture().map((v, i) => {
    const at = new Date(Date.UTC(2026, 8, 20, 9, i * 3)).toISOString();
    return { ...v, firstEventAt: at, lastEventAt: at, steps: v.steps.map(s => ({ ...s, occurredAt: at })) };
  });
  expect(repeatedTraffic(spread)).toEqual([]);
  expect(repeatedTraffic(visitsFixture().map(v => ({ ...v, lastEventAt: 'invalid' })))).toEqual([]);
  expect(repeatedTraffic(visitsFixture().map(v => ({ ...v, steps: v.steps.map(s => ({ ...s, occurredAt: 'invalid' })) })))).toEqual([]);
});

it('does not use already classified bots as evidence', () => {
  expect(repeatedTraffic(visitsFixture().map(v => ({ ...v, context: { country: 'US', region: '', city: '', language: '', browser: 'bot' } })))).toEqual([]);
});
