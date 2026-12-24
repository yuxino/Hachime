import { locale } from '../../i18n/locale';
import type { AnalyticsBreakdownMetric, ProjectOverview } from '../../types';
import { ArrowUpRight } from 'lucide-react';
import { getProjectLivePage } from '../../utils/project-preview';
import { metricChange, metricLabel, metricValue, number } from './analytics-metrics';
import type { AnalyticsProjectTrends } from './project-trends-types';
import { AnalyticsProjectIcon } from './AnalyticsProjectIcon';

export function AnalyticsProjectSummary({ data, overviews, metric, stale, onOpen }: {
  data: AnalyticsProjectTrends;
  overviews: readonly ProjectOverview[];
  metric: AnalyticsBreakdownMetric;
  stale: boolean;
  onOpen: (project: string) => void;
}) {
  const rows = data.projects.filter((project) => project.project.toLowerCase() !== 'mofu' && (project.pageViews > 0 || project.previousPageViews > 0));
  rows.sort((a, b) => (metricValue(b, metric) ?? -1) - (metricValue(a, metric) ?? -1) || (a.displayName || a.project).localeCompare(b.displayName || b.project, locale()));
  return <section id="analytics-projects" className="analytics-section analytics-project-summary" aria-labelledby="analytics-project-summary-title">
    <header className="mb-2.5 flex flex-wrap items-center justify-between gap-2">
      <h2 id="analytics-project-summary-title" className="text-sm font-semibold">各项目表现</h2>
      <span className="text-xs text-ink-tertiary">{rows.filter((row) => row.pageViews > 0).length} 个有访问</span>
    </header>
    <div className="analytics-project-summary-table">
      <table aria-label="各项目访问表现">
        <caption className="sr-only">按{metric === 'uv' ? '访客数' : '浏览次数'}从高到低排列。较前期使用相同指标；无法比较时显示横线。</caption>
        <thead><tr><th scope="col">项目</th><th scope="col">浏览次数</th><th scope="col">访客数</th><th scope="col" className="analytics-project-change-column">较前期</th><th scope="col"><span className="sr-only">操作</span></th></tr></thead>
        <tbody>{rows.map((project) => {
          const name = project.displayName || project.project;
          const overview = overviews.find((item) => item.project === project.project);
          const livePage = !stale && overview ? getProjectLivePage(overview) : null;
          const change = metricChange(project, project.coverage, metric, data.comparisonComplete);
          const uv = metricLabel(metricValue(project, 'uv'), 'uv', project.coverage?.uvComplete);
          return <tr key={project.project}>
            <td><div className="flex min-w-0 items-center gap-2"><AnalyticsProjectIcon value={overviews.find((item) => item.project === project.project)?.iconUrl} project={project.project} /><div className="min-w-0"><div className="analytics-project-summary-name" title={`${name} · ${project.project}`}>{name}</div><div className="analytics-project-summary-id">{project.project}</div></div></div></td>
            <td className="tabular-nums">{number.format(project.pageViews)}</td>
            <td className="tabular-nums" title={project.coverage?.uvComplete === false ? '身份覆盖不完整，访客数为下限' : undefined}>{uv}</td>
            <td className="analytics-project-change-column tabular-nums" title={change.reason || undefined}>{change.label}</td>
            <td><div className="flex items-center justify-end gap-1"><button type="button" className="analytics-text-action" disabled={stale} onClick={() => onOpen(project.project)} aria-label={`查看 ${name} 的访问统计`}>查看</button>{livePage ? <a href={livePage.href} target="_blank" rel="noopener noreferrer" aria-label={`打开官网：${name}（新标签页）`} title={`官网 · ${livePage.domain}`} className="analytics-icon"><ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" /></a> : null}</div></td>
          </tr>;
        })}</tbody>
      </table>
      {!rows.length ? <p role="status" className="py-6 text-sm text-ink/55">当前范围内暂无有访问的项目。</p> : null}
    </div>
  </section>;
}
