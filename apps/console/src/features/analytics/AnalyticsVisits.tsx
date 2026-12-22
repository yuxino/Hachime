import { useAnalyticsBrowser } from './AnalyticsBrowserContext';
import { AnalyticsClientIpSource, AnalyticsLocationEvidence } from './AnalyticsLocationEvidence';
import { usePageName } from './AnalyticsPageNames';
import { describeLinkSource, describeReferrer } from './analytics-source';
import { useLayoutEffect, useRef, useState, type RefObject } from 'react';
import { ArrowLeft, ArrowRight, ChevronDown, FileText, MousePointer2, Search, X } from 'lucide-react';
import type { BehaviorStep, RecentBehaviorVisit } from './behavior-types';
import { analyticsTimestamp, dimensionValue } from './analytics-model';
import { formatClientIps, visitStepSummary, stepInterval, stepKey, visitClientIps, visitIpChanged, visitLocation, visitTimeline } from './behavior-model';
import { AnalyticsStep } from './AnalyticsStep';
import { CountryFlag } from './AnalyticsIdentity';
import { visitorLabel, visitSpan } from './visitor-records';
import './visitor-list.css';
import { HelpTip } from '../../components/ui/HelpTip';

const timestamp = (value: string) => analyticsTimestamp(value).replace(' 北京时间', '');

