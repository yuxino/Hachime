import { emptyTraffic, finishTraffic, TRAFFIC_CLASS_SQL, TRAFFIC_GROUPS, type Traffic } from './traffic';
import { beijingToday, completeRetentionFrom, BEIJING_BUCKET_COLUMNS } from './timezone';
export const DASHBOARD_FILTERS = ['project', 'path', 'referrer', 'country', 'region', 'city', 'operator', 'device', 'browser', 'os', 'language'] as const;
export const DEFAULT_EXCLUDED_ANALYTICS_PROJECTS = ['mofu'] as const;
export type DashboardFilter = typeof DASHBOARD_FILTERS[number];
export type AnalyticsDimensions = { geoSource?: 'ipinfo' | 'ipwhois' | 'unknown'; geoQueriedAt?: string | null; country: string; region: string; city: string; operator: string; device: string; browser: string; os: string; language: string };
export const UNKNOWN_DIMENSIONS: AnalyticsDimensions = { country: 'ZZ', region: 'unknown', city: 'unknown', operator: 'unknown', device: 'unknown', browser: 'unknown', os: 'unknown', language: 'unknown' };
export type BreakdownMetric = 'pv' | 'uv';
export type DashboardQuery = { from: string; to: string; filters: Partial<Record<DashboardFilter, string>>; breakdownMetric?: BreakdownMetric };
type VisitorCount = { uniqueVisitors?: number | null; identifiedPageViews?: number; uvComplete?: boolean };
export type DashboardResult = {
  enabled: boolean; timezone: 'Asia/Shanghai'; range: { from: string; to: string }; previousRange: { from: string; to: string };
  filters: DashboardQuery['filters'];
  excludedProjects: string[];
  breakdownMetric: BreakdownMetric;
  traffic: Traffic;
  metrics: { pageViews: number; previousPageViews: number; uniqueVisitors: number | null; previousUniqueVisitors: number | null; changePercent: number | null; activeProjects: number; knownCountries: number };
  daily: { date: string; pageViews: number; previousPageViews: number; uniqueVisitors: number | null; previousUniqueVisitors: number | null }[];
  hours: ({ hour: number; pageViews: number } & VisitorCount)[];
  breakdowns: Record<'projects' | 'pages' | 'referrers' | 'countries' | 'regions' | 'cities' | 'operators' | 'devices' | 'browsers' | 'os' | 'languages', ({ value: string; pageViews: number } & VisitorCount)[]>;
  coverage: { geoPageViews: number; unknownGeoPageViews: number; overflowPageViews: number; scopeOverflowPageViews: number; comparisonComplete: boolean; identifiedPageViews: number; previousIdentifiedPageViews: number; uvComplete: boolean; previousUvComplete: boolean };
  generatedAt: string;
};
const DAY = 86400000;
const date = (value: number) => new Date(value).toISOString().slice(0, 10);
/** Unidentified historical traffic is unknown UV, never a fabricated zero. */
export function measuredUniqueVisitors(pageViews: number, identifiedPageViews: number, uniqueVisitors: number): number | null {
  return pageViews === 0 ? 0 : identifiedPageViews === 0 ? null : uniqueVisitors;
}
export function parseDashboardQuery(input: Record<string, unknown>, now = new Date(), timezone: 'Asia/Shanghai' | 'UTC' = 'Asia/Shanghai'): DashboardQuery {
  // The shared picker can include Beijing today even when that UTC date has yet to start.
  const latestSelectable = Date.parse(beijingToday(now));
  const today = timezone === 'UTC' ? Date.parse(now.toISOString().slice(0, 10)) : latestSelectable;
  const from = input.from ?? date(today - 6 * DAY);
  const to = input.to ?? date(today);
  for (const value of [from, to]) {
    if (typeof value !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(value) || !Number.isFinite(Date.parse(value)) || date(Date.parse(value)) !== value) throw new Error('日期格式必须为有效的 YYYY-MM-DD');
  }
  const fromTime = Date.parse(from as string), toTime = Date.parse(to as string);
  if (fromTime > toTime || fromTime < today - 89 * DAY || toTime > latestSelectable || toTime - fromTime >= 90 * DAY) throw new Error('统计日期必须位于最近 90 天且开始日期不晚于结束日期');
  if (Object.keys(input).some((key) => !['from', 'to', 'breakdownMetric', ...DASHBOARD_FILTERS].includes(key))) throw new Error('未知的统计筛选条件');
  if (input.breakdownMetric !== undefined && input.breakdownMetric !== 'pv' && input.breakdownMetric !== 'uv') throw new Error('分布指标必须为 pv 或 uv');
  const filters: DashboardQuery['filters'] = {};
  for (const key of DASHBOARD_FILTERS) {
    const value = input[key];
    if (value === undefined || value === '') continue;
    const limit = key === 'path' || key === 'referrer' ? 255 : ['region', 'project', 'city', 'operator'].includes(key) ? 128 : 32;
    if (typeof value !== 'string' || value.length > limit || /[\u0000-\u001f\u007f]/.test(value)) throw new Error('统计筛选值无效');
    if (key === 'project' && !/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(value)) throw new Error('项目名无效');
    if (key === 'path' && (!value.startsWith('/') || /[?#]/.test(value))) throw new Error('页面筛选必须是不含查询参数和片段的路径');
    filters[key] = value;
  }
  return { from: from as string, to: to as string, filters, ...(input.breakdownMetric ? { breakdownMetric: input.breakdownMetric as BreakdownMetric } : {}) };
}
export function emptyDashboard(query: DashboardQuery, enabled: boolean, now = new Date()): DashboardResult {
  const days = Math.round((Date.parse(query.to) - Date.parse(query.from)) / DAY) + 1;
  const previousRange = { from: date(Date.parse(query.from) - days * DAY), to: date(Date.parse(query.from) - DAY) };
  const retentionFrom = completeRetentionFrom(now);
  return { enabled, timezone: 'Asia/Shanghai', range: { from: query.from, to: query.to }, previousRange, filters: query.filters,
    excludedProjects: query.filters.project === undefined ? [...DEFAULT_EXCLUDED_ANALYTICS_PROJECTS] : [],
    breakdownMetric: query.breakdownMetric ?? 'pv',
    traffic: emptyTraffic(),
    metrics: { pageViews: 0, previousPageViews: 0, uniqueVisitors: 0, previousUniqueVisitors: 0, changePercent: null, activeProjects: 0, knownCountries: 0 },
    daily: Array.from({ length: days }, (_, index) => ({ date: date(Date.parse(query.from) + index * DAY), pageViews: 0, previousPageViews: 0, uniqueVisitors: 0, previousUniqueVisitors: 0 })),
    hours: Array.from({ length: 24 }, (_, hour) => ({ hour, pageViews: 0 })),
    breakdowns: { projects: [], pages: [], referrers: [], countries: [], regions: [], cities: [], operators: [], devices: [], browsers: [], os: [], languages: [] },
    coverage: { geoPageViews: 0, unknownGeoPageViews: 0, overflowPageViews: 0, scopeOverflowPageViews: 0, comparisonComplete: previousRange.from >= retentionFrom, identifiedPageViews: 0, previousIdentifiedPageViews: 0, uvComplete: true, previousUvComplete: previousRange.from >= retentionFrom }, generatedAt: now.toISOString(),
  };
}
export async function readDashboard(database: { query(sql: string, parameters?: unknown[]): Promise<any> }, query: DashboardQuery, now = new Date()): Promise<DashboardResult> {
  const result = emptyDashboard(query, true, now);
  const scopeWhere = ['`day` BETWEEN (SELECT rangeFrom FROM bounds) AND (SELECT rangeTo FROM bounds)'];
  const detailWhere: string[] = [];
  const retentionFrom = date(Date.parse(beijingToday(now)) - 89 * DAY);
  const parameters: unknown[] = [query.from, result.previousRange.from < retentionFrom ? retentionFrom : result.previousRange.from, query.to];
  if (result.excludedProjects.length) {
    scopeWhere.push(`\`project\` NOT IN (${result.excludedProjects.map(() => '?').join(',')})`);
    parameters.push(...result.excludedProjects);
  }
  for (const key of DASHBOARD_FILTERS) {
    if (query.filters[key] !== undefined) {
      (key === 'project' ? scopeWhere : detailWhere).push(`\`${key}\` = ?`);
      parameters.push(query.filters[key]);
    }
  }
  // Whitelisted identifiers and bound values only. One statement gives every panel the same read view.
  const current = '`day` >= (SELECT currentFrom FROM bounds)';
  const branches = [
    `SELECT 'metric' kind, 'pageViews' value, COALESCE(SUM(IF(${current},pageViews,0)),0) pageViews FROM filtered`,
    `SELECT 'metric', 'previousPageViews', COALESCE(SUM(IF(NOT (${current}),pageViews,0)),0) FROM filtered`,
    `SELECT 'metric', 'activeProjects', COUNT(DISTINCT project) FROM filtered WHERE ${current}`,
    `SELECT 'metric', 'knownCountries', COUNT(DISTINCT country) FROM filtered WHERE ${current} AND country NOT IN ('ZZ','unknown','other')`,
    // The period count deduplicates across days and buckets, keeping each project independent.
    `SELECT 'metric', 'uniqueVisitors', COUNT(DISTINCT project,visitorHash) FROM matched_visitors WHERE ${current}`,
    `SELECT 'metric', 'previousUniqueVisitors', COUNT(DISTINCT project,visitorHash) FROM matched_visitors WHERE NOT (${current})`,
    `SELECT 'coverage', 'identifiedPageViews', COALESCE(SUM(identifiedPageViews),0) FROM filtered WHERE ${current}`,
    `SELECT 'coverage', 'previousIdentifiedPageViews', COALESCE(SUM(identifiedPageViews),0) FROM filtered WHERE NOT (${current})`,
    `SELECT 'coverage', 'geoPageViews', COALESCE(SUM(pageViews),0) FROM filtered WHERE ${current} AND country NOT IN ('ZZ','unknown','other')`,
    `SELECT 'coverage', 'unknownGeoPageViews', COALESCE(SUM(pageViews),0) FROM filtered WHERE ${current} AND country IN ('ZZ','unknown','other')`,
    `SELECT 'coverage', 'overflowPageViews', COALESCE(SUM(pageViews),0) FROM filtered WHERE ${current} AND isOverflow = 1`,
    // A specific path/country filter cannot match detail lost to overflow. Keep that loss visible
    // for the selected project/date scope without assigning unknown traffic to exact results.
    `SELECT 'coverage', 'scopeOverflowPageViews', COALESCE(SUM(pageViews),0) FROM scope WHERE ${current} AND isOverflow = 1`,
    `SELECT 'daily', DATE_FORMAT(day,'%Y-%m-%d'), SUM(pageViews) FROM filtered WHERE ${current} GROUP BY day`,
    `SELECT 'previous', DATE_FORMAT(day,'%Y-%m-%d'), SUM(pageViews) FROM filtered WHERE NOT (${current}) GROUP BY day`,
    `SELECT 'dailyIdentified', DATE_FORMAT(day,'%Y-%m-%d'), SUM(identifiedPageViews) FROM filtered WHERE ${current} GROUP BY day`,
    `SELECT 'previousIdentified', DATE_FORMAT(day,'%Y-%m-%d'), SUM(identifiedPageViews) FROM filtered WHERE NOT (${current}) GROUP BY day`,
    `SELECT 'dailyUv', DATE_FORMAT(day,'%Y-%m-%d'), COUNT(DISTINCT project,visitorHash) FROM matched_visitors WHERE ${current} GROUP BY day`,
    `SELECT 'previousUv', DATE_FORMAT(day,'%Y-%m-%d'), COUNT(DISTINCT project,visitorHash) FROM matched_visitors WHERE NOT (${current}) GROUP BY day`,
    `SELECT 'hours', CAST(hour AS CHAR), SUM(pageViews) FROM filtered WHERE ${current} GROUP BY hour`,
  ];
  for (const group of TRAFFIC_GROUPS) {
    branches.push(`SELECT 'trafficPv', '${group}', COALESCE(SUM(pageViews),0) FROM filtered WHERE ${current} AND trafficClass = '${group}'`);
    branches.push(`SELECT 'trafficIdentified', '${group}', COALESCE(SUM(identifiedPageViews),0) FROM filtered WHERE ${current} AND trafficClass = '${group}'`);
    branches.push(`SELECT 'trafficUv', '${group}', COUNT(DISTINCT project,visitorHash) FROM matched_visitors WHERE ${current} AND trafficClass = '${group}'`);
  }
  if (result.breakdownMetric === 'uv') {
    branches.push(`SELECT 'hoursUv', CAST(hour AS CHAR), COUNT(DISTINCT project,visitorHash) FROM matched_visitors WHERE ${current} GROUP BY hour`);
    branches.push(`SELECT 'hoursIdentified', CAST(hour AS CHAR), SUM(identifiedPageViews) FROM filtered WHERE ${current} GROUP BY hour`);
  }
  const dimensionMap = { projects: 'project', pages: 'path', referrers: 'referrer', countries: 'country', regions: 'region', cities: 'city', operators: 'operator', devices: 'device', browsers: 'browser', os: 'os', languages: 'language' } as const;
  const rankings = Object.entries(dimensionMap).map(([kind, column]) => {
    if (result.breakdownMetric === 'pv') return `SELECT '${kind}', value, pageViews, NULL, NULL FROM (SELECT \`${column}\` value, SUM(pageViews) pageViews FROM filtered WHERE ${current} GROUP BY \`${column}\` ORDER BY pageViews DESC,value ASC LIMIT 50) AS ranked_${kind}`;
    // Aggregate PV before joining visitor counts; joining raw visitor rows would multiply PV.
    // Rank the complete dimension by UV before LIMIT, rather than reordering the PV top 50.
    return `SELECT '${kind}', value, pageViews, identifiedPageViews, uniqueVisitors FROM (
SELECT pv.value, pv.pageViews, pv.identifiedPageViews,
CASE WHEN pv.identifiedPageViews = 0 THEN NULL ELSE COALESCE(uv.uniqueVisitors,0) END uniqueVisitors
FROM (SELECT \`${column}\` value, SUM(pageViews) pageViews, SUM(identifiedPageViews) identifiedPageViews FROM filtered WHERE ${current} GROUP BY \`${column}\`) pv
LEFT JOIN (SELECT \`${column}\` value, COUNT(DISTINCT project,visitorHash) uniqueVisitors FROM matched_visitors WHERE ${current} GROUP BY \`${column}\`) uv ON uv.value = pv.value
ORDER BY uniqueVisitors DESC, pv.value ASC LIMIT 50) AS ranked_${kind}`;
  });
  const rows: { kind: string; value: string; pageViews: string | number; identifiedPageViews?: string | number | null; uniqueVisitors?: string | number | null }[] = await database.query(`WITH bounds AS (SELECT CAST(? AS DATE) AS currentFrom, CAST(? AS DATE) AS rangeFrom, CAST(? AS DATE) AS rangeTo), localized AS (SELECT ${BEIJING_BUCKET_COLUMNS} FROM analytics_buckets WHERE day BETWEEN DATE_SUB((SELECT rangeFrom FROM bounds), INTERVAL 1 DAY) AND (SELECT rangeTo FROM bounds)), scope AS (SELECT * FROM localized WHERE ${scopeWhere.join(' AND ')}), filtered AS (SELECT *, ${TRAFFIC_CLASS_SQL} trafficClass FROM scope${detailWhere.length ? ` WHERE ${detailWhere.join(' AND ')}` : ''}), matched_visitors AS (SELECT ${result.breakdownMetric === 'uv' ? 'filtered.*' : 'filtered.project, filtered.day, filtered.trafficClass'}, visitors.visitorHash FROM filtered JOIN analytics_visitors visitors ON visitors.project = filtered.project AND visitors.day = filtered.utcDay AND visitors.bucketHash = filtered.bucketHash)
SELECT summary.*, NULL identifiedPageViews, NULL uniqueVisitors FROM (${branches.join('\nUNION ALL\n')}) summary
UNION ALL ${rankings.join('\nUNION ALL\n')}`, parameters);
  const dailyIdentified = new Map<string, number>();
  const previousIdentified = new Map<string, number>();
  for (const row of rows) {
    const count = Number(row.pageViews);
    if (['trafficPv', 'trafficIdentified', 'trafficUv'].includes(row.kind) && TRAFFIC_GROUPS.includes(row.value as any)) {
      const metric = result.traffic[row.value as keyof Traffic];
      if (row.kind === 'trafficPv') metric.pageViews = count;
      else if (row.kind === 'trafficIdentified') metric.identifiedPageViews = count;
      else metric.uniqueVisitors = count;
    }
    else if (row.kind === 'metric' && row.value in result.metrics) (result.metrics as unknown as Record<string, number>)[row.value] = count;
    else if (row.kind === 'coverage' && row.value !== 'comparisonComplete' && row.value in result.coverage) (result.coverage as unknown as Record<string, number>)[row.value] = count;
    else if (row.kind === 'daily') { const item = result.daily.find((item) => item.date === row.value); if (item) item.pageViews = count; }
    else if (row.kind === 'previous') { const index = Math.round((Date.parse(row.value) - Date.parse(result.previousRange.from)) / DAY); if (result.daily[index]) result.daily[index].previousPageViews = count; }
    else if (row.kind === 'dailyIdentified') dailyIdentified.set(row.value, count);
    else if (row.kind === 'previousIdentified') previousIdentified.set(row.value, count);
    else if (row.kind === 'dailyUv') { const item = result.daily.find((item) => item.date === row.value); if (item) item.uniqueVisitors = count; }
    else if (row.kind === 'previousUv') { const index = Math.round((Date.parse(row.value) - Date.parse(result.previousRange.from)) / DAY); if (result.daily[index]) result.daily[index].previousUniqueVisitors = count; }
    else if (row.kind === 'hours') { if (result.hours[Number(row.value)]) result.hours[Number(row.value)].pageViews = count; }
    else if (row.kind === 'hoursUv') { if (result.hours[Number(row.value)]) result.hours[Number(row.value)].uniqueVisitors = count; }
    else if (row.kind === 'hoursIdentified') { if (result.hours[Number(row.value)]) result.hours[Number(row.value)].identifiedPageViews = count; }
    else if (row.kind in result.breakdowns) {
      const identified = Number(row.identifiedPageViews ?? 0);
      result.breakdowns[row.kind as keyof typeof result.breakdowns].push({ value: row.value, pageViews: count,
        ...(result.breakdownMetric === 'uv' ? { uniqueVisitors: measuredUniqueVisitors(count, identified, Number(row.uniqueVisitors ?? 0)), identifiedPageViews: identified, uvComplete: identified === count } : {}),
      });
    }
  }
  finishTraffic(result.traffic);
  result.metrics.uniqueVisitors = measuredUniqueVisitors(result.metrics.pageViews, result.coverage.identifiedPageViews, result.metrics.uniqueVisitors ?? 0);
  result.metrics.previousUniqueVisitors = measuredUniqueVisitors(result.metrics.previousPageViews, result.coverage.previousIdentifiedPageViews, result.metrics.previousUniqueVisitors ?? 0);
  result.coverage.uvComplete = result.coverage.identifiedPageViews === result.metrics.pageViews;
  result.coverage.previousUvComplete = result.coverage.comparisonComplete && result.coverage.previousIdentifiedPageViews === result.metrics.previousPageViews;
  result.daily.forEach((item, index) => {
    item.uniqueVisitors = measuredUniqueVisitors(item.pageViews, dailyIdentified.get(item.date) ?? 0, item.uniqueVisitors ?? 0);
    const previousDate = date(Date.parse(result.previousRange.from) + index * DAY);
    item.previousUniqueVisitors = measuredUniqueVisitors(item.previousPageViews, previousIdentified.get(previousDate) ?? 0, item.previousUniqueVisitors ?? 0);
  });
  if (result.breakdownMetric === 'uv') for (const hour of result.hours) {
    hour.identifiedPageViews ??= 0;
    hour.uniqueVisitors = measuredUniqueVisitors(hour.pageViews, hour.identifiedPageViews, hour.uniqueVisitors ?? 0);
    hour.uvComplete = hour.identifiedPageViews === hour.pageViews;
  }
  for (const items of Object.values(result.breakdowns)) items.sort((a, b) =>
    (result.breakdownMetric === 'uv' ? (b.uniqueVisitors ?? -1) - (a.uniqueVisitors ?? -1) : b.pageViews - a.pageViews)
      || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
  if (result.coverage.comparisonComplete && result.metrics.previousPageViews > 0) result.metrics.changePercent = (result.metrics.pageViews - result.metrics.previousPageViews) / result.metrics.previousPageViews * 100;
  return result;
}
