import { AnalyticsBrowserProvider, useAnalyticsBrowser } from './AnalyticsBrowserContext';
import { AnalyticsVisitor } from './AnalyticsVisitor';
import { AnalyticsConfidence } from './AnalyticsConfidence';
import { HelpTip } from '../../components/ui/HelpTip';
import { useAnalyticsRefresh } from './useAnalyticsRefresh';
import { AnalyticsExplorer } from './AnalyticsExplorer';
import type { BrowserActivity, BrowserSort } from './browser-directory-types';
import { AnalyticsBrowsers } from './AnalyticsBrowsers';
import { validVisitorId } from './behavior-model';
import { AnalyticsBehavior } from './AnalyticsBehavior';
import { describeReferrer } from './analytics-source';
import { explorationSearch, parseExploration, type ExplorationStep } from './analytics-exploration';
import { Select } from '../../components/ui/Select';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { Link, useLocation, useNavigate } from 'react-router-dom';
import { ArrowLeft, ChevronLeft, ChevronRight, Clock3, Loader2, LockKeyhole, RefreshCw, X } from 'lucide-react';
import { ThemeToggle } from '../../components/ui/ThemeToggle';
import type { AnalyticsDashboard, AnalyticsDashboardFilters, AnalyticsDimension } from '../../types';
import { ApiError, getProjectOverviews } from '../../utils/api';
import { AnalyticsTrend, AnalyticsHours } from './AnalyticsTrend';
import { AnalyticsBreakdown } from './AnalyticsBreakdown';
import { AnalyticsProjectTrends } from './AnalyticsProjectTrends';
import { AnalyticsProjectSummary } from './AnalyticsProjectSummary';
import { AnalyticsTraffic } from './AnalyticsTraffic';
import { AnalyticsAttribution } from './AnalyticsAttribution';
import { AnalyticsAcquisitionPanel } from './AnalyticsAcquisitionPanel';
import { AnalyticsQualityPanel } from './AnalyticsQualityPanel';
import { getAnalyticsSnapshot } from './analytics-snapshot';
import { metricChange, number as count, summarizeProjects } from './analytics-metrics';
import { uvCoverage, uvValue } from './analytics-uv';
import {
  analyticsPageUrl,
  analyticsReferrerUrl,
  analyticsSearch,
  analyticsTimestamp,
  analyticsViewSearch,
  dashboardMatchesFilters,
  DAY,
  DIMENSION_LABELS,
  dimensionValue,
  FILTER_KEYS,
  parseAnalyticsSearch,
  parseAnalyticsView,
  rangeForDays,
  validateRange,
  type AnalyticsViewState,
} from './analytics-model';

const control = 'analytics-control';
const dateOptions = [7, 30, 90];
const dateOffset = (date: string, days: number) => new Date(Date.parse(date) + days * DAY).toISOString().slice(0, 10);

function sectionForProjectChange(current: AnalyticsViewState['section'], nextProject: string | undefined): AnalyticsViewState['section'] {
  if (current === 'visitors' || current === 'quality') return current;
  return nextProject ? 'trend' : 'projects';
}

export function AnalyticsWorkspace(props: { project?: string; onLock?: () => void }) {
  return <AnalyticsBrowserProvider><AnalyticsWorkspaceContent {...props} /></AnalyticsBrowserProvider>;
}

