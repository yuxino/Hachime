import type { ScriptProjectStatus } from '../../types';
export interface ScriptDeleteImpactProps {
  statuses: readonly ScriptProjectStatus[];
  loading?: boolean;
  error?: string | null;
  onRetry?: () => void;
  onOpenRollout?: () => void;
}
export default function ScriptDeleteImpact({ statuses, loading = false, error = null, onRetry, onOpenRollout }: ScriptDeleteImpactProps) {
  const references = statuses.filter((status) => status.effectiveEnabled || status.localConfigId != null);
  return <section aria-label="共享脚本删除影响" className="text-sm text-ink"><p className="leading-6">删除共享定义不可恢复，并会移除所有项目的本地配置。只想停用一个项目时，请修改项目生效范围。</p>{onOpenRollout ? <button type="button" onClick={onOpenRollout} className="mt-2 text-sm underline underline-offset-4">返回生效范围，局部停用</button> : null}
    {loading ? <p role="status" className="mt-4 text-ink/45">正在确认引用项目…</p> : error ? <div role="alert" className="mt-4 text-danger-text"><p>引用状态读取失败，当前无法确认删除影响。</p><p className="mt-1 text-xs">{error}</p>{onRetry ? <button type="button" onClick={onRetry} className="mt-2 underline">重新读取</button> : null}</div> : <><p className="mt-4 font-medium">{statuses.filter((status) => status.effectiveEnabled).length} 个项目启用 · {references.length} 个项目有启用或本地引用</p><ul className="mt-2 max-h-56 divide-y divide-edge/15 overflow-y-auto">{references.map((status) => <li key={status.project} className="py-2.5"><span className="font-medium">{status.displayName || status.project}</span><span className="ml-2 text-xs text-ink/45">{status.effectiveEnabled ? '正在启用' : '已关闭，本地配置将移除'}{status.localConfigId != null ? ' · 存在项目覆盖' : ' · 继承默认'}</span></li>)}</ul>{references.length === 0 ? <p className="mt-2 text-xs text-ink/45">当前没有启用的项目或本地项目引用。</p> : null}</>}
  </section>;
}
