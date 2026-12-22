import { AnalyticsStep } from './AnalyticsStep';
import { HelpTip } from '../../components/ui/HelpTip';
import { usePageName } from './AnalyticsPageNames';
import { useId, useLayoutEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, Loader2, Play, Plus, Trash2 } from 'lucide-react';
import { ApiError, getAnalyticsFunnel } from '../../utils/api';
import { eventLabel, loadFunnel, percentage, saveFunnel, stepLabel, targetLabel, validFunnel } from './behavior-model';
import type { BehaviorFilters, BehaviorReport, FunnelConfiguration } from './behavior-types';
import { analyticsTimestamp } from './analytics-model';
import { number } from './analytics-metrics';
import { StepIcon } from './AnalyticsJourney';

export function AnalyticsFunnel({ filters, nodes, initial, active = true }: { active?: boolean; filters: BehaviorFilters; nodes: BehaviorReport['nodes']; initial?: FunnelConfiguration }) {
  const pageName = usePageName();
  const id = useId();
  const [draft, setDraft] = useState<FunnelConfiguration>(() => initial || loadFunnel(filters.project) || { steps: [{ type: 'path', value: '/' }, { type: 'event', value: '' }], windowMinutes: 30 });
  const [applied, setApplied] = useState<FunnelConfiguration | null>(() => initial || loadFunnel(filters.project));
  const [editing, setEditing] = useState(!applied);
  const resultArea = useRef<HTMLDivElement>(null);
  const focusResult = useRef(false);
  useLayoutEffect(() => {
    if (!editing && focusResult.current) {
      resultArea.current?.scrollIntoView?.({ behavior: 'instant', block: 'nearest' });
      resultArea.current?.focus({ preventScroll: true });
      focusResult.current = false;
    }
  }, [editing]);
  const [error, setError] = useState('');
  const changed = JSON.stringify(draft) !== JSON.stringify(applied);
  const query = useQuery({
    queryKey: ['analytics-funnel', filters, applied],
    queryFn: ({ signal }) => getAnalyticsFunnel(filters, applied!, signal),
    enabled: active && Boolean(applied), retry: false, staleTime: 60_000,
  });
  const denied = query.error instanceof ApiError && [401, 403].includes(query.error.status);
  const data = denied || changed ? undefined : query.data;
  function move(index: number, direction: number) {
    const steps = [...draft.steps];
    [steps[index], steps[index + direction]] = [steps[index + direction], steps[index]];
    setDraft({ ...draft, steps });
  }
  function run() {
    const config = { ...draft, steps: draft.steps.map(step => ({ ...step, value: step.value.trim() })) };
    if (!validFunnel(config)) {
      setError('填写 2–5 个页面或事件；页面以 / 开头，不含查询参数。事件名不超过 50 字，只能使用文字、数字、空格及 _ . -。目标选择已记录链接或全部目标。间隔为 1–1440 分钟。');
      return;
    }
    focusResult.current = true;
    setEditing(false);
    setError(''); setDraft(config); saveFunnel(filters.project, config);
    if (JSON.stringify(config) === JSON.stringify(applied)) void query.refetch();
    else setApplied(config);
  }

  return <div>
    <div className="mt-3 flex flex-wrap items-start justify-between gap-2">
      <HelpTip label="转化计算说明">统计当前范围内依次到达各步骤的访问，每级按连续访问去重，途中可浏览其他页面。相邻步骤最多间隔 {applied?.windowMinutes ?? draft.windowMinutes} 分钟；未继续只表示间隔内未记录到后续操作。</HelpTip>
      {applied && <button type="button" className="analytics-text-action shrink-0" aria-expanded={editing} aria-controls={`${id}-editor`} onClick={() => setEditing(!editing)}>{editing ? '收起步骤' : changed ? '继续调整步骤' : '调整步骤'}</button>}
    </div>
    <form id={`${id}-editor`} hidden={!editing} noValidate onSubmit={event => { event.preventDefault(); run(); }} aria-label="设置转化漏斗" className="mt-4">
      <ol className="space-y-2">
        {draft.steps.map((step, index) => <li key={index} className="behavior-funnel-editor">
          <span className="behavior-step-number">{index + 1}</span>
          <label className="sr-only" htmlFor={`${id}-type-${index}`}>第 {index + 1} 步类型</label>
          <select id={`${id}-type-${index}`} value={step.type} className="analytics-control min-w-0" onChange={event => setDraft({ ...draft, steps: draft.steps.map((item, n) => n === index ? { type: event.target.value as 'path' | 'event', value: '' } : item) })}>
            <option value="path">浏览页面</option><option value="event">触发事件</option>
          </select>
          <label className="sr-only" htmlFor={`${id}-value-${index}`}>第 {index + 1} 步{step.type === 'path' ? '页面' : '事件'}</label>
          <input id={`${id}-value-${index}`} list={`${id}-${step.type}-options`} value={step.value} autoComplete="off" maxLength={step.type === 'path' ? 200 : 50}
            placeholder={step.type === 'path' ? '/docs' : '选择或填写事件名'} className="analytics-control behavior-funnel-value min-w-0 w-full"
            onChange={event => setDraft({ ...draft, steps: draft.steps.map((item, n) => n === index ? { type: item.type, value: event.target.value } : item) })} />
          <div className="behavior-funnel-actions flex justify-end">
            <button type="button" className="analytics-icon" disabled={index === 0} aria-label={`上移第 ${index + 1} 步`} onClick={() => move(index, -1)}><ArrowUp className="h-3.5 w-3.5" /></button>
            <button type="button" className="analytics-icon" disabled={index === draft.steps.length - 1} aria-label={`下移第 ${index + 1} 步`} onClick={() => move(index, 1)}><ArrowDown className="h-3.5 w-3.5" /></button>
            <button type="button" className="analytics-icon" disabled={draft.steps.length <= 2} aria-label={`删除第 ${index + 1} 步`} onClick={() => setDraft({ ...draft, steps: draft.steps.filter((_, n) => n !== index) })}><Trash2 className="h-3.5 w-3.5" /></button>
          </div>
          {step.type === 'event' && <label className="behavior-funnel-target flex min-w-0 flex-wrap items-center gap-2 text-xs text-ink/60">
            目标链接
            <select aria-label={`第 ${index + 1} 步目标链接`} className="analytics-control min-w-0 flex-1" value={step.target || ''}
              onChange={event => setDraft({ ...draft, steps: draft.steps.map((item, n) => n === index ? { type: item.type, value: item.value, ...(event.target.value ? { target: event.target.value } : {}) } : item) })}>
              <option value="">全部目标（包含未记录目标）</option>
              {[...new Set([...(step.target ? [step.target] : []), ...nodes.filter(node => node.type === 'event' && node.value === step.value && node.target).map(node => node.target!)])].map(target => <option key={target} value={target}>{targetLabel(target)}</option>)}
            </select>
            {step.target && <span className="block w-full break-all leading-5 text-ink/55">{targetLabel(step.target)}</span>}
          </label>}
        </li>)}
      </ol>
      {(['path', 'event'] as const).map(type => <datalist id={`${id}-${type}-options`} key={type}>{[...new Set(nodes.filter(node => node.type === type).map(node => node.value))].map(value => <option key={value} value={value}>{type === 'event' ? eventLabel(value) : pageName(value)}</option>)}</datalist>)}
      <div className="mt-3 flex flex-wrap items-center gap-3">
        <button type="button" className="analytics-control" disabled={draft.steps.length >= 5} onClick={() => setDraft({ ...draft, steps: [...draft.steps, { type: 'path', value: '' }] })}><Plus className="h-3.5 w-3.5" />添加步骤</button>
        <label className="inline-flex items-center gap-2 text-xs text-ink/60">相邻步骤最多间隔<input type="number" aria-label="步骤间隔分钟" min={1} max={1440} value={draft.windowMinutes || ''} className="analytics-control w-20" onChange={event => setDraft({ ...draft, windowMinutes: Number(event.target.value) })} />分钟</label>
        <button type="submit" className="analytics-control ml-auto bg-ink text-canvas" disabled={query.isFetching && !changed}>
          {query.isFetching && !changed ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Play className="h-3.5 w-3.5" />}{query.isFetching && !changed ? '正在分析' : '分析转化'}
        </button>
      </div>
      {error && <p role="alert" className="mt-3 text-sm text-danger-text">{error}</p>}
    </form>

    <div ref={resultArea} tabIndex={-1} className="analytics-detail-anchor">
    {changed && applied && <p role="status" className="analytics-notice mt-3">步骤已修改，点击“分析转化”更新结果。</p>}
    {!applied && <div className="behavior-empty mt-4"><p className="text-sm font-medium">哪些访问走到了最后？</p><p className="mt-2 text-xs leading-6 text-ink/55">从上方常见路径选择“分析转化”，或在这里设置页面与事件。每一步会显示到达数、转化率和未继续的访问数。</p></div>}
    {query.isPending && applied && !changed && <p role="status" className="py-8 text-sm text-ink/60">正在计算每一步的到达与流失…</p>}
    {query.error && !changed && <div role="alert" className="analytics-notice mt-4">
      {denied ? '管理会话已失效，请重新解锁。' : data ? '漏斗刷新失败，下方保留上次结果。' : '漏斗暂时无法加载。'}
      {query.error instanceof ApiError && query.error.status === 400 && <p className="mt-2">{query.error.message}，可从已记录的页面和事件中选择。</p>}
      {!denied && <button type="button" className="analytics-control ml-2" onClick={() => void query.refetch()}>重试漏斗</button>}
    </div>}
    {data && <div className="mt-6" aria-label="漏斗分析结果" aria-live="polite">
      {data.coverage.truncated || data.coverage.captureLimited ? <p className="analytics-notice mb-4">当前范围的行为记录不完整，以下只分析已记录的访问。</p> : null}
      {Boolean(data.coverage.incompleteVisits) && <p className="analytics-notice mb-4">已排除 {number.format(data.coverage.incompleteVisits!)} 次记录不连续的访问。</p>}
      <div className="mb-5 flex flex-wrap items-end gap-x-6 gap-y-2 border-b border-edge/15 pb-4">
        <div><p className="text-xs text-ink/55">整体转化率</p><p className="mt-2 text-3xl font-semibold tabular-nums">{percentage(data.steps.at(-1)!.visits, data.steps[0].visits)}</p></div>
        <p className="pb-1 text-xs leading-5 text-ink/60">从 {number.format(data.steps[0].visits)} 次到达第一步<br />到 {number.format(data.steps.at(-1)!.visits)} 次完成全部步骤</p>
      </div>
      <ol className="space-y-4">
        {data.steps.map((step, index) => <li key={index}>
          {index > 0 && <p className="mb-2 flex items-center gap-2 pl-2 text-xs text-ink/50"><ArrowDown className="h-3 w-3" aria-hidden="true" />{number.format(step.dropped)} 次未到达此步 · {percentage(step.dropped, data.steps[index - 1].visits)}</p>}
          <div className="flex items-center gap-3"><span className="behavior-step-number">{index + 1}</span><StepIcon step={step} /><span className="min-w-0 flex-1 break-all text-sm">{step.type === 'event' && !step.target ? `${eventLabel(step.value)} · 全部目标` : step.type === 'path' ? <AnalyticsStep step={step} /> : stepLabel(step)}</span><span className="shrink-0 text-sm font-medium tabular-nums">{number.format(step.visits)} 次</span></div>
          <div className="mt-2 flex items-center gap-3 pl-9"><div className="h-6 min-w-0 flex-1 bg-ink/5"><div className="h-full bg-ink/75" style={{ width: step.visits === 0 ? '0%' : percentage(step.visits, data.steps[0].visits) }} /></div><span className="w-14 shrink-0 text-right text-sm font-medium tabular-nums">{percentage(step.visits, data.steps[0].visits)}</span></div>
        </li>)}
      </ol>
      {data.steps[0].visits === 0 && <p role="status" className="analytics-notice mt-4">当前范围内没有访问到达第一步。检查页面或事件名称，或扩大日期范围。</p>}
      <p className="mt-4 text-xs leading-5 text-ink/50">数据截至 {analyticsTimestamp(data.generatedAt)}</p>
    </div>}
    </div>
  </div>;
}
