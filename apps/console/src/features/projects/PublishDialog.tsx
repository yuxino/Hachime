import { isPreviewId, isVersionTag, releaseLabel } from '../../utils/release-identity';
import { formError } from '../../i18n/locale';
import { canSendAccessKey } from '../../utils/admin-session';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, ArrowUpRight, Check, FolderUp, GitBranch, Loader2, Terminal, X } from 'lucide-react';
import { CopyValue } from '../../components/ui/CopyValue';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import type { ProjectOverview, ReleaseBuild } from '../../types';
import { getProjectPreview, isPrivatePreview } from '../../utils/project-preview';
import { isProjectOffline } from '../../utils/project-list-state';
import { PreviewActions } from './PreviewActions';
import { ArtifactMismatch, confirmRelease, deployFolder, prepareFolder, UnconfirmedRelease, type UploadFolder } from './browser-deploy';

type Options = {
  project?: ProjectOverview;
  projects: readonly ProjectOverview[];
  local: boolean;
  onClose: () => void;
  onRefresh: (project: string) => void;
  onOpen: (project: string, version?: number, previewId?: string) => void;
  onBootstrap?: () => void;
  onDispatch?: () => void;
};

export function PublishDialog({ project, projects, local, onClose, onRefresh, onOpen, onBootstrap, onDispatch }: Options) {
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const [method, setMethod] = useState<'folder' | 'cli'>('folder');
  const [name, setName] = useState(project?.project || '');
  const [tag, setTag] = useState('');
  const invalidTag = Boolean(tag.trim() && !isVersionTag(tag.trim()));
  const [folder, setFolder] = useState<UploadFolder | null>(null);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<UnconfirmedRelease | null>(null);
  const [result, setResult] = useState<ReleaseBuild | null>(null);
  const slug = name.trim().toLowerCase();
  const duplicate = !project && projects.find(item => item.project === slug);
  const valid = /^[a-z0-9][a-z0-9-]{0,62}$/.test(slug);
  const index = project?.indexFile || 'index.html';
  const api = new URL(import.meta.env.VITE_API_BASE_URL || '/api/v1', location.origin).href;
  const preview = result ? getProjectPreview({
    currentVersion: result.version, currentVersionUrl: result.versionUrl || null, currentStatus: result.status,
  }) : null;

  useEffect(() => {
    const el = dialog.current!;
    if (typeof el.showModal === 'function') el.showModal();
    else el.setAttribute('open', '');
    return () => el.close?.();
  }, []);

  useEffect(() => {
    if (!busy && !unconfirmed) return;
    const warn = (event: BeforeUnloadEvent) => { event.preventDefault(); };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [busy, unconfirmed]);

  function choose(files: FileList | null) {
    if (!files?.length) return;
    setError('');
    try {
      const next = prepareFolder(Array.from(files), index, local);
      setFolder(next);
      if (!name && !/^(dist|out|build|public)$/i.test(next.name)) {
        setName(next.name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63));
      }
    } catch (err) {
      setFolder(null);
      setError(err instanceof Error ? err.message : '无法读取目录。');
    }
  }

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || invalidTag || (duplicate && !unconfirmed) || busy || !folder || method !== 'folder') return;
    const token = String(new FormData(event.currentTarget).get('releaseToken') || '').trim();
    if (!token) { setError('请输入发布密钥。'); return; }
    if (!canSendAccessKey(token)) { setError('密钥含有浏览器无法发送的字符，请检查后重新输入。'); return; }
    setError('');
    setBusy(true);
    if (!unconfirmed) setProgress(null);
    try {
      const build = unconfirmed
        ? await confirmRelease(unconfirmed.buildId, unconfirmed.version, token, folder.files.length, unconfirmed)
        : await deployFolder(slug, folder, token, (done, total) => setProgress(Math.round(100 * done / total)), tag.trim());
      setUnconfirmed(null);
      setFolder(null);
      setResult(build);
    } catch (err) {
      if (err instanceof UnconfirmedRelease) setUnconfirmed(err);
      if (err instanceof ArtifactMismatch) {
        setUnconfirmed(null);
        setFolder(null);
        if (picker.current) picker.current.value = '';
      }
      setError(err instanceof TypeError || err instanceof DOMException
        ? '连接中断。请检查网络和存储桶的跨域配置。' : err instanceof Error ? err.message : '发布失败。');
    } finally {
      setBusy(false);
      setProgress(null);
      onRefresh(slug);
    }
  }

  return <dialog ref={dialog} aria-labelledby="publish-title" onCancel={event => {
      // Cancelling the file picker also emits a bubbling cancel event.
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      if (!busy) onClose();
    }}
    className="m-auto max-h-[92dvh] w-[min(510px,calc(100%-1.5rem))] max-w-none overflow-y-auto rounded-[20px] border border-edge/15 bg-panel text-ink shadow-[var(--modal-shadow)] backdrop:bg-black/35 backdrop:backdrop-blur-sm">
    <header className="flex items-center justify-between gap-3 border-b border-edge/10 px-5 py-4 sm:px-6">
      <h2 id="publish-title" className="text-lg font-semibold">{result ? '发布结果' : project ? '发布新版本' : '发布新项目'}</h2>
      <button type="button" className="mofu-icon-button" aria-label="关闭发布窗口" disabled={busy} onClick={onClose}><X size={18} /></button>
    </header>
    {result ? <div className="space-y-5 p-6">
      <div role="status" className="flex items-center gap-3">
        <Check size={28} className="shrink-0 text-success-text" />
        <div className="min-w-0">
          <p className="break-all text-base font-semibold">{slug} · {releaseLabel(result)}</p>
          <p className="mt-1 text-sm text-ink-secondary">{result.isCurrent ? '已切换到新版本' : '候选版本已就绪，确认后可手动上线。'}</p>
        </div>
      </div>
      {project && isProjectOffline(project) ? <p className="text-sm text-ink-secondary">站点已下线，恢复访问后可预览。</p> :
        preview ? <PreviewActions project={slug} version={preview.version} href={preview.href}
          className="flex w-full items-center justify-between gap-3 rounded-xl border border-edge/15 bg-canvas p-3 text-sm hover:border-edge/40">
          <span className="truncate">{isPrivatePreview(preview.href) ? '私密预览' : preview.href}</span><ArrowUpRight size={16} />
        </PreviewActions> :
        <p className="text-sm text-ink-secondary">要访问站点，请在项目设置中绑定域名。</p>}
      <button type="button" className="mofu-btn-primary h-11 w-full" onClick={() => onOpen(slug, result.version, isPreviewId(result.previewId) ? result.previewId : undefined)}>查看版本 <ArrowRight size={16} /></button>
    </div> :
      <form className="p-5 sm:p-6" onSubmit={publish}>
        <fieldset className="min-w-0 space-y-5" disabled={busy}>
          {!unconfirmed && <SegmentedControl aria-label="发布方式" value={method}
            onChange={value => { setMethod(value); setError(''); }}
            items={[{ value: 'folder', label: '上传目录', icon: <FolderUp size={15} /> }, { value: 'cli', label: '命令行', icon: <Terminal size={15} /> }]} />}
          <div>
            <label className="block text-[13px] font-medium">项目标识
              <input name="project" className="mofu-input mt-2 font-mono !text-base sm:!text-sm" value={name} readOnly={Boolean(project || unconfirmed)} required maxLength={63} spellCheck={false}
                onChange={e => setName(e.target.value.toLowerCase())} placeholder="demo-site" autoComplete="off" />
            </label>
            {duplicate && !unconfirmed ? <button type="button" className="mt-2 text-xs text-warning-text underline" onClick={() => onOpen(slug)}>项目已存在，前往项目发布新版本</button> :
              !project && <p className={'mt-2 text-xs ' + (slug && !valid ? 'text-danger-text' : 'text-ink-tertiary')}>用小写字母、数字或短横线，首字符不能是短横线。</p>}
          </div>
          {method === 'folder' ? <>
            <input type="file" multiple hidden ref={el => { picker.current = el; if (el) el.setAttribute('webkitdirectory', ''); }}
              aria-label="选择站点目录" onChange={e => { choose(e.target.files); e.target.value = ''; }} />
            <button type="button" disabled={Boolean(unconfirmed)} onClick={() => picker.current?.click()}
              className="flex w-full items-center gap-4 rounded-xl border border-dashed border-edge/30 bg-canvas px-4 py-5 text-left transition hover:border-edge/60">
              <FolderUp size={25} strokeWidth={1.5} className="shrink-0 text-ink-secondary" />
              <span className="min-w-0">
                <span className="block truncate text-sm font-semibold">{folder ? (folder.name || '已选择文件') : '选择构建目录'}</span>
                <span className="mt-1.5 block text-xs leading-5 text-ink-secondary">{folder
                  ? folder.files.length + ' 个文件 · ' + formatBytes(folder.bytes) + (folder.skipped ? ' · 已排除 ' + folder.skipped + ' 个文件' : '')
                  : '选择包含 ' + index + ' 的 dist 或 build 文件夹。'}</span>
              </span>
              {folder && !unconfirmed && <span className="ml-auto shrink-0 text-xs text-ink-secondary">更换</span>}
            </button>
            <details className="text-[13px]">
              <summary className="cursor-pointer font-medium">版本标签（可选）</summary>
              <input aria-label="版本标签" aria-invalid={invalidTag} autoComplete="off" spellCheck={false} placeholder="v2.7.0"
                className="mofu-input mt-2 font-mono !text-base sm:!text-sm" value={tag} readOnly={busy || !!unconfirmed}
                onChange={event => setTag(event.target.value)} />
              <p role={invalidTag ? 'alert' : undefined} className={`mt-2 text-xs leading-5 ${invalidTag ? 'text-danger-text' : 'text-ink-secondary'}`}>
                {invalidTag ? '标签限 48 个字符，以字母或数字开头，可包含 . _ + / -。' : '便于在历史中查找。留空时自动生成短标识。'}
              </p>
            </details>
            <label className="block text-[13px] font-medium">发布密钥
              <input type="password" name="releaseToken" className="mofu-input mt-2 font-mono !text-base sm:!text-sm" required autoComplete="off" placeholder="仅用于本次发布" />
            </label>
            <p className="text-xs leading-5 text-ink-secondary">{project?.buildMode === 'stage'
              ? '本次生成候选版本，确认后再手动上线。' : project ? '完成上传后将切换线上版本，原版本可回滚。' : '首次发布默认公开。请确认目录中只有可对外提供的站点文件。'}</p>
            {unconfirmed && <button type="button" className="text-sm underline" onClick={() => onOpen(slug, unconfirmed.version, isPreviewId(unconfirmed.previewId) ? unconfirmed.previewId : undefined)}>
              查看 {releaseLabel(unconfirmed)} 的发布状态
            </button>}
            {error && <p role="alert" className="text-[13px] text-danger-text">{formError(error)}</p>}
            {busy && progress != null && <progress className="block h-1 w-full accent-ink" max={100} value={progress} aria-label="上传进度" />}
            <button type="submit" disabled={!folder || !valid || invalidTag || Boolean(duplicate && !unconfirmed) || busy}
              className="mofu-btn-primary h-11 w-full">
              {busy ? <><Loader2 size={15} className="animate-spin" />{progress === null && !unconfirmed ? '正在预留版本…' : progress === 100 || unconfirmed ? '正在确认版本…' : '上传中 ' + progress + '%'}</> :
                unconfirmed ? '重新确认版本' : <>{project?.buildMode === 'stage' ? '上传候选版本' : '上传并发布'}<ArrowRight size={15} /></>}
            </button>
          </> : <>
            <CopyValue label="1. 安装 CLI" value="npm install -g hachime" />
            <CopyValue label="2. 登录当前实例" value={'hachime login --api ' + api} />
            <CopyValue label="3. 在站点目录中发布" value={'hachime deploy dist --project ' + (valid ? slug : 'demo-site')} />
            <p className="text-xs leading-5 text-ink-secondary">登录时输入发布密钥。把 dist 换成实际输出目录，发布完成后刷新项目列表。</p>
            <button type="button" className="mofu-btn-ghost h-10 w-full" onClick={() => { onRefresh(slug); onClose(); }}>刷新工作台</button>
          </>}
        </fieldset>
        {(onBootstrap || onDispatch) && !unconfirmed && <button type="button" disabled={busy} className="mofu-btn-ghost mt-3 h-10 w-full" onClick={onBootstrap || onDispatch}>
          <GitBranch size={15} />{onBootstrap ? '从 GitHub 模板创建' : '通过 GitHub 发起构建'}
        </button>}
      </form>}
  </dialog>;
}

function formatBytes(bytes: number) {
  return bytes < 1024 * 1024 ? Math.ceil(bytes / 1024) + ' KB' : (bytes / 1024 / 1024).toFixed(1) + ' MB';
}
