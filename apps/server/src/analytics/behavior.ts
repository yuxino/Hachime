import { storedLinkSource, type AnalyticsLinkSource, type AnalyticsSourceEvidence } from './source';
import { storedIpProvenance, type AnalyticsClientIpSource, type AnalyticsIpProvenance } from './client-ip';
// Visit sequences and page/event funnels adapted from Umami's report model.
// Upstream attribution and MIT license: ../../THIRD_PARTY_NOTICES.md.
import { summarizeActivity, type BehaviorActivity } from './activity';
import { analyticsPublicPages } from './public-pages';
import { DASHBOARD_FILTERS, parseDashboardQuery, type DashboardQuery } from './dashboard';
import { normalizeAnalyticsEventName, normalizeAnalyticsPath, normalizeAnalyticsTarget, normalizeAnalyticsVisitorId } from './privacy';

export const BEHAVIOR_DAILY_EVENT_LIMIT = 20000;
export const BEHAVIOR_QUERY_EVENT_LIMIT = 20000;
export const BEHAVIOR_JOURNEY_LIMIT = 100;
export const BEHAVIOR_RECENT_VISIT_LIMIT = 20;
export const BEHAVIOR_VISIT_STEP_LIMIT = 50;
export type BehaviorEvent = { linkSource?: AnalyticsLinkSource; clientIpSource?: AnalyticsClientIpSource; connectionIp?: string; clientIp?: string; pageUrl?: string; browserId?: string; sharedDomain?: string; sessionId: string; eventId: string; sequence: number; timestamp: number; type: 'pageview' | 'event'; eventName?: string; target?: string };
export type BehaviorStep = { type: 'path' | 'event'; value: string; target?: string };
export type BehaviorQuery = DashboardQuery;
export type FunnelQuery = BehaviorQuery & { steps: BehaviorStep[]; windowMinutes: number };
export type BehaviorCoverage = { firstEventAt: string | null; truncated: boolean; eventLimit: number; botEventsExcluded: number; captureLimited: boolean; retentionFrom: string; incompleteVisits: number };
type BehaviorBase = { enabled: boolean; timezone: 'Asia/Shanghai'; range: { from: string; to: string }; filters: DashboardQuery['filters']; generatedAt: string; coverage: BehaviorCoverage };
export type RecentBehaviorVisit = { visitorId: string | null; identityScope: 'shared' | 'site' | null; visitId: string; clientIps: string[]; clientIpSources: AnalyticsClientIpSource[]; connectionIps: string[]; identityCoverage: 'complete' | 'partial' | 'none'; firstEventAt: string; lastEventAt: string; totalSteps: number; startsMidVisit: boolean; context: Pick<StoredBehaviorEvent, 'country' | 'region' | 'city' | 'language' | 'referrer' | 'device' | 'browser' | 'operator' | 'geoSource' | 'geoQueriedAt'> & AnalyticsIpProvenance & AnalyticsSourceEvidence; steps: (BehaviorStep & { occurredAt: string; path: string; pageUrl?: string; clientIp?: string } & AnalyticsIpProvenance)[] };
export type BehaviorResult = BehaviorBase & { activity: BehaviorActivity; pageTitles: Record<string, string>; totals: { visits: number; pageViews: number; events: number }; nodes: (BehaviorStep & { visits: number })[]; journeys: { steps: BehaviorStep[]; visits: number; continued: boolean }[]; recentVisits: RecentBehaviorVisit[] };
export type FunnelResult = BehaviorBase & { windowMinutes: number; steps: (BehaviorStep & { visits: number; dropped: number })[] };
export type StoredBehaviorEvent = AnalyticsSourceEvidence & { clientIpSource?: string; connectionIp?: string; geoSource?: string; geoQueriedAt?: string | number | null; project?: string; visitorHash?: string; identityHash?: string; identityScope?: string; clientIp?: string; pageUrl?: string; sessionHash: string; sequence: number; occurredAt: number; type: 'pageview' | 'event'; eventName: string; target: string; path: string; referrer: string; country: string; region: string; city: string; operator: string; device: string; browser: string; os: string; language: string };
type Database = { query(sql: string, parameters?: unknown[]): Promise<any> };

