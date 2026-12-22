import { useId, useRef, useState } from 'react';
import { ArrowUpRight, ChevronDown } from 'lucide-react';
import type { ProjectOverview } from '../../types';
import { getProjectLivePage } from '../../utils/project-preview';
import { HelpTip } from '../../components/ui/HelpTip';
import { AnalyticsProjectIcon } from './AnalyticsProjectIcon';
import { AnalyticsVisitorTimeline, type VisitorPageNames } from './AnalyticsVisitorTimeline';
import { analyticsTimestamp, dimensionValue } from './analytics-model';
import { describeLinkSource, describeReferrer } from './analytics-source';
import { eventLabel, visitLocation } from './behavior-model';
import { pageName } from './AnalyticsPageNames';
import { number } from './analytics-metrics';
import { visitSpan, type VisitorSession } from './visitor-records';
import './visitor-sessions.css';

const timestamp = (value: string) => analyticsTimestamp(value).replace(' 北京时间', '');

export function AnalyticsVisitorSessions({ sessions, limit, projects, pageNames, truncated = false }: {
  sessions: VisitorSession[]; limit: number; projects: readonly ProjectOverview[]; pageNames?: VisitorPageNames; truncated?: boolean;
}) {
  const overviews = new Map(projects.map(project => [project.project, project]));
  return <ol className="visitor-sessions" aria-label="此浏览器的访问列表">
    {sessions.slice(0, limit).map(session => <VisitorSessionRow key={session.key} session={session} overview={overviews.get(session.project)} pageNames={pageNames} truncated={truncated} />)}
  </ol>;
}

