import { describe, expect, it } from 'vitest';
import { eventLabel, formatClientIps, journeyColumn, percentage, selectedJourneys, stepInterval, stepKey, validFunnel, validRecentVisits, validTarget, visitClientIps, visitIpChanged, visitTimeline } from './behavior-model';
import { behaviorFixture, downloadTargetFixture } from './behavior-fixture.test-data';

describe('behavior path interpretation', () => {
  it('keeps preceding and intervening steps when selecting a later event', () => {
    const paths = selectedJourneys(behaviorFixture().journeys, [{ index: 2, step: { type: 'event', value: 'download', target: downloadTargetFixture } }]);
    expect(paths).toHaveLength(1);
    expect(paths[0].steps.map(step => step.value)).toEqual(['/', '/docs', 'download']);
  });
  it('shows conditional destinations and only newly missing next steps', () => {
    const paths = behaviorFixture().journeys;
    expect(journeyColumn(paths, [], 1)).toMatchObject({ total: 100, ended: 25 });
    expect(journeyColumn(paths, [], 2)).toMatchObject({ total: 75, ended: 25 });
    expect(journeyColumn(paths, [{ index: 0, step: { type: 'path', value: '/docs' } }], 1).nodes).toEqual([{ type: 'path', value: '/pricing', visits: 10 }]);
  });
  it('does not merge a named event with a page of the same value', () => {
    expect(stepKey({ type: 'event', value: '/docs' })).not.toBe(stepKey({ type: 'path', value: '/docs' }));
    expect(eventLabel('constructor')).toBe('constructor');
    expect(eventLabel('toString')).toBe('toString');
  });
  it('keeps different link destinations separate in paths and selection', () => {
    const one = { type: 'event' as const, value: 'outbound', target: 'https://github.com/project/one' };
    const two = { ...one, target: 'https://github.com/project/two' };
    const paths = [{ steps: [one], visits: 2, continued: false }, { steps: [two], visits: 3, continued: false }];
    expect(journeyColumn(paths, [], 0).nodes).toHaveLength(2);
    expect(selectedJourneys(paths, [{ index: 0, step: one }])).toEqual([paths[0]]);
    expect(stepKey(one)).not.toBe(stepKey(two));
    expect(validFunnel({ steps: [{ type: 'path', value: '/' }, one], windowMinutes: 30 })).toBe(true);
  });
  it('allows safe recorded HTTP targets and rejects secrets or executable links', () => {
    expect(validTarget(downloadTargetFixture)).toBe(true);
    expect(validTarget('https://github.com/')).toBe(true);
    for (const target of ['javascript:alert(1)', 'https://user:secret@example.com/', 'https://example.com/?token=private', 'https://example.com/#secret', 'https://127.0.0.1/file', 'https://example.com:8443/file', 'https://app.localhost/', 'https://private.internal/']) expect(validTarget(target)).toBe(false);
    expect(validFunnel({ steps: [{ type: 'path', value: '/', target: downloadTargetFixture }, { type: 'event', value: 'download' }], windowMinutes: 30 })).toBe(false);
  });
  it('accepts repeated steps but rejects invalid paths and empty or out-of-range funnels', () => {
    const config = { steps: [{ type: 'path', value: '/' }, { type: 'path', value: '/' }], windowMinutes: 30 };
    expect(validFunnel(config)).toBe(true);
    expect(validFunnel({ ...config, windowMinutes: 0 })).toBe(false);
    expect(validFunnel({ ...config, steps: [{ type: 'path', value: '/?email=private' }, config.steps[0]] })).toBe(false);
    expect(validFunnel({ ...config, steps: [{ type: 'event', value: '' }, config.steps[0]] })).toBe(false);
    expect(percentage(0, 0)).toBe('—');
  });
  it('formats actual step intervals across midnight without inventing negative dwell times', () => {
    expect(stepInterval('2026-09-12T15:59:50Z', '2026-09-12T16:00:20Z')).toBe('30 秒后');
    expect(stepInterval('2026-09-12T15:59:50Z', '2026-09-12T16:01:00Z')).toBe('1 分 10 秒后');
    expect(stepInterval('2026-09-12T16:00:00.000Z', '2026-09-12T16:00:00.050Z')).toBe('不足 1 秒后');
    expect(stepInterval('2026-09-12T16:00:00Z', '2026-09-12T15:59:59Z')).toBe('设备时间回调');
  });
  it('rejects malformed visit times, empty timelines and reversed activity ranking', () => {
    const visits = behaviorFixture().recentVisits!;
    expect(validRecentVisits(visits, 100)).toBe(true);
    expect(validRecentVisits([{ ...visits[0], context: undefined }], 100)).toBe(true);
    for (const context of [null, {}, { ...visits[0].context, country: {} }, { ...visits[0].context, city: 'x'.repeat(257) }]) {
      expect(validRecentVisits([{ ...visits[0], context }], 100)).toBe(false);
    }
    expect(validRecentVisits(visits, 0)).toBe(false);
    expect(validRecentVisits([...visits].reverse(), 100)).toBe(false);
    expect(validRecentVisits([{ ...visits[0], steps: [] }], 100)).toBe(false);
    expect(validRecentVisits([{ ...visits[0], firstEventAt: '2026-01-01' }], 100)).toBe(false);
    expect(validRecentVisits([{ ...visits[0], totalSteps: 1 }], 100)).toBe(false);
    expect(validRecentVisits([{ ...visits[0], steps: [{ ...visits[0].steps[0], occurredAt: 'bad' }] }], 100)).toBe(false);
  });
});

