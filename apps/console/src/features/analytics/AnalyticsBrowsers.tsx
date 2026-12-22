import { hashKey, useQuery } from '@tanstack/react-query';
import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { ArrowRight, ChevronLeft, ChevronRight, RefreshCw, Search, X } from 'lucide-react';
import type { AnalyticsDashboardFilters, ProjectOverview } from '../../types';
import { ApiError, getAnalyticsBrowsers } from '../../utils/api';
import { HelpTip } from '../../components/ui/HelpTip';
import { useAnalyticsBrowser } from './AnalyticsBrowserContext';
import { AnalyticsVisitor } from './AnalyticsVisitor';
import { AnalyticsProjectIcon } from './AnalyticsProjectIcon';
import { AnalyticsSourceEvidence } from './AnalyticsSourceEvidence';
import { analyticsTimestamp, dimensionValue, validateRange } from './analytics-model';
import { describeReferrer } from './analytics-source';
import { visitLocation, visitStepSummary } from './behavior-model';
import { pageName } from './AnalyticsPageNames';
import { number } from './analytics-metrics';
import { visitorLabel } from './visitor-records';
import type { BrowserActivity, BrowserDirectoryRow, BrowserReading } from './browser-directory-types';
import './browser-directory.css';

type BrowsersProps = {
  active?: boolean;
  filters: AnalyticsDashboardFilters;
  projects?: readonly ProjectOverview[];
  onSource?: (source: string) => void;
  onPage?: (project: string, path: string) => void;
  activityValue?: BrowserActivity;
  onActivityChange?: (activity: BrowserActivity) => void;
  searchValue?: string;
  onSearchChange?: (search: string) => void;
  visitorValue?: string | null;
  onVisitorChange?: (visitor: string | null) => void;
  pageValue?: number;
  pageSizeValue?: BrowserReading['pageSize'];
  sortValue?: BrowserReading['sort'];
  densityValue?: BrowserReading['density'];
  onReadingChange?: (patch: Partial<BrowserReading>) => void;
  showRefresh?: boolean;
  title?: string;
  showRange?: boolean;
};
function recordedPageLabel(step: BrowserDirectoryRow['recentVisit']['trail'][number]) {
  if (step.title) return step.title;
  if (step.pageUrl) {
    try {
      const path = new URL(step.pageUrl).pathname;
      if (path !== step.value) {
        try { return decodeURI(path); } catch { return path; }
      }
    } catch { /* The API validates URLs; retain the recorded path on failure. */ }
  }
  return pageName(step.value);
}
function sourceHeading(name: string) {
  if (name === '来源未知') return name;
  if (name === '站内访问') return '站内继续浏览';
  if (name === '其他 / 合并记录') return '其他来源';
  return `来自 ${name}`;
}
function directoryStepLabel(step: BrowserDirectoryRow['recentVisit']['trail'][number]) {
  if (step.type === 'path') return recordedPageLabel(step);
  if (step.value === 'download' && step.target) {
    try {
      const url = new URL(step.target);
      let filename = url.pathname.split('/').at(-1) || '';
      try { filename = decodeURIComponent(filename); } catch { /* Retain the recorded encoding. */ }
      return `点击下载 · ${filename && !filename.includes(':id') ? filename : url.hostname}`;
    } catch { /* Retain the existing missing/invalid-target presentation. */ }
  }
  const summary = visitStepSummary(step);
  return [summary.label, summary.detail].filter(Boolean).join(' · ');
}

export function AnalyticsBrowsers(props: BrowsersProps) {
  return <BrowserDirectory key={hashKey([props.filters])} {...props} />;
}

