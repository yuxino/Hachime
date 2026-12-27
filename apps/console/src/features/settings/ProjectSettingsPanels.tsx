import type { ReactNode } from 'react';
import { formError } from '../../i18n/locale';
import { ArrowUpRight, Copy, Loader2, Plus, Trash2 } from 'lucide-react';
import type { DomainBinding, ProjectRuntimeSettings, ProjectScriptConfig } from '../../types';

export function SettingsPageHeader({ title, description, action }: { title: string; description: string; action?: ReactNode }) {
  return <header className="mb-6 flex flex-wrap items-start justify-between gap-3"><div className="min-w-0"><h2 className="text-xl font-semibold">{title}</h2><p className="mt-2 max-w-3xl text-sm leading-6 text-ink/70">{description}</p></div>{action}</header>;
}

export function ProjectInfoEditor({ project, draft, settings, dirty, busy, error, onChange, onSave, onReset }: {
  project: string; draft: { displayName: string; description: string }; settings: ProjectRuntimeSettings;
  dirty: boolean; busy: boolean; error: string | null;
  onChange: (draft: { displayName: string; description: string }) => void; onSave: () => void; onReset: () => void;
}) {
  return <form onSubmit={event => { event.preventDefault(); onSave(); }} className="space-y-5">
    <SettingsPageHeader title="项目信息" description="名称和说明会显示在项目列表与工作台中。项目标识及已有网址保持不变。" />
    <div className="border-y border-edge/15 py-4"><p className="text-xs text-ink/70">项目标识</p><p className="mt-1 font-mono text-sm">{project}</p></div>
    <label className="block text-sm font-medium">显示名称<input name="project-display-name" value={draft.displayName} onChange={event => onChange({ ...draft, displayName: event.target.value })} className="mofu-field mt-2" placeholder={project} disabled={busy} /><span className="mt-2 block text-xs font-normal text-ink/70">留空时使用项目标识。</span></label>
    <label className="block text-sm font-medium">项目说明<textarea name="project-description" value={draft.description} onChange={event => onChange({ ...draft, description: event.target.value })} rows={5} className="mofu-field mt-2" placeholder="这个项目做什么，当前需要关注什么" disabled={busy} /></label>
    {error ? <p role="alert" className="text-sm text-danger-text">{formError(error)}</p> : null}
    <footer className="mofu-save-bar"><p role="status" className="flex-1 text-xs text-ink/70">{dirty ? '有未保存的修改' : `已保存 · ${settings.displayName || project}`}</p><button type="button" className="mofu-btn-ghost" onClick={onReset} disabled={!dirty || busy}>还原</button><button type="submit" className="mofu-btn-primary" disabled={!dirty || busy}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}保存信息</button></footer>
  </form>;
}

