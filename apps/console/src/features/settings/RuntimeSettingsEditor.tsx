import { useEffect, useState } from 'react';
import { ChevronRight, Loader2 } from 'lucide-react';
import { useLocale } from '../../i18n/locale';
import type { GateSettings } from './gate-brand';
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

export function RuntimeSettingsEditor({ settings, busy, isEnvironment = false, sso, checkingSso, retrySso, disableOffline = false, disablePasscode = false, onSave, onDirtyChange }: {
  settings: ProjectRuntimeSettings;
  busy: boolean;
  isEnvironment?: boolean;
  sso?: GateSettings['sso'];
  checkingSso?: boolean;
  retrySso?: () => void;
  disableOffline?: boolean;
  disablePasscode?: boolean;
  onSave: (draft: RuntimeDraft) => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
}) {
  useLocale();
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
    <fieldset className="min-w-0">
      <legend className="mb-2 text-sm font-semibold">访问方式</legend>
      <p className="mb-3 text-sm leading-6 text-ink-secondary">{isEnvironment
        ? '仅影响此环境的站点和版本预览。生产项目与其他环境保持不变。'
        : '应用到此项目的站点和版本预览。独立环境有各自的设置。'}</p>
      <div className="flex flex-wrap gap-2">
        {([{ value: 'public', label: '无需口令' }, { value: 'passcode', label: '口令门禁' }, { value: 'offline', label: '已下线' }] as const).map(option => {
          const disabled = busy || (disablePasscode && option.value === 'passcode') || (disableOffline && option.value === 'offline');
          return <label key={option.value} className={`flex min-h-11 items-center gap-2 rounded-lg border border-edge/20 px-4 text-sm ${disabled ? 'cursor-not-allowed opacity-45' : 'cursor-pointer'}`}>
            <input type="radio" name="access-policy" className="accent-current" checked={draft.accessPolicy === option.value} disabled={disabled}
              onChange={() => { setSaved(false); setDraft(current => ({ ...current, accessPolicy: option.value })); }} />
            {option.label}
          </label>;
        })}
      </div>
      <div className="mt-3 space-y-1.5 rounded-lg bg-raised/60 px-3 py-3 text-xs leading-5 text-ink-secondary">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1" aria-label="站点访问要求" aria-live="polite">
          <span>{settings.accessPolicy === draft.accessPolicy ? '当前站点' : '保存后'}</span>
          {draft.accessPolicy === 'offline' ? <strong>暂停站点和版本预览</strong> :
            <ol className="flex flex-wrap items-center gap-1.5 font-medium text-ink">
              {[
                isEnvironment && '环境授权',
                sso === 'required' && '组织登录',
                draft.accessPolicy === 'passcode' && '实例共享口令',
                !isEnvironment && draft.accessPolicy === 'public' && (sso === 'off' ? '无需登录或口令' : sso === undefined && '无需口令'),
              ].filter(Boolean).map((step, index) => (
                <li key={String(step)} className="inline-flex items-center gap-1.5">
                  {index > 0 && <ChevronRight size={13} aria-hidden="true" className="text-ink-tertiary" />}
                  {step}
                </li>
              ))}
            </ol>}
        </div>
        {draft.accessPolicy !== 'offline' && <>
          {isEnvironment && <p>环境站点始终需要授权链接。版本预览使用独立链接。</p>}
          {sso === 'required' && <p>组织登录由服务器管理。分享链接不会跳过登录，预览地址也需加入组织允许的地址。</p>}
          {checkingSso ? <p>正在确认组织登录要求…</p> : sso === undefined && <p>组织登录要求尚未确认，请向管理员核对。{retrySso &&
            <button type="button" className="ml-2 underline" onClick={retrySso}>重试</button>}</p>}
          {draft.accessPolicy === 'passcode' && !disablePasscode && <p>口令由实例统一配置。这里仅切换是否验证口令。</p>}
        </>}
        {disablePasscode && <p>当前项目无法启用口令。请检查实例口令配置，保留项目 auth 和 404 不支持门禁。</p>}
      </div>
    </fieldset>
    <details className="border-t border-edge/15 pt-4"><summary className="cursor-pointer py-2 text-sm font-medium">高级设置 · 入口与静态资源</summary><div className="mt-3 space-y-4"><label className="block text-sm font-medium">入口文件<input name="runtime-index-file" value={draft.indexFile} disabled={busy} onChange={event => { setSaved(false); setDraft(current => ({ ...current, indexFile: event.target.value })); }} className="mofu-field mt-2" /></label><label className="block text-sm font-medium">静态资源前缀<textarea name="runtime-asset-prefixes" value={prefixes} disabled={busy} onChange={event => { setSaved(false); setPrefixes(event.target.value); }} rows={4} className="mofu-field mt-2 font-mono text-xs" /><span className="mt-2 block text-xs font-normal leading-5 text-ink/70">每行一个路径。这些路径请求资源文件，不回退到应用入口。</span></label></div></details>
    {error ? <p role="alert" className="text-sm leading-6 text-danger-text">{error}</p> : null}
    <footer className="mofu-save-bar"><p role="status" className="flex-1 text-xs text-ink/70">{dirty ? '有未保存的修改' : saved ? '运行设置已保存' : '已与当前设置同步'}</p><button type="button" className="mofu-btn-ghost" onClick={reset} disabled={!dirty || busy}>还原</button><button type="submit" className="mofu-btn-primary" disabled={!dirty || busy}>{busy ? <Loader2 className="h-4 w-4 animate-spin" /> : null}保存设置</button></footer>
  </form>;
}
