import { locale } from '../../i18n/locale';
import { useState } from 'react';
import { ArrowRight, ChevronDown } from 'lucide-react';
import type { BehaviorReport } from './behavior-types';
import { usePageName } from './AnalyticsPageNames';
import { AnalyticsStep } from './AnalyticsStep';
import { HelpTip } from '../../components/ui/HelpTip';

export type VisitKind = 'all' | 'multi' | 'event' | 'single';
export function AnalyticsActivity({ activity, kind, onKind, page, onPage, onVisits }: {
  activity: NonNullable<BehaviorReport['activity']>;
  kind: VisitKind; onKind: (kind: VisitKind) => void;
  page: string | null; onPage: (page: string | null) => void; onVisits: () => void;
}) {
  const name = usePageName();
  const [more, setMore] = useState(false);
  const [expandedNext, setExpandedNext] = useState<string | null>(null);
  const [search, setSearch] = useState('');
  const rows = activity.pages.filter(row => `${row.path} ${name(row.path)}`.toLowerCase().includes(search.trim().toLowerCase()));
  const options = [['all', '已记录访问', activity.visits], ['multi', '继续浏览', activity.multiPageVisits], ['event', '有关键操作', activity.eventVisits], ['single', '只看一个页面', activity.singlePageVisits]] as const;
  return <div className="mt-4">
    <div aria-label="按访问行为查看记录" className="grid grid-cols-2 gap-x-4 border-y border-edge/15 sm:grid-cols-4">
      {options.map(([value, label, count]) => <button key={value} type="button" aria-pressed={kind === value} onClick={() => onKind(value)} className={`min-h-20 border-b-2 py-3 text-left ${kind === value ? 'border-ink' : 'border-transparent text-ink/60 hover:text-ink'}`}>
        <span className="block text-xs">{label}</span><strong className="mt-1 block text-xl font-semibold tabular-nums">{count.toLocaleString(locale())}<span className="ml-1 text-xs font-normal text-ink/50">次</span></strong>
      </button>)}
    </div>
    <section aria-label="看了什么内容" className="mt-5">
      <div className="flex items-center gap-1"><h4 className="text-sm font-semibold">看了什么内容</h4><HelpTip label="浏览与后续操作说明">继续浏览指看过至少 2 个不同页面，重复刷新不算。关键操作可能与浏览重叠；同一次访问可有多个去向，各项不能相加。没有后续记录不等于离开或读完。</HelpTip></div>
      {more && <input type="search" aria-label="查找浏览内容" value={search} onChange={event => setSearch(event.target.value)} placeholder="查找文章或页面" className="mt-2 min-h-11 w-full border-b border-edge/20 bg-transparent text-sm outline-none focus:border-ink" />}
      <div className="mt-2 divide-y divide-edge/10">
        {rows.slice(0, more ? 200 : 5).map(row => <div key={row.path}>
          <button type="button" aria-label={`查看内容：${name(row.path)}，${row.visits} 次访问`} aria-expanded={page === row.path} onClick={() => onPage(page === row.path ? null : row.path)} className={`flex min-h-12 w-full items-center gap-3 py-2 text-left hover:bg-ink/[.025] ${page === row.path ? 'font-medium' : ''}`}>
            <span className="min-w-0 flex-1 text-sm leading-5">{name(row.path)}<span className="mt-0.5 block break-all text-[11px] font-normal text-ink/45">{row.path}</span></span>
            <span className="shrink-0 text-sm tabular-nums">{row.visits}<span className="ml-1 text-xs text-ink/50">次访问</span></span><ChevronDown aria-hidden="true" className={`h-3.5 w-3.5 shrink-0 ${page === row.path ? 'rotate-180' : ''}`} />
          </button>
          {page === row.path && <div className="mb-3 border-l-2 border-ink/20 py-2 pl-3 sm:pl-4" aria-label={`${name(row.path)}的后续`}>
            <p className="text-xs leading-5 text-ink/55">{row.entries} 次从这里进入 · {row.lastObserved} 次最后记录在这里</p>
            {row.path.includes('/:id') && <p className="mt-2 text-xs leading-5 text-ink/55">这些历史记录无法区分具体内容，也无法判断是否在不同文章间切换。</p>}
            <button type="button" className="analytics-text-action mt-2" onClick={onVisits}>查看相关访问经过<ArrowRight className="h-3.5 w-3.5" /></button>
            <h5 className="mt-3 text-xs font-medium">接下来做了什么</h5>
            {row.next.length ? <ol className="mt-1 space-y-2">{row.next.slice(0, expandedNext === row.path ? 50 : 8).map((step, i) => <li key={i} className="flex items-start gap-2 text-sm"><ArrowRight aria-hidden="true" className="mt-1 h-3.5 w-3.5 shrink-0 text-ink/40" /><span className="min-w-0 flex-1"><AnalyticsStep step={step} link /></span><span className="shrink-0 text-xs tabular-nums text-ink/55">{step.visits} 次</span></li>)}</ol> : <p className="mt-2 text-sm text-ink/55">未记录到后续操作。</p>}
            {row.next.length > 8 && <button type="button" className="analytics-text-action mt-2" aria-expanded={expandedNext === row.path} onClick={() => setExpandedNext(expandedNext === row.path ? null : row.path)}>{expandedNext === row.path ? '收起去向' : `查看其余 ${row.next.length - 8} 个去向`}</button>}
          </div>}
        </div>)}
      </div>
      {!rows.length && <p role="status" className="py-4 text-sm text-ink/55">没有匹配的已记录页面。</p>}
      {activity.pages.length > 5 && <button type="button" className="analytics-text-action mt-2" aria-expanded={more} onClick={() => { setMore(!more); setSearch(''); if (more && !activity.pages.slice(0, 5).some(row => row.path === page)) onPage(null); }}>{more ? '收起内容排行' : `查看全部 ${activity.pages.length} 个页面`}</button>}

    </section>
  </div>;
}