export function DomainBindingsEditor({ domain, bindings, host, actionKey, error, copied, onHostChange, onCreate, onToggle, onDelete, onCopy }: {
  domain: string; bindings: readonly DomainBinding[]; host: string; actionKey: string | null; error: string | null; copied: string | null;
  onHostChange: (host: string) => void; onCreate: () => void; onToggle: (binding: DomainBinding) => void; onDelete: (binding: DomainBinding) => void; onCopy: (value: string) => void;
}) {
  return <div className="mofu-settings-form space-y-5"><SettingsPageHeader title="域名与访问入口" description="管理哪些域名可以路由到此项目。“路由已启用”只表示 Hachime 绑定已开启，不代表 DNS 或 HTTPS 已验证。" />
    <div className="flex flex-wrap items-center gap-3 border-y border-edge/15 py-4"><div className="min-w-0 flex-1"><p className="text-xs text-ink/70">默认域名</p><p className="mt-1 break-all text-sm font-medium">{domain}</p></div><button type="button" className="mofu-btn-ghost" onClick={() => onCopy(domain)} aria-label="复制默认域名"><Copy className="h-4 w-4" />{copied === domain ? '已复制' : '复制'}</button><a className="mofu-btn-ghost" href={`https://${domain}`} target="_blank" rel="noopener noreferrer" aria-label="打开默认域名（新标签页）"><ArrowUpRight className="h-4 w-4" />打开</a></div>
    <form onSubmit={event => { event.preventDefault(); onCreate(); }}><label htmlFor="domain-binding-host" className="mb-2 block text-sm font-medium">添加额外域名</label><div className="flex flex-wrap items-start gap-2"><input id="domain-binding-host" name="domain-binding-host" value={host} onChange={event => onHostChange(event.target.value)} className="mofu-field min-w-0 flex-[1_1_220px]" placeholder="例如 app.example.com" autoCapitalize="none" autoCorrect="off" disabled={actionKey === 'create-domain-binding'} /><button type="submit" disabled={!host.trim() || actionKey != null} className="mofu-btn-primary min-h-11">{actionKey === 'create-domain-binding' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}添加域名</button></div><p className="mt-2 text-xs leading-5 text-ink/70">只填写域名，不包含 https://、端口或路径。DNS 记录请在域名服务商处配置。</p></form>
    {error ? <p role="alert" className="text-sm text-danger-text">{formError(error)}</p> : null}
    <div className="divide-y divide-edge/15 border-y border-edge/15">{!bindings.length ? <p className="py-8 text-sm text-ink/70">暂无额外域名，默认域名仍可使用。</p> : bindings.map(binding => <div key={binding.id} className="flex flex-wrap items-center justify-between gap-3 py-4"><div className="min-w-0"><h3 className="break-all text-sm font-medium">{binding.host}</h3><p className="mt-1 text-xs text-ink/70">{binding.enabled ? '路由已启用' : '路由已停用'} · DNS / HTTPS 未验证</p></div><div className="flex flex-wrap gap-1"><button type="button" className="mofu-icon-button" onClick={() => onCopy(binding.host)} aria-label={`复制域名 ${binding.host}`}><Copy className="h-4 w-4" /></button><button type="button" className="mofu-btn-ghost min-h-11" disabled={actionKey != null} onClick={() => onToggle(binding)}>{binding.enabled ? '停用路由' : '启用路由'}</button><button type="button" className="mofu-icon-button" disabled={actionKey != null} onClick={() => onDelete(binding)} aria-label={`删除域名 ${binding.host}`}><Trash2 className="h-4 w-4" /></button></div></div>)}</div>
  </div>;
}

export function ProjectScriptsSettings({ scripts, actionKey, onAdd, onEdit, onParameters, onToggle }: {
  scripts: readonly ProjectScriptConfig[]; actionKey: string | null;
  onAdd: () => void; onEdit: (config: ProjectScriptConfig) => void; onParameters: (config: ProjectScriptConfig) => void; onToggle: (config: ProjectScriptConfig) => void;
}) {
  return <div className="mofu-settings-form"><SettingsPageHeader title="项目脚本" description="在这里调整本项目的生效状态和参数。编辑共享脚本内容会影响所有使用它的项目。" action={<button type="button" className="mofu-btn-ghost" onClick={onAdd}><Plus className="h-4 w-4" />添加脚本</button>} /><div className="divide-y divide-edge/15 border-y border-edge/15">{!scripts.length ? <p className="py-8 text-sm text-ink/70">暂无脚本，可以从共享脚本库添加。</p> : scripts.map(config => <article key={config.id ?? `global-${config.script.id}`} className="flex flex-wrap items-center justify-between gap-4 py-4"><div className="min-w-0 flex-[1_1_240px]"><h3 className="text-sm font-semibold">{config.script.name}</h3><p className="mt-1 break-words text-xs leading-5 text-ink/70">{config.script.description || '暂无脚本说明'}</p><p className="mt-2 text-xs text-ink/70">{config.script.category || '未分类'} · {config.id == null ? '继承共享规则' : '本项目配置'} · {config.enabled ? '已启用' : '已停用'}{config.script.scriptVariables?.length ? ` · ${config.script.scriptVariables.length} 个参数` : ''}</p></div><div className="flex flex-wrap items-center gap-2">{config.script.scriptVariables?.length ? <button type="button" className="mofu-btn-ghost min-h-11" onClick={() => onParameters(config)}>本项目参数</button> : null}<button type="button" className="mofu-btn-ghost min-h-11" onClick={() => onEdit(config)}>编辑共享脚本</button><button type="button" role="switch" aria-checked={config.enabled} aria-label={`${config.script.name} 在本项目生效`} disabled={actionKey != null} onClick={() => onToggle(config)} className="mofu-btn-ghost min-h-11">{actionKey === `toggle-${config.id ?? config.script.id}` ? <Loader2 className="h-4 w-4 animate-spin" /> : null}{config.enabled ? '停用' : '启用'}</button></div></article>)}</div><p className="mt-3 text-xs text-ink/70">保存后立即生效。要让开关重新跟随共享默认，请在脚本的「生效范围」中选择「恢复继承」。</p></div>;
}
