import { emptyTraffic, finishTraffic, TRAFFIC_CLASS_SQL, TRAFFIC_GROUPS, type Traffic } from './traffic';
import { beijingToday, BEIJING_BUCKET_COLUMNS } from './timezone';
import { DASHBOARD_FILTERS, emptyDashboard, measuredUniqueVisitors, type DashboardQuery } from './dashboard';

type Coverage = { overflowPageViews: number; scopeOverflowPageViews: number; identifiedPageViews: number; previousIdentifiedPageViews: number; uvComplete: boolean; previousUvComplete: boolean };
const TREND_DIMENSIONS = { referrers: 'referrer', pages: 'path', countries: 'country', devices: 'device' } as const;
type TrendDimension = keyof typeof TREND_DIMENSIONS;
type TrendBreakdowns = Record<TrendDimension, { value: string; pageViews: number }[]>;
export type ProjectTrend = {
  project: string;
  displayName: string | null;
  description: string | null;
  /** Earliest bucket in the current 90-day retention window, independent of detail filters. */
  firstRecordedDate: string | null;
  pageViews: number;
  previousPageViews: number;
  uniqueVisitors: number | null;
  previousUniqueVisitors: number | null;
  changePercent: number | null;
  daily: { date: string; pageViews: number; previousPageViews: number; uniqueVisitors: number | null; previousUniqueVisitors: number | null }[];
  traffic: Traffic;
  coverage: Coverage;
  breakdowns: TrendBreakdowns;
};
export type ProjectTrendsResult = {
  enabled: boolean;
  timezone: 'Asia/Shanghai';
  range: { from: string; to: string };
  previousRange: { from: string; to: string };
  filters: DashboardQuery['filters'];
  excludedProjects: string[];
  comparisonComplete: boolean;
  generatedAt: string;
  traffic: Traffic;
  coverage: Coverage;
  projects: ProjectTrend[];
};

const DAY = 86400000;
const emptyCoverage = (comparisonComplete = true): Coverage => ({ overflowPageViews: 0, scopeOverflowPageViews: 0, identifiedPageViews: 0, previousIdentifiedPageViews: 0, uvComplete: true, previousUvComplete: comparisonComplete });
const emptyBreakdowns = (): TrendBreakdowns => ({ referrers: [], pages: [], countries: [], devices: [] });

export function emptyProjectTrends(query: DashboardQuery, enabled: boolean, now = new Date()): ProjectTrendsResult {
  const dashboard = emptyDashboard(query, enabled, now);
  return {
    enabled, timezone: 'Asia/Shanghai', range: dashboard.range, previousRange: dashboard.previousRange,
    filters: query.filters, excludedProjects: dashboard.excludedProjects, comparisonComplete: dashboard.coverage.comparisonComplete,
    generatedAt: dashboard.generatedAt, traffic: emptyTraffic(), coverage: emptyCoverage(dashboard.coverage.comparisonComplete), projects: [],
  };
}

type TrendRow = {
  kind: 'project' | 'daily' | 'breakdown' | 'traffic'; project: string; displayName: string | null; description: string | null;
  date: string | null; pageViews: string | number; overflowPageViews: string | number; scopeOverflowPageViews: string | number;
  dimension: TrendDimension | null; value: string | null;
  identifiedPageViews: string | number; uniqueVisitors: string | number; previousUniqueVisitors: string | number;
};