/** SQL stores UTC epoch milliseconds so report times are independent of server timezone. */
export function eventGeoProvenance(event: StoredBehaviorEvent): { geoSource: 'ipinfo' | 'ipwhois' | 'unknown'; geoQueriedAt: string | null } {
  if (event.clientIpSource === 'cdn-node') return { geoSource: 'unknown', geoQueriedAt: null };
  const source = event.geoSource, time = Number(event.geoQueriedAt);
  return (source === 'ipinfo' || source === 'ipwhois') && Number.isSafeInteger(time) && time > 0 && time <= 8640000000000000
    ? { geoSource: source, geoQueriedAt: new Date(time).toISOString() }
    : { geoSource: 'unknown', geoQueriedAt: null };
}

export function eventDisplayGeography(event: StoredBehaviorEvent) {
  return event.clientIpSource === 'cdn-node' ? { country: 'ZZ', region: 'unknown', city: 'unknown', operator: 'unknown', ...eventGeoProvenance(event) } : { country: event.country, region: event.region, city: event.city, operator: event.operator, ...eventGeoProvenance(event) };
}

export function behaviorVisitorId(event: StoredBehaviorEvent, project: string): string | null {
  return event.identityScope === 'shared' && event.identityHash ? `shared:${event.identityHash}` : event.visitorHash ? `site:${project}:${event.visitorHash}` : null;
}

export class BehaviorCapacityError extends Error {}

export function parseBehaviorEvent(input: Record<string, unknown>, now = new Date()): BehaviorEvent | undefined {
  const keys = ['sessionId', 'eventId', 'sequence', 'timestamp', 'type', 'eventName', 'target'];
  if (!keys.some(key => input[key] !== undefined)) return undefined;
  const sessionId = normalizeAnalyticsVisitorId(input.sessionId), eventId = normalizeAnalyticsVisitorId(input.eventId);
  const eventName = normalizeAnalyticsEventName(input.eventName);
  if (input.target !== undefined && (input.type !== 'event' || typeof input.target !== 'string' || input.target.length > 2048)) throw new Error('点击目标格式无效');
  const target = normalizeAnalyticsTarget(input.target);
  if (!sessionId || !eventId || !Number.isSafeInteger(input.sequence) || Number(input.sequence) < 1 || Number(input.sequence) > 1_000_000 || !Number.isSafeInteger(input.timestamp) || Math.abs(Number(input.timestamp) - now.getTime()) > 300_000 || !['pageview', 'event'].includes(String(input.type)) || (input.type === 'event' ? eventName === null : input.eventName !== undefined)) throw new Error('访问事件格式无效');
  return { sessionId, eventId, sequence: Number(input.sequence), timestamp: Number(input.timestamp), type: input.type as BehaviorEvent['type'], ...(eventName !== null ? { eventName } : {}), ...(target !== null ? { target } : {}) };
}

export function parseBehaviorQuery(input: Record<string, unknown>, now = new Date()): BehaviorQuery {
  const query = parseDashboardQuery(input, now);
  if (!query.filters.project) throw new Error('访问行为分析必须指定项目');
  return query;
}

export function parseFunnelQuery(input: Record<string, unknown>, now = new Date()): FunnelQuery {
  const { steps: rawSteps, windowMinutes: rawWindow, ...scope } = input;
  const query = parseBehaviorQuery(scope, now);
  let steps: unknown;
  try { if (typeof rawSteps !== 'string' || rawSteps.length > 12000) throw new Error(); steps = JSON.parse(rawSteps); }
  catch { throw new Error('漏斗步骤必须为 2–5 个页面或事件'); }
  if (!Array.isArray(steps) || steps.length < 2 || steps.length > 5 || steps.some(step => !step || typeof step !== 'object' || Array.isArray(step) || typeof step.value !== 'string' || Object.keys(step).some(key => !['type', 'value', 'target'].includes(key)) || (step.type === 'path' ? normalizeAnalyticsPath(step.value, Object.keys(analyticsPublicPages(query.filters.project))) !== step.value : step.type !== 'event' || normalizeAnalyticsEventName(step.value) !== step.value) || (step.target !== undefined && (step.type !== 'event' || typeof step.target !== 'string' || normalizeAnalyticsTarget(step.target) !== step.target)))) throw new Error('漏斗步骤必须为 2–5 个精确匹配的页面或事件，点击目标必须是去敏后的 HTTP(S) 地址');
  if (rawWindow !== undefined && (typeof rawWindow !== 'string' || !/^\d{1,4}$/.test(rawWindow))) throw new Error('漏斗间隔必须为 1–1440 分钟');
  const windowMinutes = rawWindow === undefined ? 30 : Number(rawWindow);
  if (windowMinutes < 1 || windowMinutes > 1440) throw new Error('漏斗间隔必须为 1–1440 分钟');
  return { ...query, steps: steps as BehaviorStep[], windowMinutes };
}

