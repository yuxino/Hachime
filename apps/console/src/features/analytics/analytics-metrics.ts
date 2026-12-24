import { numberFormatter } from '../../i18n/locale';
import type { AnalyticsBreakdownMetric, AnalyticsDashboard } from '../../types';
import type { AnalyticsProjectTrend, AnalyticsProjectTrends } from './project-trends-types';
import { uvValue } from './analytics-uv';

export const number = numberFormatter();
export const metricName = (metric: AnalyticsBreakdownMetric) => (metric === 'uv' ? '独立浏览器 UV' : '浏览量 PV');
type PeriodCounts = Pick<
  AnalyticsProjectTrend,
  'pageViews' | 'previousPageViews' | 'uniqueVisitors' | 'previousUniqueVisitors'
>;
type Coverage = AnalyticsProjectTrend['coverage'];

export function metricValue(
  row: { pageViews: number; uniqueVisitors?: number | null },
  metric: AnalyticsBreakdownMetric,
) {
  return metric === 'uv' ? (row.pageViews === 0 ? 0 : (row.uniqueVisitors ?? null)) : row.pageViews;
}
export function metricLabel(value: number | null | undefined, metric: AnalyticsBreakdownMetric, complete?: boolean) {
  return metric === 'uv' ? uvValue(value, complete) : value == null ? '—' : number.format(value);
}
export function metricChange(
  row: PeriodCounts,
  coverage: Coverage,
  metric: AnalyticsBreakdownMetric,
  comparisonComplete: boolean,
) {
  const current = metricValue(row, metric);
  const previous = metric === 'uv' ? (row.previousUniqueVisitors ?? null) : row.previousPageViews;
  const reason = !comparisonComplete
    ? '前期超出保留范围'
    : metric === 'uv' && (coverage?.uvComplete !== true || coverage.previousUvComplete !== true)
      ? 'UV 覆盖不完整，暂不比较'
      : current === null || previous === null
        ? '暂无可比较数据'
        : null;
  if (reason || current === null || previous === null)
    return { delta: null, percent: null, previous, label: '—', reason };
  const delta = current - previous;
  const percent = previous > 0 ? (delta / previous) * 100 : null;
  const label =
    previous === 0
      ? current > 0
        ? '新增访问'
        : '持平'
      : delta === 0
        ? '持平'
        : `${delta > 0 ? '+' : '−'}${Math.abs(percent!).toFixed(1)}%`;
  return { delta, percent, previous, label, reason: previous === 0 && current > 0 ? '前期为零，不计算涨幅' : null };
}

// Project identities are scoped to a project. Add projects, never add dates to obtain period UV.
export function summarizeProjects(data: AnalyticsProjectTrends) {
  const excluded = new Set(['mofu', ...(data.excludedProjects || [])].map((value) => value.toLowerCase()));
  const projects = data.projects.filter((project) => !excluded.has(project.project.toLowerCase()));
  const sum = (key: 'pageViews' | 'previousPageViews') => projects.reduce((total, project) => total + project[key], 0);
  const pageViews = sum('pageViews');
  const previousPageViews = sum('previousPageViews');
  const sumUv = (rows: { pv: number; uv?: number | null }[]) => {
    if (rows.every((row) => row.pv === 0)) return 0;
    const known = rows.filter((row) => row.pv > 0 && row.uv != null);
    return known.length ? known.reduce((total, row) => total + row.uv!, 0) : null;
  };
  const coverage = {
    overflowPageViews: projects.reduce((sum, project) => sum + (project.coverage?.overflowPageViews || 0), 0),
    scopeOverflowPageViews: data.coverage?.scopeOverflowPageViews || 0,
    identifiedPageViews: projects.reduce((sum, project) => sum + (project.coverage?.identifiedPageViews || 0), 0),
    previousIdentifiedPageViews: projects.reduce(
      (sum, project) => sum + (project.coverage?.previousIdentifiedPageViews || 0),
      0,
    ),
    uvComplete: projects.every((project) => project.pageViews === 0 || project.coverage?.uvComplete === true),
    previousUvComplete:
      data.comparisonComplete &&
      projects.every((project) => project.previousPageViews === 0 || project.coverage?.previousUvComplete === true),
    comparisonComplete: data.comparisonComplete,
  };
  const daily: AnalyticsDashboard['daily'] = [];
  const from = Date.parse(data.range.from),
    to = Date.parse(data.range.to);
  for (let time = from; time <= to; time += 86400000) {
    const date = new Date(time).toISOString().slice(0, 10);
    const rows = projects.map((project) => project.daily.find((day) => day.date === date));
    const current = rows.filter((day): day is NonNullable<typeof day> => day != null);
    daily.push({
      date,
      pageViews: current.reduce((sum, day) => sum + day.pageViews, 0),
      previousPageViews: current.reduce((sum, day) => sum + day.previousPageViews, 0),
      uniqueVisitors: rows.some((day) => !day)
        ? null
        : sumUv(current.map((day) => ({ pv: day.pageViews, uv: day.uniqueVisitors }))),
      previousUniqueVisitors: rows.some((day) => !day)
        ? null
        : sumUv(current.map((day) => ({ pv: day.previousPageViews, uv: day.previousUniqueVisitors }))),
    });
  }
  return {
    projects,
    daily,
    coverage,
    metrics: {
      pageViews,
      previousPageViews,
      uniqueVisitors: sumUv(projects.map((project) => ({ pv: project.pageViews, uv: project.uniqueVisitors }))),
      previousUniqueVisitors: sumUv(
        projects.map((project) => ({ pv: project.previousPageViews, uv: project.previousUniqueVisitors })),
      ),
      activeProjects: projects.filter((project) => project.pageViews > 0).length,
    },
  };
}
