import { numberFormatter } from '../../i18n/locale';
const count = numberFormatter();

export function uvValue(value: number | null | undefined, complete?: boolean) {
  if (value == null) return '—';
  return `${complete === true || value === 0 ? '' : '≥'}${count.format(value)}`;
}

export function uvCoverage(identifiedPageViews: number | undefined, pageViews: number) {
  if (identifiedPageViews == null) return '历史记录暂无 UV 数据';
  if (pageViews === 0) return '当前范围尚无访问记录';
  const percent = Math.min(100, identifiedPageViews / pageViews * 100);
  const rounded = Number(percent.toFixed(1));
  const label = percent > 0 && rounded === 0 ? '<0.1' : percent < 100 && rounded === 100 ? '>99.9' : String(rounded);
  return `${label}% 的 PV 支持去重`;
}

export function distributionValue(row: AnalyticsCount, metric: AnalyticsBreakdownMetric): number | null {
  return metric === 'uv' ? row.uniqueVisitors ?? null : row.pageViews;
}

export function distributionLabel(row: AnalyticsCount, metric: AnalyticsBreakdownMetric) {
  return metric === 'uv' ? uvValue(row.uniqueVisitors, row.uvComplete) : count.format(row.pageViews);
}

export function distributionShare(row: AnalyticsCount, metric: AnalyticsBreakdownMetric, total: number, totalComplete: boolean) {
  const value = distributionValue(row, metric);
  if (value === null || (metric === 'uv' && (!totalComplete || row.uvComplete !== true))) return null;
  return total > 0 ? value / total * 100 : 0;
}
import type { AnalyticsBreakdownMetric, AnalyticsCount } from '../../types';