function base(query: BehaviorQuery, enabled: boolean, now: Date): BehaviorBase {
  const retentionFrom = new Date(now.getTime() - 89 * 86400000).toISOString().slice(0, 10) + 'T00:00:00.000Z';
  return { enabled, timezone: 'Asia/Shanghai', range: { from: query.from, to: query.to }, filters: query.filters, generatedAt: now.toISOString(), coverage: { firstEventAt: null, truncated: false, eventLimit: BEHAVIOR_QUERY_EVENT_LIMIT, botEventsExcluded: 0, captureLimited: false, retentionFrom, incompleteVisits: 0 } };
}
export function emptyBehavior(query: BehaviorQuery, enabled: boolean, now = new Date()): BehaviorResult {
  return { ...base(query, enabled, now), activity: summarizeActivity([]), pageTitles: analyticsPublicPages(query.filters.project), totals: { visits: 0, pageViews: 0, events: 0 }, nodes: [], journeys: [], recentVisits: [] };
}
export function emptyFunnel(query: FunnelQuery, enabled: boolean, now = new Date()): FunnelResult {
  return { ...base(query, enabled, now), windowMinutes: query.windowMinutes, steps: query.steps.map(step => ({ ...step, visits: 0, dropped: 0 })) };
}

/** Bound memory before filtering; keep whole visits and disclose all incomplete coverage. */
async function readVisits(database: Database, query: BehaviorQuery, result: BehaviorBase) {
  const from = Date.parse(query.from + 'T00:00:00+08:00'), to = Date.parse(query.to + 'T00:00:00+08:00') + 86400000;
  const fromDay = new Date(from).toISOString().slice(0, 10), toDay = new Date(to - 1).toISOString().slice(0, 10);
  const rows: StoredBehaviorEvent[] = await database.query(`SELECT \`visitorHash\`,\`identityHash\`,\`identityScope\`,\`clientIp\`,\`clientIpSource\`,\`connectionIp\`,\`pageUrl\`,\`sessionHash\`,\`sequence\`,\`occurredAt\`,\`type\`,\`eventName\`,\`target\`,\`path\`,\`referrer\`,\`sourceParam\`,\`sourceValue\`,\`sourceEvidence\`,\`country\`,\`region\`,\`city\`,\`operator\`,\`geoSource\`,\`geoQueriedAt\`,\`device\`,\`browser\`,\`os\`,\`language\` FROM \`analytics_events\` WHERE \`project\` = ? AND \`day\` BETWEEN ? AND ? AND \`occurredAt\` >= ? AND \`occurredAt\` < ? ORDER BY \`sessionHash\`,\`sequence\` LIMIT ${BEHAVIOR_QUERY_EVENT_LIMIT + 1}`, [query.filters.project, fromDay, toDay, from, to]);
  const coverage = await database.query('SELECT MIN(`firstEventAt`) AS `firstEventAt`, MAX(IF(`day` BETWEEN ? AND ?,`limited`,0)) AS `limited` FROM `analytics_event_budgets` WHERE `project` = ?', [fromDay, toDay, query.filters.project]);
  if (coverage[0]?.firstEventAt != null) result.coverage.firstEventAt = new Date(Number(coverage[0].firstEventAt)).toISOString();
  result.coverage.captureLimited = Boolean(Number(coverage[0]?.limited));
  result.coverage.truncated = rows.length > BEHAVIOR_QUERY_EVENT_LIMIT;
  // A LIMIT in the middle of a visit must never turn that partial tail into a full path.
  const boundary = result.coverage.truncated ? rows[BEHAVIOR_QUERY_EVENT_LIMIT].sessionHash : null;
  const sessions = new Map<string, StoredBehaviorEvent[]>();
  for (const row of rows) {
    if (row.sessionHash === boundary) continue;
    if (row.clientIpSource === 'cdn-node') Object.assign(row, eventDisplayGeography(row));
    row.sequence = Number(row.sequence); row.occurredAt = Number(row.occurredAt);
    const events = sessions.get(row.sessionHash) ?? []; events.push(row); sessions.set(row.sessionHash, events);
  }
  const visits: StoredBehaviorEvent[][] = [];
  for (const events of sessions.values()) {
    // First qualify visits with all active conditions on the same event, then keep their other steps.
    if (!events.some(event => DASHBOARD_FILTERS.every(key => key === 'project' || query.filters[key] === undefined || event[key] === query.filters[key]))) continue;
    const bots = events.filter(event => event.device === 'bot' || event.browser === 'bot');
    if (bots.length) { result.coverage.botEventsExcluded += bots.length; continue; }
    if (events.some((event, index) => index > 0 && event.sequence !== events[index - 1].sequence + 1)) result.coverage.incompleteVisits++;
    visits.push(events);
  }
  return visits;
}

