import { describe, expect, it } from 'vitest';
import type { VisitorReport } from './behavior-types';
import { visitorLabel, visitorSessions, visitSpan } from './visitor-records';

const visitorId = `shared:${'a'.repeat(64)}`;
const visitA = 'b'.repeat(64), visitB = 'c'.repeat(64);
function record(project: string, visitId: string, occurredAt: string, type: 'pageview' | 'event' = 'pageview'): VisitorReport['records'][number] {
  return { project, visitorId, identityScope: 'shared', visitId, occurredAt, type,
    clientIp: null, pageUrl: null, path: '/', eventName: type === 'event' ? 'download' : '', target: '' };
}

describe('visible browser labels', () => {
  const hash = `a1b2c3${'0'.repeat(54)}d4e5`;
  it('uses hash characters rather than the shared or site prefix', () => {
    expect(visitorLabel(`shared:${hash}`)).toBe('浏览器 A1B2C3·D4E5');
    expect(visitorLabel(`site:an-extremely-long-project-name:${hash}`)).toBe('浏览器 A1B2C3·D4E5');
  });
  it('exposes the hash tail when browser IDs share the same short prefix', () => {
    expect(visitorLabel(`shared:${hash}`)).not.toBe(visitorLabel(`shared:${hash.slice(0, -1)}f`));
  });
  it.each([undefined, null, ''])('clearly labels an unrecorded identity: %s', id => {
    expect(visitorLabel(id)).toBe('未记录 ID');
  });
});

describe('actual visitor sessions', () => {
  it('joins A/B/A interleaving without changing each session’s API event order or input', () => {
    const records = [
      record('alpha', visitA, '2026-10-12T03:00:00.000Z', 'event'),
      record('beta', visitB, '2026-10-12T02:50:00.000Z'),
      record('alpha', visitA, '2026-10-12T02:00:00.000Z'),
    ];
    const before = structuredClone(records);
    const sessions = visitorSessions(records);
    expect(sessions).toHaveLength(2);
    expect(sessions[0]).toEqual({ key: JSON.stringify(['alpha', visitA]), project: 'alpha', visitId: visitA,
      records: [records[0], records[2]], firstEventAt: records[2].occurredAt,
      lastEventAt: records[0].occurredAt, pageViews: 1, events: 1 });
    expect(sessions[1].records).toEqual([records[1]]);
    expect(records).toEqual(before);
  });
  it('keeps the same visit ID separate across projects', () => {
    const sessions = visitorSessions([
      record('alpha', visitA, '2026-10-12T03:00:00.000Z'),
      record('beta', visitA, '2026-10-12T02:00:00.000Z'),
    ]);
    expect(sessions).toHaveLength(2);
    expect(sessions[0].key).not.toBe(sessions[1].key);
  });
  it('retains the API tie order while sorting sessions by their latest observed time', () => {
    const time = '2026-10-12T03:00:00.000Z';
    const sessions = visitorSessions([
      record('beta', visitB, time), record('alpha', visitA, time),
      record('older', 'd'.repeat(64), '2026-10-12T02:00:00.000Z'),
    ]);
    expect(sessions.map(session => session.project)).toEqual(['beta', 'alpha', 'older']);
  });
  it('calculates bounds without assuming chronological input or mutating event order', () => {
    const records = [record('alpha', visitA, '2026-10-12T02:00:00.000Z'),
      record('alpha', visitA, '2026-10-12T03:00:00.000Z'),
      record('alpha', visitA, '2026-10-12T02:30:00.000Z', 'event')];
    const [session] = visitorSessions(records);
    expect(session.firstEventAt).toBe(records[0].occurredAt);
    expect(session.lastEventAt).toBe(records[1].occurredAt);
    expect(session.records).toEqual(records);
    expect(session.pageViews + session.events).toBe(records.length);
  });
  it('returns no fabricated sessions for an empty range', () => {
    expect(visitorSessions([])).toEqual([]);
  });
});

describe('recorded span', () => {
  const first = '2026-10-12T01:00:00.000Z';
  it.each([
    ['2026-10-12T01:00:00.000Z', '记录跨度 不足 1 秒'],
    ['2026-10-12T01:00:00.500Z', '记录跨度 不足 1 秒'],
    ['2026-10-12T01:00:30.000Z', '记录跨度 30 秒'],
    ['2026-10-12T01:01:00.000Z', '记录跨度 1 分'],
    ['2026-10-12T01:02:15.000Z', '记录跨度 2 分 15 秒'],
    ['2026-10-12T02:00:00.000Z', '记录跨度 1 小时'],
    ['2026-10-13T02:03:00.000Z', '记录跨度 25 小时 3 分'],
  ])('describes observed range without calling it dwell time: %s', (last, expected) => {
    expect(visitSpan(first, last)).toBe(expected);
  });
  it.each([
    ['unknown', first], [first, 'unknown'], [first, '2026-10-12T00:59:59.000Z'],
  ])('does not invent a range for invalid or reversed timestamps', (start, end) => {
    expect(visitSpan(start, end)).toBe('记录跨度 未知');
  });
});
