import { useRef, useState, useLayoutEffect, useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, Copy, RefreshCw } from 'lucide-react';
import { ApiError, getAnalyticsVisitor } from '../../utils/api';
import type { VisitorFilters } from './behavior-types';
import { analyticsTimestamp } from './analytics-model';
import type { ProjectOverview } from '../../types';
import { AnalyticsVisitorTimeline, type VisitorPageNames } from './AnalyticsVisitorTimeline';
import { number } from './analytics-metrics';
import { useAnalyticsBrowser } from './AnalyticsBrowserContext';
import { HelpTip } from '../../components/ui/HelpTip';
import { AnalyticsVisitorSessions } from './AnalyticsVisitorSessions';
import { visitorLabel, visitorSessions } from './visitor-records';

type VisitorProps = { active?: boolean; filters: VisitorFilters; onBack: () => void; backLabel?: string; projects?: readonly ProjectOverview[]; pageNames?: VisitorPageNames };
export function AnalyticsVisitor(props: VisitorProps) {
  return <VisitorReading key={`${props.filters.visitorId}:${props.filters.from}:${props.filters.to}`} {...props} />;
}
function VisitorReading({ active = true, filters, onBack, backLabel = '返回访问记录', projects = [], pageNames }: VisitorProps) {
  const { identity } = useAnalyticsBrowser();
  const heading = useRef<HTMLHeadingElement>(null);
  const results = useRef<HTMLDivElement>(null);
  const revealFocus = useRef<number | null>(null);
  const [view, setView] = useState<'sessions' | 'timeline'>('sessions');
  const [limit, setLimit] = useState(10);
  const [order, setOrder] = useState<'oldest' | 'newest'>('newest');
  const [project, setProject] = useState('');
  const [copyMessage, setCopyMessage] = useState('');
  useLayoutEffect(() => {
    if (revealFocus.current === null) return;
    const targets = results.current?.querySelectorAll<HTMLElement>(view === 'sessions' ? '.visitor-session-summary' : '.analytics-visitor-record');
    const target = targets?.[revealFocus.current];
    if (target) {
      if (view === 'timeline') target.tabIndex = -1;
      target.focus({ preventScroll: true });
    }
    revealFocus.current = null;
  }, [limit, view]);
  useLayoutEffect(() => {
    heading.current?.scrollIntoView?.({ behavior: 'instant', block: 'start' });
    heading.current?.focus({ preventScroll: true });
  }, []);
  const query = useQuery({ queryKey: ['analytics-visitor', filters], queryFn: ({ signal }) => getAnalyticsVisitor(filters, signal), enabled: active, retry: false, staleTime: 60_000 });
  const denied = query.error instanceof ApiError && [401, 403].includes(query.error.status);
  const data = denied ? undefined : query.data;
  const projectIds = [...new Set(data?.records.map(record => record.project) || [])].sort();
  const projectName = (id: string) => projects.find(item => item.project === id)?.displayName || id;
  const records = (data?.records || []).filter(record => !project || record.project === project);
  const sessions = useMemo(() => {
    const grouped = visitorSessions((data?.records || []).filter(record => !project || record.project === project));
    return order === 'oldest' ? grouped.sort((a, b) => Date.parse(a.firstEventAt) - Date.parse(b.firstEventAt)) : grouped;
  }, [data?.records, project, order]);
  // The API returns newest first, including a stable tie-break for equal timestamps.
  if (order === 'oldest') records.reverse();
  const siteOnly = filters.visitorId.startsWith('site:');
  const ipCount = new Set(data?.records.flatMap(record => record.clientIp && (record.clientIpSource ?? record.context?.clientIpSource) !== 'cdn-node' ? [record.clientIp] : []) || []).size;
  const batch = view === 'sessions' ? 10 : 50;
  const available = view === 'sessions' ? sessions.length : records.length;
  async function copyIdentity() {
    try { await navigator.clipboard.writeText(filters.visitorId); setCopyMessage('已复制完整标识'); }
    catch { setCopyMessage('未能复制，可选中下方完整标识复制'); }
  }
  return <section aria-label="访客关联记录" className="visitor-reading mt-4 min-w-0 border-t border-edge/15 pt-4">
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex items-center gap-1"><h3 ref={heading} tabIndex={-1} className="behavior-funnel-heading text-lg font-semibold">{visitorLabel(filters.visitorId)}</h3><HelpTip label="访客关联说明">按完整浏览器 ID 关联，相同 IP 不会合并访客；标识不代表具体个人。短标识仅便于阅读，不用于合并记录。{siteOnly ? '此 ID 仅用于本站。' : '共享范围内的站点可关联。'}汇总仅包含本次返回范围，未标记机器人不等于已确认真人。</HelpTip></div>
      <div className="flex items-center gap-3">
        <button type="button" className="analytics-icon min-h-11 min-w-11" aria-label="刷新访客记录" disabled={query.isFetching} onClick={() => void query.refetch()}><RefreshCw className={`h-4 w-4 ${query.isFetching ? 'animate-spin' : ''}`} /></button>
        <button type="button" className="analytics-text-action min-h-11 min-w-11 sm:min-w-0" aria-label={backLabel} title={backLabel} onClick={onBack}><ArrowLeft className="h-3.5 w-3.5" /><span className="hidden sm:inline">{backLabel}</span></button>
      </div>
    </div>
    <div className="mt-2 flex flex-wrap items-center gap-x-4 text-xs text-ink/60">
      <span>{siteOnly ? '此浏览器的站内记录' : '此浏览器的跨站记录'}</span><span>浏览器标识 · {siteOnly ? '仅本站' : '可跨站关联'}</span>
      {identity === filters.visitorId && <strong className="font-medium text-ink/85" title="完整浏览器标识与当前浏览器一致">本浏览器</strong>}
      <button type="button" className="analytics-text-action min-h-11" onClick={() => void copyIdentity()}><Copy className="h-3.5 w-3.5" />复制完整 ID</button>
      {copyMessage && <span role="status">{copyMessage}</span>}
    </div>
    <code className="mt-1 block max-w-full truncate text-xs leading-6 text-ink/65" title={filters.visitorId}>{filters.visitorId}</code>
    <p className="mt-2 text-xs leading-5 text-ink/55">{filters.from} 至 {filters.to} · 北京时间</p>
    {query.isPending && <p role="status" className="py-6 text-sm text-ink/60">正在读取相同 ID 的访问记录…</p>}
    {query.error && <div role="alert" className="analytics-notice mt-4">{denied ? '管理会话已失效，请重新解锁。' : data ? '刷新失败，保留上次成功读取的访客记录。' : '访客记录暂时无法加载，请确认服务已更新。'}{!denied && <button type="button" className="analytics-control ml-2 min-h-11" onClick={() => void query.refetch()}>重试访客记录</button>}</div>}
    {data && <>
      {!data.enabled && <p role="status" className="analytics-notice mt-4">访客记录采集尚未启用。</p>}
      <div className="my-4 border-y border-edge/10 py-3">
        <p className="flex flex-wrap gap-x-5 gap-y-2 text-sm leading-6" aria-label="访客记录汇总">
          <span><strong className="text-lg font-semibold tabular-nums">{number.format(data.totals.projects)}</strong> 个项目</span>
          <span><strong className="text-lg font-semibold tabular-nums">{number.format(data.totals.visits)}</strong> 次访问</span>
          <span><strong className="text-lg font-semibold tabular-nums">{number.format(data.totals.pageViews)}</strong> 次页面浏览</span>
          <span><strong className="text-lg font-semibold tabular-nums">{number.format(data.totals.events)}</strong> 次操作</span>
          <span><strong className="text-lg font-semibold tabular-nums">{ipCount}</strong> 个已记录 IP</span>
        </p>
        {!!data.records.length && <dl className="mt-2 flex flex-wrap gap-x-6 gap-y-1 text-[11px] leading-5 text-ink/50">
          <div className="flex gap-2"><dt>范围内首次记录</dt><dd className="tabular-nums">{analyticsTimestamp(data.records.at(-1)!.occurredAt)}</dd></div>
          <div className="flex gap-2"><dt>范围内最近记录</dt><dd className="tabular-nums">{analyticsTimestamp(data.records[0].occurredAt)}</dd></div>
        </dl>}
      </div>
      {data.coverage.truncated && <p role="status" className="analytics-notice mb-4">记录较多，仅返回最近 {number.format(data.coverage.eventLimit)} 条；上方数字仅统计已返回记录，部分访问可能不完整。可缩短日期范围。</p>}
      <div className="flex flex-wrap items-center gap-3 text-xs">
        <div className="flex items-center gap-1"><div className="analytics-segment" role="group" aria-label="访客记录展示方式"><button type="button" className="!min-h-11" aria-pressed={view === 'sessions'} onClick={() => { setView('sessions'); setLimit(10); }}>按访问查看</button><button type="button" className="!min-h-11" aria-pressed={view === 'timeline'} onClick={() => { setView('timeline'); setLimit(50); }}>逐条时间线</button></div><HelpTip label="访问分组说明">同一项目的相同访问 ID 合为一次访问；不同访问不会因浏览器或 IP 相同而合并。按访问查看时，展开后的记录按先后顺序排列；逐条时间线保留所有项目的记录顺序。均为北京时间。</HelpTip></div>
        <label className="flex items-center gap-2">阅读顺序<select className="analytics-control min-h-11" value={order} onChange={event => { setOrder(event.target.value as 'oldest' | 'newest'); setLimit(batch); }}><option value="newest">{view === 'sessions' ? '最近访问在前' : '最近记录在前'}</option><option value="oldest">按先后顺序</option></select></label>
        <label className="flex min-w-0 items-center gap-2">项目筛选<select className="analytics-control min-h-11 max-w-[12rem]" value={project} onChange={event => { setProject(event.target.value); setLimit(batch); }}><option value="">全部项目</option>{projectIds.map(id => <option key={id} value={id}>{projectName(id)}</option>)}</select></label>
      </div>
      {project && <p className="mt-2 text-xs text-ink/50">下方显示 {projectName(project)} 的 {number.format(sessions.length)} 次访问 · {number.format(records.length)} 条记录；上方汇总仍为全部项目。</p>}
      <div ref={results}>{view === 'sessions' ? <AnalyticsVisitorSessions sessions={sessions} limit={limit} projects={projects} pageNames={pageNames} truncated={data.coverage.truncated} /> : <AnalyticsVisitorTimeline records={records} limit={limit} projects={projects} pageNames={pageNames} />}</div>
      {data.enabled && !data.records.length && <p role="status" className="py-6 text-sm text-ink/60">当前日期内没有相同 ID 的记录。旧记录未保存的身份无法补查。</p>}
      {data.enabled && !!data.records.length && !records.length && <p role="status" className="py-6 text-sm text-ink/60">此项目当前没有已返回的记录，请切换为全部项目查看。</p>}
      {available > limit && <button type="button" className="analytics-control mt-3 min-h-11" onClick={() => { if (limit + batch >= available) revealFocus.current = limit; setLimit(limit + batch); }}>再看 {Math.min(batch, available - limit)} {view === 'sessions' ? '次访问' : '条记录'}</button>}
      <div className="mt-4 flex items-center gap-1 border-t border-edge/10 pt-2 text-xs text-ink/50"><span>数据截至 {analyticsTimestamp(data.generatedAt)}</span><HelpTip label="访问记录与网络说明">地区来自原 IP 查询，不能确认实际位置；查询时间可能晚于访问时间。相邻记录的网络信息相同时只列一次。最后记录不代表离站，外链点击不证明目标页面已打开，片段可能不完整。</HelpTip></div>
    </>}
  </section>;
}