const stepOf = (event: StoredBehaviorEvent): BehaviorStep => event.type === 'event' ? { type: 'event', value: event.eventName, ...(event.target ? { target: event.target } : {}) } : { type: 'path', value: event.path };
const stepKey = (step: BehaviorStep) => JSON.stringify([step.type, step.value, step.target ?? '']);
const complete = (events: StoredBehaviorEvent[]) => events.every((event, index) => index === 0 || event.sequence === events[index - 1].sequence + 1);

export async function readBehavior(database: Database, query: BehaviorQuery, now = new Date()): Promise<BehaviorResult> {
  const result = emptyBehavior(query, true, now), visits = await readVisits(database, query, result);
  const nodes = new Map<string, BehaviorResult['nodes'][number]>(), journeys = new Map<string, BehaviorResult['journeys'][number]>();
  result.totals.visits = visits.length;
  result.activity = summarizeActivity(visits.filter(complete));
  for (const events of visits) {
    const seen = new Set<string>();
    for (const event of events) {
      result.totals[event.type === 'event' ? 'events' : 'pageViews']++;
      const step = stepOf(event), key = stepKey(step);
      if (!seen.has(key)) { const node = nodes.get(key) ?? { ...step, visits: 0 }; node.visits++; nodes.set(key, node); seen.add(key); }
    }
    if (!complete(events)) continue;
    const steps = events.slice(0, 5).map(stepOf), continued = events.length > 5, key = JSON.stringify([steps, continued]);
    const journey = journeys.get(key) ?? { steps, visits: 0, continued }; journey.visits++; journeys.set(key, journey);
  }
  result.nodes = [...nodes.values()].sort((a, b) => b.visits - a.visits || stepKey(a).localeCompare(stepKey(b))).slice(0, 200);
  result.journeys = [...journeys.values()].sort((a, b) => b.visits - a.visits || JSON.stringify(a.steps).localeCompare(JSON.stringify(b.steps))).slice(0, BEHAVIOR_JOURNEY_LIMIT);
  // Rank by the latest observed timestamp, retaining sequence order inside each visit.
  // Admin-only identifiers never turn clipped date-range records into a claimed visit start.
  result.recentVisits = visits.filter(complete)
    .map(events => ({ events, latest: events.reduce((latest, event) => Math.max(latest, event.occurredAt), 0) }))
    .sort((a, b) => b.latest - a.latest || a.events[0].sessionHash.localeCompare(b.events[0].sessionHash))
    .slice(0, BEHAVIOR_RECENT_VISIT_LIMIT)
    .map(({ events, latest }) => ({
      visitorId: events.every(event => behaviorVisitorId(event, query.filters.project!) === behaviorVisitorId(events[0], query.filters.project!)) ? behaviorVisitorId(events[0], query.filters.project!) : null,
      identityScope: !events.every(event => behaviorVisitorId(event, query.filters.project!) === behaviorVisitorId(events[0], query.filters.project!)) ? null : events[0].identityScope === 'shared' ? 'shared' : events[0].visitorHash ? 'site' : null,
      visitId: events[0].sessionHash,
      clientIpSources: [...new Set(events.map(event => storedIpProvenance(event).clientIpSource))],
      connectionIps: [...new Set(events.map(event => storedIpProvenance(event).connectionIp).filter((ip): ip is string => Boolean(ip)))],
      clientIps: [...new Set(events.map(event => event.clientIp).filter((ip): ip is string => Boolean(ip)))],
      identityCoverage: events.every(event => behaviorVisitorId(event, query.filters.project!) && behaviorVisitorId(event, query.filters.project!) === behaviorVisitorId(events[0], query.filters.project!)) ? 'complete' : events.some(event => behaviorVisitorId(event, query.filters.project!)) ? 'partial' : 'none',
      firstEventAt: new Date(events[0].occurredAt).toISOString(),
      lastEventAt: new Date(latest).toISOString(),
      totalSteps: events.length,
      startsMidVisit: events[0].sequence > 1,
      // Context belongs to the first visible record, even when a later step matched a filter.
      context: { ...storedLinkSource(events[0]), ...storedIpProvenance(events[0]), country: events[0].country, region: events[0].region, city: events[0].city, language: events[0].language, referrer: events[0].referrer, device: events[0].device, browser: events[0].browser, operator: events[0].operator, ...eventGeoProvenance(events[0]) },
      steps: events.slice(0, BEHAVIOR_VISIT_STEP_LIMIT).map(event => ({ ...stepOf(event), ...storedIpProvenance(event), occurredAt: new Date(event.occurredAt).toISOString(), path: event.path, ...(event.pageUrl ? { pageUrl: event.pageUrl } : {}), ...(event.clientIp ? { clientIp: event.clientIp } : {}) })),
    }));
  return result;
}

