import { useEffect, useState } from 'react';
import { Loader2 } from 'lucide-react';
import type { ProjectRuntimeSettings } from '../../types';

type RuntimeDraft = Pick<ProjectRuntimeSettings, 'routingMode' | 'indexFile' | 'assetPrefixes' | 'accessPolicy'>;
function runtimeDraft(settings: ProjectRuntimeSettings): RuntimeDraft {
  return { routingMode: settings.routingMode, indexFile: settings.indexFile, assetPrefixes: settings.assetPrefixes, accessPolicy: settings.accessPolicy };
}
const modes = [
  { value: 'history', name: '应用路由', example: '/settings → index.html', detail: 'React、Vue 等单页应用；找不到页面时回到入口文件。' },
  { value: 'hash', name: 'Hash 路由', example: '/#/settings → index.html', detail: '路由在 # 后处理，适合不依赖服务端路由的应用。' },
  { value: 'static', name: '静态文件', example: '/guide.html → guide.html', detail: '按文件路径访问，适合文档或多页站点。' },
] as const;

export function RuntimeSettingsEditor({ settings, busy, isEnvironment = false, disableOffline = false, disablePasscode = false, onSave, onDirtyChange }: {
  settings: ProjectRuntimeSettings;
  busy: boolean;
  isEnvironment?: boolean;
  disableOffline?: boolean;
  disablePasscode?: boolean;
  onSave: (draft: RuntimeDraft) => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
}) {
  const [draft, setDraft] = useState<RuntimeDraft>(() => runtimeDraft(settings));
  const [prefixes, setPrefixes] = useState(settings.assetPrefixes.join('\n'));
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const dirty = draft.routingMode !== settings.routingMode || draft.accessPolicy !== settings.accessPolicy || draft.indexFile !== settings.indexFile || prefixes !== settings.assetPrefixes.join('\n');
  useEffect(() => { onDirtyChange(dirty); return () => onDirtyChange(false); }, [dirty, onDirtyChange]);
  function reset() { setDraft(runtimeDraft(settings)); setPrefixes(settings.assetPrefixes.join('\n')); setError(null); setSaved(false); }
  async function save() {
    const indexFile = draft.indexFile.trim().replace(/^\/+/, '');
    const assetPrefixes = [...new Set(prefixes.split('\n').map(value => value.trim()).filter(Boolean))];
    if (!indexFile || /[?#\\]/.test(indexFile) || indexFile.split('/').includes('..') || /:\/\//.test(indexFile)) { setError('入口文件必须是站点内的文件路径，例如 index.html，不能包含 ..、网址、查询或锚点。'); return; }
    if (assetPrefixes.some(value => /[?#\\]/.test(value) || value.split('/').includes('..') || /:\/\//.test(value))) { setError('资源前缀请填写站点内路径，每行一个，例如 /assets/。'); return; }
    try { setError(null); setSaved(false); await onSave({ ...draft, indexFile, assetPrefixes }); setDraft(current => ({ ...current, indexFile, assetPrefixes })); setPrefixes(assetPrefixes.join('\n')); setSaved(true); } catch (err) { setError(err instanceof Error ? err.message : '保存运行设置失败'); }
  }
  return <form onSubmit={event => { event.preventDefault(); void save(); }} className="space-y-6">
    <header><h2 className="text-xl font-semibold">访问与运行</h2><p className="mt-2 text-sm leading-6 text-ink/70">决定页面如何打开，以及是否需要访问口令。保存后对项目立即生效。</p></header>
    <fieldset><legend className="mb-3 text-sm font-semibold">页面路由</legend><div className="divide-y divide-edge/15 border-y border-edge/15">{modes.map(mode => <label key={mode.value} className="flex cursor-pointer items-start gap-3 py-4"><input type="radio" name="routing-mode" checked={draft.routingMode === mode.value} onChange={() => { setSaved(false); setDraft(current => ({ ...current, routingMode: mode.value })); }} className="mt-1 h-4 w-4 accent-current" disabled={busy} /><span className="flex-1"><span className="text-sm font-medium">{mode.name} <span className="ml-2 font-mono text-xs text-ink/70">{mode.value}</span></span><span className="mt-1 block text-sm text-ink/70">{mode.detail}</span><code className="mt-2 block text-xs text-ink/70">{mode.example}</code></span></label>)}</div></fieldset>
    <fieldset><legend className="mb-3 text-sm font-semibold">访问方式</legend><div className="flex flex-wrap gap-3">{([{ value: 'public', label: isEnvironment ? '凭预览链接访问' : '公开访问' }, { value: 'passcode', label: isEnvironment ? '预览链接和口令' : '口令门禁' }, { value: 'offline', label: '已下线' }] as const).map(option => {
      const optionDisabled = busy || (disablePasscode && option.value === 'passcode') || (disableOffline && option.value === 'offline');
      return <label key={option.value} className={`flex min-h-11 items-center gap-2 rounded-lg border border-edge/20 px-4 text-sm ${optionDisabled ? 'cursor-not-allowed opacity-45' : 'cursor-pointer'}`}><input type="radio" name="access-policy" className="accent-current" checked={draft.accessPolicy === option.value} disabled={optionDisabled} onChange={() => { setSaved(false); setDraft(current => ({ ...current, accessPolicy: option.value })); }} />{option.label}</label>;
    })}</div><p className="mt-2 text-xs leading-5 text-ink/70">{isEnvironment
      ? '独立环境始终需要预览链接。启用口令后，持有链接的访客还需验证口令。下线后暂停访问。'
      : draft.accessPolicy === 'offline' ? '已下线会暂停站点对外访问并返回下线提示，可随时切回公开访问。' : disablePasscode ? '当前项目无法启用口令。请检查实例口令配置，保留项目 auth 和 404 不支持门禁。' : '口令门禁使用已有的访问验证配置，此处不会修改口令。'}</p></fieldset>
    <details className="border-t border-edge/15 pt-4"><summary className="cursor-pointer py-2 text-sm font-medium">高级设置 · 入口与静态资源</summary><div className="mt-3 space-y-4"><label className="block text-sm font-medium">入口文件<input name="runtime-index-file" value={draft.indexFile} disabled={busy} onChange={event => { setSaved(false); setDraft(current => ({ ...current, indexFile: event.target.value })); }} className="mofu-field mt-2" /></label><label className="block text-sm font-medium">静态资源前缀<textarea name="runtime-asset-prefixes" value={prefixes} disabled={busy} onChange={event => { setSaved(false); setPrefixes(event.target.value); }} rows={4} className="mofu-field mt-2 font-mono text-xs" /><span className="mt-2 block text-xs font-normal leading-5 text-ink/70">每行一个路径。这些路径请求资源文件，不回退到应用入口。</span></label></div></details>
    {error ? <p role="alert" className="text-sm leading-6 text-danger-text">{error}</p> : null}
    <footer className="mofu-save-bar"><p role="status" className="flex-1 text-xs text-ink/70">{dirty ? '有未保存的修改' : saved ? '运行设置已保存' : '已与当前设置同步'}</p><button type="button" className="mofu-btn-ghost" onClick={reset} disabled={!dirty || busy}>还原</button><button type="submit" className="mofu-btn-primary" disabled={!dirty || busy}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}保存设置</button></footer>
  </form>;
}
