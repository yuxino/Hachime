import type { BehaviorStep, StoredBehaviorEvent } from './behavior';

export type BehaviorActivity = {
  visits: number; singlePageVisits: number; multiPageVisits: number; eventVisits: number;
  pages: { path: string; visits: number; entries: number; lastObserved: number; next: (BehaviorStep & { visits: number })[] }[];
};

/** Full retained sequences, never the recent-20 or first-5 previews. Counts are per visit. */
export function summarizeActivity(visits: StoredBehaviorEvent[][]): BehaviorActivity {
  const result: BehaviorActivity = { visits: visits.length, singlePageVisits: 0, multiPageVisits: 0, eventVisits: 0, pages: [] };
  const pages = new Map<string, { path: string; visits: number; entries: number; lastObserved: number; next: Map<string, BehaviorStep & { visits: number }> }>();
  for (const events of visits) {
    // Consecutive repeats remain PV, but do not manufacture another destination.
    const steps = events.filter((event, i) => !(event.type === 'pageview' && i > 0 && events[i - 1].type === 'pageview' && events[i - 1].path === event.path));
    const paths = new Set(events.filter(event => event.type === 'pageview').map(event => event.path));
    if (paths.size === 1) result.singlePageVisits++;
    if (paths.size > 1) result.multiPageVisits++;
    if (events.some(event => event.type === 'event')) result.eventVisits++;
    const nextByPath = new Map<string, Map<string, BehaviorStep>>();
    steps.forEach((event, i) => {
      const next = steps[i + 1];
      if (event.type !== 'pageview' || !next) return;
      const step: BehaviorStep = next.type === 'pageview' ? { type: 'path', value: next.path } : { type: 'event', value: next.eventName, ...(next.target ? { target: next.target } : {}) };
      const destinations = nextByPath.get(event.path) ?? new Map<string, BehaviorStep>();
      destinations.set(JSON.stringify(step), step);
      nextByPath.set(event.path, destinations);
    });
    for (const path of paths) {
      const page = pages.get(path) ?? { path, visits: 0, entries: 0, lastObserved: 0, next: new Map() };
      page.visits++;
      if (events[0].sequence === 1 && events[0].type === 'pageview' && events[0].path === path) page.entries++;
      if (steps[steps.length - 1]?.type === 'pageview' && steps[steps.length - 1]?.path === path) page.lastObserved++;
      const destinations = nextByPath.get(path) ?? new Map<string, BehaviorStep>();
      for (const [key, step] of destinations) page.next.set(key, { ...step, visits: (page.next.get(key)?.visits || 0) + 1 });
      pages.set(path, page);
    }
  }
  result.pages = [...pages.values()].map(page => ({ ...page, next: [...page.next.values()].sort((a, b) => b.visits - a.visits || a.value.localeCompare(b.value)).slice(0, 50) })).sort((a, b) => b.visits - a.visits || a.path.localeCompare(b.path)).slice(0, 200);
  return result;
}