/** Strict event order, per-step time window, and all valid repeated-step candidates. */
export function countFunnel(visits: StoredBehaviorEvent[][], steps: BehaviorStep[], windowMinutes: number): number[] {
  const counts = steps.map(() => 0), windowMs = windowMinutes * 60000;
  for (const events of visits) {
    const reachable: number[][] = steps.map(() => []);
    for (const event of events) {
      const observed = stepOf(event);
      // Descending order prevents one record satisfying two equal consecutive conditions.
      for (let index = steps.length - 1; index >= 0; index--) {
        const step = steps[index];
        if (step.type !== observed.type || step.value !== observed.value || (step.target !== undefined && step.target !== observed.target)) continue;
        const previous = reachable[index - 1];
        let valid = index === 0;
        if (previous?.length) {
          let low = 0, high = previous.length;
          while (low < high) { const middle = (low + high) >>> 1; if (previous[middle] <= event.occurredAt) low = middle + 1; else high = middle; }
          valid = low > 0 && event.occurredAt - previous[low - 1] <= windowMs;
        }
        if (valid) {
          const times = reachable[index];
          // Normally timestamps are monotonic. Keep clock-adjusted records correct too.
          let low = 0, high = times.length;
          while (low < high) { const middle = (low + high) >>> 1; if (times[middle] <= event.occurredAt) low = middle + 1; else high = middle; }
          times.splice(low, 0, event.occurredAt);
        }
      }
    }
    reachable.forEach((times, index) => { if (times.length) counts[index]++; });
  }
  return counts;
}

export async function readFunnel(database: Database, query: FunnelQuery, now = new Date()): Promise<FunnelResult> {
  const result = emptyFunnel(query, true, now), visits = await readVisits(database, query, result);
  const counts = countFunnel(visits.filter(complete), query.steps, query.windowMinutes);
  result.steps.forEach((step, index) => { step.visits = counts[index]; step.dropped = index === 0 ? 0 : counts[index - 1] - counts[index]; });
  return result;
}