function AnalyticsWorkspaceContent({ project: requestedProject, onLock }: { project?: string; onLock?: () => void }) {
  const browser = useAnalyticsBrowser();
  const location = useLocation(), navigate = useNavigate();
  const [ownRecordId, setOwnRecordId] = useState<string | null>(null);
  const ownRecords = ownRecordId !== null && ownRecordId === browser.identity;
  const ownRecordSource = useRef<HTMLButtonElement | null>(null);
  const restoreOwnRecordFocus = useRef(false);
  useLayoutEffect(() => {
    if (!ownRecords && restoreOwnRecordFocus.current) {
      restoreOwnRecordFocus.current = false;
      ownRecordSource.current?.scrollIntoView?.({ behavior: 'instant', block: 'center' });
      ownRecordSource.current?.focus({ preventScroll: true });
    }
  }, [ownRecords]);
  function closeOwnRecords() {
    restoreOwnRecordFocus.current = true;
    setOwnRecordId(null);
  }
  const toolbarRef = useRef<HTMLDivElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const geographyRef = useRef<HTMLElement>(null);
  const focusNetworkLocations = useRef(false);
  useEffect(() => {
    const toolbar = toolbarRef.current;
    if (!toolbar) return;
    const measure = () => toolbar.parentElement?.style.setProperty('--analytics-toolbar-height', `${toolbar.getBoundingClientRect().height}px`);
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const observer = new ResizeObserver(measure);
    observer.observe(toolbar);
    return () => observer.disconnect();
  }, []);
  const project = requestedProject?.toLowerCase() === 'mofu' ? undefined : requestedProject;
  const filters = parseAnalyticsSearch(location.search, project);
  if (filters.project?.toLowerCase() === 'mofu') delete filters.project;
  const view = parseAnalyticsView(location.search);
  const exploration = parseExploration(location.search);
  const section = filters.project && view.section === 'projects' ? 'trend' : view.section;
  const metric = view.breakdownMetric;
  const { geoView: geoTab, techView: techTab } = view;
  const calendar = section === 'quality' ? 'UTC' : 'Asia/Shanghai';
  const now = new Date();
  const recentRange = (days: number) => rangeForDays(days, now, calendar);
  const rangeError = validateRange(filters.from, filters.to, now, calendar);
  const [customOpen, setCustomOpen] = useState(false);
  const [autoRefresh, setAutoRefresh] = useState(true);
  const [draftFrom, setDraftFrom] = useState(filters.from), [draftTo, setDraftTo] = useState(filters.to);
  const [dateError, setDateError] = useState<string | null>(null);
  const readingOverview = !rangeError && section !== 'visitors' && section !== 'quality' && !ownRecords && !exploration.length;
  const query = useQuery({
    queryKey: ['analytics-snapshot', filters, metric],
    queryFn: ({ signal }) => getAnalyticsSnapshot(filters, metric, signal),
    enabled: readingOverview,
    placeholderData: keepPreviousData,
    retry: false,
    staleTime: 60_000,
    refetchInterval: autoRefresh ? 60_000 : false,
  });
  const relatedRefresh = useAnalyticsRefresh(filters, () => section === 'visitors' || section === 'quality' ? Promise.resolve() : query.refetch());
  const refreshing = query.isFetching || relatedRefresh.isFetching;
  const projectsQuery = useQuery({ queryKey: ['project-overviews'], queryFn: getProjectOverviews, staleTime: 60_000, retry: false });
  const projectsDenied = projectsQuery.error instanceof ApiError && [401, 403].includes(projectsQuery.error.status);
  const accessDenied = projectsDenied || (query.error instanceof ApiError && [401, 403].includes(query.error.status));
  const projects = !accessDenied && Array.isArray(projectsQuery.data) ? projectsQuery.data.filter((item) => item.project.toLowerCase() !== 'mofu') : [];
  const projectOverview = projects.find((item) => item.project === filters.project);
  const projectName = projectOverview?.displayName || filters.project;
  const snapshot = accessDenied || rangeError ? undefined : query.data;
  const data = snapshot?.dashboard, trends = filters.project ? undefined : snapshot?.trends;
  const projectSummary = trends?.enabled ? summarizeProjects(trends) : undefined;
  const summary = projectSummary || data;
  const report = projectSummary ? trends : data;
  const matchesScope = report != null && dashboardMatchesFilters(report, filters);
  const showingPreviousScope = report != null && (query.isPlaceholderData || !matchesScope);
  const distributionStale = Boolean(data && (query.isPlaceholderData || !dashboardMatchesFilters(data, filters) || (data.breakdownMetric ?? 'pv') !== metric));
  const pendingNetworkLocations = filters.operator === 'unknown' && distributionStale;
  const renderedFilters = distributionStale && data ? data.filters : filters;
  const renderedBreakdownMetric = data?.breakdownMetric ?? 'pv';
  const distributionProps = {
    actionLabel: '查看相关访客',
    metric: renderedBreakdownMetric,
    total: (renderedBreakdownMetric === 'uv' ? data?.metrics.uniqueVisitors : data?.metrics.pageViews) ?? 0,
    totalComplete: data?.coverage.uvComplete === true,
  };
  const change = summary ? metricChange(summary.metrics, summary.coverage, 'pv', summary.coverage.comparisonComplete) : undefined;
  const uvChange = summary ? metricChange(summary.metrics, summary.coverage, 'uv', summary.coverage.comparisonComplete) : undefined;
  const activeDays = Math.round((Date.parse(filters.to) - Date.parse(filters.from)) / DAY) + 1;
  const today = recentRange(1).to, yesterday = dateOffset(today, -1);
  const preset = filters.to === today && dateOptions.includes(activeDays) ? activeDays : null;
  const activeFilters = FILTER_KEYS.filter((key) => key !== 'project' && filters[key]);
  const enabled = data?.enabled || trends?.enabled;
  const currentOverview = readingOverview && enabled && matchesScope && !showingPreviousScope;

  function updateFilters(patch: Partial<Record<AnalyticsDimension | 'from' | 'to', string | undefined>>, viewPatch: Partial<AnalyticsViewState> = {}) {
    const scopeChanged = Object.entries(patch).some(([key, value]) => filters[key as keyof AnalyticsDashboardFilters] !== value);
    const next = { ...filters, ...patch };
    // Preserve explicit dates. For the implicit last week, use the destination report's day boundary.
    if (viewPatch.section && (viewPatch.section === 'quality') !== (section === 'quality') && activeDays === 7 &&
      !patch.from && !patch.to && !new URLSearchParams(location.search).has('from') && !new URLSearchParams(location.search).has('to')) {
      Object.assign(next, rangeForDays(7, new Date(), viewPatch.section === 'quality' ? 'UTC' : 'Asia/Shanghai'));
    }
    navigate({ pathname: location.pathname, hash: location.hash, search: analyticsViewSearch(analyticsSearch(location.search, next, project), {
      ...view, browserVisitor: undefined, ...(scopeChanged ? { browserPage: 1 } : {}), ...viewPatch,
    }) });
  }
  function updateBrowserReading(patch: { browserActivity?: BrowserActivity; browserSearch?: string; browserPage?: number; browserPageSize?: 25 | 50 | 100; browserSort?: BrowserSort; browserDensity?: 'compact' | 'comfortable' }, replace = false) {
    const resetPage = patch.browserActivity !== undefined && patch.browserActivity !== (view.browserActivity || 'all')
      || patch.browserSearch !== undefined && patch.browserSearch !== (view.browserSearch || '')
      || patch.browserPageSize !== undefined && patch.browserPageSize !== (view.browserPageSize || 50)
      || patch.browserSort !== undefined && patch.browserSort !== (view.browserSort || 'recent');
    navigate({ pathname: location.pathname, hash: location.hash, search: analyticsViewSearch(analyticsSearch(location.search, filters, project), {
      ...view, browserVisitor: undefined, ...patch, ...(resetPage ? { browserPage: 1 } : {}),
    }) }, { replace });
  }
  function changeBrowserVisitor(visitorId: string | null) {
    if (visitorId === null && view.browserVisitor && location.state?.analyticsBrowserDetail === view.browserVisitor) {
      navigate(-1);
      return;
    }
    navigate({ pathname: location.pathname, hash: location.hash, search: analyticsViewSearch(location.search, { ...view, browserVisitor: visitorId || undefined }) }, { replace: visitorId === null, state: { ...location.state, analyticsBrowserDetail: visitorId } });
  }
  function setExploration(steps: ExplorationStep[], replace = false) {
    const storedDepth = location.state?.analyticsExploreDepth;
    const depth = Number.isInteger(storedDepth) && storedDepth > 0 && storedDepth <= 12 ? storedDepth as number : 0;
    const back = exploration.length - steps.length;
    if (back > 0 && depth >= back) { navigate(-back); return; }
    navigate({ pathname: location.pathname, hash: location.hash, search: explorationSearch(location.search, steps) }, { replace, state: { ...location.state, analyticsExploreDepth: steps.length ? depth + (replace ? 0 : 1) : 0 } });
  }
  function focusDestination() {
    requestAnimationFrame(() => {
      headingRef.current?.scrollIntoView?.({ behavior: 'instant', block: 'start' });
      headingRef.current?.focus({ preventScroll: true });
    });
  }
  function chooseDimension(dimension: AnalyticsDimension | 'date', value: string) {
    if (dimension === 'project') {
      updateFilters({ project: value }, { section: 'trend' });
    } else if (dimension === 'date') {
      updateFilters({ from: value, to: value }, { section: 'visitors' });
    } else {
      updateFilters(dimension === 'country' ? { country: value, region: undefined, city: undefined } : dimension === 'region' ? { region: value, city: undefined } : { [dimension]: value }, { section: 'visitors' });
    }
    focusDestination();
  }
  function removeFilter(dimension: AnalyticsDimension) {
    if (dimension === 'country') updateFilters({ country: undefined, region: undefined, city: undefined }, { geoView: 'country' });
    else if (dimension === 'region') updateFilters({ region: undefined, city: undefined }, { geoView: 'region' });
    else updateFilters({ [dimension]: undefined }, dimension === 'project' ? { section: sectionForProjectChange(section, undefined) } : {});
  }
  function clearFilters() {
    const clean: AnalyticsDashboardFilters = { from: filters.from, to: filters.to };
    if (filters.project) clean.project = filters.project;
    navigate({ pathname: location.pathname, hash: location.hash, search: analyticsViewSearch(analyticsSearch(location.search, clean, project), {
      ...view, browserVisitor: undefined, browserPage: 1, section: section === 'visitors' || section === 'quality' ? section : clean.project ? 'trend' : section, geoView: 'country',
    }) });
  }
  function movePeriod(direction: number) {
    if (!rangeError) updateFilters({ from: dateOffset(filters.from, direction * activeDays), to: dateOffset(filters.to, direction * activeDays) });
  }
  function chooseDate(key: string) {
    if (key === 'custom') {
      setDraftFrom(filters.from); setDraftTo(filters.to); setDateError(null); setCustomOpen(true);
    } else {
      updateFilters(key === 'today' ? { from: today, to: today } : key === 'yesterday' ? { from: yesterday, to: yesterday } : recentRange(Number(key)));
      setCustomOpen(false);
    }
  }
  function scrollToLocations() {
    // Applying the filter adds a row to the sticky toolbar. Measure the new
    // height before scrolling, without waiting for the next ResizeObserver tick.
    const toolbar = toolbarRef.current;
    if (toolbar) toolbar.parentElement?.style.setProperty('--analytics-toolbar-height', `${toolbar.getBoundingClientRect().height}px`);
    geographyRef.current?.focus({ preventScroll: true });
    geographyRef.current?.scrollIntoView?.({ behavior: 'instant', block: 'start' });
  }
  useLayoutEffect(() => {
    // Wait for the temporary previous-scope notice above the charts to leave.
    if (!focusNetworkLocations.current || (pendingNetworkLocations && query.isFetching)) return;
    focusNetworkLocations.current = false;
    if (filters.operator === 'unknown') scrollToLocations();
  }, [filters.operator, geoTab, pendingNetworkLocations, query.isFetching]);
  function showNetworkLocations() {
    const geoView = !filters.country ? 'country' : !filters.region ? 'region' : 'city';
    if (filters.operator === 'unknown' && geoTab === geoView) return scrollToLocations();
    focusNetworkLocations.current = true;
    updateFilters({ operator: 'unknown' }, { geoView });
  }
  function jumpToSources() {
    const target = document.getElementById('analytics-more');
    target?.focus({ preventScroll: true });
    target?.scrollIntoView?.({ behavior: 'instant', block: 'start' });
  }

  const dateValue = customOpen ? 'custom' : filters.from === today && filters.to === today ? 'today' : filters.from === yesterday && filters.to === yesterday ? 'yesterday' : preset?.toString() || 'range';
  return (
    <section aria-label="访问统计工作台" aria-busy={query.isFetching} className="analytics-workspace mx-auto w-full max-w-[1360px] px-4 pb-6 pt-3.5 text-ink md:px-6 xl:pt-4">
      <div hidden={ownRecords && !accessDenied && !rangeError}>
        <header className="analytics-heading">
          <div className="min-w-0 flex-1">
            <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
              {filters.project && !project ? (
                <button
                  type="button"
                  onClick={() => updateFilters({ project: undefined }, { section: sectionForProjectChange(section, undefined) })}
                  className="inline-flex h-7 items-center gap-1 rounded-lg border border-edge/15 bg-canvas/80 px-2 text-xs text-ink-secondary transition hover:border-edge/30 hover:text-ink"
                >
                  <ArrowLeft className="h-3 w-3" />全部项目
                </button>
              ) : null}
              <h1 ref={headingRef} tabIndex={-1} className="break-words text-xl font-semibold tracking-tight outline-none sm:text-[22px]">{projectName ? `${projectName} 的访问统计` : '访问统计'}</h1>
              {filters.project ? (
                <Link to={`/projects/${encodeURIComponent(filters.project)}`} className="inline-flex h-7 items-center text-xs text-ink-tertiary underline-offset-4 hover:text-ink hover:underline">返回项目</Link>
              ) : null}
              {section !== 'quality' && section !== 'visitors' && report?.generatedAt ? (
                <button
                  type="button"
                  aria-pressed={autoRefresh}
                  onClick={() => setAutoRefresh((current) => !current)}
                  title={autoRefresh ? '每 60 秒自动更新（点击暂停）' : '自动更新已暂停（点击开启每 60 秒自动更新）'}
                  className="inline-flex h-6 items-center gap-1.5 rounded-full border border-edge/15 bg-canvas/80 px-2 text-[11px] text-ink-tertiary transition hover:border-edge/25 hover:text-ink"
                >
                  <span className={`h-1.5 w-1.5 rounded-full ${autoRefresh ? 'bg-success animate-pulse' : 'bg-ink/30'}`} aria-hidden="true" />
                  <Clock3 className="h-3 w-3" aria-hidden="true" />
                  <span className="font-mono tabular-nums">更新于 {analyticsTimestamp(report.generatedAt).match(/\d{2}:\d{2}:\d{2}/)?.[0] ?? analyticsTimestamp(report.generatedAt)}</span>
                </button>
              ) : null}
            </div>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <ThemeToggle variant="icon" className="xl:hidden" />
            {onLock ? <button type="button" aria-label="锁定控制台" onClick={onLock} className="analytics-icon xl:hidden"><LockKeyhole className="h-4 w-4" /></button> : null}
            <button type="button" disabled={refreshing || Boolean(rangeError)} onClick={() => void relatedRefresh.refresh()} aria-label="刷新访问统计" className="analytics-icon"><RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} /></button>
          </div>
        </header>
        <div className="analytics-primary-tabs" role="group" aria-label="统计页面">
          <button type="button" aria-pressed={section !== 'visitors' && section !== 'quality'} onClick={() => updateFilters({}, { section: filters.project ? 'trend' : 'projects' })}>概览</button>
          <button id="analytics-visitors-tab" type="button" aria-pressed={section === 'visitors'} onClick={() => updateFilters({}, { section: 'visitors' })}>访客记录</button>
          <button id="analytics-quality-tab" type="button" aria-pressed={section === 'quality'} onClick={() => updateFilters({}, { section: 'quality' })}>体验与质量</button>
          {currentOverview ? <a href="#analytics-more" onClick={(event) => { event.preventDefault(); jumpToSources(); }}>来源与流量</a> : null}
        </div>
        <div ref={toolbarRef} className="analytics-toolbar -mx-4 border-b border-edge/10 bg-panel/95 px-4 py-2 backdrop-blur-sm md:-mx-6 md:px-6 lg:sticky lg:top-0 lg:z-20">
          <div className="analytics-scope-controls">
            <label className="analytics-scope-field"><span>项目</span>{project ? <span className={`${control} analytics-fixed-project`}>{projectName}</span> : <Select aria-label="筛选项目" value={filters.project || ''} searchable onValueChange={(value) => updateFilters({ project: value || undefined }, { section: sectionForProjectChange(section, value || undefined) })}>
              <option value="">全部项目</option>
              {filters.project && !projectOverview ? <option value={filters.project}>{filters.project}</option> : null}
              {projects.map((item) => <option key={item.project} value={item.project}>{item.displayName || item.project}</option>)}
            </Select>}</label>
            <label className="analytics-scope-field"><span>时间</span><Select aria-label="日期快捷选择" value={dateValue} onValueChange={chooseDate}>
              <option value="today">今天</option><option value="yesterday">昨天</option>
              {dateOptions.map((days) => <option key={days} value={days}>{section === 'visitors' && days === 90 ? '留存 90 天' : `近 ${days} 天`}</option>)}
              <option value="range" disabled>已选日期范围</option><option value="custom">自定义日期…</option>
            </Select></label>
            <div className="analytics-period-range">
              <button type="button" className="analytics-icon h-8 w-8" aria-label="前一个等长周期" disabled={Boolean(rangeError) || dateOffset(filters.from, -activeDays) < recentRange(90).from} onClick={() => movePeriod(-1)}><ChevronLeft className="h-3.5 w-3.5" /></button>
              <span>{filters.from} — {filters.to}{section === 'quality' ? ' UTC' : ''}</span>
              <button type="button" className="analytics-icon h-8 w-8" aria-label="后一个等长周期" disabled={Boolean(rangeError) || dateOffset(filters.to, activeDays) > today} onClick={() => movePeriod(1)}><ChevronRight className="h-3.5 w-3.5" /></button>
              <HelpTip label="日期与比较说明">{section === 'quality' ? '体验按 UTC 自然日汇总，北京时间每天 08:00 换日。' : section === 'visitors' ? '北京时间每日 00:00 换日，默认留存最近 90 天；今天尚未结束。' : '北京时间每日 00:00 换日，保留最近 90 天；前期为相邻等长周期，今天尚未结束。'}</HelpTip>
            </div>
          </div>
          {customOpen ? <form id="analytics-date-form" noValidate onSubmit={(event) => {
            event.preventDefault();
            const error = validateRange(draftFrom, draftTo, new Date(), calendar); setDateError(error);
            if (!error) { updateFilters({ from: draftFrom, to: draftTo }); setCustomOpen(false); }
          }} className="mt-2.5 border-t border-edge/10 pt-2.5">
            <div className="flex flex-wrap items-end gap-3">
              <label className="text-xs text-ink/65">开始日期<input aria-label="开始日期" aria-invalid={Boolean(dateError)} type="date" min={recentRange(90).from} max={today} value={draftFrom} onChange={(event) => setDraftFrom(event.target.value)} className={`${control} mt-1 block max-w-[155px]`} /></label>
              <label className="text-xs text-ink/65">结束日期<input aria-label="结束日期" aria-invalid={Boolean(dateError)} type="date" min={recentRange(90).from} max={today} value={draftTo} onChange={(event) => setDraftTo(event.target.value)} className={`${control} mt-1 block max-w-[155px]`} /></label>
              <button type="submit" className={`${control} bg-ink text-canvas`}>应用日期</button><button type="button" onClick={() => setCustomOpen(false)} className={control}>取消</button>
            </div>
            {dateError ? <p role="alert" className="mt-2 text-sm text-danger-text">{dateError}</p> : null}
          </form> : null}
          {activeFilters.length ? <div className="analytics-active-filters" role={section === 'visitors' ? 'status' : undefined} aria-label={section === 'visitors' ? '当前访客筛选' : '已选统计筛选'}>
            <div className="flex flex-wrap items-center gap-1.5"><span className="text-[11px] text-ink/50">筛选</span>{activeFilters.map((key) => <button key={key} type="button" aria-label={`移除${DIMENSION_LABELS[key]}筛选`} onClick={() => removeFilter(key)} className="analytics-filter-chip"><span className="text-ink/45">{DIMENSION_LABELS[key]}</span><span className="truncate">{key === 'referrer' ? describeReferrer(filters[key]!).name : dimensionValue(key, filters[key]!, filters.country)}</span><X className="h-3 w-3 shrink-0" /></button>)}<button type="button" onClick={clearFilters} className="px-1.5 text-[11px] text-ink/60 underline underline-offset-4 hover:text-ink">清空筛选</button></div>
          </div> : null}
        </div>
        {section === 'visitors' && !rangeError && !accessDenied && <AnalyticsBrowsers
          active={!ownRecords && !exploration.length} filters={filters} projects={projects} title="访客记录" showRefresh={false} showRange={false}
          visitorValue={validVisitorId(view.browserVisitor) ? view.browserVisitor : null} onVisitorChange={changeBrowserVisitor}
          activityValue={view.browserActivity || 'all'} onActivityChange={browserActivity => { if (browserActivity !== (view.browserActivity || 'all')) updateBrowserReading({ browserActivity }); }}
          searchValue={view.browserSearch || ''} onSearchChange={browserSearch => updateBrowserReading({ browserSearch }, true)}
          pageValue={view.browserPage || 1} pageSizeValue={view.browserPageSize || 50} sortValue={view.browserSort || 'recent'} densityValue={view.browserDensity || 'compact'}
          onReadingChange={({ page, pageSize, sort, density }) => updateBrowserReading({ ...(page === undefined ? {} : { browserPage: page }), ...(pageSize === undefined ? {} : { browserPageSize: pageSize }), ...(sort === undefined ? {} : { browserSort: sort }), ...(density === undefined ? {} : { browserDensity: density }) })}
          onSource={referrer => chooseDimension('referrer', referrer)} onPage={(rowProject, path) => { updateFilters({ project: project || rowProject, path }, { section: 'visitors' }); focusDestination(); }}
        />}
        {section === 'quality' && !rangeError && !accessDenied && !ownRecords && !exploration.length ? (
          <AnalyticsQualityPanel key={filters.project} filters={filters} onFilter={updateFilters} />
        ) : null}
        <div hidden={(section === 'visitors' || section === 'quality') && !rangeError && !accessDenied}>
          {projectsQuery.isError && !accessDenied ? <p className="analytics-notice">项目名称更新失败，当前统计仍保留。<button type="button" onClick={() => void projectsQuery.refetch()} className="ml-2 underline">重试项目列表</button></p> : null}
          {showingPreviousScope ? <p role="status" className="analytics-notice">{query.isFetching ? '正在更新当前筛选' : '返回的数据与当前筛选不一致，请刷新'}。下方暂为上一次结果：{report?.range.from} — {report?.range.to}，{report?.filters.project || '全部项目'}；更新完成前不可继续细分。</p> : query.isFetching && report ? <p role="status" className="sr-only">正在刷新，保留上次成功读取的结果…</p> : null}
          {rangeError ? <StateMessage title="日期范围需要调整" description={rangeError}><button className={control} type="button" onClick={() => updateFilters(recentRange(section === 'visitors' ? 90 : 7))}>{section === 'visitors' ? '恢复全部留存（90 天）' : '恢复近 7 天'}</button></StateMessage>
            : accessDenied || (query.isError && !snapshot) ? <StateMessage title="访问统计暂时无法加载" description={accessDenied ? '管理会话已失效或无权访问，请重新解锁控制台。' : query.error instanceof Error ? query.error.message : '请稍后重试。'} alert><button className={control} type="button" onClick={() => void (projectsDenied ? projectsQuery.refetch() : query.refetch())}>重新加载</button></StateMessage>
              : query.isPending ? <StateMessage title="正在读取访问数据" description="正在汇总浏览次数、访客数与访问分布。"><Loader2 className="h-5 w-5 animate-spin text-ink/55" /></StateMessage>
                : snapshot && !enabled && (data || trends) ? <StateMessage title="访问统计尚未启用" description="完成服务端统计配置后，这里会展示新的访问数据。历史访问不会补录。" />
                  : snapshot ? <>
                    {query.isError ? <div role="alert" className="analytics-notice"><p className="font-medium">刷新失败，保留上次成功读取的数据</p><p className="mt-1">数据截至 {analyticsTimestamp(report?.generatedAt || '')}。{query.error.message}</p><button className={`${control} mt-2`} type="button" onClick={() => void query.refetch()}>重试更新</button></div> : null}
                    {summary ? <div className="analytics-overview" aria-label="访问概览指标" data-wide-counts={count.format(summary.metrics.pageViews).length > 8 || uvValue(summary.metrics.uniqueVisitors, summary.coverage.uvComplete).length > 8 || undefined}>
                      <Metric
                        label={<>浏览次数 <span className="analytics-metric-abbr">PV</span></>}
                        value={count.format(summary.metrics.pageViews)}
                        delta={change && change.label !== '—' ? change.label : undefined}
                        detail={report?.traffic?.bots.pageViews ? `含 ${count.format(report.traffic.bots.pageViews)} 机器人` : change?.reason || undefined}
                      />
                      <Metric
                        label={<>访客数 <span className="analytics-metric-abbr">UV</span></>}
                        value={uvValue(summary.metrics.uniqueVisitors, summary.coverage.uvComplete).replace(/^≥/, '')}
                        prefix={!summary.coverage.uvComplete && Boolean(summary.metrics.uniqueVisitors) ? '至少' : undefined}
                        delta={uvChange && uvChange.label !== '—' ? uvChange.label : undefined}
                        detail={uvChange?.label === '—' ? uvChange.reason || undefined : undefined}
                      ><span>{filters.project ? '所选日期内，同一浏览器去重' : '各项目分别去重，同一浏览器跨项目会重复'}，不等于实际人数。{!summary.coverage.uvComplete && <span className="block">{uvCoverage(summary.coverage.identifiedPageViews, summary.metrics.pageViews)}</span>}</span></Metric>
                      <Metric
                        label={filters.project ? '统计周期' : '有访问项目'}
                        value={filters.project ? String(activeDays) : count.format(summary.metrics.activeProjects)}
                        suffix={filters.project ? '天' : ` / ${projects.length || '—'}`}
                        detail={data?.metrics.knownCountries ? `${count.format(data.metrics.knownCountries)} 个国家/地区` : undefined}
                      />
                    </div> : null}
                    {summary?.metrics.pageViews === 0 ? <p role="status" className="analytics-notice">当前范围内暂无访问记录，可扩大日期或减少筛选。</p> : null}
                    {(summary && report) || data ? (
                      <div className="grid grid-cols-1 gap-3.5 py-2 lg:grid-cols-2">
                        {summary && report ? <section id="analytics-trend" aria-label="总体访问趋势" className="min-w-0 rounded-xl border border-edge/10 bg-canvas/45 p-3.5"><AnalyticsTrend
                          projectScoped={Boolean(filters.project)} key={`${report.range.from}-${report.range.to}-${metric}`} daily={summary.daily} previousRange={report.previousRange}
                          comparisonComplete={summary.coverage.comparisonComplete} showPrevious={view.compare} onShowPreviousChange={(compare) => updateFilters({}, { compare })}
                          metric={metric} onMetricChange={(next) => updateFilters({}, { breakdownMetric: next })} complete={summary.coverage.uvComplete} previousComplete={summary.coverage.previousUvComplete}
                          onSelectDate={showingPreviousScope ? undefined : (date) => chooseDimension('date', date)}
                        /></section> : null}
                        {data ? <section id="analytics-hours" aria-label="全天时段活跃曲线" className="min-w-0">
                          <AnalyticsHours hours={data.hours} range={data.range} metric={renderedBreakdownMetric} />
                        </section> : null}
                      </div>
                    ) : null}
                    {data ? (
                      <section aria-label="核心分布" className="grid grid-cols-1 gap-3.5 py-2 lg:grid-cols-2">
                        <div className="min-w-0 rounded-xl border border-edge/10 bg-panel p-3.5 shadow-[var(--card-shadow)]">
                          <section aria-label="访问地区" ref={geographyRef} tabIndex={-1} className="scroll-mt-3 lg:scroll-mt-[calc(var(--analytics-toolbar-height,120px)+16px)]">
                            <AnalyticsBreakdown
                              key={geoTab}
                              title={DIMENSION_LABELS[geoTab]}
                              help={<>地区来自 IP 查询，不代表实际位置。{data.geography.configured && data.geography.available ? `地区未知 ${count.format(data.coverage.unknownGeoPageViews)} PV。` : ''}{geoTab === 'city' ? ' 未限定国家和省份时，同名城市会合并。' : ''}</>}
                              headerExtra={<DimensionTabs label="地理维度" value={geoTab} onChange={(geoView) => updateFilters({}, { geoView })} items={[['country', '国家'], ['region', '省/州'], ['city', '城市']]} />}
                              dimension={geoTab}
                              country={renderedFilters.country}
                              description={filters.operator === 'unknown' && !distributionStale ? '仅显示未识别网络组织的访问。地区由 IP 推测。' : undefined}
                              rows={pendingNetworkLocations ? [] : geoTab === 'country' ? data.breakdowns.countries : geoTab === 'region' ? data.breakdowns.regions : data.breakdowns.cities}
                              emptyMessage={pendingNetworkLocations ? query.isFetching ? '正在读取地区分布…' : '地区分布与当前筛选不一致，请刷新。' : undefined}
                              {...distributionProps}
                              selected={renderedFilters[geoTab]}
                              onSelect={chooseDimension}
                              disabled={distributionStale}
                              limit={5}
                            >
                              {(!data.geography.configured || !data.geography.available) ? (
                                <p className="text-[11px] text-ink-tertiary">{!data.geography.configured ? 'IP 查询未配置 · 地区未知' : 'IP 查询暂不可用 · 地区未知'}</p>
                              ) : null}
                            </AnalyticsBreakdown>
                          </section>
                        </div>
                        <div className="min-w-0 rounded-xl border border-edge/10 bg-panel p-3.5 shadow-[var(--card-shadow)]">
                          <AnalyticsBreakdown title="访问来源" dimension="referrer" help="进入网站前所在的页面或应用；来源未知表示没有可识别信息，站内访问会单独标明。" rows={data.breakdowns.referrers} {...distributionProps} selected={renderedFilters.referrer} onSelect={chooseDimension} disabled={distributionStale} getVisitUrl={analyticsReferrerUrl} limit={5} />
                        </div>
                        <div className="min-w-0 rounded-xl border border-edge/10 bg-panel p-3.5 shadow-[var(--card-shadow)]">
                          <AnalyticsBreakdown title="热门页面" dimension="path" help="按当前指标排序，点击条目可下钻查看相关访客。" rows={data.breakdowns.pages} {...distributionProps} selected={renderedFilters.path} onSelect={chooseDimension} disabled={distributionStale} getVisitUrl={(path) => projectOverview?.isEnvironment ? undefined : analyticsPageUrl(projectOverview?.liveUrl, path)} limit={5} />
                        </div>
                        <div className="min-w-0 rounded-xl border border-edge/10 bg-panel p-3.5 shadow-[var(--card-shadow)]">
                          <section aria-label="客户端分布">
                            <AnalyticsBreakdown
                              key={techTab}
                              title={DIMENSION_LABELS[techTab]}
                              help="根据客户端标记识别设备、浏览器和系统；浏览器语言不能推断所在地。"
                              headerExtra={<DimensionTabs label="客户端维度" value={techTab} onChange={(techView) => updateFilters({}, { techView })} items={[['device', '设备'], ['browser', '浏览器'], ['os', '系统'], ['language', '语言']]} />}
                              dimension={techTab}
                              rows={data.breakdowns[{ device: 'devices', browser: 'browsers', os: 'os', language: 'languages' }[techTab] as 'devices' | 'browsers' | 'os' | 'languages']}
                              {...distributionProps}
                              selected={renderedFilters[techTab]}
                              onSelect={chooseDimension}
                              disabled={distributionStale}
                              limit={5}
                            />
                          </section>
                        </div>
                      </section>
                    ) : null}
                    {!filters.project && trends ? <AnalyticsProjectSummary data={trends} overviews={projects} metric={metric} stale={showingPreviousScope} onOpen={(value) => chooseDimension('project', value)} /> : null}
                    {snapshot.dashboardError ? <div role="alert" className="analytics-notice"><p>访问分布暂时无法加载 · {snapshot.dashboardError.message}</p><button type="button" className={`${control} mt-2`} onClick={() => void query.refetch()}>重试访问分布</button></div> : null}
                    {data || trends ? <>
                      {currentOverview && (
                        <div id="analytics-more" tabIndex={-1} className="analytics-section">
                          <AnalyticsAttribution filters={filters} />
                          <AnalyticsAcquisitionPanel key={JSON.stringify(filters)} filters={filters} onSelectReferrer={(host) => chooseDimension('referrer', host)} />
                        </div>
                      )}
                      <AnalyticsTraffic id="analytics-traffic" traffic={report?.traffic} projectScoped={Boolean(filters.project)} />
                      {currentOverview && filters.project ? (
                        <ProjectBehavior key={JSON.stringify(filters)} projects={projects} filters={{ ...filters, project: filters.project }} />
                      ) : null}
                      {data ? <>
                        <section id="analytics-distributions" aria-label="网络组织与覆盖" className="analytics-section">
                          {distributionStale && <p role="status" className="analytics-notice">正在同步分布，目前显示 {renderedBreakdownMetric.toUpperCase()} 的上一次结果。</p>}
                          <AnalyticsBreakdown
                            title="网络组织"
                            help="按 IP 查询到的运营商或机构，可能是企业、云服务商或代理网络。"
                            dimension="operator"
                            rows={data.breakdowns.operators}
                            {...distributionProps}
                            selected={renderedFilters.operator}
                            onSelect={chooseDimension}
                            disabled={distributionStale}
                            limit={6}
                            description={data.breakdowns.operators.some(row => row.value === 'unknown') && (
                              <span className="flex flex-wrap items-center gap-x-3">
                                <span>“未识别组织”表示没有记录 IP 对应的运营商或机构。地区和访问来源单独统计。</span>
                                <button type="button" disabled={distributionStale} onClick={showNetworkLocations}
                                  className="analytics-text-action underline underline-offset-4 disabled:cursor-wait">
                                  查看地区分布
                                </button>
                              </span>
                            )}
                          >
                            {(!data.network.configured || !data.network.available) && (
                              <p className="mb-2 text-xs leading-5 text-ink/55">{!data.network.configured ? 'IP 查询未配置 · 网络组织未知' : 'IP 查询暂不可用'}</p>
                            )}
                          </AnalyticsBreakdown>
                        </section>
                        <DataQuality data={data} />
                      </> : null}
                      {!filters.project && trends ? <section id="analytics-project-comparison" className="analytics-section"><h3 className="mb-2 text-base font-semibold">项目比较与筛选</h3><AnalyticsProjectTrends data={trends} overviews={projects} filters={filters} metric={metric} isLoading={query.isPending} isFetching={query.isFetching} error={snapshot.trendsError} onRetry={() => void query.refetch()} onExplore={(value) => chooseDimension('project', value)} /></section> : null}
                    </> : null}
                  </> : null}
        </div>
        {!accessDenied && <div id="analytics-browser" className="analytics-section mt-5"><AnalyticsConfidence recordsOpen={ownRecords} onOpenRecords={!rangeError ? source => { if (ownRecords) closeOwnRecords(); else { ownRecordSource.current = source; setOwnRecordId(browser.identity); } } : undefined} /></div>}
        {exploration.length && !accessDenied && !rangeError ? <AnalyticsExplorer base={filters} steps={exploration} metric={metric} projects={projects} onSteps={setExploration} onClose={() => setExploration([], true)} /> : null}
      </div>
      {ownRecords && !accessDenied && !rangeError && <AnalyticsVisitor projects={projects} filters={{ visitorId: ownRecordId, from: filters.from, to: filters.to }} backLabel="返回统计" onBack={closeOwnRecords} />}
    </section>
  );
}

