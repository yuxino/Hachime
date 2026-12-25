import { locale } from '../../i18n/locale';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, Gauge } from 'lucide-react';
import type { AnalyticsDashboardFilters } from '../../types';
import { getAnalyticsQuality } from '../../utils/api';
import { StatusBadge } from '../../components/ui/StatusBadge';

import { dashboardMatchesFilters } from './analytics-model';
import { engagementDefinition, formatDuration, formatVital, hasQualitySamples, telemetryScopeNotice } from './telemetry-model';
import { TelemetryNotice } from './TelemetryNotice';

const VIEWPORT_LABELS: Record<string, string> = {
  xs: '手机窄屏 (<640px)',
  sm: '平板 / 大手机 (640–1023px)',
  md: '笔记本 (1024–1439px)',
  lg: '桌面宽屏 (≥1440px)',
};

const SCHEME_LABELS: Record<string, string> = {
  light: '浅色偏好',
  dark: '深色偏好',
};

export function AnalyticsQualityPanel({
  filters,
}: {
  filters: AnalyticsDashboardFilters;
}) {
  const notice = telemetryScopeNotice('quality', filters);
  const query = useQuery({
    enabled: !notice,
    queryKey: ['analytics-quality', filters],
    queryFn: ({ signal }) => getAnalyticsQuality(filters, {}, signal),
    retry: false,
    staleTime: 60_000,
  });

  if (notice) return <p className="analytics-notice my-4" role="status">{notice}</p>;
  if (query.isLoading) {
    return <p className="py-10 text-xs text-ink-tertiary">正在加载参与度、Web Vitals 与线上异常报告…</p>;
  }

  const data = query.data;
  const mismatch = data?.enabled && (data.timezone !== 'UTC' || !dashboardMatchesFilters(data, filters));
  if (query.isError || !data?.enabled || mismatch) {
    return <TelemetryNotice title="体验与质量" error={query.error} mismatch={mismatch}
      schema={data?.unavailableReason === 'schema'} retry={() => void query.refetch()} />;
  }
  const errorNotice = filters.path || filters.device
    ? '异常报告不支持按页面或设备筛选。移除这些条件后可查看项目异常。'
    : data.errorsUnavailable ? '当前筛选条件下无法单独统计异常。' : null;
  if (!hasQualitySamples(data) && (errorNotice || !data.errors.length)) {
    return <p role="status" className="analytics-notice my-4">所选 UTC 日期内暂无体验样本。请检查项目采集设置或调整日期。{errorNotice}</p>;
  }

  return (
    <div className="space-y-5 py-4" aria-label="体验与质量报告">
      <p className="text-xs leading-5 text-ink-secondary">按 UTC 自然日汇总，北京时间每天 08:00 换日。{engagementDefinition()}</p>
      <section aria-label="页面参与度">
        <header className="mb-2.5 flex items-center justify-between gap-2">
          <h2 className="text-sm font-semibold text-ink">阅读参与度</h2>
          <span className="font-mono text-[11px] text-ink-tertiary">{data.engagement.engagementSamples.toLocaleString(locale())} 条样本</span>
        </header>
        <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-4">
          <div className="rounded-xl border border-edge/10 bg-canvas/55 px-3.5 py-3">
            <dt className="text-[11px] text-ink-tertiary">平均活跃停留</dt>
            <dd className="mt-1 font-mono text-xl font-semibold tabular-nums text-ink">
              {formatDuration(data.engagement.avgActiveDurationMs)}
            </dd>
          </div>
          <div className="rounded-xl border border-edge/10 bg-canvas/55 px-3.5 py-3">
            <dt className="text-[11px] text-ink-tertiary">平均阅读深度</dt>
            <dd className="mt-1 font-mono text-xl font-semibold tabular-nums text-ink">
              {data.engagement.avgScrollDepth != null ? `${data.engagement.avgScrollDepth}%` : '—'}
            </dd>
          </div>
          <div className="rounded-xl border border-edge/10 bg-canvas/55 px-3.5 py-3">
            <dt className="text-[11px] text-ink-tertiary">滚动 ≥50% / ≥90%</dt>
            <dd className="mt-1 font-mono text-lg font-semibold tabular-nums text-ink">
              {data.engagement.scroll50Rate != null ? `${data.engagement.scroll50Rate}%` : '—'}
              <span className="mx-1 text-ink-tertiary">/</span>
              {data.engagement.scroll90Rate != null ? `${data.engagement.scroll90Rate}%` : '—'}
            </dd>
          </div>
          <div className="rounded-xl border border-edge/10 bg-canvas/55 px-3.5 py-3">
            <dt className="text-[11px] text-ink-tertiary">跳出率</dt>
            <dd className="mt-1 font-mono text-xl font-semibold tabular-nums text-ink">
              {data.engagement.bounceRate != null ? `${data.engagement.bounceRate}%` : '—'}
            </dd>
          </div>
        </dl>
      </section>

      <section aria-label="Core Web Vitals">
        <header className="mb-2.5 flex items-center gap-1.5">
          <Gauge className="h-3.5 w-3.5 text-ink-tertiary" aria-hidden="true" />
          <h2 className="text-sm font-semibold text-ink">Web Vitals（P75）</h2>
        </header>
        <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-3 lg:grid-cols-5">
          {(['ttfb', 'fcp', 'lcp', 'cls', 'inp'] as const).map((metric) => {
            const item = data.vitals[metric];
            const lowGood = item.goodRate != null && item.goodRate < 75;
            return (
              <div key={metric} className="rounded-xl border border-edge/10 bg-canvas/55 px-3.5 py-3">
                <div className="flex items-center justify-between">
                  <dt className="text-xs font-semibold uppercase text-ink-secondary">{metric}</dt>
                  {item.samples > 0 && item.goodRate != null ? (
                    <StatusBadge tone={lowGood ? 'warning' : 'neutral'}>
                      达标 {item.goodRate}%
                    </StatusBadge>
                  ) : null}
                </div>
                <dd className="mt-1.5 font-mono text-xl font-semibold tabular-nums text-ink">
                  {formatVital(metric, item.p75)}
                </dd>
                <p className="mt-0.5 font-mono text-[10px] text-ink-tertiary">
                  P50 {formatVital(metric, item.p50)} · P95 {formatVital(metric, item.p95)} · {item.samples} 份样本
                </p>
              </div>
            );
          })}
        </dl>
      </section>

      {data.pages.length > 0 ? (
        <section aria-label="各页面参与度与加载速度">
          <h2 className="mb-3 text-sm font-semibold text-ink">页面体验明细</h2>
          <div className="overflow-x-auto rounded-xl border border-edge/15 bg-panel">
            <table className="w-full text-left text-xs">
              <thead>
                <tr className="border-b border-edge/15 text-[11px] text-ink-tertiary">
                  <th className="px-4 py-2.5 font-normal">页面路径</th>
                  <th className="px-4 py-2.5 text-right font-normal">PV</th>
                  <th className="px-4 py-2.5 text-right font-normal">平均停留</th>
                  <th className="px-4 py-2.5 text-right font-normal">阅读深度</th>
                  <th className="px-4 py-2.5 text-right font-normal">跳出率</th>
                  <th className="px-4 py-2.5 text-right font-normal">P75 LCP</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-edge/10">
                {data.pages.slice(0, 20).map((page) => (
                  <tr key={page.path} className="hover:bg-canvas/70">
                    <td className="max-w-xs truncate px-4 py-2.5 font-mono text-ink" title={page.path}>{page.path}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums">{page.pageViews.toLocaleString(locale())}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-ink-secondary">{formatDuration(page.avgActiveDurationMs)}</td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-ink-secondary">
                      {page.avgScrollDepth != null ? `${page.avgScrollDepth}%` : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-ink-secondary">
                      {page.bounceRate != null ? `${page.bounceRate}%` : '—'}
                    </td>
                    <td className="px-4 py-2.5 text-right font-mono tabular-nums text-ink-secondary">
                      {formatVital('lcp', page.lcpP75)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </section>
      ) : null}

      {(data.viewports.length > 0 || data.colorSchemes.length > 0) ? (
        <section className="grid gap-6 md:grid-cols-2" aria-label="视口与色彩偏好">
          <div className="rounded-xl border border-edge/15 bg-panel p-4">
            <h3 className="mb-3 text-xs font-semibold text-ink">视口宽度分布</h3>
            <div className="space-y-2 text-xs">
              {data.viewports.map((item) => (
                <div key={item.bucket} className="flex items-center justify-between gap-2">
                  <span className="text-ink-secondary">{VIEWPORT_LABELS[item.bucket] || item.bucket}</span>
                  <span className="font-mono tabular-nums text-ink">{item.pageViews.toLocaleString(locale())} PV</span>
                </div>
              ))}
            </div>
          </div>
          <div className="rounded-xl border border-edge/15 bg-panel p-4">
            <h3 className="mb-3 text-xs font-semibold text-ink">系统深浅色偏好</h3>
            <div className="space-y-2 text-xs">
              {data.colorSchemes.map((item) => (
                <div key={item.scheme} className="flex items-center justify-between gap-2">
                  <span className="text-ink-secondary">{SCHEME_LABELS[item.scheme] || item.scheme}</span>
                  <span className="font-mono tabular-nums text-ink">{item.pageViews.toLocaleString(locale())} PV</span>
                </div>
              ))}
            </div>
          </div>
        </section>
      ) : null}

      <section aria-label="前端运行时 JS 异常">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h2 className="text-sm font-semibold text-ink">前端运行时异常</h2>
            <p className="mt-0.5 text-xs text-ink-tertiary">自动去敏并按版本、灰度分组与异常指纹聚合</p>
          </div>
          {!errorNotice && <StatusBadge tone={data.errors.length > 0 ? 'danger' : 'neutral'}>
            {data.errors.length === 50 ? '前 50' : data.errors.length} 组异常
          </StatusBadge>}
        </div>
        {errorNotice ? <p className="text-xs leading-5 text-ink-secondary">{errorNotice}</p> : data.errors.length === 0 ? (
          <p className="rounded-xl border border-edge/15 bg-panel px-4 py-6 text-xs text-ink-tertiary">
            所选范围内暂无异常上报。请确认项目已开启异常采集。
          </p>
        ) : (
          <div className="divide-y divide-edge/10 rounded-xl border border-edge/15 bg-panel">
            {data.errors.map((err) => (
              <div key={`${err.project}:${err.releaseVersion}:${err.rolloutVariant}:${err.fingerprint}:${err.samplePath}`} className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 text-xs">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <AlertCircle className="h-3.5 w-3.5 shrink-0 text-danger-text" aria-hidden="true" />
                    <span className="font-semibold text-danger-text">{err.errorName}</span>
                    <span className="break-words text-ink">{err.errorMessage}</span>
                  </div>
                  <div className="mt-1.5 flex flex-wrap items-center gap-2 font-mono text-[11px] text-ink-tertiary">
                    <span>{err.project}</span>
                    {err.releaseVersion > 0 ? <span>v{err.releaseVersion}</span> : null}
                    {err.rolloutVariant ? <StatusBadge tone={err.rolloutVariant === 'candidate' ? 'warning' : 'neutral'}>{err.rolloutVariant}</StatusBadge> : null}
                    <span>{err.samplePath}</span>
                    {err.sourcePath ? <span>{err.sourcePath}:{err.line}:{err.col}</span> : null}
                  </div>
                </div>
                <div className="shrink-0 text-right font-mono tabular-nums">
                  <div className="font-semibold text-ink">{err.occurrences} 次</div>
                  <div className="text-[11px] text-ink-tertiary">{err.affectedSessions} 次页面首报</div>
                </div>
              </div>
            ))}
          </div>
        )}
      </section>
    </div>
  );
}
