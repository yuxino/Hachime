import { locale } from '../../i18n/locale';
import { useId, useState } from 'react';
import { ArrowDown, ArrowUpRight, ChevronRight, Search } from 'lucide-react';
import type { AnalyticsBreakdown as BreakdownData, AnalyticsBreakdownMetric, AnalyticsDimension } from '../../types';
import { dimensionValue } from './analytics-model';
import { AnalyticsIdentity } from './AnalyticsIdentity';
import { describeReferrer } from './analytics-source';
import { SourceMark } from './AnalyticsSourceIdentity';
import { distributionLabel, distributionShare, distributionValue } from './analytics-uv';
import { HelpTip } from '../../components/ui/HelpTip';

export function AnalyticsBreakdown({ title, eyebrow, help, headerExtra, description, dimension, rows, total, metric = 'pv', totalComplete = true, selected, onSelect, country, getVisitUrl, disabled = false, emptyMessage = '当前筛选下暂无记录', actionLabel = '点击条目筛选', children, limit = 5 }: {
  limit?: number;
  title: string;
  eyebrow?: string;
  help?: React.ReactNode;
  headerExtra?: React.ReactNode;
  description?: React.ReactNode;
  dimension: AnalyticsDimension;
  country?: string;
  rows: BreakdownData;
  total: number;
  metric?: AnalyticsBreakdownMetric;
  totalComplete?: boolean;
  selected?: string;
  onSelect: (dimension: AnalyticsDimension, value: string) => void;
  getVisitUrl?: (value: string) => string | undefined;
  disabled?: boolean;
  emptyMessage?: string;
  actionLabel?: string;
  children?: React.ReactNode;
}) {
  const [search, setSearch] = useState('');
  const [expanded, setExpanded] = useState(false);
  const titleId = useId();
  const filtered = rows.filter((row) => `${row.value} ${dimensionValue(dimension, row.value, country)}`.toLowerCase().includes(search.trim().toLowerCase()));
  const displayed = expanded ? filtered : filtered.slice(0, limit);
  const showShares = rows.some(row => distributionShare(row, metric, total, totalComplete) !== null);
  const maximum = Math.max(1, ...rows.map(row => distributionValue(row, metric) ?? 0));
  return (
    <section aria-labelledby={titleId} className="min-w-0">
      <header className="mb-2 flex min-h-7 flex-wrap items-center justify-between gap-2">
        <div className="flex min-w-0 items-center gap-1">
          {eyebrow ? <p className="mr-1 text-[10px] font-medium uppercase tracking-[0.12em] text-ink/55">{eyebrow}</p> : null}
          <h2 id={titleId} className="text-sm font-semibold text-ink">{title}</h2>
          {help && <HelpTip label={`${title}说明`}>{help}</HelpTip>}
        </div>
        <div className="flex shrink-0 items-center gap-2">
          {headerExtra}
          {!headerExtra ? <span className="text-[11px] text-ink-tertiary">{metric === 'uv' ? 'UV' : 'PV'}</span> : null}
        </div>
      </header>
      {description ? <p className="mb-2 max-w-xl text-xs leading-5 text-ink/55">{description}</p> : null}
      {expanded && <label className="mb-2 flex min-h-9 items-center gap-2 border-b border-edge/15 text-ink/60 focus-within:border-ink/50">
        <Search className="h-3.5 w-3.5 shrink-0" />
        <input aria-label={`搜索${title}`} aria-describedby={`${titleId}-scope`} placeholder="查找排行" value={search} onChange={(event) => setSearch(event.target.value)} className="min-w-0 flex-1 bg-transparent py-1.5 text-xs text-ink outline-none placeholder:text-ink/55" />
        {search ? <button type="button" onClick={() => setSearch('')} className="min-h-8 px-1 text-xs hover:text-ink" aria-label={`清除${title}搜索`}>清除</button> : null}
      </label>}
      <p id={`${titleId}-scope`} className={expanded ? 'mb-2 text-[11px] leading-4 text-ink/55' : 'sr-only'}>按 {metric.toUpperCase()} 排名前 50 项，查找与展开仅针对这些记录。</p>
      <div className="sr-only"><span>{actionLabel}</span><span>{metric.toUpperCase()}{showShares ? ' / 当前范围占比' : ''}</span></div>
      {displayed.length ? (
        <ol className="space-y-1">
          {displayed.map((row) => {
            const percent = distributionShare(row, metric, total, totalComplete);
            const barWidth = metric === 'uv' ? (distributionValue(row, metric) ?? 0) / maximum * 100 : percent ?? 0;
            const active = selected === row.value;
            const visitUrl = disabled ? undefined : getVisitUrl?.(row.value);
            const source = dimension === 'referrer' ? describeReferrer(row.value) : null;
            return (
              <li key={row.value} className="flex min-w-0 items-stretch gap-1">
                <button type="button" aria-pressed={active} disabled={disabled} onClick={() => onSelect(dimension, row.value)} className={`group relative flex min-h-8 min-w-0 flex-1 items-center gap-2 overflow-hidden rounded-md px-2 py-1 text-left transition disabled:cursor-wait ${active ? 'bg-ink/[0.08]' : 'hover:bg-ink/[0.04]'}`} aria-label={actionLabel === '查看相关访客' ? `查看相关访客：${source?.name ?? dimensionValue(dimension, row.value, country)}` : actionLabel === '查看相关访问' ? `查看${title}：${dimensionValue(dimension, row.value, country)}` : `${actionLabel}：${dimensionValue(dimension, row.value, country)}`}>
                  <span aria-hidden="true" className="absolute inset-y-0 left-0 rounded-l-md bg-ink/[0.045]" style={{ width: `${Math.min(100, barWidth)}%` }} />
                  {source ? <span className="relative shrink-0 text-ink/65"><SourceMark value={row.value} /></span> : <AnalyticsIdentity dimension={dimension} value={row.value} />}
                  <span className={`relative min-w-0 flex-1 pr-1 text-xs ${active ? 'font-semibold text-ink' : 'text-ink/80'} ${dimension === 'path' ? 'font-mono text-[11px]' : ''}`} title={row.value}>
                    <span className="block truncate">{source ? source.name : dimensionValue(dimension, row.value, country)}</span>
                    {metric === 'uv' && row.uniqueVisitors == null && row.pageViews > 0 ? <span className="block text-[10px] text-ink/50">{row.pageViews.toLocaleString(locale())} PV · 暂无 UV</span> : null}
                    {source?.host && source.host !== source.name ? <span className="block truncate text-[10px] text-ink-tertiary">{source.host}</span> : null}
                  </span>
                  <span className="relative shrink-0 font-mono text-xs font-medium tabular-nums text-ink">{distributionLabel(row, metric)}</span>
                  {showShares && <span className="relative w-10 shrink-0 text-right font-mono text-[10px] tabular-nums text-ink-tertiary">{percent === null ? '—' : `${percent < 0.1 && percent > 0 ? '<0.1' : percent.toFixed(1)}%`}</span>}
                  {actionLabel.startsWith('查看') && <ChevronRight aria-hidden="true" className="relative h-3 w-3 shrink-0 text-ink/35 group-hover:text-ink" />}
                </button>
                {visitUrl ? <a href={visitUrl} target="_blank" rel="noopener noreferrer" aria-label={`访问${dimension === 'path' ? '页面' : '来源'}：${row.value}`} title="在新标签页访问" className="flex w-8 shrink-0 items-center justify-center rounded-md text-ink/50 hover:bg-ink/5 hover:text-ink"><ArrowUpRight className="h-3.5 w-3.5" /></a> : null}
              </li>
            );
          })}
        </ol>
      ) : <p className="flex min-h-20 items-center justify-center px-3 text-center text-xs leading-5 text-ink/55">{search ? '已返回的排行中没有匹配项，不代表完整访问记录中不存在。' : emptyMessage}</p>}
      {rows.length > limit && <button type="button" onClick={() => { setExpanded(!expanded); setSearch(''); }} className="analytics-text-action mt-1.5 w-full justify-center" aria-expanded={expanded}><ArrowDown className={`h-3 w-3 ${expanded ? 'rotate-180' : ''}`} />{expanded ? '收起排行' : `查看全部 ${rows.length} 项`}</button>}
      {children && <div className="mt-2 text-xs leading-5 text-ink/55">{children}</div>}

    </section>
  );
}
