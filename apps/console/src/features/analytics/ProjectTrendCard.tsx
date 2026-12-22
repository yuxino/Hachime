import { useId } from 'react';
import { ArrowDown, ArrowUp, ArrowUpRight, Minus } from 'lucide-react';
import type { AnalyticsBreakdownMetric, ProjectOverview } from '../../types';
import { getProjectLivePage } from '../../utils/project-preview';
import { metricChange, metricLabel, metricValue, number } from './analytics-metrics';
import { uvCoverage } from './analytics-uv';
import type { AnalyticsProjectTrend } from './project-trends-types';
import { AnalyticsProjectIcon } from './AnalyticsProjectIcon';

export function ProjectTrendCard({
  project,
  overview,
  metric,
  comparisonComplete,
  compare,
  compareDisabled,
  stale,
  onCompare,
  onExplore,
}: {
  project: AnalyticsProjectTrend;
  overview?: ProjectOverview;
  metric: AnalyticsBreakdownMetric;
  comparisonComplete: boolean;
  compare: boolean;
  compareDisabled: boolean;
  stale: boolean;
  onCompare: () => void;
  onExplore: () => void;
}) {
  const summaryId = useId();
  const name = project.displayName || project.project;
  const livePage = !stale && overview ? getProjectLivePage(overview) : null;
  const change = metricChange(project, project.coverage, metric, comparisonComplete);
  const uv = metricLabel(metricValue(project, 'uv'), 'uv', project.coverage?.uvComplete);
  const pv = number.format(project.pageViews);
  const botUv = project.traffic?.bots.uniqueVisitors == null
    ? '未记录'
    : metricLabel(project.traffic.bots.uniqueVisitors, 'uv', project.traffic.bots.uvComplete);
  const botPv = project.traffic ? number.format(project.traffic.bots.pageViews) : null;
  const changeText = change.delta === null
    ? '—'
    : change.delta === 0
      ? '持平'
      : change.percent === null
        ? '新增'
        : `${Math.abs(change.percent).toFixed(1)}%`;
  const changeDescription = `${name} ${metric.toUpperCase()} 较前期：${change.delta === null
    ? change.reason
    : `${change.delta > 0 ? '增加' : change.delta < 0 ? '减少' : '持平'}${change.delta === 0 ? '' : ` ${number.format(Math.abs(change.delta))}`}${change.percent === null && change.delta !== 0 ? '，前期为零，不计算涨幅' : ''}`}`;
  const DirectionIcon = change.delta === null ? null : change.delta > 0 ? ArrowUp : change.delta < 0 ? ArrowDown : Minus;
  const changeColor = change.delta === null || change.delta === 0
    ? 'text-ink/50'
    : change.delta > 0 ? 'text-green-700' : 'text-danger-text';

  return (
    <li data-project-card={project.project} className={`analytics-project-card ${compare ? 'is-selected' : ''}`}>
      <button
        type="button"
        disabled={stale}
        onClick={onExplore}
        aria-haspopup="dialog"
        aria-label={`查看 ${name} 的访问统计`}
        aria-describedby={summaryId}
        className="analytics-project-card-open"
      >
        <span id={summaryId} className="sr-only">
          UV {uv}，PV {pv}。{project.traffic ? `机器人 ${botUv} UV，${botPv} PV。` : '尚无机器人分类。'}
        </span>
        <span className="flex min-w-0 items-center gap-2.5">
          <AnalyticsProjectIcon value={overview?.iconUrl} project={project.project} />
          <span className="analytics-project-name truncate text-sm font-semibold" title={`${name} · ${project.project}`}>{name}</span>
        </span>
        <span className="mt-3 grid grid-cols-2 gap-3 tabular-nums">
          <span className="analytics-project-uv min-w-0" title={uvCoverage(project.coverage?.identifiedPageViews, project.pageViews)}>
            <span className="block text-[10px] text-ink/50">UV</span>
            <strong className="analytics-project-card-count" data-wide={uv.length > 9 || undefined}>{uv}</strong>
          </span>
          <span className="analytics-project-pv min-w-0">
            <span className="block text-[10px] text-ink/50">PV</span>
            <strong className="analytics-project-card-count" data-wide={pv.length > 9 || undefined}>{pv}</strong>
          </span>
        </span>
        <span className="analytics-project-bots mt-2 flex flex-wrap items-baseline gap-x-1 text-[11px] tabular-nums text-ink/55">
          <span className="mr-1">机器人</span>
          {project.traffic ? <>
            <span>{botUv} UV</span>
            <span aria-hidden="true">·</span>
            <span>{botPv} PV</span>
          </> : <span>—</span>}
        </span>
      </button>
      <div className="analytics-project-card-footer">
        <span className={`analytics-project-change inline-flex min-w-0 flex-wrap items-center gap-1 text-xs tabular-nums ${changeColor}`} title={changeDescription} aria-label={changeDescription}>
          <span className="mr-0.5 text-[10px] text-ink/45">{metric.toUpperCase()}</span>
          {DirectionIcon && <DirectionIcon className="h-3.5 w-3.5" aria-hidden="true" />}
          <span>{changeText}</span>
        </span>
        <div className="flex shrink-0 items-center gap-1">
          <label className="analytics-project-compare" title={compareDisabled ? '最多同时对比 4 个项目' : `对比 ${name}`}>
            <input type="checkbox" aria-label={`对比 ${name}`} checked={compare} disabled={stale || compareDisabled} onChange={onCompare} className="h-3.5 w-3.5 accent-ink disabled:opacity-30" />
            <span>对比</span>
          </label>
          {livePage && <a href={livePage.href} target="_blank" rel="noopener noreferrer" aria-label={`打开官网：${name}（新标签页）`} title={`官网 · ${livePage.domain}`} className="analytics-icon">
            <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
          </a>}
        </div>
      </div>
    </li>
  );
}
