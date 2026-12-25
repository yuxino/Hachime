import { DASHBOARD_FILTERS, DEFAULT_EXCLUDED_ANALYTICS_PROJECTS, parseDashboardQuery, type DashboardQuery } from './dashboard';
import { normalizeAnalyticsUtm } from './telemetry';
import { normalizeAnalyticsEventName } from './privacy';

export type AttributionQuery = DashboardQuery & { event: string | null; packages: boolean };
type Database = { query(sql: string, args: unknown[]): Promise<unknown[]> };
type Counts = {
  pageViews: number;
  actions: number;
  actionVisits: number;
};
type Attribution = {
  enabled: boolean;
  unavailableReason?: 'schema';
  packages: boolean;
  timezone: 'Asia/Shanghai';
  filters: DashboardQuery['filters'];
  range: { from: string; to: string };
  event: string | null;
  totals: Counts;
  sources: (Counts & { referrer: string })[];
  eventNames: string[];
  evidence: {
    unknownActions: number;
    taggedActions: number;
    inAppActions: number;
    channels: (Counts & { source: string })[];
    moreChannels: boolean;
  };
  coverage: {
    directViews: number;
    directTagged: number;
    directInApp: number;
    captureLimited: boolean;
    moreSources: boolean;
  };
};

export function parseAttributionQuery(input: Record<string, unknown>, now = new Date()): AttributionQuery {
  const { event, target, ...scope } = input;
  const name = normalizeAnalyticsEventName(event);
  if (event !== undefined && !name) throw new Error('事件名称无效');
  if (target !== undefined && (target !== 'package' || name !== 'download')) throw new Error('下载目标无效');
  return { ...parseDashboardQuery(scope, now), event: name, packages: target === 'package' };
}

export function emptyAttribution(query: AttributionQuery): Attribution {
  return {
    enabled: false, timezone: 'Asia/Shanghai', range: { from: query.from, to: query.to },
    filters: query.filters, packages: query.packages, event: query.event, totals: { pageViews: 0, actions: 0, actionVisits: 0 },
    sources: [], eventNames: [],
    evidence: { unknownActions: 0, taggedActions: 0, inAppActions: 0, channels: [], moreChannels: false },
    coverage: { directViews: 0, directTagged: 0, directInApp: 0, captureLimited: false, moreSources: false },
  };
}

const counts = (row: Counts): Counts => ({
  pageViews: Number(row.pageViews), actions: Number(row.actions), actionVisits: Number(row.actionVisits),
});

// The event carries the source in force when the action occurred. Never infer a
// referral from another click in the session, a log candidate, or an app name.
export async function readAttribution(db: Database, query: AttributionQuery): Promise<Attribution> {
  try {
    return await aggregate(db, query);
  } catch (error) {
    const code = error && typeof error === 'object' && 'code' in error ? error.code : null;
    if (code === 'ER_NO_SUCH_TABLE' || code === 'ER_BAD_FIELD_ERROR') {
      return { ...emptyAttribution(query), unavailableReason: 'schema' };
    }
    throw error;
  }
}

