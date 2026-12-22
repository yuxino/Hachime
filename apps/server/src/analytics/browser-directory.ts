import { eventDisplayGeography, type BehaviorStep, type RecentBehaviorVisit, type StoredBehaviorEvent } from './behavior';
import { DASHBOARD_FILTERS, DEFAULT_EXCLUDED_ANALYTICS_PROJECTS, parseDashboardQuery, type DashboardQuery } from './dashboard';
import { normalizeAnalyticsClientIp, storedIpProvenance } from './client-ip';
import { storedLinkSource } from './source';
import { analyticsPublicPages } from './public-pages';

export const BROWSER_DIRECTORY_BATCH_SIZE = 1000;
const ACTIVITIES = ['all', 'repeat', 'multi', 'download', 'outbound'] as const;
const SORTS = ['recent', 'visits', 'pageviews', 'downloads'] as const;
export type BrowserDirectoryQuery = DashboardQuery & {
  activity: typeof ACTIVITIES[number]; search: string; sort: typeof SORTS[number]; offset: number; limit: 25 | 50 | 100;
};
type DirectoryEvent = StoredBehaviorEvent & { project: string };
type DirectoryTrail = (BehaviorStep & { pageUrl?: string; title?: string })[];
export type BrowserDirectoryEntry = {
  visitorId: string; identityScope: 'shared' | 'site'; firstEventAt: string; lastEventAt: string;
  projects: string[]; visits: number; partialVisits: number; pageViews: number; events: number;
  multiPageVisits: number; downloadClicks: number; outboundClicks: number; sources: string[];
  latestContext: RecentBehaviorVisit['context'];
  recentVisit: { project: string; visitId: string; firstEventAt: string; lastEventAt: string; partial: boolean; totalSteps: number; trail: DirectoryTrail };
};
export type BrowserDirectoryReport = {
  enabled: boolean; timezone: 'Asia/Shanghai'; range: { from: string; to: string }; filters: DashboardQuery['filters'];
  excludedProjects: string[]; generatedAt: string;
  coverage: { eventLimit: number | null; scannedEvents: number; truncated: boolean; captureLimited: boolean; botEventsExcluded: number; missingIdentityEvents: number; partialVisits: number };
  totals: { browsers: number; visits: number; pageViews: number; events: number; repeatBrowsers: number; multiPageBrowsers: number; downloadBrowsers: number; downloadClicks: number; outboundBrowsers: number; outboundClicks: number };
  unidentified: { visits: number; pageViews: number; events: number };
  pagination: { offset: number; limit: number; matched: number; sort: BrowserDirectoryQuery['sort'] };
  browsers: BrowserDirectoryEntry[];
};

export function parseBrowserDirectoryQuery(input: Record<string, unknown>, now = new Date()): BrowserDirectoryQuery {
  const { activity = 'all', search = '', sort = 'recent', offset = '0', limit = '50', ...scope } = input;
  if (typeof activity !== 'string' || !(ACTIVITIES as readonly string[]).includes(activity)) throw new Error('访问活动筛选无效');
  if (typeof search !== 'string' || [...search.trim()].length > 256 || /[\u0000-\u001f\u007f]/.test(search)) throw new Error('浏览器搜索内容无效');
  if (typeof sort !== 'string' || !(SORTS as readonly string[]).includes(sort)) throw new Error('浏览器排序方式无效');
  if (typeof offset !== 'string' || !/^\d{1,10}$/.test(offset) || !Number.isSafeInteger(Number(offset))) throw new Error('浏览器分页起点无效');
  if (typeof limit !== 'string' || !['25', '50', '100'].includes(limit)) throw new Error('浏览器分页数量无效');
  if (scope.breakdownMetric !== undefined) throw new Error('未知的浏览器筛选条件');
  return { ...parseDashboardQuery(scope, now), activity: activity as BrowserDirectoryQuery['activity'], search: search.trim(), sort: sort as BrowserDirectoryQuery['sort'], offset: Number(offset), limit: Number(limit) as BrowserDirectoryQuery['limit'] };
}