function ProjectBehavior({ filters, projects }: Pick<React.ComponentProps<typeof AnalyticsBehavior>, 'filters' | 'projects'>) {
  const [requested, setRequested] = useState(false);
  return (
    <section className="analytics-section">
      <div className="flex flex-wrap items-center gap-3">
        <button className={control} type="button" aria-expanded={requested} onClick={() => setRequested(!requested)}>
          {requested ? '收起访问路径与转化' : '查看访问路径与转化'}
        </button>
        <span className="text-xs text-ink-secondary">包含单次访问记录，按需加载。</span>
      </div>
      {requested && <AnalyticsBehavior projects={projects} filters={filters} showRefresh={false} />}
    </section>
  );
}

function Metric({ label, value, suffix, prefix, delta, detail, children }: { label: React.ReactNode; value: string; suffix?: string; prefix?: string; delta?: string; detail?: string; children?: React.ReactNode }) {
  return <div className="analytics-metric">
    <div className="mb-1 flex flex-wrap items-center justify-between gap-x-2 gap-y-1 text-[11px] text-ink/55">
      <span className="inline-flex items-center gap-1">{label}{children && <HelpTip label={`${typeof label === 'string' ? label : '访客数'}说明`}>{children}</HelpTip>}</span>
      {delta ? <span className="rounded bg-ink/[0.05] px-1.5 py-0.5 font-mono text-[10px] font-medium tabular-nums text-ink-secondary">{delta}</span> : null}
    </div>
    <div className="flex flex-wrap items-baseline justify-between gap-x-2 gap-y-0.5">
      <div className="break-words text-[24px] font-semibold leading-tight tabular-nums tracking-tight md:text-[26px]">{prefix && <span className="mr-1 align-baseline text-xs font-normal tracking-normal text-ink/55">{prefix}</span>}{value}{suffix ? <span className="ml-1 text-xs font-normal tracking-normal text-ink/45">{suffix}</span> : null}</div>
      {detail ? <span className="text-[11px] text-ink-tertiary">{detail}</span> : null}
    </div>
  </div>;
}