function BrowserDirectory({ active = true, filters, projects = [], onSource, onPage, activityValue, onActivityChange, searchValue, onSearchChange, visitorValue, onVisitorChange, pageValue, pageSizeValue, sortValue, densityValue, onReadingChange, showRefresh = true, title = '访客记录', showRange = true }: BrowsersProps) {
  const browser = useAnalyticsBrowser();
  const [localActivity, setLocalActivity] = useState<BrowserActivity>('all');
  const activity = activityValue ?? localActivity;
  const [seenActivity, setSeenActivity] = useState(activity);
  const [draft, setDraft] = useState(searchValue ?? '');
  const [localSearch, setLocalSearch] = useState(searchValue ?? '');
  const search = (searchValue ?? localSearch).trim();
  const [seenSearch, setSeenSearch] = useState(searchValue);
  const [localReading, setLocalReading] = useState<BrowserReading>({ page: 1, pageSize: 50, sort: 'recent', density: 'compact' });
  const page = pageValue ?? localReading.page;
  const pageSize = pageSizeValue ?? localReading.pageSize;
  const sort = sortValue ?? localReading.sort;
  const density = densityValue ?? localReading.density;
  const offset = (page - 1) * pageSize;
  function changeReading(patch: Partial<BrowserReading>) {
    setLocalReading(previous => ({ ...previous, ...patch }));
    onReadingChange?.(patch);
  }
  function setOffset(next: number) { changeReading({ page: Math.floor(next / pageSize) + 1 }); }
  // History changes can update controlled values without changing the date or
  // dimension scope. Adjust before committing so draft/rows never disagree.
  if (activity !== seenActivity) { setSeenActivity(activity); setLocalReading(previous => ({ ...previous, page: 1 })); }
  if (searchValue !== seenSearch) {
    setSeenSearch(searchValue);
    if (searchValue !== undefined) { setDraft(searchValue); setLocalSearch(searchValue); }
    setLocalReading(previous => ({ ...previous, page: 1 }));
  }
  const [localVisitor, setLocalVisitor] = useState<string | null>(null);
  const visitor = visitorValue === undefined ? localVisitor : visitorValue;
  const previousVisitor = useRef(visitor);
  const input = useRef<HTMLInputElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const retry = useRef<HTMLButtonElement>(null);
  const rows = useRef(new Map<string, HTMLButtonElement>());
  const returnFocus = useRef<string | null>(null);
  const pageFocus = useRef(false);
  const rangeError = validateRange(filters.from, filters.to);
  const directoryActive = active && !visitor;
  const searchPending = draft.trim() !== search;
  useEffect(() => {
    if (!directoryActive || draft.trim() === search) return;
    const timer = window.setTimeout(() => {
      if (searchValue === undefined) setLocalSearch(draft.trim());
      onSearchChange?.(draft.trim());
      setLocalReading(previous => ({ ...previous, page: 1 }));
    }, 250);
    return () => window.clearTimeout(timer);
  }, [directoryActive, draft, search, searchValue, onSearchChange]);
  const query = useQuery({
    queryKey: ['analytics-browsers', filters, { activity, search, offset, limit: pageSize, sort }],
    queryFn: ({ signal }) => getAnalyticsBrowsers({ ...filters, activity, search, offset, limit: pageSize, ...(sort !== 'recent' ? { sort } : {}) }, signal),
    enabled: directoryActive && !rangeError && !browser.denied, retry: false, staleTime: 60_000, refetchInterval: 60_000,
  });
  const denied = browser.denied || query.error instanceof ApiError && [401, 403].includes(query.error.status);
  const unsupported = query.error instanceof ApiError && [404, 405, 501].includes(query.error.status);
  const scoped = denied ? undefined : query.data;
  const recoveryOffset = scoped && scoped.pagination.matched > 0 && scoped.pagination.offset >= scoped.pagination.matched
    ? Math.floor((scoped.pagination.matched - 1) / pageSize) * pageSize : null;
  const data = searchPending || recoveryOffset !== null ? undefined : scoped;
  useEffect(() => {
    if (!directoryActive || recoveryOffset === null || query.isFetching) return;
    let active = true;
    // Reconcile a server page that became empty after retention or a refresh.
    // Defer until this response has committed, and discard superseded scopes.
    queueMicrotask(() => { if (active) { pageFocus.current = true; setLocalReading(previous => ({ ...previous, page: Math.floor(recoveryOffset / pageSize) + 1 })); onReadingChange?.({ page: Math.floor(recoveryOffset / pageSize) + 1 }); } });
    return () => { active = false; };
  }, [directoryActive, recoveryOffset, query.isFetching, pageSize, onReadingChange]);
  useLayoutEffect(() => {
    if (!active) return;
    const previous = previousVisitor.current;
    previousVisitor.current = visitor;
    if (previous && !visitor) returnFocus.current = previous;
    if (visitor && !denied) return;
    if (returnFocus.current) {
      const target = rows.current.get(returnFocus.current) || heading.current;
      target?.scrollIntoView?.({ behavior: 'instant', block: 'nearest' });
      target?.focus({ preventScroll: true });
      returnFocus.current = null;
    } else if (pageFocus.current && !query.isFetching) {
      const first = data?.browsers[0]?.visitorId;
      const target = first ? rows.current.get(first) : retry.current || heading.current;
      target?.scrollIntoView?.({ behavior: 'instant', block: 'start' });
      target?.focus({ preventScroll: true });
      pageFocus.current = false;
    }
  }, [active, visitor, denied, data, query.isFetching]);
  function choosePage(next: number) {
    pageFocus.current = true;
    setOffset(next);
  }
  if (visitor && !denied && !rangeError) return <section className="browser-directory-detail" aria-label="浏览器全部记录"><p className="mt-4 text-sm leading-6 text-ink/65">此浏览器在日期范围内的全部记录 · {filters.project ? '项目、来源、页面等目录' : '来源、页面等目录'}筛选不用于下方详情</p><AnalyticsVisitor active={active} projects={projects} filters={{ visitorId: visitor, from: filters.from, to: filters.to }} backLabel="返回访客目录" onBack={() => { returnFocus.current = visitor; if (visitorValue === undefined) setLocalVisitor(null); onVisitorChange?.(null); }} /></section>;
  const tasks = [
    ['all', '全部浏览器', scoped?.totals.browsers],
    ['repeat', '多次访问', scoped?.totals.repeatBrowsers],
    ['multi', '继续浏览', scoped?.totals.multiPageBrowsers],
    ['download', '点过下载', scoped?.totals.downloadBrowsers],
    ['outbound', '外链点击', scoped?.totals.outboundBrowsers],
  ] as const;
  return <section id="analytics-visitors" className={`browser-directory browser-directory-${density} analytics-section border-t border-edge/15 py-5`} aria-label="浏览器访客目录" aria-busy={query.isFetching || searchPending}>
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="min-w-0"><div className="flex items-center gap-1"><h2 ref={heading} tabIndex={-1} className="behavior-funnel-heading text-sm font-semibold">{title}</h2><HelpTip label="访客目录统计说明"><p>按所选范围内的完整浏览器 ID 关联，不代表具体个人；相同 IP 不会合并记录。</p><p>多次访问指范围内至少两次已记录访问，不能判断是否首次来访。继续浏览指至少一次访问浏览了不同页面。</p><p>下载与外链数据只证明链接点击，不证明下载完成、安装成功或目标页面已打开。各项可能重叠，不能相加。</p><p>已排除识别到的机器人，其余不等于已确认真人。身份缺失的记录单独列出；同一次访问可能同时包含已关联和未关联的记录，两处访问数量不能相加。来源筛选保留符合条件访问的其他步骤，不能据此确认转化归因。</p>{scoped && <p>已读取 {number.format(scoped.coverage.scannedEvents)} 条记录，排除 {number.format(scoped.coverage.botEventsExcluded)} 条已识别机器人记录。{scoped.excludedProjects.length > 0 && `目录不包含 ${scoped.excludedProjects.join('、')}。`}</p>}</HelpTip></div></div>
      {showRefresh && <button type="button" className="analytics-icon min-h-11 min-w-11" aria-label="刷新访客目录" disabled={denied || query.isFetching || searchPending || Boolean(rangeError)} onClick={() => void query.refetch()}><RefreshCw className={`h-4 w-4 ${query.isFetching ? 'animate-spin' : ''}`} /></button>}
    </div>
    <div className="browser-directory-scope">{showRange && <span>{filters.from} 至 {filters.to} · 北京时间</span>}{scoped && <span aria-label="所选范围浏览器汇总">{number.format(scoped.totals.visits)} 次已关联访问 · {number.format(scoped.totals.pageViews)} 次页面浏览 · {number.format(scoped.totals.events)} 条操作记录</span>}</div>
    <div className="browser-directory-tasks" role="group" aria-label="按访客行为查看">
      {tasks.map(([value, label, count]) => <button key={value} type="button" aria-label={label} aria-pressed={activity === value} onClick={() => { if (activityValue === undefined) setLocalActivity(value); onActivityChange?.(value); setLocalReading(previous => ({ ...previous, page: 1 })); }}><span>{label}</span><strong>{count === undefined ? '—' : number.format(count)}</strong></button>)}
    </div>
    <div className="browser-directory-toolbar">
      <div className="browser-directory-search"><Search className="h-4 w-4 shrink-0" aria-hidden="true" /><input ref={input} type="search" aria-label="搜索日期范围内的访客" placeholder="搜索页面、来源或访客 ID" value={draft} onChange={event => setDraft(Array.from(event.target.value).slice(0, 256).join(''))} />{draft && <button type="button" aria-label="清除访客搜索" onClick={() => { setDraft(''); if (searchValue === undefined) setLocalSearch(''); onSearchChange?.(''); setLocalReading(previous => ({ ...previous, page: 1 })); input.current?.focus(); }}><X className="h-3.5 w-3.5" /></button>}</div>
    <div className="browser-directory-controls">
      <label>排序<select className="analytics-control" aria-label="访客排序" value={sort} onChange={event => changeReading({ sort: event.target.value as BrowserReading['sort'], page: 1 })}><option value="recent">最近来访</option><option value="visits">访问次数最多</option><option value="pageviews">浏览页面最多</option><option value="downloads">下载点击最多</option></select></label>
      <details className="browser-directory-preferences"><summary>列表设置</summary><div>
        <label>每页<select className="analytics-control" aria-label="每页访客数量" value={pageSize} onChange={event => changeReading({ pageSize: Number(event.target.value) as BrowserReading['pageSize'], page: 1 })}>{[25, 50, 100].map(size => <option key={size} value={size}>{size} 个</option>)}</select></label>
        <div className="analytics-segment" role="group" aria-label="访客列表密度"><button type="button" aria-pressed={density === 'compact'} onClick={() => changeReading({ density: 'compact' })}>紧凑</button><button type="button" aria-pressed={density === 'comfortable'} onClick={() => changeReading({ density: 'comfortable' })}>详细</button></div>
      </div></details>
    </div>
    </div>
    <nav className="browser-directory-pagination browser-directory-pagination-top" aria-label="访客目录顶部分页" hidden={!query.isFetching && (!data || data.pagination.matched === 0)}>
      <span>{data ? `${number.format(data.pagination.matched)} 个匹配浏览器${activity !== 'all' || search ? ' · 上方数字仍为所选范围' : ''}` : '正在读取分页…'}</span>
      <div className="browser-directory-page-actions">
        <button type="button" className="analytics-control" aria-label="上一页访客" disabled={query.isFetching || !data || page <= 1} onClick={() => choosePage((page - 2) * pageSize)}><ChevronLeft className="h-4 w-4" aria-hidden="true" /></button>
        <span>第 {page} / {data ? Math.max(1, Math.ceil(data.pagination.matched / pageSize)) : '—'} 页</span>
        <button type="button" className="analytics-control" aria-label="下一页访客" disabled={query.isFetching || !data || offset + (data.browsers.length || 0) >= data.pagination.matched} onClick={() => choosePage(page * pageSize)}><ChevronRight className="h-4 w-4" aria-hidden="true" /></button>
      </div>
    </nav>
    {rangeError && <p role="alert" className="analytics-notice">{rangeError}</p>}
    {!denied && (query.isPending && !rangeError || searchPending || recoveryOffset !== null) && <p role="status" className="py-6 text-sm text-ink/60">{searchPending ? '正在查找符合条件的浏览器…' : '正在读取所选范围的访客记录…'}</p>}
    {(query.error || browser.denied) && (denied || !searchPending) && <div role="alert" className="analytics-notice">{denied ? '管理会话已失效，请重新解锁。' : data ? '刷新失败，保留上次成功读取的访客目录。' : unsupported ? '统计服务尚不支持访客目录，请更新服务后重试。' : '访客目录暂时无法加载，请重试或确认统计服务已更新。'}{!denied && <button ref={retry} type="button" className="analytics-control ml-2 min-h-11" onClick={() => void query.refetch()}>重试访客目录</button>}</div>}
    {data && <>
      {!data.enabled && <p role="status" className="analytics-notice">访客记录采集尚未启用。</p>}
      {(data.coverage.truncated || data.coverage.captureLimited) && <p role="status" className="analytics-notice">当前日期范围的记录不完整。{data.coverage.truncated ? `仅分析最近 ${number.format(data.coverage.eventLimit ?? data.coverage.scannedEvents)} 条已保存记录，可缩短日期范围。` : '部分日期达到采集容量，目录仅包含已记录内容。'}目录数字不是完整访问总数。</p>}
      {data.coverage.partialVisits > 0 && <p className="browser-directory-note">{number.format(data.coverage.partialVisits)} 次访问只保留了部分可关联记录。</p>}
      {(data.coverage.missingIdentityEvents > 0 || data.unidentified.visits > 0) && <p className="browser-directory-note" aria-label="未关联身份的记录">{number.format(data.unidentified.visits)} 次访问包含未关联身份的记录 · {number.format(data.unidentified.pageViews)} 次页面浏览 · {number.format(data.unidentified.events)} 条操作记录。{number.format(data.coverage.missingIdentityEvents)} 条记录缺少完整 ID。</p>}
      <ol className="browser-directory-list" aria-label="日期范围内的浏览器列表">
        {data.browsers.map(row => <BrowserRow key={row.visitorId} row={row} projects={projects} own={row.visitorId === browser.identity} onSource={onSource} onPage={onPage} onOpen={() => { if (visitorValue === undefined) setLocalVisitor(row.visitorId); onVisitorChange?.(row.visitorId); }} summaryRef={element => { if (element) rows.current.set(row.visitorId, element); else rows.current.delete(row.visitorId); }} />)}
      </ol>
      {data.enabled && data.pagination.matched === 0 && <p role="status" className="py-6 text-sm text-ink/60">{activity === 'all' && !search ? '当前范围没有可关联浏览器的记录。身份未保存的访问无法补查。' : '当前日期和筛选下未记录到匹配的浏览器。可清除搜索、切换行为或扩大日期范围。'}</p>}
      <p className="browser-directory-note">数据截至 {analyticsTimestamp(data.generatedAt)}</p>
    </>}
    <div hidden={!query.isFetching && (!data || data.pagination.matched === 0)}>
      <DirectoryPagination data={data?.pagination} summary={data ? `${number.format(offset + 1)}–${number.format(offset + data.browsers.length)} / ${number.format(data.pagination.matched)} 个浏览器` : undefined} filtered={activity !== 'all' || Boolean(search)} page={page} pageSize={pageSize} busy={query.isFetching || searchPending || denied || Boolean(rangeError)} onPage={next => choosePage((next - 1) * pageSize)} />
    </div>
  </section>;
}