export function emptyBrowserDirectory(query: BrowserDirectoryQuery, enabled: boolean, now = new Date()): BrowserDirectoryReport {
  return { enabled, timezone: 'Asia/Shanghai', range: { from: query.from, to: query.to }, filters: query.filters,
    excludedProjects: [...DEFAULT_EXCLUDED_ANALYTICS_PROJECTS], generatedAt: now.toISOString(),
    coverage: { eventLimit: null, scannedEvents: 0, truncated: false, captureLimited: false, botEventsExcluded: 0, missingIdentityEvents: 0, partialVisits: 0 },
    totals: { browsers: 0, visits: 0, pageViews: 0, events: 0, repeatBrowsers: 0, multiPageBrowsers: 0, downloadBrowsers: 0, downloadClicks: 0, outboundBrowsers: 0, outboundClicks: 0 },
    unidentified: { visits: 0, pageViews: 0, events: 0 }, pagination: { offset: query.offset, limit: query.limit, matched: 0, sort: query.sort }, browsers: [] };
}

const time = (event: DirectoryEvent) => Number(event.occurredAt);
const iso = (milliseconds: number) => new Date(milliseconds).toISOString();
const identity = (event: DirectoryEvent) => {
  const hash = event.identityHash;
  if (!hash || !/^[a-f0-9]{64}$/.test(hash)) return null;
  if (event.identityScope === 'shared') return `shared:${hash}`;
  return event.identityScope === 'site' && event.visitorHash === hash && /^[a-z0-9][a-z0-9_-]{0,127}$/i.test(event.project) ? `site:${event.project}:${hash}` : null;
};
const contextOf = (event: DirectoryEvent): RecentBehaviorVisit['context'] => ({
  ...storedLinkSource(event), ...storedIpProvenance(event), ...eventDisplayGeography(event),
  language: event.language, referrer: event.referrer, device: event.device, browser: event.browser,
});
/** Compare page paths within one project; a missing legacy address proves no extra page. */
function observedPagePath(event: DirectoryEvent): string | null {
  if (event.pageUrl) {
    try {
      const url = new URL(event.pageUrl);
      if (url.protocol === 'http:' || url.protocol === 'https:') return url.pathname;
    } catch { /* A concrete stored path can still supply the page identity. */ }
  }
  return event.path.split('/').some(segment => segment.startsWith(':')) ? null : event.path;
}
function stepOf(event: DirectoryEvent): DirectoryTrail[number] {
  const title = event.type === 'pageview' ? analyticsPublicPages(event.project)[event.path] : undefined;
  return { ...(event.type === 'pageview' ? { type: 'path' as const, value: event.path } : { type: 'event' as const, value: event.eventName, ...(event.target ? { target: event.target } : {}) }), ...(event.pageUrl ? { pageUrl: event.pageUrl } : {}), ...(title && title.length <= 180 ? { title } : {}) };
}
/** One uninterrupted identity run retains at most five distinct event records. */
type Run = { first: DirectoryEvent; second?: DirectoryEvent; last: DirectoryEvent; download?: DirectoryEvent; outbound?: DirectoryEvent };
function appendRun(run: Run, event: DirectoryEvent) {
  if (!run.second && event !== run.first) run.second = event;
  run.last = event;
  if (event.type === 'event' && event.eventName === 'download') run.download = event;
  if (event.type === 'event' && event.eventName === 'outbound') run.outbound = event;
}
function trailOf(run: Run): DirectoryTrail {
  return [...new Set([run.first, run.second, run.last, run.download, run.outbound])]
    .filter((event): event is DirectoryEvent => event !== undefined).sort((a, b) => a.sequence - b.sequence).map(stepOf);
}
type VisitIdentity = {
  firstAt: number; lastAt: number; latest: DirectoryEvent; count: number; pageViews: number; events: number; downloadClicks: number; outboundClicks: number;
  firstPath: string | null; multiPage: boolean; sources: Map<string, number>; matchesSearch: boolean; recentRun?: Run;
};
type Visit = {
  project: string; sessionHash: string; firstId: string | null; previous?: DirectoryEvent; previousId?: string | null;
  partial: boolean; qualified: boolean; bot: boolean; count: number; lastAt: number; unknownPageViews: number; unknownEvents: number;
  identities: Map<string, VisitIdentity>; activeRun?: { id: string; run: Run };
};
type WorkingBrowser = { entry: BrowserDirectoryEntry; projects: Set<string>; sources: Map<string, number>; latestAt: number; latestSessionAt: number; recentFrom: number; recentTo: number; recentSessionAt: number; matchesSearch: boolean };
const addCount = (counts: Map<string, number>, key: string, count: number) => counts.set(key, (counts.get(key) ?? 0) + count);