it('groups only adjacent repeats while retaining original event order, counts and times', async () => {
  const { visitTimeline } = await import('./behavior-model');
  const visit = { firstEventAt: '2026-09-13T01:00:00.000Z', lastEventAt: '2026-09-13T01:00:05.000Z', startsMidVisit: false, totalSteps: 5,
    steps: [
      { type: 'path' as const, value: '/', occurredAt: '2026-09-13T01:00:00.000Z' },
      { type: 'path' as const, value: '/', occurredAt: '2026-09-13T01:00:01.000Z' },
      { type: 'event' as const, value: 'outbound', occurredAt: '2026-09-13T01:00:02.000Z' },
      { type: 'path' as const, value: '/', occurredAt: '2026-09-13T01:00:03.000Z' },
      { type: 'path' as const, value: '/next', occurredAt: '2026-09-13T01:00:05.000Z' },
    ] };
  const grouped = visitTimeline(visit);
  expect(grouped.map(step => step.repeats)).toEqual([2, 1, 1, 1]);
  expect(grouped[0]).toMatchObject({ occurredAt: visit.firstEventAt, lastOccurredAt: '2026-09-13T01:00:01.000Z' });
  expect(visit.steps).toHaveLength(5);
});

it('does not merge distinct full page URLs or network changes behind one normalized path', () => {
  const base = behaviorFixture().recentVisits![0];
  const visit = { ...base, steps: [
    { type: 'path' as const, value: '/article/:id', pageUrl: 'https://site.test/article/123456789', clientIp: '1.1.1.1', occurredAt: base.firstEventAt },
    { type: 'path' as const, value: '/article/:id', pageUrl: 'https://site.test/article/987654321', clientIp: '1.1.1.1', occurredAt: base.lastEventAt },
    { type: 'path' as const, value: '/article/:id', pageUrl: 'https://site.test/article/987654321', clientIp: '8.8.8.8', occurredAt: base.lastEventAt },
  ] };
  expect(visitTimeline(visit)).toHaveLength(3);
});

it('labels dual-stack addresses together and only treats a later step as a network change', () => {
  expect(formatClientIps(['1.1.1.1', '2001:db8::1', '1.1.1.1'])).toBe('IPv4 1.1.1.1 · IPv6 2001:db8::1');
  expect(formatClientIps(['8.8.8.8'])).toBe('8.8.8.8');
  expect(visitIpChanged(undefined, '1.1.1.1')).toBe(true);
  expect(visitIpChanged('1.1.1.1', '1.1.1.1')).toBe(false);
  expect(visitIpChanged('1.1.1.1', '8.8.8.8')).toBe(true);
});

it('preserves old IP lists and excludes known aggregate CDN peers outside the visible steps', () => {
  const visit = { ...behaviorFixture().recentVisits![0], clientIps: ['27.38.171.100', '59.83.224.43'] };
  expect(visitClientIps(visit)).toEqual(visit.clientIps);
  const mixed = { ...visit, clientIpSources: ['direct', 'cdn-node'] as const, connectionIps: ['59.83.224.43'] };
  expect(visitClientIps({ ...mixed, clientIpSources: [...mixed.clientIpSources] })).toEqual(['27.38.171.100']);
  expect(visitClientIps({ ...visit, steps: [{ ...visit.steps[0], clientIp: '59.83.224.43', clientIpSource: 'direct' }], connectionIps: ['59.83.224.43'], clientIpSources: ['direct', 'cdn-node'] })).toEqual(visit.clientIps);
});
it('rejects malformed aggregate IP provenance lists', () => {
  const visit = behaviorFixture().recentVisits![0];
  expect(validRecentVisits([{ ...visit, clientIpSources: 'cdn-node' }], 1)).toBe(false);
  expect(validRecentVisits([{ ...visit, connectionIps: [123] }], 1)).toBe(false);
  expect(validRecentVisits([{ ...visit, clientIpSources: ['arbitrary'] }], 1)).toBe(false);
});