function DirectoryPagination({ data, summary, filtered, page, pageSize, busy, onPage }: {
  data?: { matched: number }; summary?: string; filtered: boolean; page: number; pageSize: number; busy: boolean; onPage: (page: number) => void;
}) {
  const pages = data ? Math.max(1, Math.ceil(data.matched / pageSize)) : 0;
  const disabled = busy || !data || !data.matched;
  return <nav className="browser-directory-pagination" aria-label="访客目录分页">
    <span>{summary ?? (data ? `${number.format(data.matched)} 个匹配浏览器${filtered ? ' · 上方数字仍为所选范围' : ''}` : '正在读取分页…')}</span>
    <div className="browser-directory-page-actions">
      <button type="button" className="analytics-control" disabled={disabled || page <= 1} onClick={() => onPage(1)}>首页</button>
      <button type="button" className="analytics-control" aria-label="上一页" disabled={disabled || page <= 1} onClick={() => onPage(page - 1)}><ChevronLeft className="h-4 w-4" aria-hidden="true" /></button>
      <DirectoryPageJump key={`${page}:${pageSize}`} page={page} pages={pages} disabled={disabled} onPage={onPage} />
      <button type="button" className="analytics-control" aria-label="下一页" disabled={disabled || page >= pages} onClick={() => onPage(page + 1)}><ChevronRight className="h-4 w-4" aria-hidden="true" /></button>
      <button type="button" className="analytics-control" disabled={disabled || page >= pages} onClick={() => onPage(pages)}>末页</button>
    </div>
  </nav>;
}

