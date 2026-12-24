import { useQuery } from '@tanstack/react-query';
import { ChevronDown, RefreshCw } from 'lucide-react';
import { useId, useState } from 'react';
import { locale, useLocale } from '../../i18n/locale';
import type { AnalyticsReleaseComparisonReport, AnalyticsReleaseVariantMetrics, ProjectAnalyticsConfig } from '../../types';
import { getAnalyticsReleaseComparison } from '../../utils/api';
import { formatDuration, formatVital, utcRangeForDays } from '../analytics/telemetry-model';
import { TelemetryNotice } from '../analytics/TelemetryNotice';
import { StatusBadge } from '../../components/ui/StatusBadge';

type Variant = AnalyticsReleaseVariantMetrics;
type Metric = { name: string; value: (variant: Variant) => string };

function count(value?: number | null) {
  return value == null ? '—' : value.toLocaleString(locale());
}

function rate(variant: Variant) {
  return variant.pageViews > 0 && Number.isFinite(variant.errorRate) ? variant.errorRate : null;
}

function metrics(config: ProjectAnalyticsConfig | undefined, showEngagement: boolean): Metric[] {
  const rows: Metric[] = [{ name: '浏览量 (PV)', value: item => count(item.pageViews) }];
  if (config?.collectErrors !== false) rows.push(
    { name: 'JS 异常次数', value: item => item.pageViews || item.errorOccurrences ? count(item.errorOccurrences) : '—' },
    { name: '每 100 PV 异常次数', value: item => count(rate(item)) },
  );
  if (config?.collectVitals !== false) rows.push(
    { name: 'P75 LCP', value: item => formatVital('lcp', item.vitals?.lcpP75) },
    { name: 'P75 INP', value: item => formatVital('inp', item.vitals?.inpP75) },
  );
  if (showEngagement && config?.collectEngagement !== false) rows.push(
    { name: '参与度样本', value: item => count(item.engagementSamples) },
    { name: '平均停留', value: item => formatDuration(item.avgActiveDurationMs) },
    { name: '阅读深度', value: item => item.avgScrollDepth == null ? '—' : count(item.avgScrollDepth) + '%' },
    { name: '跳出率', value: item => item.bounceRate == null ? '—' : count(item.bounceRate) + '%' },
  );
  return rows;
}

function observation(data: AnalyticsReleaseComparisonReport, active: boolean, collectErrors: boolean) {
  if (!active) return { message: '当前未分流。这些历史数据仅供回顾，重新开始后请刷新对比。' };
  if (!collectErrors) return { message: '未开启 JS 异常采集。请在项目设置的「数据采集开关」中核对配置。' };
  const stable = rate(data.stable);
  const candidate = rate(data.candidate);
  if (stable == null || candidate == null) {
    return { message: '缺少浏览量或异常率，暂时无法比较。请核对分流与采集设置，两组都有实际访问后再刷新。预览不计入。' };
  }
  if (candidate > stable) {
    return { warning: true, message: '候选版本检测到高于稳定版的 JS 异常率。先在「统计 → 体验与质量」核查报错，再决定是否放量。' };
  }
  return { message: '放量前请核对两组的浏览量和性能。少量样本或零报错都不能证明版本稳定。' };
}

