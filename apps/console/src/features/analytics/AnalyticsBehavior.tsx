import type { ProjectOverview } from '../../types';
import { AnalyticsPageNames } from './AnalyticsPageNames';
import { useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, RefreshCw } from 'lucide-react';
import { ApiError, getAnalyticsBehavior } from '../../utils/api';
import type { BehaviorFilters, BehaviorStep, FunnelConfiguration } from './behavior-types';
import { AnalyticsJourney } from './AnalyticsJourney';
import { AnalyticsTrafficReview } from './AnalyticsTrafficReview';
import { AnalyticsVisitor } from './AnalyticsVisitor';
import { HelpTip } from '../../components/ui/HelpTip';
import { AnalyticsFunnel } from './AnalyticsFunnel';
import { number } from './analytics-metrics';
import { analyticsTimestamp } from './analytics-model';
import { saveFunnel } from './behavior-model';

export function AnalyticsBehavior({ active = true, filters, showRefresh = true, projects = [] }: { active?: boolean; filters: BehaviorFilters; showRefresh?: boolean; projects?: readonly ProjectOverview[] }) {
  const [visitor, setVisitor] = useState<{ id: string; scope: string } | null>(null);
  const visitorOpener = useRef<HTMLElement | null>(null);
  const funnelHeading = useRef<HTMLHeadingElement>(null);
  const [seed, setSeed] = useState<{ config: FunnelConfiguration; revision: number }>();
  const [funnelOpen, setFunnelOpen] = useState(false);
  const [funnelSeen, setFunnelSeen] = useState(false);
  const opener = useRef<HTMLElement | null>(null);
  const scopeKey = JSON.stringify(filters);
  // A different report scope ends the selection, including when the old filters return.
  if (visitor && visitor.scope !== scopeKey) setVisitor(null);
  const activeVisitor = visitor?.scope === scopeKey ? visitor.id : null;
  useLayoutEffect(() => {
    if (!activeVisitor && visitorOpener.current?.isConnected) {
      visitorOpener.current.scrollIntoView?.({ behavior: 'instant', block: 'nearest' });
      visitorOpener.current.focus({ preventScroll: true });
      visitorOpener.current = null;
    }
  }, [activeVisitor]);
  useLayoutEffect(() => {
    if (funnelOpen) {
      funnelHeading.current?.scrollIntoView?.({ behavior: 'instant', block: 'start' });
      funnelHeading.current?.focus({ preventScroll: true });
    } else if (opener.current?.isConnected) {
      opener.current.scrollIntoView?.({ behavior: 'instant', block: 'nearest' });
      opener.current.focus({ preventScroll: true });
    }
  }, [funnelOpen, seed, scopeKey]);
  function openFunnel(source?: HTMLElement) {
    opener.current = source || document.activeElement as HTMLElement;
    setFunnelSeen(true);
    setFunnelOpen(true);
  }
  const query = useQuery({
    queryKey: ['analytics-behavior', filters],
    queryFn: ({ signal }) => getAnalyticsBehavior(filters, signal),
    enabled: active && !activeVisitor && !funnelOpen, retry: false, staleTime: 60_000,
  });
  const denied = query.error instanceof ApiError && [401, 403].includes(query.error.status);
  const data = denied ? undefined : query.data;
  function analyze(steps: BehaviorStep[], source?: HTMLElement) {
    saveFunnel(filters.project, { steps, windowMinutes: 30 });
    openFunnel(source);
    setSeed({ config: { steps, windowMinutes: 30 }, revision: (seed?.revision || 0) + 1 });
  }
  return <AnalyticsPageNames.Provider value={data?.pageTitles || {}}><section aria-label="访问行为分析" className="behavior-workspace border-b border-edge/15 py-5">
    <div className={activeVisitor ? 'hidden' : 'flex items-start justify-between gap-3'}>
      <div><div className="flex items-center gap-1"><h3 className="text-base font-semibold">访客做了什么</h3><HelpTip label="访问行为说明">30 分钟未操作后计为新访问，跨项目分别统计；筛选后展示符合条件的完整访问。已排除采集时识别的机器人，不能认定其余均为真人。{data?.coverage.firstEventAt && `轨迹起于 ${analyticsTimestamp(data.coverage.firstEventAt)}，较早的汇总无法还原为轨迹。`}</HelpTip></div>{data && <p className="mt-1 text-xs leading-5 text-ink/55" aria-label="行为记录概览">{number.format(data.totals.pageViews)} 条页面记录 · {number.format(data.totals.events)} 条操作记录{Boolean(data.coverage.botEventsExcluded) && ` · 已排除 ${number.format(data.coverage.botEventsExcluded!)} 条机器人记录`}</p>}</div>
      {showRefresh && <button type="button" className="analytics-icon" aria-label="刷新访问路径" disabled={query.isFetching} onClick={() => void query.refetch()}><RefreshCw className={`h-4 w-4 ${query.isFetching ? 'animate-spin' : ''}`} /></button>}
    </div>
    {query.isPending && <p role="status" className="py-8 text-sm text-ink/60">正在读取访问经过的页面和事件…</p>}
    {query.error && <div role="alert" className="analytics-notice mt-4">
      {denied ? '管理会话已失效，请重新解锁。' : data ? '路径刷新失败，保留上次成功读取的数据。' : '访问路径暂时无法加载。'}
      {!denied && <button type="button" className="analytics-control ml-2" onClick={() => void query.refetch()}>重试访问路径</button>}
    </div>}
    <div hidden={funnelOpen || Boolean(activeVisitor)}>
    {data && <>
      {data.coverage.truncated || data.coverage.captureLimited ? <p role="status" className="analytics-notice mt-4">当前范围的行为记录不完整。{data.coverage.truncated ? `本次最多分析 ${number.format(data.coverage.eventLimit)} 条记录，可缩短日期范围。` : '部分日期达到采集容量，路径和漏斗只包含已记录的访问。'}</p> : null}
      {Boolean(data.coverage.incompleteVisits) && <p className="analytics-notice mt-3">{number.format(data.coverage.incompleteVisits!)} 次访问的记录不连续，未用于生成路径和漏斗。</p>}
      {data.totals.visits > 0 ? <>
        <AnalyticsTrafficReview visits={data.recentVisits || []} onVisitor={(id, source) => { visitorOpener.current = source; setVisitor({ id, scope: scopeKey }); }} />
        <AnalyticsJourney key={JSON.stringify(filters)} data={data} onFunnel={analyze} onVisitor={(id, source) => { visitorOpener.current = source; setVisitor({ id, scope: scopeKey }); }} />
      </> : <div className="behavior-empty mt-4"><p className="text-sm font-medium">{data.enabled ? '这里将显示新的访问路径' : '访问行为采集尚未启用'}</p><p className="mt-2 text-xs leading-6 text-ink/55">当前条件下还没有可分析的访问顺序。新记录到达后会出现路径图；已有 PV / UV 是汇总数据，无法还原成过去的访问路径。</p></div>}
    </>}
    {!denied && <button type="button" className="analytics-text-action mt-2" onClick={event => openFunnel(event.currentTarget)}>自定义转化漏斗</button>}
    </div>
    {!denied && activeVisitor && <AnalyticsVisitor active={active} projects={projects} pageNames={{ project: filters.project, titles: data?.pageTitles || {} }} key={`${scopeKey}:${activeVisitor}`} filters={{ visitorId: activeVisitor, from: filters.from, to: filters.to }} onBack={() => setVisitor(null)} />}
    {!denied && funnelSeen && <section hidden={!funnelOpen} className="mt-4 border-t border-edge/15 pt-4" aria-label="转化漏斗">
      <div className="flex items-center justify-between gap-3">
        <h3 ref={funnelHeading} tabIndex={-1} className="behavior-funnel-heading text-base font-semibold">转化漏斗</h3>
        <button type="button" className="analytics-text-action" onClick={() => setFunnelOpen(false)}><ArrowLeft className="h-3.5 w-3.5" />返回访问记录</button>
      </div>
      <AnalyticsFunnel key={`${filters.project}:${seed?.revision || 0}`} active={active && funnelOpen && !activeVisitor} filters={filters} nodes={data?.nodes || []} initial={seed?.config} />
    </section>}
  </section></AnalyticsPageNames.Provider>;
}
