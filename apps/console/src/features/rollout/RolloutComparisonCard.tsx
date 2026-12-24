import { locale } from '../../i18n/locale';
import { useQuery } from '@tanstack/react-query';
import { AlertTriangle, RefreshCw } from 'lucide-react';
import type { AnalyticsReleaseComparisonReport, AnalyticsReleaseVariantMetrics } from '../../types';
import { getAnalyticsReleaseComparison } from '../../utils/api';
import { formatDuration, utcRangeForDays } from '../analytics/telemetry-model';
import { TelemetryNotice } from '../analytics/TelemetryNotice';
import { StatusBadge } from '../../components/ui/StatusBadge';

function formatMs(ms: number | null) {
  if (ms == null) return '—';
  return ms >= 1000 ? `${(ms / 1000).toFixed(2)}s` : `${Math.round(ms)}ms`;
}

function formatRate(rate: number | null) {
  return rate == null ? '—' : `${rate}%`;
}

function VariantColumn({
  title,
  label,
  metrics,
  highlightWarning = false,
}: {
  title: string;
  label?: string;
  metrics: AnalyticsReleaseVariantMetrics;
  highlightWarning?: boolean;
}) {
  return (
    <div className="min-w-0 space-y-3 p-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex items-center gap-2">
          <span className="text-xs font-semibold text-ink">{title}</span>
          {metrics.version != null ? (
            <span className="break-all font-mono text-xs text-ink-tertiary">{label ?? `v${metrics.version}`}</span>
          ) : null}
        </div>
        {highlightWarning ? (
          <div className="flex flex-wrap items-center gap-2 text-xs tabular-nums">
            <span>{metrics.pageViews.toLocaleString(locale())} PV</span>
            <StatusBadge tone="danger" dot>异常偏高</StatusBadge>
          </div>
        ) : metrics.pageViews > 0 ? (
          <StatusBadge tone="neutral">{metrics.pageViews.toLocaleString(locale())} PV</StatusBadge>
        ) : (
          <StatusBadge tone="neutral">{metrics.errorOccurrences ? '暂无浏览量' : '暂无样本'}</StatusBadge>
        )}
      </div>

      <dl className="grid grid-cols-2 gap-x-4 gap-y-3 text-xs sm:grid-cols-3">
        <div>
          <dt className="text-ink-tertiary">平均停留</dt>
          <dd className="mt-0.5 font-mono text-sm font-medium tabular-nums text-ink">
            {formatDuration(metrics.avgActiveDurationMs)}
          </dd>
        </div>
        <div>
          <dt className="text-ink-tertiary">阅读深度</dt>
          <dd className="mt-0.5 font-mono text-sm font-medium tabular-nums text-ink">
            {metrics.avgScrollDepth != null ? `${metrics.avgScrollDepth}%` : '—'}
          </dd>
        </div>
        <div>
          <dt className="text-ink-tertiary">跳出率</dt>
          <dd className="mt-0.5 font-mono text-sm font-medium tabular-nums text-ink">
            {formatRate(metrics.bounceRate)}
          </dd>
        </div>
        <div>
          <dt className="text-ink-tertiary">P75 LCP</dt>
          <dd className="mt-0.5 font-mono text-sm font-medium tabular-nums text-ink">
            {formatMs(metrics.vitals?.lcpP75 ?? null)}
          </dd>
        </div>
        <div>
          <dt className="text-ink-tertiary">P75 INP</dt>
          <dd className="mt-0.5 font-mono text-sm font-medium tabular-nums text-ink">
            {formatMs(metrics.vitals?.inpP75 ?? null)}
          </dd>
        </div>
        <div>
          <dt className="text-ink-tertiary">JS 异常</dt>
          <dd className={`mt-0.5 font-mono text-sm font-medium tabular-nums ${metrics.errorOccurrences > 0 ? 'text-danger-text' : 'text-ink'}`}>
            {metrics.pageViews === 0 && metrics.errorOccurrences === 0 ? '—' : metrics.errorOccurrences}
            {metrics.errorRate != null && metrics.errorOccurrences > 0 ? (
              <span className="ml-1 text-[11px] font-normal">({metrics.errorRate}%)</span>
            ) : null}
          </dd>
        </div>
      </dl>
    </div>
  );
}

