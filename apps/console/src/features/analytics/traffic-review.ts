import type { RecentBehaviorVisit } from './behavior-types';

const WINDOW_MS = 10 * 60_000;
export type RepeatedTraffic = { path: string; visits: RecentBehaviorVisit[]; pageViews: number; from: number; to: number };

/** Evidence from the returned sample only; never classifies identities or networks. */
export function repeatedTraffic(visits: readonly RecentBehaviorVisit[]): RepeatedTraffic[] {
  const groups = new Map<string, RecentBehaviorVisit[]>();
  const seen = new Set<string>();
  for (const visit of visits) {
    const path = visit.steps[0]?.value;
    const key = `${visit.visitId}:${visit.firstEventAt}`;
    const from = Date.parse(visit.firstEventAt), to = Date.parse(visit.lastEventAt);
    if (!visit.visitId || seen.has(key) || !path || path.includes('/:') || visit.startsMidVisit
      || visit.totalSteps !== visit.steps.length || !Number.isFinite(from) || !Number.isFinite(to)
      || to < from || to - from > WINDOW_MS || visit.context?.browser === 'bot' || visit.context?.device === 'bot'
      || visit.steps.some(step => step.type !== 'path' || step.value !== path
        || !Number.isFinite(Date.parse(step.occurredAt)) || Date.parse(step.occurredAt) < from || Date.parse(step.occurredAt) > to)) continue;
    seen.add(key);
    const group = groups.get(path) ?? [];
    group.push(visit);
    groups.set(path, group);
  }
  const result: RepeatedTraffic[] = [];
  for (const [path, group] of groups) {
    group.sort((a, b) => Date.parse(a.firstEventAt) - Date.parse(b.firstEventAt));
    let best: RepeatedTraffic | undefined;
    for (const start of group) {
      const from = Date.parse(start.firstEventAt);
      const window = group.filter(visit => Date.parse(visit.firstEventAt) >= from && Date.parse(visit.lastEventAt) <= from + WINDOW_MS);
      const pageViews = window.reduce((sum, visit) => sum + visit.totalSteps, 0);
      if (window.length >= 5 && pageViews >= 10 && (!best || pageViews > best.pageViews)) {
        best = { path, visits: window, pageViews, from, to: Math.max(...window.map(visit => Date.parse(visit.lastEventAt))) };
      }
    }
    if (best) result.push(best);
  }
  return result.sort((a, b) => b.pageViews - a.pageViews).slice(0, 3);
}
