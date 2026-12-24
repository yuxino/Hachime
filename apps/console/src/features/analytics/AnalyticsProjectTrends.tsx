import { locale } from '../../i18n/locale';
import { Select } from '../../components/ui/Select';
import { HelpTip } from '../../components/ui/HelpTip';
import { useRef } from 'react';
import { RefreshCw, Search, X } from 'lucide-react';
import { useLocation, useNavigate } from 'react-router-dom';
import type { AnalyticsBreakdownMetric, AnalyticsDashboardFilters, ProjectOverview } from '../../types';
import { dashboardMatchesFilters } from './analytics-model';
import { metricChange, metricLabel, metricValue, summarizeProjects } from './analytics-metrics';
import { AnalyticsChart } from './AnalyticsChart';
import type { AnalyticsProjectTrends as ProjectTrendsData } from './project-trends-types';
import { ProjectTrendCard } from './ProjectTrendCard';

export function AnalyticsProjectTrends({
  data,
  overviews,
  filters,
  metric = 'uv',
  isLoading,
  isFetching,
  error,
  onRetry,
  onExplore,
}: {
  data?: ProjectTrendsData;
  overviews: readonly ProjectOverview[];
  filters: AnalyticsDashboardFilters;
  metric?: AnalyticsBreakdownMetric;
  isLoading: boolean;
  isFetching: boolean;
  error: Error | null;
  onRetry: () => void;
  onExplore: (project: string) => void;
}) {
  const comparisonRef = useRef<HTMLElement>(null);
  const listRef = useRef<HTMLElement>(null);
  const location = useLocation(),
    navigate = useNavigate();
  const params = new URLSearchParams(location.search);
  const search = params.get('projectQuery') || '';
  const rawSort = params.get('projectSort');
  const sort =
    rawSort === 'name' || rawSort === 'growth' || rawSort === 'uv' || rawSort === 'pv'
      ? rawSort
      : rawSort === 'views'
        ? 'pv'
        : metric;
  const ascending = params.get('projectDirection') === 'asc' || (!params.has('projectDirection') && sort === 'name');
  const comparePeriod = params.get('compare') !== '0';
  const stale = data != null && !dashboardMatchesFilters(data, filters);
  const all = data ? summarizeProjects(data).projects : [];
  const overviewById = new Map(overviews.map((item) => [item.project, item]));
  const selectedIds = [...new Set((params.get('compareProjects') || '').split(','))]
    .filter((id) => all.some((item) => item.project === id))
    .slice(0, 4);
  const selected = selectedIds.map((id) => all.find((item) => item.project === id)!);
  const visible = all.filter((item) =>
    item.pageViews > 0 || (comparePeriod && item.previousPageViews > 0) || selectedIds.includes(item.project),
  );
  const projects = visible.filter(
    (item) =>
      `${item.project} ${item.displayName || ''}`.toLocaleLowerCase().includes(search.trim().toLocaleLowerCase()),
  );
  projects.sort((a, b) => {
    const names =
      (a.displayName || a.project).localeCompare(b.displayName || b.project, locale()) ||
      a.project.localeCompare(b.project);
    if (sort === 'name') return ascending ? names : -names;
    const av =
      sort === 'growth'
        ? metricChange(a, a.coverage, metric, data?.comparisonComplete === true).delta
        : metricValue(a, sort);
    const bv =
      sort === 'growth'
        ? metricChange(b, b.coverage, metric, data?.comparisonComplete === true).delta
        : metricValue(b, sort);
    if (av === null || bv === null) return av === bv ? names : av === null ? 1 : -1;
    return (ascending ? av - bv : bv - av) || names;
  });
  function setView(patch: Record<string, string | undefined>, replace = false) {
    const next = new URLSearchParams(location.search);
    for (const [key, value] of Object.entries(patch)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    navigate({ pathname: location.pathname, search: next.toString(), hash: location.hash }, { replace });
  }
  function compareProject(id: string) {
    setView({
      compareProjects: selectedIds.includes(id)
        ? selectedIds.filter((item) => item !== id).join(',')
        : [...selectedIds, id].slice(0, 4).join(','),
    });
  }
  function returnToProjects() {
    listRef.current?.scrollIntoView?.({ behavior: 'auto', block: 'start' });
    listRef.current?.focus({ preventScroll: true });
  }
  return (
    <section
      ref={listRef}
      aria-label="全部项目趋势"
      aria-busy={isFetching}
      tabIndex={-1}
      className="analytics-project-list py-4 outline-none sm:py-5"
    >
      <header className="mb-3 flex flex-wrap items-center justify-between gap-3 sm:mb-4">
        <div>
          <div className="flex items-center gap-1"><h2 className="text-base font-semibold">
            项目表现{' '}
            <span className="ml-1 text-xs font-normal text-ink/50">{data?.enabled ? `${visible.length} 个项目` : ''}</span>
          </h2><HelpTip label="项目统计说明">总 UV / PV 包含机器人；UV 按项目和所选日期范围去重。≥ 表示标识覆盖不全，— 表示未记录或无法比较。箭头表示较前期升降，前期为零时显示新增。</HelpTip></div>
          <p className="sr-only">{sort === 'name' ? `按名称${ascending ? '正序' : '倒序'}` : `按${sort === 'growth' ? metric.toUpperCase() + ' 变化' : sort.toUpperCase()}从${ascending ? '低到高' : '高到低'}`} · 点击项目查看详情</p>
        </div>
        <div className="flex w-full items-center gap-2 sm:w-auto">
          <label className="analytics-search flex-1 sm:w-56">
            <Search className="h-4 w-4 shrink-0 text-ink/45" />
            <input
              aria-label="搜索全部项目趋势"
              placeholder="搜索项目"
              value={search}
              onChange={(event) => setView({ projectQuery: event.target.value }, true)}
            />
            {search ? (
              <button
                type="button"
                aria-label="清除项目搜索"
                onClick={() => setView({ projectQuery: undefined }, true)}
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : null}
          </label>
          <Select
            aria-label="项目趋势排序"
            value={`${sort}${ascending ? '-asc' : ''}`}
            onValueChange={(value) => {
              const asc = value.endsWith('-asc');
              setView({
                projectSort: asc ? value.slice(0, -4) : value,
                projectDirection: asc ? 'asc' : 'desc',
              });
            }}
            className="analytics-project-sort w-40 shrink-0"
          >
            <optgroup label="独立浏览器 UV">
              <option value="uv">UV 从高到低</option>
              <option value="uv-asc">UV 从低到高</option>
            </optgroup>
            <optgroup label="浏览量 PV">
              <option value="pv">PV 从高到低</option>
              <option value="pv-asc">PV 从低到高</option>
            </optgroup>
            <optgroup label={`${metric.toUpperCase()} 较前期`}>
              <option value="growth">{metric.toUpperCase()} 变化从高到低</option>
              <option value="growth-asc">{metric.toUpperCase()} 变化从低到高</option>
            </optgroup>
            <optgroup label="项目名称">
              <option value="name-asc">名称正序</option>
              <option value="name">名称倒序</option>
            </optgroup>
          </Select>
        </div>
      </header>
      {selected.length && !stale ? <div
        className={`analytics-project-selection mb-3 flex min-h-11 flex-wrap items-center justify-between gap-3 sm:mb-4 ${selected.length && !stale ? 'is-selecting' : ''}`}
      >
          <div className="flex flex-1 items-center justify-end gap-3 text-xs">
            <span className="mr-auto text-ink/55 sm:mr-0">已选 {selected.length} / 4</span>
            <button
              type="button"
              disabled={selected.length < 2}
              className="analytics-control"
              onClick={() => comparisonRef.current?.scrollIntoView?.({ behavior: 'auto', block: 'start' })}
            >
              {selected.length < 2 ? '再选 1 个项目' : '查看对比'}
            </button>
            <button
              type="button"
              className="analytics-icon"
              aria-label="取消所有项目对比"
              onClick={() => {
                returnToProjects();
                setView({ compareProjects: undefined });
              }}
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </div>
      </div> : null}
      {stale ? (
        <p role="status" className="analytics-notice">
          项目列表暂为上一次筛选结果，更新完成前不能进入项目细分。
        </p>
      ) : null}
      {error ? (
        <div role="alert" className="analytics-notice flex items-center justify-between gap-3">
          <span>
            {data ? '项目数据刷新失败，保留上次结果' : '项目数据暂时无法加载'} · {error.message}
          </span>
          <button type="button" disabled={isFetching} onClick={onRetry} className="analytics-control">
            <RefreshCw className="h-3.5 w-3.5" />
            重试项目趋势
          </button>
        </div>
      ) : null}
      {!data && isLoading ? (
        <p role="status" className="py-12 text-center text-sm text-ink/55">
          正在汇总项目 UV 与 PV…
        </p>
      ) : data && !data.enabled ? (
        <p role="status" className="py-10 text-sm text-ink/60">
          访问统计尚未启用。
        </p>
      ) : data ? (
        <>
          <ul className="analytics-project-grid" aria-label="项目表现概览">
            {projects.map((item) => (
              <ProjectTrendCard
                key={item.project}
                project={item}
                overview={overviewById.get(item.project)}
                metric={metric}
                comparisonComplete={data.comparisonComplete}
                stale={stale}
                compare={selectedIds.includes(item.project)}
                compareDisabled={selectedIds.length >= 4 && !selectedIds.includes(item.project)}
                onCompare={() => compareProject(item.project)}
                onExplore={() => onExplore(item.project)}
              />
            ))}
          </ul>
          {selected.length && !stale ? (
            <section
              ref={comparisonRef}
              aria-label="项目对比"
              className="analytics-comparison mt-6 border-y border-edge/20 bg-panel px-4 py-4 sm:px-6"
            >
              <header className="mb-4 flex flex-wrap items-center justify-between gap-3">
                <h3 className="text-sm font-semibold">
                  对比 {selected.length} 个项目 <span className="ml-2 font-normal text-ink/50">最多 4 个</span>
                </h3>
                <div className="flex items-center gap-4">
                  <button type="button" onClick={returnToProjects} className="analytics-control">
                    返回选择项目
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      returnToProjects();
                      setView({ compareProjects: undefined });
                    }}
                    className="min-h-11 text-xs text-ink/60 underline underline-offset-4"
                  >
                    清空对比
                  </button>
                </div>
              </header>
              <div className="mb-5 flex flex-wrap gap-2">
                {selected.map((item) => (
                  <button
                    key={item.project}
                    type="button"
                    onClick={() => {
                      if (selected.length === 1) returnToProjects();
                      compareProject(item.project);
                    }}
                    aria-label={`移除 ${item.displayName || item.project} 对比`}
                    className="flex min-h-11 max-w-full items-center gap-2 rounded border border-edge/15 px-3 py-2 text-xs"
                  >
                    <span className="min-w-0 break-words text-left [overflow-wrap:anywhere]">
                      {item.displayName || item.project}
                    </span>
                    <strong className="shrink-0 tabular-nums">
                      本期 {metricLabel(metricValue(item, metric), metric, item.coverage?.uvComplete)}{' '}
                      {metric.toUpperCase()}
                    </strong>
                    <X className="h-3 w-3 shrink-0 text-ink/50" />
                  </button>
                ))}
              </div>
              {selected.length > 1 ? (
                <AnalyticsChart
                  key={`${data.range.from}-${data.range.to}-${metric}`}
                  dates={selected[0].daily.map((day) => day.date)}
                  metric={metric}
                  label="项目对比日期"
                  series={selected.map((item) => ({
                    id: item.project,
                    name: item.displayName || item.project,
                    values: selected[0].daily.map((date) => {
                      const day = item.daily.find((row) => row.date === date.date);
                      return day ? metricValue(day, metric) : null;
                    }),
                    complete: item.coverage?.uvComplete,
                  }))}
                />
              ) : (
                <p className="py-2 text-sm text-ink/60">
                  再勾选一个项目，即可对比每日{metric === 'uv' ? '独立浏览器' : '浏览量'}。
                </p>
              )}
            </section>
          ) : null}

          {!projects.length ? (
            <p role="status" className="py-10 text-center text-sm text-ink/55">
              {search
                ? '没有匹配的项目。清除搜索可查看全部项目。'
                : '当前范围内暂无有访问的项目。'}
            </p>
          ) : null}
          {search && <p className="mt-2 text-xs text-ink/50">匹配 {projects.length} / {visible.length} 个项目</p>}
        </>
      ) : null}
    </section>
  );
}