export async function readProjectTrends(
  database: { query(sql: string, parameters?: unknown[]): Promise<TrendRow[]> },
  query: DashboardQuery,
  now = new Date(),
): Promise<ProjectTrendsResult> {
  const result = emptyProjectTrends(query, true, now);
  const today = Date.parse(beijingToday(now));
  const retentionFrom = new Date(today - 89 * DAY).toISOString().slice(0, 10);
  const retainedWhere = ['`day` BETWEEN (SELECT rangeFrom FROM bounds) AND (SELECT rangeTo FROM bounds)'];
  const detailWhere: string[] = [];
  const parameters: unknown[] = [query.from, retentionFrom, new Date(today).toISOString().slice(0, 10)];
  const projectClause = query.filters.project !== undefined
    ? '= ?'
    : `NOT IN (${result.excludedProjects.map(() => '?').join(',')})`;
  const projectParameters = query.filters.project !== undefined ? [query.filters.project] : result.excludedProjects;
  retainedWhere.push(`\`project\` ${projectClause}`);
  parameters.push(...projectParameters, result.previousRange.from < retentionFrom ? retentionFrom : result.previousRange.from, query.to);
  for (const key of DASHBOARD_FILTERS) {
    if (key !== 'project' && query.filters[key] !== undefined) {
      detailWhere.push(`\`${key}\` = ?`);
      parameters.push(query.filters[key]);
    }
  }
  parameters.push(...projectParameters);
  const breakdownBranches = Object.entries(TREND_DIMENSIONS).map(([dimension, column]) =>
    `SELECT project, '${dimension}' dimension, CONVERT(\`${column}\` USING utf8mb4) COLLATE utf8mb4_bin value, SUM(pageViews) pageViews FROM filtered WHERE day >= (SELECT currentFrom FROM bounds) GROUP BY project,\`${column}\``);

  // A single read view covers the retained directory, both periods and current filtered breakdowns.
  // Ranking is per project/dimension; quiet sites and older retained projects remain in the catalog.
  const rows = await database.query(`WITH
bounds AS (SELECT CAST(? AS DATE) AS currentFrom, CAST(? AS DATE) AS rangeFrom, CAST(? AS DATE) AS rangeTo),
localized AS (SELECT ${BEIJING_BUCKET_COLUMNS} FROM analytics_buckets WHERE day BETWEEN DATE_SUB((SELECT rangeFrom FROM bounds), INTERVAL 1 DAY) AND (SELECT rangeTo FROM bounds)),
retained AS (SELECT * FROM localized WHERE ${retainedWhere.join(' AND ')}),
first_recorded AS (SELECT project, MIN(day) firstRecordedDate FROM retained GROUP BY project),
scope AS (SELECT * FROM retained WHERE day BETWEEN ? AND ?),
filtered AS (SELECT *, ${TRAFFIC_CLASS_SQL} trafficClass FROM scope${detailWhere.length ? ` WHERE ${detailWhere.join(' AND ')}` : ''}),
scope_daily AS (SELECT project, day, SUM(IF(isOverflow = 1,pageViews,0)) scopeOverflowPageViews FROM scope GROUP BY project,day),
filtered_daily AS (SELECT project, day, SUM(pageViews) pageViews, SUM(identifiedPageViews) identifiedPageViews, SUM(IF(isOverflow = 1,pageViews,0)) overflowPageViews FROM filtered GROUP BY project,day),
matched_visitors AS (SELECT filtered.project, filtered.day, filtered.trafficClass, visitors.visitorHash FROM filtered JOIN analytics_visitors visitors ON visitors.project = filtered.project AND visitors.day = filtered.utcDay AND visitors.bucketHash = filtered.bucketHash),
traffic_pv AS (SELECT project,trafficClass,SUM(pageViews) pageViews,SUM(identifiedPageViews) identifiedPageViews FROM filtered WHERE day >= (SELECT currentFrom FROM bounds) GROUP BY project,trafficClass),
traffic_uv AS (SELECT project,trafficClass,COUNT(DISTINCT visitorHash) uniqueVisitors FROM matched_visitors WHERE day >= (SELECT currentFrom FROM bounds) GROUP BY project,trafficClass),
visitor_daily AS (SELECT project, day, COUNT(DISTINCT visitorHash) uniqueVisitors FROM matched_visitors GROUP BY project,day),
visitor_periods AS (SELECT project, COUNT(DISTINCT IF(day >= (SELECT currentFrom FROM bounds),visitorHash,NULL)) uniqueVisitors, COUNT(DISTINCT IF(day < (SELECT currentFrom FROM bounds),visitorHash,NULL)) previousUniqueVisitors FROM matched_visitors GROUP BY project),
breakdown_counts AS (${breakdownBranches.join('\n  UNION ALL\n  ')}),
ranked_breakdowns AS (SELECT *, ROW_NUMBER() OVER (PARTITION BY project,dimension ORDER BY pageViews DESC,value ASC) rowRank FROM breakdown_counts),
catalog AS (
  SELECT CONVERT(project USING utf8mb4) COLLATE utf8mb4_bin project FROM project_runtime_configs
  UNION SELECT CONVERT(project USING utf8mb4) COLLATE utf8mb4_bin FROM build_releases
  UNION SELECT CONVERT(project USING utf8mb4) COLLATE utf8mb4_bin FROM first_recorded
)
SELECT 'project' kind, catalog.project, config.displayName, config.description,
  DATE_FORMAT(first_recorded.firstRecordedDate,'%Y-%m-%d') date, 0 pageViews, 0 overflowPageViews, 0 scopeOverflowPageViews, NULL dimension, NULL value,
  0 identifiedPageViews, COALESCE(visitor_periods.uniqueVisitors,0) uniqueVisitors, COALESCE(visitor_periods.previousUniqueVisitors,0) previousUniqueVisitors
FROM catalog LEFT JOIN project_runtime_configs config ON config.project = catalog.project
LEFT JOIN visitor_periods ON visitor_periods.project = catalog.project
LEFT JOIN first_recorded ON first_recorded.project = catalog.project WHERE catalog.project ${projectClause}
UNION ALL
SELECT 'daily', scope_daily.project, NULL, NULL, DATE_FORMAT(scope_daily.day,'%Y-%m-%d'),
  COALESCE(filtered_daily.pageViews,0), COALESCE(filtered_daily.overflowPageViews,0), scope_daily.scopeOverflowPageViews, NULL, NULL,
  COALESCE(filtered_daily.identifiedPageViews,0), COALESCE(visitor_daily.uniqueVisitors,0), 0
FROM scope_daily LEFT JOIN filtered_daily ON filtered_daily.project = scope_daily.project AND filtered_daily.day = scope_daily.day
LEFT JOIN visitor_daily ON visitor_daily.project = scope_daily.project AND visitor_daily.day = scope_daily.day
UNION ALL
SELECT 'traffic', pv.project, NULL, NULL, NULL, pv.pageViews, 0, 0, NULL, pv.trafficClass, pv.identifiedPageViews, COALESCE(uv.uniqueVisitors,0), 0 FROM traffic_pv pv LEFT JOIN traffic_uv uv ON uv.project = pv.project AND uv.trafficClass = pv.trafficClass
UNION ALL
SELECT 'breakdown', project, NULL, NULL, NULL, pageViews, 0, 0, dimension, value, 0, 0, 0 FROM ranked_breakdowns WHERE rowRank <= 5`, parameters);

  const fromTime = Date.parse(query.from);
  const previousFromTime = Date.parse(result.previousRange.from);
  const days = Math.round((Date.parse(query.to) - fromTime) / DAY) + 1;
  const projects = new Map<string, ProjectTrend>();
  for (const row of rows) {
    let project = projects.get(row.project);
    if (!project) {
      project = {
        project: row.project, displayName: null, description: null, firstRecordedDate: null, pageViews: 0, previousPageViews: 0, uniqueVisitors: 0, previousUniqueVisitors: 0, changePercent: null,
        daily: Array.from({ length: days }, (_, index) => ({ date: new Date(fromTime + index * DAY).toISOString().slice(0, 10), pageViews: 0, previousPageViews: 0, uniqueVisitors: 0, previousUniqueVisitors: 0 })),
        traffic: emptyTraffic(), coverage: emptyCoverage(result.comparisonComplete), breakdowns: emptyBreakdowns(),
      };
      projects.set(row.project, project);
    }
    if (row.kind === 'traffic') {
      if (TRAFFIC_GROUPS.includes(row.value as any)) {
        const metric = project.traffic[row.value as keyof Traffic];
        metric.pageViews = Number(row.pageViews); metric.identifiedPageViews = Number(row.identifiedPageViews); metric.uniqueVisitors = Number(row.uniqueVisitors);
      }
      continue;
    }
    if (row.kind === 'project') {
      project.displayName = row.displayName;
      project.description = row.description;
      project.firstRecordedDate = row.date;
      project.uniqueVisitors = Number(row.uniqueVisitors ?? 0);
      project.previousUniqueVisitors = Number(row.previousUniqueVisitors ?? 0);
      continue;
    }
    if (row.kind === 'breakdown') {
      if (row.dimension && row.value !== null) project.breakdowns[row.dimension].push({ value: row.value, pageViews: Number(row.pageViews) });
      continue;
    }
    if (!row.date) continue;
    const isCurrent = row.date >= query.from;
    const index = Math.round((Date.parse(row.date) - (isCurrent ? fromTime : previousFromTime)) / DAY);
    if (!project.daily[index]) continue;
    const count = Number(row.pageViews);
    const identified = Number(row.identifiedPageViews ?? 0);
    const uniqueVisitors = measuredUniqueVisitors(count, identified, Number(row.uniqueVisitors ?? 0));
    if (isCurrent) {
      project.daily[index].pageViews = count;
      project.daily[index].uniqueVisitors = uniqueVisitors;
      project.pageViews += count;
      project.coverage.identifiedPageViews += identified;
      project.coverage.overflowPageViews += Number(row.overflowPageViews);
      project.coverage.scopeOverflowPageViews += Number(row.scopeOverflowPageViews);
    } else {
      project.daily[index].previousPageViews = count;
      project.daily[index].previousUniqueVisitors = uniqueVisitors;
      project.previousPageViews += count;
      project.coverage.previousIdentifiedPageViews += identified;
    }
  }
  for (const project of projects.values()) {
    for (const group of TRAFFIC_GROUPS) {
      result.traffic[group].pageViews += project.traffic[group].pageViews;
      result.traffic[group].identifiedPageViews += project.traffic[group].identifiedPageViews;
      result.traffic[group].uniqueVisitors! += project.traffic[group].uniqueVisitors ?? 0;
    }
    finishTraffic(project.traffic);
    project.uniqueVisitors = measuredUniqueVisitors(project.pageViews, project.coverage.identifiedPageViews, project.uniqueVisitors ?? 0);
    project.previousUniqueVisitors = measuredUniqueVisitors(project.previousPageViews, project.coverage.previousIdentifiedPageViews, project.previousUniqueVisitors ?? 0);
    project.coverage.uvComplete = project.coverage.identifiedPageViews === project.pageViews;
    project.coverage.previousUvComplete = result.comparisonComplete && project.coverage.previousIdentifiedPageViews === project.previousPageViews;
    for (const items of Object.values(project.breakdowns)) items.sort((a, b) => b.pageViews - a.pageViews || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
    if (result.comparisonComplete && project.previousPageViews > 0) {
      project.changePercent = (project.pageViews - project.previousPageViews) / project.previousPageViews * 100;
    }
    result.coverage.overflowPageViews += project.coverage.overflowPageViews;
    result.coverage.scopeOverflowPageViews += project.coverage.scopeOverflowPageViews;
    result.coverage.identifiedPageViews += project.coverage.identifiedPageViews;
    result.coverage.previousIdentifiedPageViews += project.coverage.previousIdentifiedPageViews;
  }
  finishTraffic(result.traffic);
  result.coverage.uvComplete = [...projects.values()].every(project => project.coverage.uvComplete);
  result.coverage.previousUvComplete = result.comparisonComplete && [...projects.values()].every(project => project.coverage.previousUvComplete);
  result.projects = [...projects.values()].sort((a, b) => a.project < b.project ? -1 : a.project > b.project ? 1 : 0);
  return result;
}