export function AnalyticsVisits({ visits, available, filtered, truncated, onFunnel, onVisitor, onBack, headingRef }: {
  visits: RecentBehaviorVisit[];
  available: number;
  filtered: boolean;
  truncated: boolean;
  onFunnel: (steps: BehaviorStep[], source?: HTMLElement) => void;
  onVisitor?: (visitorId: string, source: HTMLElement) => void;
  onBack?: () => void;
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const { identity } = useAnalyticsBrowser();
  const pageName = usePageName();
  const label = (step: BehaviorStep) => {
    if (step.type === 'path') return pageName(step.value);
    const summary = visitStepSummary(step);
    return [summary.label, summary.detail].filter(Boolean).join(' · ');
  };
  const [more, setMore] = useState(false);
  const [view, setView] = useState<'visits' | 'browsers'>('visits');
  const [search, setSearch] = useState('');
  const searchInput = useRef<HTMLInputElement>(null);
  const [openVisits, setOpenVisits] = useState<Set<string>>(() => new Set());
  const summaries = useRef(new Map<string, HTMLElement>());
  const pendingFocus = useRef<HTMLElement | null>(null);
  const occurrences = new Map<string, number>();
  const records = visits.map(visit => {
    // Starting records remain stable when a poll adds visits or appends later steps.
    // The ordinal keeps indistinguishable starts independently expandable.
    const start = visit.visitId || JSON.stringify([visit.firstEventAt, stepKey(visit.steps[0])]);
    const occurrence = occurrences.get(start) || 0;
    occurrences.set(start, occurrence + 1);
    return { visit, id: `${start}:${occurrence}` };
  });
  const listExpanded = more;
  const needle = search.trim().toLocaleLowerCase();
  const matched = records.filter(({ visit }) => !needle || [visit.visitorId, visitorLabel(visit.visitorId), visitLocation(visit.context).label,
    visit.context?.referrer && describeReferrer(visit.context.referrer).name, visit.context?.browser, visit.context?.device,
    ...visitClientIps(visit), ...visit.steps.flatMap(step => [step.value, label(step), step.target, 'pageUrl' in step ? step.pageUrl : ''])]
    .filter(Boolean).join(' ').toLocaleLowerCase().includes(needle));
  const groups = new Map<string, typeof records>();
  for (const record of matched) {
    // Missing identities remain independent; neither IP nor an absent ID links visits.
    const key = record.visit.visitorId || `missing:${record.id}`;
    groups.set(key, [...(groups.get(key) || []), record]);
  }
  const visible = view === 'visits' ? matched.slice(0, more ? 20 : 10) : [...groups.values()].slice(0, more ? 20 : 10).flat();
  const resultCount = view === 'visits' ? matched.length : groups.size;
  const knownBrowsers = new Set(visits.flatMap(visit => visit.visitorId ? [visit.visitorId] : []));
  useLayoutEffect(() => {
    if (pendingFocus.current?.isConnected) {
      pendingFocus.current.scrollIntoView?.({ behavior: 'instant', block: 'nearest' });
      pendingFocus.current.focus({ preventScroll: true });
    }
    pendingFocus.current = null;
  }, [openVisits, more]);
  function toggleVisit(id: string) {
    pendingFocus.current = summaries.current.get(id) || null;
    setOpenVisits(current => {
      const next = new Set(current);
      if (next.has(id)) next.delete(id); else next.add(id);
      return next;
    });
  }
  return <section aria-label="最近访问" className="visitor-recent mt-1">
    <div className="flex flex-wrap items-baseline justify-between gap-2">
      <div className="flex items-center gap-1"><h4 ref={headingRef} tabIndex={-1} className="behavior-funnel-heading text-sm font-medium">{filtered ? '符合条件的最近访问' : '最近访问'}</h4><HelpTip label="访问时间线说明">按设备上报时间展示，均为北京时间。相邻记录的间隔不等于停留时长；无后续记录不代表已经离站。浏览器 ID 用于关联，IP 仅作网络线索。</HelpTip></div>
      {onBack && <button type="button" className="analytics-text-action" onClick={onBack}><ArrowLeft className="h-3.5 w-3.5" />返回路径图</button>}
    </div>
    <p className="visitor-sample">最近 {available} 次访问样本{filtered ? ` · 当前条件 ${visits.length} 次` : ''} · {knownBrowsers.size} 个已记录浏览器{visits.some(visit => !visit.visitorId) ? ' · 含身份未记录的访问' : ''}{truncated ? ' · 记录不完整' : ''}<span>北京时间</span></p>
    <div className="visitor-list-toolbar">
      <div className="analytics-segment" role="group" aria-label="访问记录视图">
        <button type="button" aria-pressed={view === 'visits'} onClick={() => { setView('visits'); setMore(false); }}>按访问</button>
        <button type="button" aria-pressed={view === 'browsers'} onClick={() => { setView('browsers'); setMore(false); }}>按浏览器</button>
      </div>
      <div className="visitor-search"><Search className="h-4 w-4 shrink-0" aria-hidden="true" /><input ref={searchInput} type="search" aria-label="搜索最近访问样本" placeholder="搜索 ID、IP、页面、来源…" value={search} onChange={event => { setSearch(event.target.value); setMore(false); }} />{search && <button type="button" aria-label="清除访问搜索" onClick={() => { setSearch(''); setMore(false); searchInput.current?.focus(); }}><X className="h-3.5 w-3.5" /></button>}</div>
    </div>
    {needle && <p role="status" className="visitor-sample">在当前样本中找到 {matched.length} 次访问</p>}
    <div className="visitor-list">
      {visible.map(({ visit, id }, index) => {
        const timeline = visitTimeline(visit);
        const pathSteps = timeline.filter(step => step.type === 'path');
        const preview = timeline.length <= 3 ? timeline : [timeline[0], timeline[1], timeline.at(-1)!];
        const previous = visible[index - 1];
        const browserBoundary = view === 'browsers' && (!previous || previous.visit.visitorId !== visit.visitorId || !visit.visitorId);
        const browserVisits = groups.get(visit.visitorId || `missing:${id}`)?.length || 1;
        const events = visit.steps.filter(step => step.type === 'event').length;
        const source = visit.context?.referrer ? describeReferrer(visit.context.referrer).name : '来源未记录';
        const linkSource = describeLinkSource(visit.context);
        const location = visitLocation(visit.context);
        return <div key={id}>
        {browserBoundary && <div className="visitor-browser-group"><strong title={visit.visitorId || undefined}>{visit.visitorId === identity && identity ? '本浏览器' : visitorLabel(visit.visitorId)}</strong><span>样本内 {browserVisits} 次访问{!visit.visitorId ? ' · 无法关联' : ''}</span></div>}
        <details open={openVisits.has(id)} className="behavior-visit visitor-list-record">
        <summary ref={element => { if (element) summaries.current.set(id, element); else summaries.current.delete(id); }} className="behavior-visit-summary visitor-record-summary" aria-label={`查看访问 ${timestamp(visit.firstEventAt)} 的经过，${visitorLabel(visit.visitorId)}，IP 归属 ${location.label}`} onClick={event => { event.preventDefault(); toggleVisit(id); }}>
          <time dateTime={visit.firstEventAt} className="behavior-visit-time tabular-nums">
            <span className="text-xs text-ink/55">{timestamp(visit.firstEventAt).slice(0, 10)}</span>
            <strong className="text-base font-medium">{timestamp(visit.firstEventAt).slice(11)}</strong>
          </time>
          <span className="visitor-record-main">
            <span className="visitor-record-identity"><strong title={visit.visitorId || undefined}>{visit.visitorId === identity && identity ? '本浏览器' : visitorLabel(visit.visitorId)}</strong><span>{visit.visitorId ? visit.identityScope === 'shared' ? '跨站 ID' : '本站 ID' : '身份未知'}</span>{visit.identityCoverage === 'partial' && <span>部分身份缺失</span>}{visit.context?.device === 'bot' || visit.context?.browser === 'bot' ? <span>已识别机器人</span> : null}</span>
            <span className="visitor-record-path" title={preview.map(label).join(' → ')}>{preview.map((step, index) => <span key={index}>{index > 0 && <span className="mx-1.5 text-ink/35">{timeline.length > 3 && index === 2 ? '→ … →' : '→'}</span>}{label(step)}{step.repeats > 1 && <span className="ml-1 text-xs text-ink/45">×{step.repeats}</span>}</span>)}</span>
            <span className="visitor-record-context"><span title="地区由 IP API 推测，不能确认实际位置"><CountryFlag country={location.country} />{location.label}</span><span>{[visit.context?.device && dimensionValue('device', visit.context.device), visit.context?.browser && dimensionValue('browser', visit.context.browser)].filter(Boolean).join(' / ') || '环境未记录'}</span><span title={linkSource || undefined}>来源：{source}</span></span>
          </span>
          <span className="visitor-record-counts"><strong>{new Set(pathSteps.map(step => step.value)).size} 页{events ? ` · ${events} 操作` : ''}</strong><span>{visit.totalSteps === 1 ? '仅一条记录' : visitSpan(visit.firstEventAt, visit.lastEventAt)}</span>{visit.totalSteps > visit.steps.length && <span>仅前 {visit.steps.length} 条记录</span>}{visit.startsMidVisit && <span>起点超出范围</span>}</span>
          {visit.visitorId && onVisitor && <button type="button" className="analytics-icon visitor-open-browser" title="查看同一浏览器的记录" aria-label={`查看此访客的${visit.identityScope === 'shared' ? '跨站' : '站内'}记录`} onClick={event => { event.preventDefault(); event.stopPropagation(); onVisitor(visit.visitorId!, event.currentTarget); }}><ArrowRight className="h-4 w-4" /></button>}
          <ChevronDown className="behavior-visit-chevron h-4 w-4 shrink-0 text-ink/50" aria-hidden="true" />
        </summary>
        {openVisits.has(id) && <div className="visitor-record-detail pb-4">

          <div className="mb-3 border-b border-edge/10 pb-3 text-xs leading-5">
            <div className="flex flex-wrap items-center justify-between gap-x-3">
              <span className="flex items-center gap-1 text-ink/55">访客 ID<HelpTip label="访问环境详情"><p>{visit.context?.browser && <>{dimensionValue('browser', visit.context.browser)} · </>}浏览器语言：{dimensionValue('language', visit.context?.language || 'unknown')}</p><p>来源：{source}</p>{linkSource && <p>{linkSource}{visit.context?.sourceEvidence === 'log_candidate' && '；按日志时间匹配，尚未确证，不计入来源排行。'}</p>}{visit.context?.clientIpSource !== 'cdn-node' && visit.context?.operator && !['unknown', 'other'].includes(visit.context.operator) && <p>网络：{visit.context.operator}</p>}</HelpTip></span>
            </div>
            {visit.visitorId ? <code className="block select-all break-all text-ink/80">{visit.visitorId}</code> : <p className="text-ink/55">唯一 ID 未记录</p>}
            <div className="mt-1 flex flex-wrap items-center gap-x-1">
              {visit.context?.clientIpSource === 'cdn-node' ? null : <p className="break-all text-ink/60">IP：<code className="select-all">{formatClientIps(visitClientIps(visit)) || '未记录'}</code></p>}
              <AnalyticsLocationEvidence ip={visit.steps[0]?.clientIp || null} context={visit.context} occurredAt={visit.firstEventAt} showIp={false} />
            </div>
            {visit.identityCoverage === 'partial' && <p className="mt-1 text-ink/55" title="关联列表只包含有相同 ID 的记录">部分步骤缺少 ID</p>}
          </div>
          {visit.startsMidVisit && <p className="mb-2 text-xs leading-5 text-ink/50">访问起点可能早于当前范围</p>}
          <ol className="behavior-visit-timeline" aria-label="本次访问时间线">
            {timeline.map((step, stepIndex) => {
              const Icon = step.type === 'path' ? FileText : MousePointer2;
              const dateChanged = stepIndex > 0 && timestamp(step.occurredAt).slice(0, 10) !== timestamp(timeline[stepIndex - 1].lastOccurredAt).slice(0, 10);
              return <li key={stepIndex} className="behavior-visit-event">
                <div className="behavior-visit-clock">
                  {dateChanged && <span className="block text-xs text-ink/55">{timestamp(step.occurredAt).slice(0, 10)}</span>}
                  <time dateTime={step.occurredAt} title={analyticsTimestamp(step.occurredAt)} className="text-xs tabular-nums">{timestamp(step.occurredAt).slice(11)}</time>
                  <span className="mt-1 block text-xs leading-5 text-ink/50">{stepIndex ? stepInterval(timeline[stepIndex - 1].lastOccurredAt, step.occurredAt) : '首条记录'}</span>
                </div>
                <span className="behavior-visit-marker"><Icon className="h-3.5 w-3.5" aria-hidden="true" /></span>
                <div className="min-w-0 pb-5"><span className="block text-xs text-ink/50">{step.type === 'path' ? step.repeats > 1 ? `浏览页面 · 连续 ${step.repeats} 次` : '浏览页面' : '关键操作'}</span>{step.repeats > 1 && <span className="block text-xs leading-5 text-ink/45">末次 {timestamp(step.lastOccurredAt).slice(11)}</span>}<span className="mt-1 block text-sm leading-5"><AnalyticsStep step={step} link /></span>{step.clientIpSource !== 'cdn-node' && stepIndex > 0 && visitIpChanged(timeline[stepIndex - 1].clientIp, step.clientIp) && <span className="mt-1 block break-all text-xs text-ink/45">网络变为 {step.clientIp}</span>}
                  {(step.clientIpSource === 'cdn-node' || stepIndex > 0 && (step.clientIpSource !== timeline[stepIndex - 1].clientIpSource || step.connectionIp !== timeline[stepIndex - 1].connectionIp)) && <div className="mt-1 flex items-center gap-1 text-xs text-ink/50">{step.clientIpSource === 'cdn-node' && <span>访客 IP 未记录</span>}<HelpTip label="此条 IP 来源详情"><AnalyticsClientIpSource ip={step.clientIp || null} clientIpSource={step.clientIpSource} connectionIp={step.connectionIp} /></HelpTip></div>}
                  {step.type === 'event' && step.path && <span className="mt-2 block break-all text-xs leading-5 text-ink/50">发生页面：{step.pageUrl || step.path}</span>}
                </div>
              </li>;
            })}
          </ol>
          <p className="text-xs leading-5 text-ink/50">{visit.totalSteps > visit.steps.length ? `已显示前 ${visit.steps.length} 步，还有 ${visit.totalSteps - visit.steps.length} 步。` : `最后记录于 ${timestamp(visit.lastEventAt)}`}</p>
          <div className="mt-3 flex flex-wrap items-center justify-between gap-3">
            <button type="button" className="analytics-text-action" onClick={() => toggleVisit(id)}><ChevronDown className="h-3.5 w-3.5 rotate-180" />收起这次访问</button>
            {timeline.length >= 2 && <button type="button" className="analytics-control" aria-label={`用访问 ${timestamp(visit.firstEventAt)} 设置漏斗`} onClick={event => onFunnel(timeline.slice(0, 5).map(({ type, value, target }) => ({ type, value, ...(target ? { target } : {}) })), event.currentTarget)}>{timeline.length > 5 ? '看前 5 步的转化' : '看这条路径的转化'}<ArrowRight className="h-3.5 w-3.5" /></button>}
          </div>
        </div>}
      </details></div>; })}
    </div>
    {!visits.length && <p role="status" className="py-4 text-xs leading-6 text-ink/55">{filtered ? '最近记录中没有符合条件的访问；上方汇总基于全部已读取记录，较早的访问可能不在最近列表中。' : '当前没有可展示时间的连续访问记录。'}</p>}
    {!!visits.length && !matched.length && <p role="status" className="py-6 text-sm text-ink/60">当前样本没有匹配的访问。可清除搜索或调整上方日期与筛选。</p>}
    {resultCount > 10 && <button type="button" className="analytics-control mt-2" aria-expanded={listExpanded} onClick={event => {
      pendingFocus.current = event.currentTarget;
      setMore(!listExpanded);
    }}>{listExpanded ? '收起访问记录' : `再看 ${Math.min(resultCount, 20) - 10} ${view === 'visits' ? '次访问' : '个浏览器'}`}</button>}
  </section>;
}
