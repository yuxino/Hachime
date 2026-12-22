import { ArrowUpRight, FileText, MousePointer2 } from 'lucide-react';
import type { ProjectOverview } from '../../types';
import { getProjectLivePage } from '../../utils/project-preview';
import { HelpTip } from '../../components/ui/HelpTip';
import type { VisitorReport } from './behavior-types';
import { analyticsTimestamp } from './analytics-model';
import { describeLinkSource, describeReferrer } from './analytics-source';
import { visitLocation } from './behavior-model';
import { AnalyticsLocationEvidence } from './AnalyticsLocationEvidence';
import { AnalyticsProjectIcon } from './AnalyticsProjectIcon';
import { AnalyticsPageNames } from './AnalyticsPageNames';
import { AnalyticsStep } from './AnalyticsStep';

type VisitorRecord = VisitorReport['records'][number];
export type VisitorPageNames = { project: string; titles: { [path: string]: string } };
function network(record: VisitorRecord) {
  return {
    country: 'unknown', region: 'unknown', city: 'unknown',
    ...record.context,
    clientIpSource: record.clientIpSource ?? record.context?.clientIpSource,
    connectionIp: record.connectionIp ?? record.context?.connectionIp,
    geoSource: record.geoSource ?? record.context?.geoSource,
    geoQueriedAt: record.geoQueriedAt !== undefined ? record.geoQueriedAt : record.context?.geoQueriedAt,
  };
}

export function AnalyticsVisitorTimeline({ records, limit, projects, pageNames }: {
  records: VisitorReport['records']; limit: number; projects: readonly ProjectOverview[]; pageNames?: VisitorPageNames;
}) {
  const overviews = new Map(projects.map(project => [project.project, project]));
  return <ol className="analytics-visitor-timeline" aria-label="相同访客 ID 的时间线">
    {records.slice(0, limit).map((record, index) => {
      const previous = records[index - 1];
      const next = records[index + 1];
      const boundary = !previous || previous.project !== record.project || previous.visitId !== record.visitId;
      const continues = index + 1 < limit && next && next.project === record.project && next.visitId === record.visitId;
      const context = network(record);
      const previousContext = previous && network(previous);
      const location = visitLocation(context).label;
      const linkSource = describeLinkSource(record.context);
      // A different CDN hop or lookup timestamp is not a visitor network change.
      const networkChanged = boundary || previous.clientIp !== record.clientIp || !!previous.context !== !!record.context ||
        visitLocation(previousContext).label !== location || previousContext.operator !== context.operator ||
        previousContext.clientIpSource !== context.clientIpSource;
      const evidenceChanged = !boundary && (previousContext.geoSource !== context.geoSource ||
        previousContext.geoQueriedAt !== context.geoQueriedAt || previousContext.connectionIp !== context.connectionIp);
      const clock = analyticsTimestamp(record.occurredAt).replace(' 北京时间', '');
      const dateChanged = !previous || clock.slice(0, 10) !== analyticsTimestamp(previous.occurredAt).slice(0, 10);
      const overview = overviews.get(record.project);
      const name = overview?.displayName || record.project;
      const livePage = overview && getProjectLivePage(overview);
      const Icon = record.type === 'pageview' ? FileText : MousePointer2;
      return <li key={`${record.project}:${record.visitId}:${index}`} className="analytics-visitor-record">
        {boundary && <div className="analytics-visitor-project" data-visitor-segment={record.project}>
          <AnalyticsProjectIcon value={overview?.iconUrl} project={record.project} />
          <div className="flex min-w-0 flex-1 flex-wrap items-baseline gap-x-3 gap-y-0.5">
            <h4 className="break-words text-sm font-semibold">{name}</h4>
            {record.context?.referrer && <span className="break-all text-xs text-ink/50">来自 {describeReferrer(record.context.referrer).name}{record.context.sourceEvidence === 'log_candidate' && linkSource ? ` · ${linkSource}` : ''}</span>}
          </div>
          <HelpTip label={`访问片段详情：${name}`}><p>项目：{record.project}</p><p>访问 ID：<code className="select-all break-all">{record.visitId}</code></p><p>此条来源：{record.context?.referrer ? describeReferrer(record.context.referrer).name : '未记录'}</p>{linkSource && <p>{linkSource}{record.context?.sourceEvidence === 'log_candidate' && '；按日志时间匹配，尚未确证，不计入来源排行。'}</p>}</HelpTip>
          {livePage && <a className="analytics-icon" href={livePage.href} target="_blank" rel="noopener noreferrer" aria-label={`打开官网：${name}（新标签页）`} title={`官网 · ${livePage.domain}`}><ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" /></a>}
        </div>}
        <time className="analytics-visitor-time tabular-nums" dateTime={record.occurredAt} title={analyticsTimestamp(record.occurredAt)}>
          {dateChanged && <span className="block text-[10px] text-ink/45">{clock.slice(0, 10)}</span>}
          <span className="block text-xs font-medium">{clock.slice(11)}</span>
        </time>
        <span className={`analytics-visitor-marker ${continues ? 'has-next' : ''}`} aria-hidden="true"><Icon className="h-3.5 w-3.5" /></span>
        <div className="analytics-visitor-action min-w-0 pb-5 text-sm leading-5">
          <div className="analytics-visitor-step flex min-w-0 items-start gap-2"><AnalyticsPageNames.Provider value={pageNames?.project === record.project ? pageNames.titles : {}}>
            <AnalyticsStep step={record.type === 'pageview' ? { type: 'path', value: record.path, ...(record.pageUrl ? { pageUrl: record.pageUrl } : {}) } : { type: 'event', value: record.eventName, ...(record.target ? { target: record.target } : {}) }} link />
          </AnalyticsPageNames.Provider>{!networkChanged && evidenceChanged && <AnalyticsLocationEvidence ip={record.clientIp} context={context} occurredAt={record.occurredAt} showHelp={false} detailsOnly />}</div>
          {record.type === 'event' && <p className="mt-1 break-all text-xs leading-5 text-ink/45">发生页面：{record.pageUrl || record.path}</p>}
          {(record.context?.device === 'bot' || record.context?.browser === 'bot') && <span className="mt-1 inline-block text-xs text-ink/60">已识别机器人</span>}
          {networkChanged && <div className="mt-1 flex min-w-0 flex-wrap items-center gap-x-3 text-xs leading-5 text-ink/55">
            {context.clientIpSource !== 'cdn-node' && <span className="select-all break-all">{!boundary && '此条网络 · '}IP：{record.clientIp || '未记录'}</span>}
            <span title="IP 推测地区，不能确认实际位置"><span className="sr-only">IP推测地区：</span>{record.context ? location : '未记录'}</span>
            <AnalyticsLocationEvidence ip={record.clientIp} context={context} occurredAt={record.occurredAt} showIp={false} showHelp={false} />
          </div>}
        </div>
      </li>;
    })}
  </ol>;
}