async function aggregate(db: Database, query: AttributionQuery): Promise<Attribution> {
  const result = emptyAttribution(query);
  const from = Date.parse(query.from + 'T00:00:00+08:00');
  const until = Date.parse(query.to + 'T00:00:00+08:00') + 86400000;
  const utc = (n: number) => new Date(n).toISOString().slice(0, 10);
  const range = [utc(from), utc(until - 1)];
  const project = query.filters.project;
  const projects = project ? [project] : [...DEFAULT_EXCLUDED_ANALYTICS_PROJECTS];
  const condition = project ? '= ?' : 'NOT IN (' + projects.map(() => '?').join(',') + ')';
  const where = ['e.day BETWEEN ? AND ?', 'e.project ' + condition, 'e.occurredAt >= ?', 'e.occurredAt < ?'];
  const args: (string | number)[] = [...range, ...projects, from, until];
  for (const field of DASHBOARD_FILTERS) {
    const value = query.filters[field];
    if (field === 'project' || !value) continue;
    where.push('e.`' + field + '` = ?');
    args.push(value);
  }
  const scope = where.join(' AND ');
  let event = query.event ? "e.type='event' AND e.eventName=?" : "e.type='event'";
  if (query.packages) {
    // Only inspect the path extension. Never send filenames or URL parameters to this report.
    event += " AND LOWER(SUBSTRING_INDEX(SUBSTRING_INDEX(e.target,CHAR(63 USING utf8mb4),1),'#',1)) REGEXP '[.](dmg|exe|zip|msi|apk|rpm|pkg|deb|appimage)$'";
  }
  // The two rankings overlap. Only the source carried by the event is used
  // for referral. A normalized campaign label is a separate grouping key.
  // Never return a URL, search term, session key or a raw parameter.
  const totals = `SUM(isView) AS pageViews, SUM(isAction) AS actions,
    COUNT(DISTINCT IF(isAction,project,NULL),sessionHash) AS actionVisits`;
  const stats = await db.query(`
    WITH matches AS (
      SELECT e.project,e.sessionHash,e.referrer, e.type='pageview' AS isView,
        (${event}) AS isAction, e.referrer='direct' AS unattributed, x.utmSource AS channel,
        (x.utmSource<>'' OR x.utmMedium<>'' OR x.utmCampaign<>'' OR x.utmContent<>'' OR x.utmTerm<>'') AS tagged,
        (e.device<>'bot' AND e.browser<>'bot' AND x.appContainer NOT IN ('','none')) AS inApp
      FROM analytics_events e LEFT JOIN analytics_event_enrichment x
        ON x.project=e.project AND x.eventHash=e.eventHash
      WHERE ${scope}
    )
    SELECT NULL AS referrer, NULL AS channel, ${totals},
      SUM(unattributed AND isView) AS directViews,
      SUM(unattributed AND isView AND tagged) AS directTagged,
      SUM(unattributed AND isView AND inApp) AS directInApp,
      SUM(unattributed AND isAction) AS unknownActions,
      SUM(unattributed AND isAction AND tagged) AS taggedActions,
      SUM(unattributed AND isAction AND inApp) AS inAppActions
    FROM matches
    UNION ALL
    (SELECT referrer, NULL, ${totals}, NULL, NULL, NULL, NULL, NULL, NULL FROM matches
      WHERE isView OR isAction GROUP BY referrer
      ORDER BY actions DESC, pageViews DESC, referrer LIMIT 21)
    UNION ALL
    (SELECT NULL, channel, ${totals}, NULL, NULL, NULL, NULL, NULL, NULL FROM matches
      WHERE channel<>'' AND (isView OR isAction) GROUP BY channel
      ORDER BY actions DESC, pageViews DESC, channel LIMIT 11)`,
    query.event ? [query.event, ...args] : args,
  ) as (Counts & {
    referrer: string | null; channel: string | null;
    directViews: number; directTagged: number; directInApp: number;
    unknownActions: number; taggedActions: number; inAppActions: number;
  })[];
  const names = await db.query(`
    SELECT e.eventName FROM analytics_events e WHERE ${scope} AND e.type='event'
    GROUP BY e.eventName ORDER BY COUNT(*) DESC, e.eventName LIMIT 30`, args) as { eventName: string }[];
  const [budget] = await db.query(`
    SELECT MAX(limited) AS limited FROM analytics_event_budgets
    WHERE day BETWEEN ? AND ? AND project ${condition}`, [...range, ...projects]) as { limited: number }[];
  const total = stats.find(row => row.referrer === null && row.channel === null);
  if (!total) throw new Error('Missing attribution totals');
  result.enabled = true;
  result.totals = counts(total);
  result.eventNames = names.map(row => row.eventName).filter(name => normalizeAnalyticsEventName(name) !== null);
  const sources = stats.flatMap(row => row.referrer === null ? [] : [{ referrer: row.referrer, ...counts(row) }]);
  result.sources = sources
    .sort((a,b) => b.actions - a.actions || b.pageViews - a.pageViews || a.referrer.localeCompare(b.referrer)).slice(0,20);
  const groups = stats.filter(row => row.channel !== null);
  const channels = groups.flatMap(row => {
    if (!row.channel || !/^[\p{L}\p{N}][\p{L}\p{N}._-]{0,63}$/u.test(row.channel)
      || /^\d+(?:\.\d+){3}$/.test(row.channel)
      || normalizeAnalyticsUtm({ source: row.channel })?.source !== row.channel) return [];
    return [{ source: row.channel, ...counts(row) }];
  });
  result.evidence = {
    unknownActions: Number(total.unknownActions),
    taggedActions: Number(total.taggedActions),
    inAppActions: Number(total.inAppActions),
    channels: channels.sort((a,b) => b.actions - a.actions || b.pageViews - a.pageViews || a.source.localeCompare(b.source)).slice(0,10),
    moreChannels: groups.length > channels.length || groups.length > 10,
  };
  result.coverage = {
    directViews: Number(total.directViews),
    directTagged: Number(total.directTagged),
    directInApp: Number(total.directInApp),
    captureLimited: Number(budget?.limited) > 0,
    moreSources: sources.length > 20,
  };
  return result;
}
