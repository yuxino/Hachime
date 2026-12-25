import type { AnalyticsDashboardFilters, AnalyticsQualityReport } from '../../types';
import { DIMENSION_LABELS, FILTER_KEYS, rangeForDays } from './analytics-model';
import { validTarget } from './behavior-model';

export const engagementDefinition = () => '按参与度样本计算。跳出指只浏览一页、没有交互且前台停留不足 10 秒。';

export function utcRangeForDays(days: number) {
  return rangeForDays(days, new Date(), 'UTC');
}

export function telemetryScopeNotice(kind: 'quality' | 'acquisition', filters: AnalyticsDashboardFilters) {
  const quality = kind === 'quality';
  const supported = quality ? ['project', 'path', 'device'] : ['project', 'referrer'];
  const unsupported = FILTER_KEYS.filter(key => filters[key] && !supported.includes(key));
  if (unsupported.length) {
    return `${quality ? '体验报告' : 'UTC 渠道日报'}不支持按${unsupported.map(key => DIMENSION_LABELS[key]).join('、')}筛选。请移除这些条件后查看。`;
  }
  if (filters.from > utcRangeForDays(1).to) return '所选 UTC 日期尚未开始。北京时间每天 08:00 进入下一个统计日。';
  return null;
}

export function hasQualitySamples(report: AnalyticsQualityReport) {
  return report.engagement.pageViews > 0 || report.engagement.engagementSamples > 0 ||
    Object.values(report.vitals).some(item => item.samples > 0);
}

export function formatDuration(ms: number | null) {
  if (ms == null) return '—';
  if (ms < 1000) return `${ms}ms`;
  const sec = Math.round(ms / 1000);
  return sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

export function formatVital(metric: 'ttfb' | 'fcp' | 'lcp' | 'cls' | 'inp', value: number | null) {
  if (value == null) return '—';
  if (metric === 'cls') return value.toFixed(3);
  return value >= 1000 ? `${(value / 1000).toFixed(2)}s` : `${Math.round(value)}ms`;
}

export function referrerPage({ url, host }: { url: string; host: string }) {
  try {
    const target = new URL(url);
    if (!['http:', 'https:'].includes(target.protocol) || target.username || target.password ||
      target.host !== host.toLowerCase() || target.port) return null;
    const page = target.origin + target.pathname;
    return validTarget(page) ? page : null;
  } catch { return null; }
}
