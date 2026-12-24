import { useAnalyticsRefresh } from './useAnalyticsRefresh';
import { HelpTip } from '../../components/ui/HelpTip';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, RefreshCw, X } from 'lucide-react';
import type {
  AnalyticsBreakdownMetric,
  AnalyticsDashboardFilters,
  AnalyticsDimension,
  ProjectOverview,
} from '../../types';
import { ApiError } from '../../utils/api';
import { getAnalyticsSnapshot } from './analytics-snapshot';
import {
  DIMENSION_LABELS,
  FILTER_KEYS,
  analyticsPageUrl,
  analyticsReferrerUrl,
  analyticsTimestamp,
  dimensionValue,
  validateRange,
} from './analytics-model';
import {
  explorationFilters,
  type ExplorationStep,
} from './analytics-exploration';
import { AnalyticsBreakdown } from './AnalyticsBreakdown';
import { AnalyticsRelatedProjects } from './AnalyticsRelatedProjects';
import { AnalyticsTrend } from './AnalyticsTrend';
import { AnalyticsTraffic } from './AnalyticsTraffic';
import { AnalyticsBehavior } from './AnalyticsBehavior';
import { metricLabel, number, summarizeProjects } from './analytics-metrics';
import { uvCoverage } from './analytics-uv';

export function AnalyticsExplorer({
  base,
  steps,
  metric: initialMetric,
  projects,
  onSteps,
  onClose,
}: {
  base: AnalyticsDashboardFilters;
  steps: ExplorationStep[];
  metric: AnalyticsBreakdownMetric;
  projects: readonly ProjectOverview[];
  onSteps: (steps: ExplorationStep[]) => void;
  onClose: () => void;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const primary = useRef<HTMLDivElement>(null);
  const breakdowns = useRef<HTMLDivElement>(null);
  const trend = useRef<HTMLDetailsElement>(null);
  function jump(destination: 'primary' | 'breakdowns' | 'trend') {
    const node = destination === 'primary' ? primary.current : destination === 'breakdowns' ? breakdowns.current : trend.current;
    if (destination === 'trend' && trend.current) trend.current.open = true;
    node?.scrollIntoView?.({ behavior: 'instant', block: 'start' });
    node?.focus({ preventScroll: true });
  }
  const positions = useRef(new Map<string, number>());
  const [metric, setMetric] = useState(initialMetric);
  const [compare, setCompare] = useState(false);
  const scope = explorationFilters(base, steps);
  const pathKey = JSON.stringify(steps);
  const label = (dimension: ExplorationStep['dimension'], value: string) =>
    dimension === 'project'
      ? projects.find((project) => project.project === value)?.displayName ||
        value
      : dimension === 'date'
        ? value
        : dimensionValue(dimension, value, scope.country);
  const title = steps
    .map((step) => label(step.dimension, step.value))
    .join(' → ');
  const rangeError = validateRange(scope.from, scope.to);
  const query = useQuery({
    enabled: !rangeError,
    queryKey: ['analytics-exploration', scope, metric],
    queryFn: ({ signal }) => getAnalyticsSnapshot(scope, metric, signal),
    staleTime: 60_000,
    retry: false,
  });
  const relatedRefresh = useAnalyticsRefresh(scope, query.refetch);
  const refreshing = query.isFetching || relatedRefresh.isFetching;
  const denied =
    query.error instanceof ApiError && [401, 403].includes(query.error.status);
  const snapshot = denied ? undefined : query.data;
  const data = snapshot?.dashboard;
  const trends = snapshot?.trends;
  const totals = trends?.enabled ? summarizeProjects(trends) : data;
  const projectRows = trends
    ? summarizeProjects(trends).projects.filter(
        (project) =>
          project.pageViews > 0 || (compare && project.previousPageViews > 0),
      )
    : [];
  projectRows.sort(
    (a, b) =>
      (metric === 'uv'
        ? (b.uniqueVisitors ?? -1) - (a.uniqueVisitors ?? -1)
        : b.pageViews - a.pageViews) || b.pageViews - a.pageViews,
  );
  const overview = projects.find(
    (project) => project.project === scope.project,
  );
  const visit = (dimension: AnalyticsDimension, value: string) => {
    if (scope[dimension] === value || steps.length >= 12) return;
    onSteps([...steps, { dimension, value }]);
  };
  useEffect(() => {
    const opener = document.activeElement as HTMLElement | null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    const node = dialog.current;
    if (node?.showModal) node.showModal();
    else node?.setAttribute('open', '');
    node
      ?.querySelector<HTMLButtonElement>('[data-close-explorer]')
      ?.focus({ preventScroll: true });
    return () => {
      node?.close?.();
      document.body.style.overflow = previousOverflow;
      if (opener?.isConnected) opener.focus({ preventScroll: true });
    };
  }, []);
  useLayoutEffect(() => {
    const node = content.current;
    const saved = positions.current;
    if (node) node.scrollTop = saved.get(pathKey) || 0;
  }, [pathKey]);
  const common = data
    ? {
        metric,
        limit: 3,
        total:
          metric === 'uv'
            ? (data.metrics.uniqueVisitors ?? 0)
            : data.metrics.pageViews,
        totalComplete: data.coverage.uvComplete === true,
        disabled: query.isFetching || steps.length >= 12,
        onSelect: visit,
        actionLabel: '查看相关访问',
      }
    : null;
  return createPortal(
    <dialog
      ref={dialog}
      aria-label="访问详情"
      aria-modal="true"
      className="analytics-explorer"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      onClick={(event) => {
        if (event.target === event.currentTarget) {
          const rect = event.currentTarget.getBoundingClientRect();
          if (event.clientX < rect.left) onClose();
        }
      }}
    >
      <div className="flex h-full min-h-0 flex-col bg-canvas text-ink">
        <header className="analytics-explorer-header shrink-0 border-b border-edge/15 px-4 py-3 sm:px-6">
          <div className="flex items-center gap-2">
            <button type="button" className="analytics-icon -ml-2" aria-label={steps.length > 1 ? '返回上一层' : '返回总览'} onClick={() => steps.length > 1 ? onSteps(steps.slice(0, -1)) : onClose()}><ArrowLeft className="h-4 w-4" /></button>
            <h2 className="min-w-0 flex-1 truncate text-base font-semibold" title={title}>{label(steps.at(-1)!.dimension, steps.at(-1)!.value)}</h2>
            <HelpTip label="详情统计说明">汇总包含机器人，行为分析排除采集时已识别的机器人。各项目分别去重，同一浏览器跨项目或跨页面可重复出现，各项 UV 不能相加。地区为 IP 归属，不代表实际位置。</HelpTip>
            <button type="button" className="analytics-icon" disabled={refreshing} onClick={() => void relatedRefresh.refresh()} aria-label="刷新详情"><RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} /></button>
            <button type="button" className="analytics-icon" data-close-explorer aria-label="关闭访问详情" onClick={onClose}><X className="h-4 w-4" /></button>
          </div>
          <nav aria-label="访问详情路径" className="flex items-center gap-x-2 overflow-x-auto whitespace-nowrap text-xs leading-7 text-ink/55">
            <button type="button" className="underline underline-offset-4" onClick={onClose}>总览</button>
            {steps.map((step, index) => <span key={index} className="inline-flex max-w-[220px] shrink-0 items-center gap-2"><span aria-hidden="true">/</span><button type="button" disabled={index === steps.length - 1} className="truncate underline underline-offset-4 disabled:no-underline disabled:text-ink" onClick={() => onSteps(steps.slice(0, index + 1))}>{step.dimension === 'date' ? '日期' : DIMENSION_LABELS[step.dimension]}：{label(step.dimension, step.value)}</button></span>)}
          </nav>
          <p className="mt-1 text-[11px] leading-5 text-ink/50">{scope.from} — {scope.to} · 北京时间</p>
          {FILTER_KEYS.some(key => base[key]) && <p className="mt-1 text-xs text-ink/55">继承总览：{FILTER_KEYS.filter(key => base[key]).map(key => `${DIMENSION_LABELS[key]}：${label(key, base[key]!)}`).join(' · ')}</p>}
          {snapshot && <nav aria-label="详情内容跳转" className="mt-2 flex flex-wrap gap-x-4 border-t border-edge/10 pt-1">
            <button type="button" className="analytics-text-action" onClick={() => jump('primary')}>{scope.project ? '访客行为' : '访问过的项目'}</button>
            {data && <><button type="button" className="analytics-text-action" onClick={() => jump('breakdowns')}>页面与来源</button><button type="button" className="analytics-text-action" onClick={() => jump('trend')}>每日趋势</button></>}
          </nav>}
        </header>
        <div
          ref={content}
          onScroll={(event) =>
            positions.current.set(pathKey, event.currentTarget.scrollTop)
          }
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-4 pb-8 sm:px-6"
          aria-busy={refreshing}
        >
          {rangeError ? (
            <p role="alert" className="analytics-notice">
              {rangeError}
            </p>
          ) : null}
          {query.isPending && !rangeError ? (
            <p role="status" className="py-12 text-center text-sm text-ink/60">
              正在读取所选范围的访问数据…
            </p>
          ) : null}
          {query.error ? (
            <div role="alert" className="analytics-notice my-4">
              {denied
                ? '会话已失效，请返回总览重新解锁。'
                : snapshot
                  ? '刷新失败，保留上次结果。'
                  : '访问详情暂时无法加载。'}
              <button
                type="button"
                className="analytics-control ml-2"
                onClick={() => void query.refetch()}
              >
                重试详情
              </button>
            </div>
          ) : null}
          {totals ? (
            <>
              <div className="grid grid-cols-2 gap-4 border-b border-edge/15 py-4" role="group" aria-label="详情统计指标">
                {(['pv', 'uv'] as const).map(value => <button key={value} type="button" aria-pressed={metric === value} className="analytics-metric text-left" onClick={() => setMetric(value)}>
                  <span className="block text-xs text-ink/55">{value === 'pv' ? '全部浏览量 PV' : scope.project ? '全部独立浏览器 UV' : '项目 UV 合计'}</span>
                  <span className="mt-2 block text-2xl font-semibold tabular-nums">{value === 'pv' ? number.format(totals.metrics.pageViews) : metricLabel(totals.metrics.uniqueVisitors, 'uv', totals.coverage.uvComplete)}</span>
                </button>)}
              </div>
              {!totals.coverage.uvComplete && <p className="py-2 text-xs leading-5 text-ink/55">{uvCoverage(totals.coverage.identifiedPageViews, totals.metrics.pageViews)}{metric === 'uv' && totals.metrics.pageViews > 0 && totals.metrics.uniqueVisitors == null ? ' · 暂无 UV，可切换 PV' : ''}</p>}
              {totals.metrics.pageViews === 0 ? (
                <p role="status" className="analytics-notice">
                  这些条件下暂无访问。可返回上一层查看更大的范围。
                </p>
              ) : null}
            </>
          ) : null}
          {data && <AnalyticsTraffic traffic={data.traffic} projectScoped={Boolean(scope.project)} />}
          <div ref={primary} tabIndex={-1} className="analytics-detail-anchor" aria-label={scope.project ? "访问记录内容" : "相关项目内容"}>
          {!scope.project ? (
            <section
              aria-label="相关项目"
              className="border-b border-edge/15 py-4"
            >
              <div className="flex items-center justify-between gap-3"><h3 className="text-base font-semibold">访问过的项目</h3><span className="text-xs text-ink/55">按 {metric.toUpperCase()} 排序</span></div>
              <p className="sr-only">
                点击项目继续查看它在当前条件下的页面、来源和地区。
              </p>
              {snapshot?.trendsError ? (
                <p role="alert">
                  项目数据暂不可用，其他详情仍可查看。
                  <button
                    type="button"
                    className="analytics-control"
                    onClick={() => void query.refetch()}
                  >
                    重试项目
                  </button>
                </p>
              ) : trends ? (
                <AnalyticsRelatedProjects
                  key={pathKey}
                  rows={projectRows}
                  metric={metric}
                  disabled={query.isFetching || steps.length >= 12}
                  onSelect={(project) => visit('project', project)}
                />
              ) : null}
            </section>
          ) : null}
          {scope.project && !denied && !rangeError ? <AnalyticsBehavior projects={projects} key={pathKey} showRefresh={false} filters={{ ...scope, project: scope.project }} /> : null}
          </div>
          {snapshot?.dashboardError ? (
            <p role="alert" className="analytics-notice my-4">
              地区、来源和页面暂时无法加载。
              <button
                type="button"
                className="analytics-control"
                onClick={() => void query.refetch()}
              >
                重试分布
              </button>
            </p>
          ) : null}
          {data && common ? (
            <>
              <div ref={breakdowns} tabIndex={-1} aria-label="页面与来源内容" className="analytics-detail-anchor analytics-explorer-breakdowns grid gap-6 border-b border-edge/15 py-5">
                {!scope.path ? (
                  <AnalyticsBreakdown
                    key={`${pathKey}-pages`}
                    title="访问页面"
                    dimension="path"
                    rows={data.breakdowns.pages}
                    {...common}
                    getVisitUrl={(path) =>
                      overview?.isEnvironment ? undefined : analyticsPageUrl(overview?.liveUrl, path)
                    }
                  />
                ) : null}
                {!scope.referrer ? (
                  <AnalyticsBreakdown
                    key={`${pathKey}-sources`}
                    title="访问来源"
                    dimension="referrer"
                    rows={data.breakdowns.referrers}
                    {...common}
                    getVisitUrl={analyticsReferrerUrl}
                  />
                ) : null}
                {!scope.country ? (
                  <AnalyticsBreakdown
                    key={`${pathKey}-countries`}
                    title="国家 / 地区"
                    dimension="country"
                    rows={data.breakdowns.countries}
                    {...common}
                  />
                ) : null}
                {scope.country &&
                !['ZZ', 'unknown', 'other'].includes(scope.country) &&
                !scope.region ? (
                  <AnalyticsBreakdown
                    key={`${pathKey}-regions`}
                    title="省 / 州"
                    dimension="region"
                    country={scope.country}
                    rows={data.breakdowns.regions}
                    {...common}
                  />
                ) : null}
                {scope.region &&
                !['unknown', 'other'].includes(scope.region) &&
                !scope.city ? (
                  <AnalyticsBreakdown
                    key={`${pathKey}-cities`}
                    title="城市"
                    dimension="city"
                    country={scope.country}
                    rows={data.breakdowns.cities}
                    {...common}
                  />
                ) : null}
              </div>
              <details open ref={trend} tabIndex={-1} aria-label="每日趋势内容" className="analytics-detail-anchor border-b border-edge/15 py-3"><summary className="analytics-text-action cursor-pointer">每日访问趋势</summary>
              <AnalyticsTrend
                projectScoped={Boolean(scope.project)}
                onSelectDate={
                  query.isFetching || steps.length >= 12
                    ? undefined
                    : (date) =>
                        onSteps([...steps, { dimension: 'date', value: date }])
                }
                daily={data.daily}
                previousRange={data.previousRange}
                comparisonComplete={data.coverage.comparisonComplete}
                showPrevious={compare}
                onShowPreviousChange={setCompare}
                metric={metric}
                complete={data.coverage.uvComplete}
                previousComplete={data.coverage.previousUvComplete}
              />
              </details>
              <details open className="border-b border-edge/15 py-4">
                <summary className="cursor-pointer text-sm font-medium">
                  设备、浏览器与网络
                </summary>
                <div className="grid gap-6 pt-5 sm:grid-cols-2">
                  {(
                    ['device', 'browser', 'os', 'language', 'operator'] as const
                  )
                    .filter((key) => !scope[key])
                    .map((key) => (
                      <AnalyticsBreakdown
                        key={`${pathKey}-${key}`}
                        title={DIMENSION_LABELS[key]}
                        dimension={key}
                        rows={
                          data.breakdowns[
                            (
                              {
                                device: 'devices',
                                browser: 'browsers',
                                os: 'os',
                                language: 'languages',
                                operator: 'operators',
                              } as const
                            )[key]
                          ]
                        }
                        {...common}
                      />
                    ))}
                </div>
              </details>
              <p className="mt-4 text-xs leading-5 text-ink/50">
                数据截至 {analyticsTimestamp(data.generatedAt)}
              </p>
            </>
          ) : null}
          {steps.length >= 12 ? (
            <p className="analytics-notice">
              已查看多层条件，可从上方路径返回后继续。
            </p>
          ) : null}
        </div>
      </div>
    </dialog>,
    document.body,
  );
}
