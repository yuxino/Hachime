import { useQuery } from '@tanstack/react-query';
import { AlertCircle, Activity, RefreshCw } from 'lucide-react';
import { getAnalyticsQuality } from '../../utils/api';
import { rangeForDays } from '../analytics/analytics-model';
import { StatusBadge } from '../../components/ui/StatusBadge';

function formatDuration(ms: number | null) {
  if (ms == null) return '—';
  if (ms < 1000) return `${ms}ms`;
  const sec = Math.round(ms / 1000);
  return sec < 60 ? `${sec}s` : `${Math.floor(sec / 60)}m ${sec % 60}s`;
}

function formatVital(metric: 'ttfb' | 'fcp' | 'lcp' | 'cls' | 'inp', value: number | null) {
  if (value == null) return '—';
  if (metric === 'cls') return value.toFixed(3);
  return value >= 1000 ? `${(value / 1000).toFixed(2)}s` : `${Math.round(value)}ms`;
}

export function VersionTelemetryPanel({
  project,
  version,
}: {
  project: string;
  version: number;
}) {
  const range = rangeForDays(30);
  const query = useQuery({
    queryKey: ['analytics-version-quality', project, version, range.from, range.to],
    queryFn: ({ signal }) => getAnalyticsQuality({ project, from: range.from, to: range.to }, { releaseVersion: version }, signal),
    retry: false,
    staleTime: 60_000,
  });

  if (query.isLoading) {
    return (
      <section className="rounded-xl border border-edge/15 bg-panel p-6 text-xs text-ink-tertiary">
        正在加载 v{version} 的近 30 天线上表现…
      </section>
    );
  }

  if (query.isError) {
    return (
      <section className="rounded-xl border border-edge/15 bg-panel p-6">
        <p className="text-sm font-medium text-ink">暂无法读取版本表现</p>
        <p className="mt-1 text-xs text-ink-secondary">
          {query.error instanceof Error ? query.error.message : '请确认服务端已启用新版体验统计。'}
        </p>
        <button type="button" onClick={() => void query.refetch()} className="mofu-btn-ghost mt-4 h-9 px-3 text-xs">
          <RefreshCw className="h-3.5 w-3.5" />重试
        </button>
      </section>
    );
  }

  const data = query.data;
  if (!data || !data.enabled) {
    return (
      <section className="rounded-xl border border-edge/15 bg-panel p-6 text-xs text-ink-secondary">
        当前未开启访问统计，开启后可在此查看 v{version} 的停留、加载性能与前端报错。
      </section>
    );
  }

  const hasData = data.engagement.pageViews > 0 || data.errors.length > 0;

  return (
    <section aria-label={`v${version} 线上表现`} className="space-y-4 overflow-y-auto rounded-xl border border-edge/15 bg-panel p-5">
      <header className="flex flex-wrap items-center justify-between gap-2 border-b border-edge/10 pb-3">
        <div>
          <h3 className="text-sm font-semibold text-ink">v{version} 近 30 天线上表现</h3>
          <p className="mt-0.5 text-xs text-ink-tertiary">仅统计命中该版本时的访问体验与前端运行时异常</p>
        </div>
        <button type="button" onClick={() => void query.refetch()} disabled={query.isFetching} aria-label="刷新版本表现" className="mofu-icon-button">
          <RefreshCw className={`h-3.5 w-3.5 ${query.isFetching ? 'animate-spin' : ''}`} />
        </button>
      </header>

      {!hasData ? (
        <div className="py-8 text-center">
          <Activity className="mx-auto h-6 w-6 text-ink/25" />
          <p className="mt-2.5 text-sm font-medium text-ink-secondary">v{version} 尚无采样数据</p>
          <p className="mt-1 text-xs text-ink-tertiary">该版本上线、开启灰度或被访问后，停留、Web Vitals 与异常会自动汇总于此。</p>
        </div>
      ) : (
        <>
          <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            <div className="rounded-lg border border-edge/10 bg-canvas p-3">
              <dt className="text-[11px] text-ink-tertiary">版本访问 (PV)</dt>
              <dd className="mt-1 font-mono text-lg font-semibold tabular-nums">{data.engagement.pageViews.toLocaleString('zh-CN')}</dd>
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
            <h4 className="mb-2 text-xs font-semibold text-ink-secondary">Core Web Vitals（P75）</h4>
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
                      {item.samples > 0 ? `达标 ${item.goodRate ?? 0}% · ${item.samples} 样本` : '暂无样本'}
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
                {data.errors.length} 类异常
              </StatusBadge>
            </div>
            {data.errors.length === 0 ? (
              <p className="rounded-lg border border-edge/10 px-3 py-4 text-xs text-ink-tertiary">
                未检测到该版本的前端运行时异常。
              </p>
            ) : (
              <div className="divide-y divide-edge/10 rounded-lg border border-edge/15">
                {data.errors.slice(0, 10).map((err) => (
                  <div key={err.fingerprint} className="flex items-start justify-between gap-3 px-3 py-2.5 text-xs">
                    <div className="min-w-0">
                      <p className="flex items-center gap-1.5 font-medium text-danger-text">
                        <AlertCircle className="h-3.5 w-3.5 shrink-0" />
                        <span className="truncate">{err.errorName}: {err.errorMessage}</span>
                      </p>
                      <p className="mt-1 truncate font-mono text-[11px] text-ink-tertiary">
                        {err.samplePath}{err.sourcePath ? ` · ${err.sourcePath}:${err.line}` : ''}
                      </p>
                    </div>
                    <div className="shrink-0 text-right font-mono tabular-nums text-ink-secondary">
                      <div>{err.occurrences} 次</div>
                      <div className="text-[10px] text-ink-tertiary">{err.affectedSessions} 会话</div>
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
