import { locale } from '../../i18n/locale';
import { useQuery } from '@tanstack/react-query';
import { AlertCircle, Activity, RefreshCw } from 'lucide-react';
import { getAnalyticsQuality } from '../../utils/api';
import { dashboardMatchesFilters } from '../analytics/analytics-model';
import { StatusBadge } from '../../components/ui/StatusBadge';

import { engagementDefinition, formatDuration, formatVital, hasQualitySamples, utcRangeForDays } from '../analytics/telemetry-model';
import { TelemetryNotice } from '../analytics/TelemetryNotice';

export function VersionTelemetryPanel({
  project,
  version,
  label = `v${version}`,
}: {
  project: string;
  version: number;
  label?: string;
}) {
  const range = utcRangeForDays(30);
  const query = useQuery({
    queryKey: ['analytics-version-quality', project, version, range.from, range.to],
    queryFn: ({ signal }) => getAnalyticsQuality({ project, from: range.from, to: range.to }, { releaseVersion: version }, signal),
    retry: false,
    staleTime: 60_000,
  });

  if (query.isLoading) {
    return (
      <section className="rounded-xl border border-edge/15 bg-panel p-6 text-xs text-ink-tertiary">
        正在加载 {label} 的近 30 天线上表现…
      </section>
    );
  }

  const data = query.data;
  const mismatch = data?.enabled && (data.timezone !== 'UTC' || !dashboardMatchesFilters(data, { project, ...range }) ||
    data.errors.some(row => row.project !== project || row.releaseVersion !== version));
  if (query.isError || !data?.enabled || mismatch) {
    return <TelemetryNotice title={`${label} 版本表现`} error={query.error} mismatch={mismatch}
      schema={data?.unavailableReason === 'schema'} retry={() => void query.refetch()} />;
  }

  const hasData = hasQualitySamples(data) || data.errors.length > 0;

  return (
    <section aria-label={`${label} 线上表现`} className="space-y-4 overflow-y-auto rounded-xl border border-edge/15 bg-panel p-5">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-edge/10 pb-3">
        <div>
          <h3 className="text-sm font-semibold text-ink">{label} 近 30 天线上表现</h3>
          <p className="mt-0.5 text-xs text-ink-tertiary">UTC {range.from} 至 {range.to}，含该版本所有分组。{engagementDefinition()}</p>
        </div>
        <button type="button" onClick={() => void query.refetch()} disabled={query.isFetching} aria-label="刷新版本表现" className="mofu-icon-button">
          <RefreshCw className={`h-3.5 w-3.5 ${query.isFetching ? 'animate-spin' : ''}`} />
        </button>
      </header>

      {!hasData ? (
        <div className="py-8 text-center">
          <Activity className="mx-auto h-6 w-6 text-ink/25" />
          <p className="mt-2.5 text-sm font-medium text-ink-secondary">{label} 尚无采样数据</p>
          <p className="mt-1 text-xs text-ink-tertiary">该版本上线、开启灰度或被访问后，停留、Web Vitals 与异常会自动汇总于此。</p>
        </div>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border border-edge/10 bg-canvas p-3">
              <dt className="text-[11px] text-ink-tertiary">版本访问 (PV)</dt>
              <dd className="mt-1 font-mono text-lg font-semibold tabular-nums">{data.engagement.pageViews.toLocaleString(locale())}</dd>
            </div>
            <div className="rounded-lg border border-edge/10 bg-canvas p-3">
              <dt className="text-[11px] text-ink-tertiary">平均活跃停留</dt>
              <dd className="mt-1 font-mono text-lg font-semibold tabular-nums">{formatDuration(data.engagement.avgActiveDurationMs)}</dd>
            </div>
            <div className="rounded-lg border border-edge/10 bg-canvas p-3">
              <dt className="text-[11px] text-ink-tertiary">平均阅读深度</dt>
              <dd className="mt-1 font-mono text-lg font-semibold tabular-nums">
                {data.engagement.avgScrollDepth != null ? `${data.engagement.avgScrollDepth}%` : '—'}
              </dd>
            </div>
            <div className="rounded-lg border border-edge/10 bg-canvas p-3">
              <dt className="text-[11px] text-ink-tertiary">跳出率</dt>
              <dd className="mt-1 font-mono text-lg font-semibold tabular-nums">
                {data.engagement.bounceRate != null ? `${data.engagement.bounceRate}%` : '—'}
              </dd>
            </div>
          </dl>

          <div>
            <h4 className="mb-2 text-xs font-semibold text-ink-secondary">Web Vitals（P75）</h4>
            <dl className="grid grid-cols-2 gap-2.5 sm:grid-cols-5">
              {(['ttfb', 'fcp', 'lcp', 'cls', 'inp'] as const).map((metric) => {
                const item = data.vitals[metric];
                return (
                  <div key={metric} className="rounded-lg border border-edge/10 px-3 py-2.5">
                    <dt className="text-[11px] font-medium uppercase text-ink-tertiary">{metric}</dt>
                    <dd className="mt-1 font-mono text-sm font-semibold tabular-nums text-ink">
                      {formatVital(metric, item.p75)}
                    </dd>
                    <p className="mt-0.5 text-[10px] text-ink-tertiary">
                      {item.samples > 0 ? `${item.goodRate == null ? '达标率未知' : '达标 ' + item.goodRate + '%'} · ${item.samples} 样本` : '暂无样本'}
                    </p>
                  </div>
                );
              })}
            </dl>
          </div>

          <div>
            <div className="mb-2 flex items-center justify-between">
              <h4 className="text-xs font-semibold text-ink-secondary">运行时 JS 异常</h4>
              <StatusBadge tone={data.errors.length > 0 ? 'danger' : 'neutral'}>
                {data.errors.length > 10 ? '前 10' : data.errors.length} 组异常
              </StatusBadge>
            </div>
            {data.errors.length === 0 ? (
              <p className="rounded-lg border border-edge/10 px-3 py-4 text-xs text-ink-tertiary">
                该版本暂无异常上报。请确认项目已开启异常采集。
              </p>
            ) : (
              <div className="divide-y divide-edge/10 rounded-lg border border-edge/15">
                {data.errors.slice(0, 10).map((err) => (
                  <div key={`${err.rolloutVariant}:${err.fingerprint}:${err.samplePath}`} className="flex items-start justify-between gap-3 px-3 py-2.5 text-xs">
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 font-medium text-danger-text">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{err.errorName}: {err.errorMessage}</span>
                      </p>
                      <p className="mt-1 truncate font-mono text-[11px] text-ink-tertiary">
                        {err.rolloutVariant && `${err.rolloutVariant} · `}{err.samplePath}{err.sourcePath ? ` · ${err.sourcePath}:${err.line}` : ''}
                      </p>
                    </div>
                    <div className="shrink-0 text-right font-mono tabular-nums text-ink-secondary">
                      <div>{err.occurrences} 次</div>
                      <div className="text-[10px] text-ink-tertiary">{err.affectedSessions} 次页面首报</div>
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      )}
    </section>
  );
}