function matchesSearch(event: DirectoryEvent, needle: string): boolean {
  if (!needle) return true;
  // Supplemental source candidates and CDN connection addresses are not visitor evidence.
  const ip = event.clientIpSource === 'cdn-node' ? '' : normalizeAnalyticsClientIp(event.clientIp) || '';
  return [event.project, event.path, event.pageUrl || '', event.type === 'pageview' ? analyticsPublicPages(event.project)[event.path] || '' : '', event.eventName, event.target, event.referrer, event.device, event.browser, event.os, event.language, ip, ...Object.values(eventDisplayGeography(event)).filter(value => typeof value === 'string')].join(' ').toLocaleLowerCase().includes(needle);
}
function finishRun(visit: Visit) {
  if (!visit.activeRun) return;
  const { id, run } = visit.activeRun, own = visit.identities.get(id)!;
  if (!own.recentRun || time(run.last) > time(own.recentRun.last) || time(run.last) === time(own.recentRun.last) && run.last.sequence > own.recentRun.last.sequence) own.recentRun = run;
  visit.activeRun = undefined;
}
function appendEvent(visit: Visit, event: DirectoryEvent, query: BrowserDirectoryQuery, needle: string) {
  visit.count++;
  visit.lastAt = Math.max(visit.lastAt, time(event));
  visit.qualified ||= DASHBOARD_FILTERS.every(key => query.filters[key] === undefined || event[key] === query.filters[key]);
  visit.bot ||= event.device === 'bot' || event.browser === 'bot';
  if (visit.bot) { visit.identities.clear(); visit.activeRun = undefined; return; }
  const id = identity(event), previous = visit.previous;
  const continuous = previous && event.sequence === previous.sequence + 1 && time(event) >= time(previous);
  visit.partial ||= !id || id !== visit.firstId || (!previous ? event.sequence > 1 : !continuous);
  if (visit.activeRun && (id !== visit.previousId || !continuous)) finishRun(visit);
  if (!id) visit[event.type === 'pageview' ? 'unknownPageViews' : 'unknownEvents']++;
  else {
    let own = visit.identities.get(id);
    if (!own) {
      own = { firstAt: time(event), lastAt: time(event), latest: event, count: 0, pageViews: 0, events: 0, downloadClicks: 0, outboundClicks: 0, firstPath: null, multiPage: false, sources: new Map(), matchesSearch: id.toLocaleLowerCase().includes(needle) };
      visit.identities.set(id, own);
    }
    own.count++; own.firstAt = Math.min(own.firstAt, time(event)); own.lastAt = Math.max(own.lastAt, time(event));
    if (time(event) >= time(own.latest)) own.latest = event;
    own[event.type === 'pageview' ? 'pageViews' : 'events']++;
    if (event.type === 'event' && event.eventName === 'download') own.downloadClicks++;
    if (event.type === 'event' && event.eventName === 'outbound') own.outboundClicks++;
    if (event.type === 'pageview' && !own.multiPage) {
      const path = observedPagePath(event);
      if (path !== null) { own.multiPage = own.firstPath !== null && own.firstPath !== path; own.firstPath ??= path; }
    }
    addCount(own.sources, event.referrer, 1);
    own.matchesSearch ||= matchesSearch(event, needle);
    if (!visit.activeRun) visit.activeRun = { id, run: { first: event, last: event } };
    appendRun(visit.activeRun.run, event);
  }
  visit.previous = event; visit.previousId = id;
}
function finishVisit(visit: Visit, browsers: Map<string, WorkingBrowser>, result: BrowserDirectoryReport) {
  if (!visit.qualified) return;
  if (visit.bot) { result.coverage.botEventsExcluded += visit.count; return; }
  finishRun(visit);
  if (visit.partial) result.coverage.partialVisits++;
  const unknown = visit.unknownPageViews + visit.unknownEvents;
  result.coverage.missingIdentityEvents += unknown;
  if (unknown) result.unidentified.visits++;
  result.unidentified.pageViews += visit.unknownPageViews; result.unidentified.events += visit.unknownEvents;
  if (visit.identities.size) result.totals.visits++;
  for (const [id, own] of visit.identities) {
    const run = own.recentRun!, runFrom = time(run.first), runTo = time(run.last);
    const recentVisit = () => ({ project: visit.project, visitId: visit.sessionHash, firstEventAt: iso(runFrom), lastEventAt: iso(runTo), partial: visit.partial, totalSteps: own.count, trail: trailOf(run) });
    let browser = browsers.get(id);
    if (!browser) {
      browser = { entry: { visitorId: id, identityScope: id.startsWith('shared:') ? 'shared' : 'site', firstEventAt: iso(own.firstAt), lastEventAt: iso(own.lastAt), projects: [], visits: 0, partialVisits: 0, pageViews: 0, events: 0, multiPageVisits: 0, downloadClicks: 0, outboundClicks: 0, sources: [], latestContext: contextOf(own.latest), recentVisit: recentVisit() }, projects: new Set(), sources: new Map(), latestAt: own.lastAt, latestSessionAt: visit.lastAt, recentFrom: runFrom, recentTo: runTo, recentSessionAt: visit.lastAt, matchesSearch: false };
      browsers.set(id, browser);
    }
    const entry = browser.entry;
    entry.visits++; if (visit.partial) entry.partialVisits++;
    if (own.firstAt < Date.parse(entry.firstEventAt)) entry.firstEventAt = iso(own.firstAt);
    // Preserve the previous newest-visit tie break even though batches are read
    // in session-key order; equal visit times retain ascending project/session.
    if (own.lastAt > browser.latestAt || own.lastAt === browser.latestAt && visit.lastAt > browser.latestSessionAt) {
      browser.latestAt = own.lastAt; browser.latestSessionAt = visit.lastAt; entry.lastEventAt = iso(own.lastAt); entry.latestContext = contextOf(own.latest);
    }
    if (runTo > browser.recentTo || runTo === browser.recentTo && (runFrom > browser.recentFrom || runFrom === browser.recentFrom && visit.lastAt > browser.recentSessionAt)) {
      browser.recentFrom = runFrom; browser.recentTo = runTo; browser.recentSessionAt = visit.lastAt; entry.recentVisit = recentVisit();
    }
    browser.projects.add(visit.project); browser.matchesSearch ||= own.matchesSearch;
    for (const [source, count] of own.sources) addCount(browser.sources, source, count);
    if (own.multiPage) entry.multiPageVisits++;
    for (const key of ['pageViews', 'events', 'downloadClicks', 'outboundClicks'] as const) { entry[key] += own[key]; result.totals[key] += own[key]; }
  }
}

