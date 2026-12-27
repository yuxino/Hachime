import { Plus, Search, Trash2 } from 'lucide-react';
import { useState, type Dispatch, type SetStateAction } from 'react';
import type { InjectPosition, ScriptProjectStatus, ScriptVariableDefinition } from '../../types';
import type { ScriptVariableUsage } from './script-impact';
import { suggestScriptCategory } from './script-category';

export interface ScriptDefinitionDraft {
  name: string;
  description: string;
  category: string;
  scriptContent: string;
  scriptVariables: ScriptVariableDefinition[];
  defaultInjectPosition: InjectPosition;
  defaultEnabled: boolean;
}
export interface ScriptDefinitionInspectorProps {
  draft: ScriptDefinitionDraft;
  creating?: boolean;
  defaultRuleAffectedProjectCount: number;
  variableDraft: ScriptVariableDefinition;
  variableUsage: ScriptVariableUsage;
  categories?: readonly string[];
  projectStatuses?: readonly ScriptProjectStatus[];
  impactLoading?: boolean;
  impactError?: string | null;
  onDraftChange: Dispatch<SetStateAction<ScriptDefinitionDraft>>;
  onVariableDraftChange: Dispatch<SetStateAction<ScriptVariableDefinition>>;
  onAddVariable: () => void;
  onRemoveVariable: (key: string) => void;
  onInsertVariable: (key: string) => void;
  onRevealVariable?: (key: string) => void;
  canDelete: boolean;
  onDelete: () => void;
}
const input = 'h-10 w-full rounded-md border border-edge/20 bg-panel px-3 text-sm text-ink outline-none focus-visible:ring-2 focus-visible:ring-ink/25';
export default function ScriptDefinitionInspector({ draft, creating = false, defaultRuleAffectedProjectCount, variableDraft, variableUsage, categories = [], projectStatuses, impactLoading = false, impactError = null, onDraftChange, onVariableDraftChange, onAddVariable, onRemoveVariable, onInsertVariable, onRevealVariable, canDelete, onDelete }: ScriptDefinitionInspectorProps) {
  const suggestion = suggestScriptCategory(draft);
  const [pendingRemoval, setPendingRemoval] = useState<string | null>(null);
  const references = pendingRemoval ? [...draft.scriptContent.matchAll(new RegExp(String.raw`\{\{\s*${pendingRemoval}\s*\}\}`, 'g'))].length : 0;
  const configuredProjects = pendingRemoval ? projectStatuses?.filter((status) => status.localVariableKeys.includes(pendingRemoval)) : [];
  return <div className="space-y-6 p-4 text-ink md:p-5">
    <section className="space-y-4" aria-label="脚本信息"><h3 className="text-sm font-semibold">脚本信息</h3>
      <label className="block"><span className="mb-1.5 block text-xs text-ink/50">名称</span><input name="script-name" value={draft.name} onChange={(event) => onDraftChange((current) => ({ ...current, name: event.target.value }))} className={input} placeholder="例如站点统计" /></label>
      <label className="block"><span className="mb-1.5 block text-xs text-ink/50">用途说明</span><textarea name="script-description" value={draft.description} onChange={(event) => onDraftChange((current) => ({ ...current, description: event.target.value }))} className={`${input} min-h-20 py-2 leading-5`} placeholder="说明用途和影响范围" /></label>
      <label className="block"><span className="mb-1.5 block text-xs text-ink/50">分类</span><input name="script-category" list="script-category-options" maxLength={50} value={draft.category} onChange={(event) => onDraftChange((current) => ({ ...current, category: event.target.value }))} className={input} /><datalist id="script-category-options">{categories.map((category) => <option key={category}>{category}</option>)}</datalist></label>
      {draft.category !== suggestion ? <button type="button" onClick={() => onDraftChange((current) => ({ ...current, category: suggestion }))} className="text-xs text-ink/55 underline underline-offset-4">采用建议分类：{suggestion}</button> : null}
    </section>
    <section className="border-t border-edge/15 pt-5" aria-label="共享默认规则"><h3 className="text-sm font-semibold">共享默认规则</h3><p className="mt-1 text-xs leading-5 text-ink/45">属于草稿，检查并应用后才会更新。</p>
      <label className="mt-4 block"><span className="mb-1.5 block text-xs text-ink/50">默认注入位置</span><select name="script-default-inject-position" value={draft.defaultInjectPosition} onChange={(event) => onDraftChange((current) => ({ ...current, defaultInjectPosition: event.target.value as InjectPosition }))} className={input}><option value="head-start">head 开头</option><option value="head-end">head 末尾</option><option value="body-start">body 开头</option><option value="body-end">body 末尾</option></select></label>
      <label className="mt-4 flex min-h-10 items-center justify-between gap-3 text-sm"><span>未单独设置的项目默认启用</span><input type="checkbox" checked={!creating && draft.defaultEnabled} disabled={creating} aria-describedby="script-default-enabled-hint" onChange={(event) => { if (!creating) onDraftChange((current) => ({ ...current, defaultEnabled: event.target.checked })); }} className="h-4 w-4 accent-ink disabled:cursor-not-allowed disabled:opacity-40" /></label><p id="script-default-enabled-hint" className="mt-1 text-xs leading-5 text-ink/45">{creating ? '创建后再设置生效范围。' : defaultRuleAffectedProjectCount > 0 ? `应用后改变 ${defaultRuleAffectedProjectCount} 个项目的启用状态。` : '项目自身的启用覆盖保持不变。'}</p>
    </section>
    <section className="border-t border-edge/15 pt-5" aria-label="脚本参数定义"><div className="flex items-center justify-between"><h3 className="text-sm font-semibold">参数</h3><span className="text-xs text-ink/40">{draft.scriptVariables.length} 项</span></div><p className="mt-1 text-xs leading-5 text-ink/45">用 <code>{'{{variable}}'}</code> 引用，各项目单独填写值。</p>
      <div className="mt-3 divide-y divide-edge/15">{draft.scriptVariables.map((variable) => <div key={variable.key} className="py-3"><label className="block"><span className="sr-only">{variable.key} 的显示名</span><input value={variable.label} onChange={(event) => onDraftChange((current) => ({ ...current, scriptVariables: current.scriptVariables.map((item) => item.key === variable.key ? { ...item, label: event.target.value } : item) }))} className={input} /></label><p className="mt-2 break-all font-mono text-xs text-ink/45">{`{{${variable.key}}}`}</p><div className="mt-2 flex flex-wrap items-center gap-1"><button type="button" onClick={() => onInsertVariable(variable.key)} className="mofu-btn-ghost min-h-9 px-2 text-xs">插入</button>{onRevealVariable && !variableUsage.unusedKeys.includes(variable.key) ? <button type="button" onClick={() => onRevealVariable(variable.key)} aria-label={`定位参数 ${variable.key}`} className="mofu-btn-ghost min-h-9 px-2 text-xs"><Search className="h-3 w-3" />引用位置</button> : null}<button type="button" onClick={() => setPendingRemoval(variable.key)} aria-label={`移除变量 ${variable.label || variable.key}`} className="mofu-btn-ghost ml-auto h-9 w-9 p-0 text-ink/45 hover:text-danger-text"><Trash2 className="h-3.5 w-3.5" /></button></div>{variableUsage.unusedKeys.includes(variable.key) ? <p className="mt-1 text-xs text-ink/45">尚未在代码中引用</p> : null}</div>)}</div>
      {pendingRemoval ? <div role="alert" className="my-3 border border-edge/20 bg-panel p-3"><p className="text-sm font-medium">移除参数 {pendingRemoval}？</p><p className="mt-2 text-xs leading-5 text-ink/55">代码中引用 {references} 次。移除定义后，代码引用仍需手动处理。</p>{impactLoading || impactError || projectStatuses === undefined ? <p className="mt-2 text-xs text-ink/50">项目参数影响尚未确认，可在检查变更时重新核对。</p> : <><p className="mt-2 text-xs text-ink/55">{configuredProjects?.length || 0} 个项目已填写这个参数：</p><p className="mt-1 break-words text-xs leading-5 text-ink/50">{configuredProjects?.map((status) => status.displayName || status.project).join('、') || '无'}</p></>}<div className="mt-3 flex justify-end gap-2"><button type="button" onClick={() => setPendingRemoval(null)} className="mofu-btn-ghost min-h-9 px-2 text-xs">保留参数</button><button type="button" onClick={() => { onRemoveVariable(pendingRemoval); setPendingRemoval(null); }} className="mofu-btn-primary min-h-9 px-2 text-xs">移除定义</button></div></div> : null}
      {!draft.scriptVariables.length ? <p className="py-4 text-sm text-ink/40">当前脚本无需项目参数。</p> : null}
      {variableUsage.undefinedKeys.length ? <div role="alert" className="my-3 border-l-2 border-warning px-3 text-xs leading-6 text-warning-text">未定义的引用：{variableUsage.undefinedKeys.map((key) => <button type="button" key={key} onClick={() => onRevealVariable?.(key)} className="mr-2 underline">{key}</button>)}</div> : null}
      <div className="space-y-2 border-t border-edge/15 pt-4"><label className="block"><span className="mb-1.5 block text-xs text-ink/50">新参数键</span><input name="script-variable-key" value={variableDraft.key} onChange={(event) => onVariableDraftChange((current) => ({ ...current, key: event.target.value }))} className={input} placeholder="例如 site_id" /></label><label className="block"><span className="mb-1.5 block text-xs text-ink/50">显示名</span><input name="script-variable-label" value={variableDraft.label} onChange={(event) => onVariableDraftChange((current) => ({ ...current, label: event.target.value }))} className={input} placeholder="例如站点 ID" /></label><button type="button" onClick={onAddVariable} className="mofu-btn-ghost min-h-10 w-full px-3"><Plus className="h-4 w-4" />添加参数</button></div>
    </section>
    {canDelete ? <section className="border-t border-edge/15 pt-5"><h3 className="text-sm font-semibold">删除共享脚本</h3><p className="mt-1 text-xs leading-5 text-ink/45">会同时解除所有项目引用。仅需关闭一个项目时，请前往生效范围。</p><button type="button" onClick={onDelete} className="mofu-btn-danger mt-3 min-h-10 w-full px-3"><Trash2 className="h-4 w-4" />检查删除影响</button></section> : null}
  </div>;
}