export function RolloutComparisonCard({
  project,
  stableVersion,
  candidateVersion,
  stableLabel,
  candidateLabel,
  initialData,
}: {
  project: string;
  stableVersion?: number | null;
  candidateVersion?: number | null;
  stableLabel?: string;
  candidateLabel?: string;
  initialData?: AnalyticsReleaseComparisonReport;
}) {
  const range = initialData?.range ?? utcRangeForDays(7);
  const query = useQuery({
    queryKey: ['analytics-release-comparison', project, range.from, range.to, stableVersion ?? null, candidateVersion ?? null],
    queryFn: ({ signal }) => getAnalyticsReleaseComparison(project, range, { stableVersion, candidateVersion }, signal),
    enabled: !initialData && Boolean(project),
    retry: false,
    staleTime: 60_000,
  });

  const data = initialData ?? query.data;
  const mismatch = data?.enabled && (data.timezone !== 'UTC' || data.project !== project ||
    data.range.from !== range.from || data.range.to !== range.to ||
    (stableVersion != null && data.stable.version !== stableVersion) ||
    (candidateVersion != null && data.candidate.version !== candidateVersion));
  if (query.isError || (data && !data.enabled) || mismatch) {
    return <TelemetryNotice title="灰度版本质量对比" error={query.error} mismatch={mismatch}
      schema={data?.unavailableReason === 'schema'} retry={initialData ? undefined : () => void query.refetch()} />;
  }
  const stableRate = data && data.stable.pageViews > 0 ? data.stable.errorRate : null;
  const candidateRate = data && data.candidate.pageViews > 0 ? data.candidate.errorRate : null;
  const comparable = stableRate != null && candidateRate != null;
  const candidateErrorWarning = comparable && candidateRate > stableRate;

  return (
    <section
      aria-label="灰度版本质量对比"
      className="rounded-xl border border-edge/15 bg-panel"
    >
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-edge/10 px-4 py-3">
        <div>
          <h3 className="text-sm font-semibold text-ink">近 7 天线上质量对比</h3>
          <p className="mt-0.5 text-xs text-ink-tertiary">
            UTC {range.from} 至 {range.to}，按灰度分组及指定版本统计。异常率为每 100 PV 的异常次数。
          </p>
        </div>
        {!initialData ? (
          <button
            type="button"
            onClick={() => void query.refetch()}
            disabled={query.isFetching}
            aria-label="刷新灰度质量对比"
            className="mofu-icon-button"
          >
            <RefreshCw className={`h-3.5 w-3.5 ${query.isFetching ? 'animate-spin' : ''}`} />
          </button>
        ) : null}
      </header>

      {data && !comparable && <p className="border-b border-edge/10 px-4 py-2 text-xs text-ink-secondary" role="status">
        至少一组缺少浏览量或异常率，暂时无法比较。
      </p>}
      {candidateErrorWarning ? (
        <div role="alert" className="flex items-start gap-2 border-b border-danger/20 bg-danger/5 px-4 py-2.5 text-xs text-danger-text">
          <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
          <span>候选版本检测到高于稳定版的 JS 异常率，建议在“统计 → 体验与质量”核查具体报错后再决定是否全量上线。</span>
        </div>
      ) : null}

      {query.isLoading && !data ? (
        <p className="px-4 py-6 text-xs text-ink-tertiary">正在读取稳定版与候选版的体验指标…</p>
      ) : data ? (
        <div className="grid divide-y divide-edge/10 md:grid-cols-2 md:divide-x md:divide-y-0">
          <VariantColumn title="线上稳定版" label={stableVersion == null ? undefined : stableLabel} metrics={data.stable} />
          <VariantColumn title="灰度候选版" label={candidateVersion == null ? undefined : candidateLabel} metrics={data.candidate} highlightWarning={candidateErrorWarning} />
        </div>
      ) : null}
    </section>
  );
}
