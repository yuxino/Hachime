import { describe, expect, it, vi } from 'vitest';
import { readDashboard } from '../src/analytics/dashboard';
import { readProjectTrends } from '../src/analytics/project-trends';
const query = { from: '2026-09-06', to: '2026-09-07', filters: {} };
const now = new Date('2026-09-07T12:00:00Z');
describe('traffic result coverage', () => {
  it('does not invent UV for unidentified bot traffic or call partial identities complete', async () => {
    const db = { query: vi.fn(async () => [
      { kind: 'trafficPv', value: 'bots', pageViews: 7 },
      { kind: 'trafficPv', value: 'nonBots', pageViews: 5 },
      { kind: 'trafficIdentified', value: 'nonBots', pageViews: 3 },
      { kind: 'trafficUv', value: 'nonBots', pageViews: 2 },
    ]) };
    const result = await readDashboard(db, query, now);
    expect(result.traffic).toEqual({ bots: { pageViews: 7, uniqueVisitors: null, identifiedPageViews: 0, uvComplete: false }, nonBots: { pageViews: 5, uniqueVisitors: 2, identifiedPageViews: 3, uvComplete: false }, unclassified: { pageViews: 0, uniqueVisitors: 0, identifiedPageViews: 0, uvComplete: true } });
    expect(db.query).toHaveBeenCalledOnce();
  });
  it('combines project-separated identities and retains group completeness at project and overview levels', async () => {
    const db = { query: vi.fn(async () => [
      { kind: 'traffic', project: 'a', value: 'bots', pageViews: 7, identifiedPageViews: 0, uniqueVisitors: 0 },
      { kind: 'traffic', project: 'b', value: 'bots', pageViews: 2, identifiedPageViews: 2, uniqueVisitors: 1 },
    ]) };
    const result = await readProjectTrends(db as any, query, now);
    expect(result.traffic.bots).toEqual({ pageViews: 9, identifiedPageViews: 2, uniqueVisitors: 1, uvComplete: false });
    expect(result.projects[0].traffic.bots.uniqueVisitors).toBeNull();
    expect(result.projects[1].traffic.bots.uvComplete).toBe(true);
    expect(db.query).toHaveBeenCalledOnce();
  });
});