export function RolloutComparisonCard({
  project,
  stableVersion,
  candidateVersion,
  stableLabel,
  candidateLabel,
  initialData,
  analyticsConfig,
  rolloutActive = true,
}: {
  project: string;
  stableVersion?: number | null;
  candidateVersion?: number | null;
  stableLabel?: string;
  candidateLabel?: string;
  initialData?: AnalyticsReleaseComparisonReport;
  analyticsConfig?: ProjectAnalyticsConfig;
  rolloutActive?: boolean;
}) {
  useLocale();
  const tableId = useId();
  const [showEngagement, setShowEngagement] = useState(false);
  const range = initialData?.range ?? utcRangeForDays(7);
  // Omitting either version would aggregate older cohorts into today's comparison.
  const paired = Boolean(project) && stableVersion != null && candidateVersion != null &&
    stableVersion > 0 && candidateVersion > 0 && stableVersion !== candidateVersion;
  const query = useQuery({
    queryKey: ['analytics-release-comparison', project, range.from, range.to, stableVersion ?? null, candidateVersion ?? null],
    queryFn: ({ signal }) => getAnalyticsReleaseComparison(project, range, { stableVersion, candidateVersion }, signal),
    enabled: !initialData && paired && analyticsConfig?.enabled !== false,
    retry: false,
    staleTime: 60_000,
  });

  if (!paired) return null;
  if (analyticsConfig?.enabled === false) {
    return <p role="status" className="text-sm text-ink-secondary">
      项目未开启数据采集。要比较两个版本，请先在项目设置中启用采集。
    </p>;
  }
  const data = initialData ?? query.data;
  const mismatch = data?.enabled && (data.timezone !== 'UTC' || data.project !== project ||
    data.range.from !== range.from || data.range.to !== range.to ||
    data.stable.version !== stableVersion || data.stable.variant !== 'stable' ||
    data.candidate.version !== candidateVersion || data.candidate.variant !== 'candidate');
  if (query.isError || data?.unavailableReason === 'schema' || mismatch) {
    return <TelemetryNotice title="灰度版本质量对比" error={query.error} mismatch={mismatch}
      schema={data?.unavailableReason === 'schema'} retry={initialData ? undefined : () => void query.refetch()} />;
  }
  if (data && !data.enabled) {
    return <p role="status" className="text-sm text-ink-secondary">服务端统计未启用。请联系管理员核对配置后再查看版本对比。</p>;
  }
  const guidance = data && observation(data, rolloutActive, analyticsConfig?.collectErrors !== false);
  const generated = data?.generatedAt && Date.parse(data.generatedAt);
  const updated = generated && Number.isFinite(generated) ? new Date(generated).toISOString() : null;
  return (
    <section aria-label="灰度版本质量对比" className="min-w-0">
      <header className="flex items-center justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-ink">近 7 天线上质量对比</h3>
          <p className="mt-0.5 text-xs leading-5 text-ink-secondary">
            UTC {range.from} – {range.to}
            {updated?.startsWith(range.to) && <time dateTime={updated}> {updated.slice(11, 16)}</time>}
          </p>
        </div>
        {!initialData && (
          <button type="button" onClick={() => void query.refetch()} disabled={query.isFetching}
            aria-label="刷新灰度质量对比" className="mofu-icon-button min-h-11 min-w-11">
            <RefreshCw aria-hidden="true" className={`h-4 w-4 ${query.isFetching ? 'motion-safe:animate-spin' : ''}`} />
          </button>
        )}
      </header>

      {!data || !guidance ? <p role="status" className="py-4 text-xs text-ink-secondary">正在读取稳定版与候选版的体验指标…</p> : <>
        {!guidance.warning ? <p role="status" className="mt-2 text-xs leading-5 text-ink-secondary">{guidance.message}</p> :
          <div role="alert" className="mt-2 flex flex-wrap items-center gap-2 text-xs leading-5 text-danger-text">
            <StatusBadge tone="danger" dot>异常偏高</StatusBadge>
            <span className="min-w-[12rem] flex-1">{guidance.message}</span>
          </div>}
        <table id={tableId} aria-label="按版本和灰度分组统计" className="mt-3 w-full table-fixed text-xs leading-5 [overflow-wrap:anywhere]">
          <thead>
            <tr className="bg-canvas/70">
              <th scope="col" className="w-[36%] rounded-l-lg px-2 py-2 text-left font-medium text-ink-secondary">指标</th>
              <th scope="col" className="px-2 py-2 text-right font-semibold text-ink">
                线上稳定版
                <span className="block font-mono font-normal text-ink-secondary">{stableLabel ?? `v${stableVersion}`}</span>
              </th>
              <th scope="col" className="rounded-r-lg px-2 py-2 text-right font-semibold text-ink">
                灰度候选版
                <span className="block font-mono font-normal text-ink-secondary">{candidateLabel ?? `v${candidateVersion}`}</span>
              </th>
            </tr>
          </thead>
          <tbody className="divide-y divide-edge/10">
            {metrics(analyticsConfig, showEngagement).map(({ name, value }) => (
              <tr key={name}>
                <th scope="row" className="px-2 py-1.5 text-left font-normal text-ink-secondary">{name}</th>
                <td className="px-2 py-1.5 text-right font-mono tabular-nums text-ink">{value(data.stable)}</td>
                <td className="px-2 py-1.5 text-right font-mono tabular-nums text-ink">{value(data.candidate)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        <div className="mt-1 flex flex-wrap items-center gap-x-2 border-t border-edge/10 pt-1">
          <p className="min-w-[12rem] flex-1 text-xs leading-5 text-ink-secondary">按版本和灰度分组汇总，可能包含调整比例前的访问。</p>
          {analyticsConfig?.collectEngagement !== false &&
            <button type="button" aria-expanded={showEngagement} aria-controls={tableId}
              className="mofu-btn-ghost min-h-11 px-2.5 text-xs" onClick={() => setShowEngagement(value => !value)}>
              参与度详情
              <ChevronDown aria-hidden="true" className={`h-3.5 w-3.5 ${showEngagement ? 'rotate-180' : ''}`} />
            </button>}
        </div>
      </>}
    </section>
  );
}
