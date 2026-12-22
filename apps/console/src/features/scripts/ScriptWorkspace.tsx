import { ArrowLeft, Code2, Loader2, PanelRightClose, PanelRightOpen, Send, SlidersHorizontal } from 'lucide-react';
import { useState, type ReactNode } from 'react';
import type { ScriptImpactSummary } from './script-impact';

type ScriptWorkspaceMode = 'content' | 'rollout';
export interface ScriptWorkspaceProps {
  title: string;
  description?: string | null;
  mode: ScriptWorkspaceMode;
  impact: ScriptImpactSummary;
  content: ReactNode;
  rollout: ReactNode;
  directory?: ReactNode;
  inspector?: ReactNode;
  editorSurface?: 'code' | 'properties';
  onEditorSurfaceChange?: (surface: 'code' | 'properties') => void;
  dirty?: boolean;
  applying?: boolean;
  reviewDisabled?: boolean;
  impactLoading?: boolean;
  impactError?: string | null;
  onModeChange: (mode: ScriptWorkspaceMode) => void;
  onReviewChanges: () => void;
  onBack?: () => void;
}
export default function ScriptWorkspace({ title, description, mode, impact, content, rollout, directory, inspector, editorSurface, onEditorSurfaceChange, dirty = false, applying = false, reviewDisabled = false, impactLoading = false, impactError = null, onModeChange, onReviewChanges, onBack }: ScriptWorkspaceProps) {
  const [propertiesOpen, setPropertiesOpen] = useState(true);
  const [internalSurface, setInternalSurface] = useState<'code' | 'properties'>('code');
  const mobileSurface = editorSurface ?? internalSurface;
  function setMobileSurface(surface: 'code' | 'properties') { setInternalSurface(surface); onEditorSurfaceChange?.(surface); }
  return <section className={`grid h-full min-h-0 bg-panel text-ink ${directory ? 'xl:grid-cols-[260px_minmax(0,1fr)]' : 'grid-cols-1'}`}>
    {directory ? <div className="hidden min-h-0 border-r border-edge/10 bg-canvas/45 xl:block">{directory}</div> : null}
    <div className="flex min-h-0 min-w-0 flex-col">
      <header className="shrink-0 border-b border-edge/10 bg-panel px-4 py-4 md:px-6">
        <div className="flex items-start justify-between gap-3">
          <div className="flex min-w-0 items-start gap-3">
            {onBack ? <button type="button" onClick={onBack} aria-label="返回脚本列表" className="mofu-btn-ghost h-10 w-10 shrink-0 p-0"><ArrowLeft className="h-4 w-4" /></button> : null}
            <div className="min-w-0"><h2 className="truncate text-lg font-semibold tracking-tight text-ink">{title}</h2>{description ? <p className="mt-1 truncate text-xs text-ink-secondary">{description}</p> : null}<p className="mt-1.5 text-xs text-ink-tertiary" aria-live="polite">{impactError ? '已保存的生效范围暂不可用' : impactLoading ? '正在读取已保存的生效范围…' : `${impact.enabledProjectCount} 个项目已启用 · ${impact.overriddenProjectCount} 个项目覆盖`}</p></div>
          </div>
          {mode === 'content' ? <div className="flex shrink-0 flex-col items-end gap-1.5"><button type="button" onClick={onReviewChanges} disabled={reviewDisabled || applying} className="mofu-btn-primary h-10 px-4 disabled:opacity-40">{applying ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{applying ? '正在应用' : '检查并应用'}</button><span role="status" className="text-[11px] text-ink-tertiary">{dirty ? '有未应用的草稿' : '与已保存内容一致'}</span></div> : <span className="pt-2 text-xs text-ink-tertiary">项目配置立即生效</span>}
        </div>
        <nav className="mt-4 inline-flex items-center gap-1 rounded-xl border border-edge/10 bg-canvas/85 p-1" aria-label="脚本工作模式">
          <button type="button" aria-current={mode === 'content' ? 'page' : undefined} onClick={() => onModeChange('content')} className={`flex h-8 items-center gap-2 rounded-lg px-3 text-[13px] font-medium transition ${mode === 'content' ? 'bg-panel text-ink shadow-[0_1px_2px_rgb(0_0_0/0.07)] ring-1 ring-edge/10' : 'text-ink-secondary hover:text-ink'}`}><Code2 className="h-3.5 w-3.5" />内容</button>
          <button type="button" aria-current={mode === 'rollout' ? 'page' : undefined} onClick={() => onModeChange('rollout')} className={`flex h-8 items-center gap-2 rounded-lg px-3 text-[13px] font-medium transition ${mode === 'rollout' ? 'bg-panel text-ink shadow-[0_1px_2px_rgb(0_0_0/0.07)] ring-1 ring-edge/10' : 'text-ink-secondary hover:text-ink'}`}><Send className="h-3.5 w-3.5" />生效范围{!impactError && !impactLoading && impact.missingParameterProjectCount > 0 ? <span className="ml-1 rounded bg-warning/15 px-1.5 py-0.5 text-[11px] text-warning-text">{impact.missingParameterProjectCount} 待处理</span> : null}</button>
          {mode === 'content' && inspector ? <button type="button" onClick={() => setPropertiesOpen((current) => !current)} aria-expanded={propertiesOpen} className="ml-2 hidden h-8 items-center gap-1.5 rounded-lg px-2.5 text-xs text-ink-secondary transition hover:bg-panel hover:text-ink lg:flex">{propertiesOpen ? <PanelRightClose className="h-3.5 w-3.5" /> : <PanelRightOpen className="h-3.5 w-3.5" />}{propertiesOpen ? '收起属性' : '展开属性'}</button> : null}
        </nav>
      </header>
      <div className={mode === 'content' ? 'flex min-h-0 flex-1 flex-col' : 'hidden'} aria-hidden={mode !== 'content'}>
        {inspector ? <div className="flex shrink-0 gap-2 border-b border-edge/15 px-4 py-2 lg:hidden" aria-label="编辑内容切换"><button type="button" aria-pressed={mobileSurface === 'code'} onClick={() => setMobileSurface('code')} className={`flex min-h-10 items-center gap-2 rounded-md px-3 text-sm ${mobileSurface === 'code' ? 'bg-raised font-medium' : 'text-ink/45'}`}><Code2 className="h-4 w-4" />代码</button><button type="button" aria-pressed={mobileSurface === 'properties'} onClick={() => setMobileSurface('properties')} className={`flex min-h-10 items-center gap-2 rounded-md px-3 text-sm ${mobileSurface === 'properties' ? 'bg-raised font-medium' : 'text-ink/45'}`}><SlidersHorizontal className="h-4 w-4" />参数与规则</button></div> : null}
        <div className={`grid min-h-0 flex-1 ${inspector && propertiesOpen ? 'lg:grid-cols-[minmax(0,1fr)_304px]' : 'grid-cols-1'}`}>
          <div className={`min-h-0 min-w-0 overflow-hidden ${inspector && mobileSurface !== 'code' ? 'hidden lg:block' : ''}`}>{content}</div>
          {inspector ? <aside aria-label="脚本属性与参数" className={`min-h-0 overflow-y-auto border-edge/15 bg-raised lg:border-l ${mobileSurface !== 'properties' ? 'hidden' : 'block'} ${propertiesOpen ? 'lg:block' : 'lg:hidden'}`}>{inspector}</aside> : null}
        </div>
      </div>
      <div className={mode === 'rollout' ? 'min-h-0 flex-1 overflow-auto' : 'hidden'} aria-hidden={mode !== 'rollout'}>{rollout}</div>
    </div>
  </section>;
}