function VisitorSessionRow({ session, overview, pageNames, truncated }: {
  session: VisitorSession; overview?: ProjectOverview; pageNames?: VisitorPageNames; truncated: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const [recordLimit, setRecordLimit] = useState(50);
  const summary = useRef<HTMLButtonElement>(null);
  const contentId = useId();
  // The API supplies newest-first records with a stable tie-break. Reversing a
  // visit gives its complete sequence the same oldest-first reading order.
  const records = session.records.slice().reverse();
  const first = records[0];
  const context = first.context;
  const networkContext = {
    country: 'unknown', region: 'unknown', city: 'unknown',
    ...context,
    clientIpSource: first.clientIpSource ?? context?.clientIpSource,
  };
  const source = context?.referrer ? describeReferrer(context.referrer).name : '来源未记录';
  const linkSource = describeLinkSource(context);
  const location = visitLocation(networkContext).label;
  const pages = records.filter(record => record.type === 'pageview');
  const titles = pageNames?.project === session.project ? pageNames.titles : {};
  const firstPage = pages[0];
  const lastPage = pages.at(-1);
  const name = overview?.displayName || session.project;
  const livePage = overview && getProjectLivePage(overview);
  const firstTime = timestamp(session.firstEventAt);
  const lastTime = timestamp(session.lastEventAt);
  const timeRange = firstTime === lastTime ? firstTime.slice(11)
    : firstTime.slice(0, 10) === lastTime.slice(0, 10) ? `${firstTime.slice(11)} → ${lastTime.slice(11)}`
      : `${firstTime.slice(11)} → ${lastTime}`;
  const isBot = records.some(record => record.context?.device === 'bot' || record.context?.browser === 'bot');
  const device = context?.device ? dimensionValue('device', context.device) : '设备未记录';
  const browser = context?.browser ? dimensionValue('browser', context.browser) : '浏览器未记录';
  return <li className="visitor-session" data-visitor-session={session.key}>
    <div className="visitor-session-header">
      <button ref={summary} type="button" className="visitor-session-summary" aria-expanded={expanded} aria-controls={contentId} aria-label={`查看访问 ${name} ${firstTime} 的经过`} onClick={() => { setExpanded(!expanded); if (expanded) setRecordLimit(50); }}>
        <time className="visitor-session-clock" dateTime={session.firstEventAt} title={`${analyticsTimestamp(session.firstEventAt)} → ${analyticsTimestamp(session.lastEventAt)}`}>
          <span className="visitor-session-date">{firstTime.slice(0, 10)}</span>
          <span className="visitor-session-range">{timeRange}</span>
          <span className="visitor-session-span">{records.length === 1 ? '仅一条记录' : visitSpan(session.firstEventAt, session.lastEventAt)}</span>
        </time>
        <span className="visitor-session-reading">
          <span className="visitor-session-project"><AnalyticsProjectIcon value={overview?.iconUrl} project={session.project} /><strong>{name}</strong>{isBot && <span className="visitor-session-bot">已识别机器人</span>}</span>
          <span className="visitor-session-path" title={firstPage ? pages.length > 1 ? `${firstPage.path} → ${lastPage!.path}` : firstPage.path : undefined}>
            {firstPage ? <><span>{pageName(firstPage.path, titles)}</span>{pages.length > 1 && <><span className="visitor-session-arrow" aria-hidden="true">→</span><span>{pageName(lastPage!.path, titles)}</span></>}</> : <span>仅记录操作 · {eventLabel(first.eventName)}</span>}
          </span>
          <span className="visitor-session-context"><span>{device} · {browser}</span><span>来源：{source}{context?.sourceEvidence === 'log_candidate' && linkSource ? ` · ${linkSource}` : ''}</span></span>
          <span className="visitor-session-context"><span>IP 推测地区：{context ? location : '未记录'}</span><span>{networkContext.clientIpSource === 'cdn-node' ? '访客 IP 未记录' : `IP：${first.clientIp || '未记录'}`}</span></span>
        </span>
        <span className="visitor-session-counts"><strong>{number.format(session.pageViews)}<span> 页面浏览</span></strong><span>{number.format(session.events)} 次操作</span>{truncated && <span>片段可能不完整</span>}</span>
        <ChevronDown className="visitor-session-chevron" aria-hidden="true" />
      </button>
      {livePage && <a className="analytics-icon visitor-session-official" href={livePage.href} target="_blank" rel="noopener noreferrer" aria-label={`打开官网：${name}（新标签页）`} title={`官网 · ${livePage.domain}`}><ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" /></a>}
    </div>
    <div id={contentId} className="visitor-session-body" hidden={!expanded}>{expanded && <>
      <div className="visitor-session-provenance">
        <span>已显示 {number.format(Math.min(recordLimit, records.length))} / {number.format(records.length)} 条已返回记录 · 按先后顺序</span>
        <HelpTip label={`本次访问说明：${name}`}><p>项目：{session.project}</p><p>访问 ID：<code className="select-all break-all">{session.visitId}</code></p><p>同一项目的相同访问 ID 合为一次访问。页面预览只取已返回的首个和最后一个页面；起点可能早于当前日期范围。</p><p>记录跨度只表示首末记录的间隔，不是停留时长。最后记录不代表离站；外链点击不证明目标页面已打开。</p></HelpTip>
        <HelpTip label={`访问环境详情：${name}`}><p>首条记录：{analyticsTimestamp(first.occurredAt)}</p><p>设备：{dimensionValue('device', context?.device || 'unknown')} · 浏览器：{dimensionValue('browser', context?.browser || 'unknown')}</p><p>浏览器语言：{dimensionValue('language', context?.language || 'unknown')}</p><p>来源：{source}</p>{linkSource && <p>{linkSource}{context?.sourceEvidence === 'log_candidate' && '；按日志时间匹配，尚未确证，不计入来源排行。'}</p>}</HelpTip>
      </div>
      <AnalyticsVisitorTimeline records={records} limit={recordLimit} projects={overview ? [overview] : []} pageNames={pageNames} />
      <div className="flex flex-wrap items-center justify-between gap-3">
        <button type="button" className="analytics-text-action min-h-11" onClick={() => { setExpanded(false); setRecordLimit(50); summary.current?.focus(); }}><ChevronDown className="h-3.5 w-3.5 rotate-180" aria-hidden="true" />收起这次访问</button>
        {records.length > recordLimit && <button type="button" className="analytics-control min-h-11" onClick={() => {
          const nextLimit = recordLimit + 50;
          setRecordLimit(nextLimit);
          if (nextLimit >= records.length) summary.current?.focus({ preventScroll: true });
        }}>再看 {Math.min(50, records.length - recordLimit)} 条本次访问记录</button>}
      </div>
    </>}</div>
  </li>;
}