function DirectoryPageJump({ page, pages, disabled, onPage }: { page: number; pages: number; disabled: boolean; onPage: (page: number) => void }) {
  const [draft, setDraft] = useState(String(page));
  const [error, setError] = useState('');
  return <form className="browser-directory-jump" onSubmit={event => {
    event.preventDefault();
    const next = Number(draft);
    if (!Number.isInteger(next) || next < 1 || next > pages) { setError(`请输入 1 至 ${pages} 的页码`); return; }
    setError('');
    if (!disabled && next !== page) onPage(next);
  }}>
    <span>第</span><input type="number" inputMode="numeric" min={1} max={pages || 1} required aria-label="访客页码" value={draft} disabled={disabled} onChange={event => { setDraft(event.target.value); setError(''); }} /><span>/ {pages || '—'} 页</span>
    <button type="submit" className="analytics-text-action" disabled={disabled}>前往</button>
    {error && <span role="alert">{error}</span>}
  </form>;
}

function BrowserRow({ row, projects, own, onSource, onPage, onOpen, summaryRef }: {
  row: BrowserDirectoryRow; projects: readonly ProjectOverview[]; own: boolean;
  onSource?: BrowsersProps['onSource']; onPage?: BrowsersProps['onPage']; onOpen: () => void;
  summaryRef: (element: HTMLButtonElement | null) => void;
}) {
  const overview = projects.find(project => project.project === row.recentVisit.project);
  const name = overview?.displayName || row.recentVisit.project;
  const otherProjects = row.projects.filter(project => project !== row.recentVisit.project);
  const otherNames = otherProjects.map(project => projects.find(overview => overview.project === project)?.displayName || project);
  const location = visitLocation(row.latestContext).label;
  const pages = [...new Map(row.recentVisit.trail.filter(step => step.type === 'path').map(step => [step.value, step])).values()];
  const sources = row.sources.length ? row.sources.map(source => sourceHeading(describeReferrer(source).name)).join(' · ') : '来源未记录';
  const environment = [row.latestContext?.device && dimensionValue('device', row.latestContext.device), row.latestContext?.browser && dimensionValue('browser', row.latestContext.browser)].filter(Boolean).join(' / ') || '环境未记录';
  const clock = analyticsTimestamp(row.lastEventAt).replace(' 北京时间', '');
  return <li className="browser-directory-row">
    <div className="browser-directory-origin"><AnalyticsProjectIcon value={overview?.iconUrl} project={row.recentVisit.project} /><strong>{name}</strong>{otherProjects.length > 0 && <span title={`范围内还访问过：${otherNames.join('、')}`}>· 另{number.format(otherProjects.length)}个项目</span>}{onSource && row.sources.length > 0 ? row.sources.map((source, index) => <span key={source} className="inline-flex items-center"><button type="button" className="analytics-text-action" aria-label={`查看来源相关访问：${describeReferrer(source).name}`} onClick={() => onSource(source)}>{sourceHeading(describeReferrer(source).name)}</button>{index === 0 && <AnalyticsSourceEvidence source={source} />}</span>) : <><span>{sources}</span>{row.sources[0] && <AnalyticsSourceEvidence source={row.sources[0]} />}</>}</div>
    <button ref={summaryRef} type="button" className="browser-directory-open" aria-label={`查看浏览器记录：${visitorLabel(row.visitorId)}`} onClick={onOpen}>
      <span className="browser-directory-main">
        <span className="browser-directory-trail">{row.recentVisit.trail.map((step, index) => {
          return <span key={index} title={step.type === 'event' && step.value === 'download' ? step.target : undefined}>{index > 0 && <span className="browser-directory-arrow" aria-hidden="true">{row.recentVisit.totalSteps > row.recentVisit.trail.length && index > 1 ? ' … ' : ' → '}</span>}{directoryStepLabel(step)}</span>;
        })}</span>
        <span className="browser-directory-identity"><span>{own ? '本浏览器' : visitorLabel(row.visitorId)}</span><span>{row.identityScope === 'shared' ? '可跨站关联' : '仅本站'}</span><span>最近访问摘要{row.recentVisit.totalSteps > row.recentVisit.trail.length ? ` · ${number.format(row.recentVisit.totalSteps)} 条记录的片段` : ''}{row.recentVisit.partial ? ' · 不完整' : ''}</span></span>
        <span className="browser-directory-context"><span>{environment}</span><span>IP 推测地区：{row.latestContext ? location : '未记录'}</span>{row.latestContext?.clientIpSource === 'cdn-node' && <span>访客 IP 未记录</span>}</span>
      </span>
      <span className="browser-directory-outcome"><strong>{number.format(row.visits)} 次访问<span> · {number.format(row.pageViews)} 次浏览</span></strong><span>{row.downloadClicks > 0 ? `点过下载 · ${number.format(row.downloadClicks)} 次点击` : row.events === 0 ? '未记录操作' : `${number.format(row.events)} 条操作记录`}</span>{row.outboundClicks > 0 && <span>外链点击 · {number.format(row.outboundClicks)} 次</span>}{row.partialVisits > 0 && <span>部分访问不完整</span>}<time dateTime={row.lastEventAt} title={`范围内最近记录：${analyticsTimestamp(row.lastEventAt)}`}>{clock}</time></span>
      <ArrowRight className="h-4 w-4 shrink-0 text-ink/50" aria-hidden="true" />
    </button>
    {onPage && pages.length > 0 && <details className="browser-directory-content-filter"><summary>筛选内容</summary><div>{pages.map(step => <button key={step.value} type="button" className="analytics-text-action min-h-11" aria-label={`查看${step.value.includes('/:id') ? '合并历史页面' : '页面'}相关访问：${name} ${step.value}`} onClick={() => onPage(row.recentVisit.project, step.value)}>{step.value.includes('/:id') ? `历史合并范围 · ${pageName(step.value)}` : recordedPageLabel(step)}<ArrowRight className="h-3 w-3 shrink-0" aria-hidden="true" /></button>)}</div></details>}
  </li>;
}