function DataQuality({ data }: { data: AnalyticsDashboard }) {
  return <footer className="border-t border-edge/15 pt-3 text-xs leading-6 text-ink/65"><div className="flex items-center gap-1 py-2"><h3 className="text-sm font-medium text-ink">数据覆盖</h3><HelpTip label="数据覆盖说明">缺少 ID 的记录只计 PV，≥ 表示 UV 仅有部分覆盖。未知表示没有可用信息；容量合并会丢失细分信息。脚本拦截、隐私设置和离线访问可能导致漏计。</HelpTip></div><div className="mb-3 flex flex-wrap gap-x-8 gap-y-2"><p>唯一 ID 覆盖 <strong className="ml-1 font-medium text-ink">{uvCoverage(data.coverage.identifiedPageViews, data.metrics.pageViews)}</strong></p><p>地区未知 <strong className="ml-1 font-medium text-ink">{count.format(data.coverage.unknownGeoPageViews)} PV</strong></p><p>容量合并 <strong className="ml-1 font-medium text-ink">{count.format(data.coverage.scopeOverflowPageViews)} PV</strong></p></div><p className="text-ink/50">数据截至 {analyticsTimestamp(data.generatedAt)}</p></footer>;
}

function StateMessage({ title, description, alert, children }: { title: string; description: string; alert?: boolean; children?: React.ReactNode }) {
  return <section role={alert ? 'alert' : 'status'} className="flex min-h-60 flex-col items-center justify-center gap-3 px-4 py-10 text-center"><h2 className="text-base font-semibold">{title}</h2><p className="max-w-md text-xs leading-6 text-ink/60">{description}</p>{children}</section>;
}

function DimensionTabs<T extends string>({ label, value, onChange, items }: { label: string; value: T; onChange: (value: T) => void; items: [T, string][] }) {
  return <div className="inline-flex flex-wrap items-center rounded-lg border border-edge/10 bg-canvas/80 p-0.5" role="group" aria-label={label}>{items.map(([key, text]) => <button key={key} type="button" aria-pressed={value === key} onClick={() => onChange(key)} className={`rounded-md px-2 py-1 text-[11px] leading-none transition ${value === key ? 'bg-panel font-semibold text-ink shadow-[0_1px_2px_rgb(0_0_0/0.07)]' : 'text-ink/60 hover:text-ink'}`}>{text}</button>)}</div>;
}
