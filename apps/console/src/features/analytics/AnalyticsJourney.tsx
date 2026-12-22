import { AnalyticsActivity, type VisitKind } from './AnalyticsActivity';
import { usePageName } from './AnalyticsPageNames';
import { useLayoutEffect, useRef, useState, type CSSProperties } from 'react';
import { ArrowLeft, ArrowRight, FileText, Filter, MousePointer2, X } from 'lucide-react';
import type { BehaviorReport, BehaviorStep } from './behavior-types';
import { journeyColumn, percentage, sameStep, selectedJourneys, selectedVisits, stepKey, stepLabel, type JourneySelection } from './behavior-model';
import { number } from './analytics-metrics';
import { AnalyticsVisits } from './AnalyticsVisits';
import { AnalyticsStep } from './AnalyticsStep';
import { HelpTip } from '../../components/ui/HelpTip';

export function StepIcon({ step }: { step: BehaviorStep }) {
  const Icon = step.type === 'path' ? FileText : MousePointer2;
  return <Icon aria-hidden="true" className="h-3.5 w-3.5 shrink-0" />;
}

export function AnalyticsJourney({ data, onFunnel, onVisitor }: { onVisitor?: (visitorId: string, source: HTMLElement) => void; data: BehaviorReport; onFunnel: (steps: BehaviorStep[], source?: HTMLElement) => void }) {
  const pageName = usePageName();
  const label = (step: BehaviorStep) => step.type === 'path' ? pageName(step.value) : stepLabel(step);
  const jumpRequested = useRef(false);
  const [kind, setKind] = useState<VisitKind>('all');
  const [page, setPage] = useState<string | null>(null);
  const pathHeading = useRef<HTMLParagraphElement>(null);
  const visitHeading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { if (jumpRequested.current) { visitHeading.current?.scrollIntoView?.({ behavior: 'instant', block: 'start' }); visitHeading.current?.focus({ preventScroll: true }); jumpRequested.current = false; } }, [kind]);
  const [graphOpen, setGraphOpen] = useState(!data.recentVisits);
  const [selection, setSelection] = useState<JourneySelection>([]);
  const [depth, setDepth] = useState(3);
  const [expanded, setExpanded] = useState<number[]>([]);
  const [morePaths, setMorePaths] = useState(false);
  const paths = selectedJourneys(data.journeys, selection);
  const recorded = data.journeys.reduce((sum, path) => sum + path.visits, 0);
  const matched = paths.reduce((sum, path) => sum + path.visits, 0);
  const columns = Array.from({ length: depth }, (_, index) => journeyColumn(data.journeys, selection, index));
  function choose(index: number, step: BehaviorStep) {
    const existing = selection.find(item => item.index === index);
    setSelection([...selection.filter(item => item.index < index), ...(existing && sameStep(existing.step, step) ? [] : [{ index, step }])]);
    setMorePaths(false);
  }
  function jumpTo(element: HTMLElement | null) {
    element?.scrollIntoView?.({ behavior: 'smooth', block: 'start' });
    element?.focus({ preventScroll: true });
  }

  const related = selectedVisits(data.recentVisits || [], selection).filter(visit => {
    const paths = new Set(visit.steps.filter(step => step.type === 'path').map(step => step.value));
    return (!page || paths.has(page)) && (kind === 'all' || (kind === 'multi' ? paths.size > 1 : kind === 'single' ? paths.size === 1 && visit.totalSteps === visit.steps.length : visit.steps.some(step => step.type === 'event')));
  });
  return <div className="behavior-journey">
    {data.activity && <AnalyticsActivity activity={data.activity} kind={kind} onKind={value => { if (value === kind) { jumpTo(visitHeading.current); } else { jumpRequested.current = true; setKind(value); } }} page={page} onPage={setPage} onVisits={() => jumpTo(visitHeading.current)} />}
    <div className="mt-5 flex flex-wrap items-center justify-between gap-3">
    {(page || kind !== 'all') && <div className="flex min-w-0 flex-1 items-start gap-3 text-xs leading-5 text-ink/60"><span>{kind === 'multi' ? '继续浏览其他页面' : kind === 'event' ? '有关键操作' : kind === 'single' ? '只看一个页面' : '所有行为'}{page ? ` · 看过 ${pageName(page)}` : ''}</span><button type="button" className="analytics-text-action shrink-0" onClick={() => { setPage(null); setKind('all'); }}>清除筛选<X className="h-3 w-3" /></button></div>}
    <div className="ml-auto flex justify-end">
      <button type="button" className="analytics-text-action" aria-expanded={graphOpen} onClick={() => { setGraphOpen(!graphOpen); if (graphOpen) setSelection([]); }}>{graphOpen ? '收起路径图' : '查看汇总路径'}</button>
    </div>
    </div>
    {kind === 'event' && data.activity?.eventVisits === 0 && <p className="mt-2 text-xs leading-5 text-ink/55">当前范围没有关键操作记录。</p>}
    <div hidden={!graphOpen}>
    <div className="my-4 flex flex-wrap items-center justify-between gap-2">
      <div className="flex items-center gap-1"><p ref={pathHeading} tabIndex={-1} className="behavior-funnel-heading text-xs leading-5 text-ink/60">浏览路径</p><HelpTip label="浏览路径说明">点击步骤可筛选相关路径。无后续记录可能是离开、仍在浏览或采集受限。</HelpTip></div>
      <div className="flex flex-wrap gap-2">
      {Boolean(data.recentVisits?.length) && <button type="button" className="analytics-control" onClick={() => jumpTo(visitHeading.current)}>{selection.length ? '查看相关访问时间' : '查看访问时间'}</button>}
      <button type="button" className="analytics-control" onClick={() => {
        setDepth(depth === 3 ? 5 : 3);
        setSelection(selection.filter(item => item.index < (depth === 3 ? 5 : 3)));
      }}>{depth === 3 ? '展开至 5 步' : '收起为 3 步'}</button>
      </div>
    </div>
    {selection.length > 0 && <div className="behavior-selection" aria-label="已选访问路径">
      <Filter className="h-3.5 w-3.5 shrink-0" aria-hidden="true" />
      {selection.map(({ index, step }) => <button key={index} type="button" onClick={() => setSelection(selection.filter(item => item.index < index))}
        aria-label={`移除第 ${index + 1} 步及后续路径条件`} className="inline-flex min-h-9 min-w-0 items-center gap-1.5">
        <span className="truncate">{index + 1}. {label(step)}</span><X className="h-3 w-3 shrink-0" />
      </button>)}
      <span className="ml-auto shrink-0 tabular-nums">{number.format(matched)} 次访问</span>
      <button type="button" className="analytics-control" onClick={() => setSelection(selection.slice(0, -1))}><ArrowLeft className="h-3.5 w-3.5" />上一步</button>
      <button type="button" className="analytics-control" onClick={() => setSelection([])}>清除路径</button>
    </div>}
    <div className="behavior-columns" style={{ '--behavior-depth': depth } as CSSProperties}>
      {columns.map(({ nodes, total, ended, continued }, index) => {
        const selected = selection.find(item => item.index === index)?.step;
        const visible = expanded.includes(index) ? nodes : nodes.slice(0, 4);
        // A selected low-ranked node stays visible when another column changes.
        if (selected && !visible.some(node => sameStep(node, selected))) {
          const node = nodes.find(node => sameStep(node, selected));
          if (node) visible.push(node);
        }
        return <section key={index} aria-label={`路径第 ${index + 1} 步`} className="behavior-column">
          <header className="mb-3 flex items-center justify-between gap-2 text-xs">
            <h4 className="font-medium"><span className="behavior-step-number">{index + 1}</span>{index === 0 ? '记录起点' : '下一步'}</h4>
            <ArrowRight className="behavior-column-arrow h-4 w-4 text-ink/35" aria-hidden="true" />
          </header>
          <div className="space-y-2">
            {visible.map(node => <button key={stepKey(node)} type="button" className="behavior-node" aria-pressed={Boolean(selected && sameStep(node, selected))}
              aria-label={`第 ${index + 1} 步：${stepLabel(node)}，${node.visits} 次访问`} onClick={() => choose(index, node)}>
              <span className="flex min-w-0 items-start gap-2"><StepIcon step={node} /><span className="min-w-0 text-left leading-5"><AnalyticsStep step={node} /></span></span>
              <span className="mt-2 flex items-center justify-between gap-2 text-xs tabular-nums"><strong className="font-medium">{number.format(node.visits)} 次</strong><span className="text-ink/50">{percentage(node.visits, total)}</span></span>
              <span className="behavior-node-bar" aria-hidden="true"><span style={{ width: percentage(node.visits, total) }} /></span>
            </button>)}
            {!nodes.length && <p className="py-4 text-xs leading-5 text-ink/50">没有记录到这一步</p>}
            {nodes.length > 4 && <button type="button" className="analytics-control w-full" onClick={() => setExpanded(expanded.includes(index) ? expanded.filter(item => item !== index) : [...expanded, index])}>
              {expanded.includes(index) ? '收起' : `还有 ${nodes.length - visible.length} 个去向`}
            </button>}
            {ended > 0 && <p className="border-t border-dashed border-edge/15 pt-3 text-xs leading-5 text-ink/55">{number.format(ended)} 次无后续记录 <span className="tabular-nums">{percentage(ended, total)}</span></p>}
            {continued > 0 && <p className="text-xs text-ink/55">{number.format(continued)} 次还有后续记录</p>}
          </div>
        </section>;
      })}
    </div>
    <p className="mt-4 text-xs leading-5 text-ink/50">
      图中为 {number.format(recorded)} 次访问的常见路径，占当前记录 {percentage(recorded, data.totals.visits)}。
      {recorded < data.totals.visits ? `另有 ${number.format(data.totals.visits - recorded)} 次未列入常见路径。` : ''}
    </p>
    </div>
    {data.recentVisits && <AnalyticsVisits key={JSON.stringify([selection, kind, page])} headingRef={visitHeading} onVisitor={onVisitor} onBack={graphOpen ? () => jumpTo(pathHeading.current) : undefined} visits={related} available={data.recentVisits.length} filtered={selection.length > 0 || kind !== 'all' || Boolean(page)} truncated={data.coverage.truncated} onFunnel={onFunnel} />}
    <details className="mt-3 border-t border-edge/10" hidden={!graphOpen}>
      <summary className="analytics-text-action cursor-pointer">{selection.length ? '符合条件的完整路径' : '常见完整路径'} · {paths.length} 条</summary>
      <div className="mt-2 divide-y divide-edge/10">
        {paths.slice(0, morePaths ? 100 : 5).map((path, index) => <div key={index} className="flex flex-wrap items-center gap-x-3 gap-y-2 py-3">
          <span className="min-w-10 text-sm font-medium tabular-nums">{number.format(path.visits)}<span className="ml-1 text-xs font-normal text-ink/50">次</span></span>
          <div className="flex min-w-0 flex-1 flex-wrap items-center gap-x-2 gap-y-1 text-xs leading-5">
            {path.steps.map((step, stepIndex) => <span key={stepIndex} className="inline-flex min-w-0 max-w-full items-center gap-2">
              {stepIndex > 0 && <ArrowRight className="h-3 w-3 shrink-0 text-ink/35" aria-hidden="true" />}<span className="break-all">{label(step)}</span>
            </span>)}
            <span className="text-ink/40">{path.continued ? '→ 还有后续' : '· 无后续记录'}</span>
          </div>
          {path.steps.length >= 2 && <button type="button" className="analytics-control" aria-label={`分析路径 ${index + 1} 的转化`} onClick={event => onFunnel(path.steps, event.currentTarget)}>分析转化<ArrowRight className="h-3.5 w-3.5" /></button>}
        </div>)}
        {!paths.length && <p role="status" className="py-5 text-sm text-ink/55">这组路径条件下暂无记录，可返回上一步。</p>}
      </div>
      {paths.length > 5 && <button type="button" className="analytics-control mt-2" onClick={() => setMorePaths(!morePaths)}>{morePaths ? '收起路径' : `查看其余 ${paths.length - 5} 条路径`}</button>}
    </details>
  </div>;
}
