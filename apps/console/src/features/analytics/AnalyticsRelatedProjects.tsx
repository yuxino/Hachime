import { useLayoutEffect, useRef, useState } from 'react';
import { ChevronRight, Search, X } from 'lucide-react';
import type { AnalyticsBreakdownMetric } from '../../types';
import type { AnalyticsProjectTrend } from './project-trends-types';
import { metricLabel, metricValue, number } from './analytics-metrics';

export function AnalyticsRelatedProjects({
  rows,
  metric,
  disabled,
  onSelect,
}: {
  rows: AnalyticsProjectTrend[];
  metric: AnalyticsBreakdownMetric;
  disabled: boolean;
  onSelect: (project: string) => void;
}) {
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState(false);
  const toggle = useRef<HTMLButtonElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const collapseRequested = useRef(false);
  useLayoutEffect(() => {
    if (collapseRequested.current) {
      toggle.current?.scrollIntoView?.({ behavior: 'instant', block: 'nearest' });
      toggle.current?.focus({ preventScroll: true });
      collapseRequested.current = false;
    }
  }, [expanded]);
  const filtered = rows.filter((row) =>
    `${row.project} ${row.displayName || ''}`
      .toLowerCase()
      .includes(search.trim().toLowerCase()),
  );
  const shown = expanded ? filtered : rows.slice(0, 5);
  const maximum = Math.max(
    1,
    ...rows.map((row) => metricValue(row, metric) ?? 0),
  );
  return (
    <>
      {expanded ? (
        <div className="analytics-search my-3">
          <Search className="h-4 w-4" aria-hidden="true" />
          <input
            ref={input}
            aria-label="搜索相关项目"
            placeholder="搜索这些项目"
            value={search}
            onChange={(event) => setSearch(event.target.value)}
          />
          {search && <button type="button" className="analytics-icon" aria-label="清除项目搜索" onClick={() => { setSearch(''); input.current?.focus(); }}><X className="h-4 w-4" /></button>}
        </div>
      ) : null}
      <ul className="space-y-1">
        {shown.map((project) => (
          <li key={project.project}>
            <button
              type="button"
              disabled={disabled}
              onClick={() => onSelect(project.project)}
              className="group relative flex min-h-14 w-full items-center justify-between gap-3 overflow-hidden px-2 py-3 text-left hover:bg-ink/5 disabled:opacity-50"
              aria-label={`查看项目：${project.displayName || project.project}`}
            >
              <span
                aria-hidden="true"
                className="absolute inset-y-1 left-0 border-l-2 border-ink/15 bg-ink/[0.035]"
                style={{
                  width: `${((metricValue(project, metric) ?? 0) / maximum) * 100}%`,
                }}
              />
              <span className="relative min-w-0 flex-1 truncate text-sm font-medium">
                {project.displayName || project.project}
                {project.pageViews === 0 ? (
                  <span className="mt-1 block text-[10px] font-normal text-ink/55">
                    本期无访问 · 前期 {number.format(project.previousPageViews)}{' '}
                    PV
                  </span>
                ) : null}
              </span>
              <span className="relative shrink-0 text-right text-xs tabular-nums">
                <span className="block font-medium">
                  {metric === 'uv' ? `${metricLabel(project.uniqueVisitors, 'uv', project.coverage?.uvComplete)} UV` : `${number.format(project.pageViews)} PV`}
                </span>
                <span className="mt-1 block text-ink/55">
                  {metric === 'uv' ? `${number.format(project.pageViews)} PV` : `${metricLabel(project.uniqueVisitors, 'uv', project.coverage?.uvComplete)} UV`}
                </span>
              </span>
              <ChevronRight
                aria-hidden="true"
                className="relative h-4 w-4 shrink-0 text-ink/40 group-hover:text-ink"
              />
            </button>
          </li>
        ))}
      </ul>
      {!shown.length ? (
        <p role="status" className="py-4 text-sm text-ink/55">
          {search ? '没有匹配的项目。' : '当前范围内暂无有访问的项目。'}
        </p>
      ) : null}
      {rows.length > 5 || expanded ? (
        <button
          ref={toggle}
          type="button"
          className="analytics-control mt-3 w-full justify-center"
          aria-expanded={expanded}
          onClick={() => { collapseRequested.current = expanded; setSearch(''); setExpanded(!expanded); }}
        >
          {expanded ? '收起项目' : `查看全部 ${rows.length} 个项目`}
        </button>
      ) : null}
    </>
  );
}