/** Run against one read snapshot; pages retain at most BROWSER_DIRECTORY_BATCH_SIZE raw rows. */
export async function readBrowserDirectory(database: { query(sql: string, parameters?: unknown[]): Promise<any> }, query: BrowserDirectoryQuery, now = new Date()): Promise<BrowserDirectoryReport> {
  const result = emptyBrowserDirectory(query, true, now);
  if (query.filters.project?.toLowerCase() === 'mofu') return result;
  const from = Date.parse(`${query.from}T00:00:00+08:00`), to = Date.parse(`${query.to}T00:00:00+08:00`) + 86400000;
  const days = [iso(from).slice(0, 10), iso(to - 1).slice(0, 10)];
  const projectSql = query.filters.project ? ' AND `project` = ?' : " AND `project` <> 'mofu'";
  const projectParams = query.filters.project ? [query.filters.project] : [];
  const scopeSql = `\`day\` BETWEEN ? AND ? AND \`occurredAt\` >= ? AND \`occurredAt\` < ?${projectSql}`;
  const scopeParams = [...days, from, to, ...projectParams];
  // The immutable upper key also prevents accidentally following new tail writes.
  const last = (await database.query(`SELECT \`project\`,\`sessionHash\`,\`sequence\` FROM \`analytics_events\` WHERE ${scopeSql} ORDER BY \`project\` DESC,\`sessionHash\` DESC,\`sequence\` DESC LIMIT 1`, scopeParams))[0] as DirectoryEvent | undefined;
  const budgets = await database.query(`SELECT MAX(\`limited\`) AS \`limited\` FROM \`analytics_event_budgets\` WHERE \`day\` BETWEEN ? AND ?${projectSql}`, [...days, ...projectParams]);
  result.coverage.captureLimited = Boolean(Number(budgets[0]?.limited));
  if (!last) return result;
  const upperSql = ' AND (`project` < ? OR (`project` = ? AND `sessionHash` < ?) OR (`project` = ? AND `sessionHash` = ? AND `sequence` <= ?))';
  const upperParams = [last.project, last.project, last.sessionHash, last.project, last.sessionHash, Number(last.sequence)];
  const afterSql = ' AND (`project` > ? OR (`project` = ? AND `sessionHash` > ?) OR (`project` = ? AND `sessionHash` = ? AND `sequence` > ?))';
  const browsers = new Map<string, WorkingBrowser>(), needle = query.search.toLocaleLowerCase();
  let cursor: DirectoryEvent | undefined, visit: Visit | undefined;
  while (true) {
    const afterParams = cursor ? [cursor.project, cursor.project, cursor.sessionHash, cursor.project, cursor.sessionHash, cursor.sequence] : [];
    const rows: DirectoryEvent[] = await database.query(`SELECT * FROM \`analytics_events\` WHERE ${scopeSql}${upperSql}${cursor ? afterSql : ''} ORDER BY \`project\`,\`sessionHash\`,\`sequence\` LIMIT ${BROWSER_DIRECTORY_BATCH_SIZE}`, [...scopeParams, ...upperParams, ...afterParams]);
    for (const row of rows) {
      const event = { ...row, ...(row.clientIpSource === 'cdn-node' ? eventDisplayGeography(row) : {}), sequence: Number(row.sequence), occurredAt: time(row) };
      if (!visit || event.project !== visit.project || event.sessionHash !== visit.sessionHash) {
        if (visit) finishVisit(visit, browsers, result);
        visit = { project: event.project, sessionHash: event.sessionHash, firstId: identity(event), partial: false, qualified: false, bot: false, count: 0, lastAt: time(event), unknownPageViews: 0, unknownEvents: 0, identities: new Map() };
      }
      appendEvent(visit, event, query, needle);
      cursor = event;
    }
    result.coverage.scannedEvents += rows.length;
    if (rows.length < BROWSER_DIRECTORY_BATCH_SIZE) break;
  }
  if (visit) finishVisit(visit, browsers, result);
  result.totals.browsers = browsers.size;
  const matching: BrowserDirectoryEntry[] = [];
  for (const { entry, projects, sources, matchesSearch: found } of browsers.values()) {
    entry.projects = [...projects].sort();
    entry.sources = [...sources].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0])).slice(0, 3).map(([value]) => value);
    if (entry.visits > 1) result.totals.repeatBrowsers++;
    if (entry.multiPageVisits) result.totals.multiPageBrowsers++;
    if (entry.downloadClicks) result.totals.downloadBrowsers++;
    if (entry.outboundClicks) result.totals.outboundBrowsers++;
    const activityMatch = query.activity === 'all' || (query.activity === 'repeat' ? entry.visits > 1 : query.activity === 'multi' ? entry.multiPageVisits > 0 : query.activity === 'download' ? entry.downloadClicks > 0 : entry.outboundClicks > 0);
    if (activityMatch && found) matching.push(entry);
  }
  const metric = query.sort === 'visits' ? 'visits' : query.sort === 'pageviews' ? 'pageViews' : query.sort === 'downloads' ? 'downloadClicks' : null;
  matching.sort((a, b) => (metric ? b[metric] - a[metric] : 0) || Date.parse(b.lastEventAt) - Date.parse(a.lastEventAt) || a.visitorId.localeCompare(b.visitorId));
  result.pagination.matched = matching.length;
  result.browsers = matching.slice(query.offset, query.offset + query.limit);
  return result;
}
