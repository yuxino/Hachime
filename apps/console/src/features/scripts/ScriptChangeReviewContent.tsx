import { useMemo, useState } from 'react';
import type { ScriptProjectStatus } from '../../types';
import type { ScriptDefinitionDraft } from './ScriptDefinitionInspector';
import { diffScriptLines, getScriptAffectedProjects, getScriptFieldChanges } from './script-changes';

export interface ScriptChangeReviewContentProps {
  before: ScriptDefinitionDraft;
  after: ScriptDefinitionDraft;
  statuses: readonly ScriptProjectStatus[];
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
}
export default function ScriptChangeReviewContent({ before, after, statuses, loading = false, error = null, onRetry }: ScriptChangeReviewContentProps) {
  const [showUnchanged, setShowUnchanged] = useState(false);
  const fields = getScriptFieldChanges(before, after);
  const impacts = getScriptAffectedProjects(before, after, statuses);
  const lines = useMemo(() => diffScriptLines(before.scriptContent, after.scriptContent), [before.scriptContent, after.scriptContent]);
  return <div className="space-y-5 text-ink">
    {fields.length > 0 ? <section aria-label="字段前后差异"><h3 className="text-sm font-semibold">属性变化</h3><dl className="mt-2 divide-y divide-edge/15">{fields.map((field) => <div key={field.label} className="py-3 text-sm"><dt className="text-xs text-ink/45">{field.label}</dt><dd className="mt-1.5 grid gap-1 sm:grid-cols-[minmax(0,1fr)_20px_minmax(0,1fr)]"><span className="break-words text-ink/50"><span className="sr-only">之前：</span>{field.before}</span><span aria-hidden="true" className="text-ink/30">→</span><span className="break-words"><span className="sr-only">之后：</span>{field.after}</span></dd></div>)}</dl></section> : null}
    {before.scriptContent !== after.scriptContent ? <section aria-label="脚本代码差异"><div className="flex items-center justify-between gap-3"><h3 className="text-sm font-semibold">代码变化</h3><label className="flex items-center gap-2 text-xs text-ink/50"><input type="checkbox" checked={showUnchanged} onChange={(event) => setShowUnchanged(event.target.checked)} />显示未改动行</label></div><p className="mt-1 text-xs text-ink/45">− 删除 {lines.filter((line) => line.kind === 'removed').length} 行 · + 新增 {lines.filter((line) => line.kind === 'added').length} 行</p><div className="mt-3 max-h-80 overflow-auto border border-edge/15" tabIndex={0} aria-label="代码差异内容"><table className="w-full border-collapse font-mono text-xs"><tbody>{lines.map((line, index) => (line.kind === 'same' && !showUnchanged ? null : <tr key={index} className={line.kind === 'added' ? 'bg-ink/[0.06]' : line.kind === 'removed' ? 'bg-ink/[0.025] text-ink/50' : 'text-ink/40'}><td className="w-8 select-none px-2 py-1 text-right text-ink/30">{line.beforeLine ?? ''}</td><td className="w-8 select-none px-2 py-1 text-right text-ink/30">{line.afterLine ?? ''}</td><td className="w-6 select-none px-1">{line.kind === 'added' ? '+' : line.kind === 'removed' ? '−' : ' '}</td><td className="whitespace-pre px-2 py-1">{line.text || ' '}</td></tr>))}</tbody></table></div></section> : null}
    <section aria-label="受影响项目"><h3 className="text-sm font-semibold">项目影响</h3>{loading ? <p role="status" className="mt-2 text-sm text-ink/45">正在核对项目，影响范围尚未确定…</p> : error ? <div role="alert" className="mt-2 text-sm text-danger-text"><p>无法确认影响范围：{error}</p>{onRetry ? <button type="button" onClick={onRetry} className="mt-2 underline">重新读取</button> : null}</div> : <><p className="mt-1 text-xs text-ink/45">{impacts.length} 个项目配置或内容受影响；依据当前已保存配置计算。</p>{impacts.length ? <ul className="mt-3 max-h-64 divide-y divide-edge/15 overflow-auto">{impacts.map(({ status, reasons }) => <li key={status.project} className="py-3"><p className="text-sm font-medium">{status.displayName || status.project}<span className="ml-2 text-xs font-normal text-ink/40">{status.project}</span></p><ul className="mt-1 space-y-1 text-xs leading-5 text-ink/55">{reasons.map((reason) => <li key={reason}>{reason}</li>)}</ul></li>)}</ul> : <p className="mt-3 text-sm text-ink/50">这次变化不会改变现有项目的内容或有效配置。</p>}</> }</section>
  </div>;
}
