import { isPreviewId, isVersionTag, releaseLabel } from '../../utils/release-identity';
import { formError } from '../../i18n/locale';
import { canSendAccessKey } from '../../utils/admin-session';
import { useEffect, useLayoutEffect, useRef, useState, type FormEvent } from 'react';
import { ArrowRight, FolderUp, GitBranch, Loader2, Terminal, X } from 'lucide-react';
import { CopyValue } from '../../components/ui/CopyValue';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import type { ProjectOverview, ReleaseBuild } from '../../types';
import { FolderSize, PublishDialogFiles } from './PublishDialogFiles';
import { checkEntry, type EntryIssue } from './entry-check';
import { PublishDialogResult, PublishDialogTarget } from './PublishDialogTarget';
import { ArtifactMismatch, confirmRelease, deployFolder, prepareFolder, UnconfirmedRelease, type UploadFolder } from './browser-deploy';

const cliVersion = '0.2.10';
const archive = `hachime-${cliVersion}.tgz`;
const cli = 'node ./.hachime-cli/node_modules/hachime/dist/cli.js';

type Options = {
  project?: ProjectOverview;
  projects: readonly ProjectOverview[];
  local: boolean;
  onClose: () => void;
  onRefresh: (project: string, isCurrent?: () => boolean) => void;
  onOpen: (project: string, version?: number, previewId?: string) => void;
  onBootstrap?: () => void;
  onDispatch?: () => void;
};

export function PublishDialog(props: Options) {
  return <PublishSession key={props.project ? "project:" + props.project.project : "new"} {...props} />;
}

function PublishSession({ project, projects, local, onClose, onRefresh, onOpen, onBootstrap, onDispatch }: Options) {
  const dialog = useRef<HTMLDialogElement>(null);
  const picker = useRef<HTMLInputElement>(null);
  const feedback = useRef<HTMLParagraphElement>(null);
  const [method, setMethod] = useState<'folder' | 'cli'>('folder');
  const [name, setName] = useState(project?.project || '');
  const nameEdited = useRef(false);
  const [tag, setTag] = useState('');
  const invalidTag = Boolean(tag.trim() && !isVersionTag(tag.trim()));
  const [folder, setFolder] = useState<UploadFolder | null>(null);
  const [previewOnly, setPreviewOnly] = useState(false);
  const [review, setReview] = useState<{ folder: UploadFolder; issues: EntryIssue[] } | null>(null);
  const [selection, setSelection] = useState(0);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState<number | null>(null);
  const [unconfirmed, setUnconfirmed] = useState<UnconfirmedRelease | null>(null);
  const [result, setResult] = useState<ReleaseBuild | null>(null);
  const slug = name.trim().toLowerCase();
  const target = projects.find(item => item.project === slug) ?? project;
  const duplicate = !project && target;
  const valid = /^[a-z0-9][a-z0-9-]{0,62}$/.test(slug);
  const index = project?.indexFile || 'index.html';
  const routing = project?.routingMode ?? 'history';
  const issues = review?.folder === folder ? review.issues : null;
  const ready = issues !== null && !issues.some(issue => issue.kind === 'empty');
  const risky = issues?.some(issue => issue.kind === 'source' || issue.kind === 'missing');
  const base = new URL(import.meta.env.VITE_API_BASE_URL || '/api/v1', location.origin);
  const api = base.origin + base.pathname;
  const login = /^https?:\/\/[\w.:/-]+$/.test(api) ? ' login --api ' + api : ' login';

  // close() must run before removal so a follow-up dialog inherits the opener.
  useLayoutEffect(() => {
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

  useEffect(() => {
    if (error) feedback.current?.focus();
    if (result && dialog.current) {
      dialog.current.scrollTop = 0;
      dialog.current.querySelector<HTMLElement>('h2')?.focus();
    }
  }, [error, result]);

  useEffect(() => {
    if (!folder) return;
    let cancelled = false;
    void checkEntry(folder, index, routing).then(issues => {
      if (!cancelled) setReview({ folder, issues });
    });
    return () => { cancelled = true; };
  }, [folder, index, routing]);

  function choose(files: FileList | null) {
    // Late picker events must not replace the file count used by a confirmation retry.
    if (busy || unconfirmed || !files?.length) return;
    setError('');
    setReview(null);
    const suggestName = !project && !nameEdited.current;
    try {
      const next = prepareFolder(Array.from(files), index, local);
      setFolder(next);
      setSelection(previous => previous + 1);
      if (suggestName) {
        setName(/^(dist|out|build|public)$/i.test(next.name) ? ''
          : next.name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 63));
      }
    } catch (err) {
      if (suggestName) setName('');
      setFolder(null);
      setError(err instanceof Error ? err.message : '无法读取目录。');
    }
  }

  async function publish(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!valid || invalidTag || (duplicate && !unconfirmed) || busy || !folder || !ready || method !== 'folder') return;
    const token = String(new FormData(event.currentTarget).get('releaseToken') || '').trim();
    if (!token) { setError('请输入发布密钥。'); return; }
    if (!canSendAccessKey(token)) { setError('密钥含有浏览器无法发送的字符，请检查后重新输入。'); return; }
    setError('');
    setBusy(true);
    if (!unconfirmed) setProgress(null);
    try {
      const build = unconfirmed
        ? await confirmRelease(unconfirmed.buildId, unconfirmed.version, token, folder.files.length, unconfirmed)
        : await deployFolder(slug, folder, token, (done, total) => setProgress(Math.round(100 * done / total)), tag.trim(), previewOnly);
      setUnconfirmed(null);
      setFolder(null);
      setReview(null);
      setResult(build);
    } catch (err) {
      if (err instanceof UnconfirmedRelease) setUnconfirmed(err);
      if (err instanceof ArtifactMismatch) {
        setUnconfirmed(null);
        setFolder(null);
        setReview(null);
        if (picker.current) picker.current.value = '';
      }
      setError(err instanceof TypeError || err instanceof DOMException
        ? local ? '连接中断。请检查网络和网关，保留当前目录后重试。' : '连接中断。请检查网络和存储桶的跨域配置。'
        : err instanceof Error ? err.message : '发布失败。');
    } finally {
      setBusy(false);
      setProgress(null);
      onRefresh(slug, () => dialog.current !== null);
    }
  }

  return <dialog ref={dialog} aria-labelledby="publish-title" onCancel={event => {
      // Cancelling the file picker also emits a bubbling cancel event.
      if (event.target !== event.currentTarget) return;
      event.preventDefault();
      if (!busy) onClose();
    }}
    className="m-auto max-h-[92dvh] w-[min(510px,calc(100%-1.5rem))] max-w-none overflow-y-auto rounded-[20px] border border-edge/15 bg-panel text-ink shadow-[var(--modal-shadow)] backdrop:bg-black/35 backdrop:backdrop-blur-sm">
    <header className="flex items-center justify-between gap-3 border-b border-edge/10 px-5 py-3 sm:px-6">
      <h2 id="publish-title" tabIndex={-1} className="text-lg font-semibold focus:outline-none">{result ? '发布结果' : project ? '发布新版本' : '发布新项目'}</h2>
      <button type="button" className="mofu-icon-button" aria-label="关闭发布窗口" disabled={busy} onClick={onClose}><X size={18} /></button>
    </header>
    {result ? <PublishDialogResult project={target} slug={slug} build={result} onOpen={onOpen} /> :
      <form className="p-4 sm:px-6" onSubmit={publish}>
        <fieldset className="min-w-0 space-y-3" disabled={busy}>
          {!unconfirmed && <SegmentedControl aria-label="发布方式" value={method}
            onChange={value => { setMethod(value); setError(''); }}
            items={[{ value: 'folder', label: '上传目录', icon: <FolderUp size={15} /> }, { value: 'cli', label: '命令行', icon: <Terminal size={15} /> }]} />}
          <div>
            <label className="block text-[13px] font-medium">项目标识
              <input name="project" className="mofu-input mt-2 font-mono !text-base sm:!text-sm" value={name} readOnly={Boolean(project || unconfirmed)} required maxLength={63} spellCheck={false}
                onChange={e => {
                  nameEdited.current = Boolean(e.target.value.trim());
                  setName(e.target.value.toLowerCase());
                }} placeholder="demo-site" autoComplete="off" />
            </label>
            {duplicate && !unconfirmed ? <button type="button" className="mt-2 text-xs text-warning-text underline" onClick={() => onOpen(slug)}>项目已存在，前往项目发布新版本</button> :
              !project && !valid && <p className={'mt-2 text-xs ' + (slug ? 'text-danger-text' : 'text-ink-tertiary')}>用小写字母、数字或短横线，首字符不能是短横线。</p>}
          </div>
          {method === 'folder' ? <>
            <input type="file" multiple hidden disabled={Boolean(unconfirmed)} ref={el => { picker.current = el; if (el) el.setAttribute('webkitdirectory', ''); }}
              aria-label="选择站点目录" onChange={e => { choose(e.target.files); e.target.value = ''; }} />
            <div>
              <button type="button" disabled={Boolean(unconfirmed)} onClick={() => picker.current?.click()}
                className="flex w-full items-center gap-3 rounded-xl border border-dashed border-edge/30 bg-canvas px-3.5 py-3 text-left transition hover:border-edge/60">
                <FolderUp size={25} strokeWidth={1.5} className="shrink-0 text-ink-secondary" />
                <span className="min-w-0">
                  <span className="block truncate text-sm font-semibold">{folder ? (folder.name || '已选择文件') : '选择构建目录'}</span>
                  <span className="mt-1.5 block text-xs leading-5 text-ink-secondary">{folder
                    ? <FolderSize folder={folder} />
                    : '选择包含 ' + index + ' 的 dist 或 build 文件夹。'}</span>
                </span>
                {folder && !unconfirmed && <span className="ml-auto shrink-0 text-xs text-ink-secondary">更换</span>}
              </button>
              {folder && <PublishDialogFiles key={selection} folder={folder} index={index} issues={issues} />}
            </div>
            <details className="text-[13px]">
              <summary className="cursor-pointer font-medium">版本标签（可选）</summary>
              <input aria-label="版本标签" aria-invalid={invalidTag} autoComplete="off" spellCheck={false} placeholder="v2.7.0"
                className="mofu-input mt-2 font-mono !text-base sm:!text-sm" value={tag} readOnly={busy || !!unconfirmed}
                onChange={event => setTag(event.target.value)} />
              <p role={invalidTag ? 'alert' : undefined} className={`mt-2 text-xs leading-5 ${invalidTag ? 'text-danger-text' : 'text-ink-secondary'}`}>
                {invalidTag ? '标签限 48 个字符，以字母或数字开头，可包含 . _ + / -。' : '留空时显示短标识。'}
              </p>
            </details>
            <div>
              <label className="block text-[13px] font-medium">发布密钥
                <input type="password" name="releaseToken" aria-describedby="release-key-hint" className="mofu-input mt-2 font-mono !text-base sm:!text-sm" required autoComplete="off" placeholder="仅用于本次发布" />
              </label>
              <p id="release-key-hint" className="mt-1.5 text-xs leading-5 text-ink-secondary">用初始化时的发布密钥，勿填管理员密钥。</p>
            </div>
            {!unconfirmed && !duplicate && <PublishDialogTarget local={local} project={target} slug={valid ? slug : ''}
              previewOnly={previewOnly} onPreviewChange={setPreviewOnly} />}
            {unconfirmed && <p className="text-xs leading-5 text-ink-secondary">请保持窗口打开。重试沿用原版本，不会重复上传。</p>}
            {unconfirmed && <button type="button" className="text-sm underline" onClick={() => onOpen(slug, unconfirmed.version, isPreviewId(unconfirmed.previewId) ? unconfirmed.previewId : undefined)}>
              查看 {releaseLabel(unconfirmed)} 的发布状态
            </button>}
            {error && <p ref={feedback} tabIndex={-1} role="alert" className="break-words text-[13px] text-danger-text">{formError(error)}</p>}
            {busy && progress != null && <progress className="block h-1 w-full accent-ink" max={100} value={progress} aria-label="上传进度" />}
            <button type="submit" disabled={!folder || !ready || !valid || invalidTag || Boolean(duplicate && !unconfirmed) || busy}
              className="mofu-btn-primary h-11 w-full">
              {busy ? <><Loader2 size={15} className="animate-spin" />{progress === null && !unconfirmed ? '正在预留版本…' : progress === 100 || unconfirmed ? '正在确认版本…' : '上传中 ' + progress + '%'}</> :
                unconfirmed ? '重新确认版本' : <>{previewOnly ? '创建预览' : target?.buildMode === 'stage' ? '上传候选版本'
                  : target && !target.buildMode ? '按项目设置上传' : risky ? '仍要上传并发布' : '上传并发布'}<ArrowRight size={15} /></>}
            </button>
          </> : <>
            <p className="text-xs leading-5 text-ink-secondary">
              <a className="underline" href={'https://github.com/yuxino/Hachime/releases/tag/v' + cliVersion} target="_blank" rel="noreferrer">GitHub Release</a>
              {' · '}{`将已验签的 ${archive} 放在 dist 同级目录，在此运行命令。`}
            </p>
            <CopyValue label="1. 安装 CLI" value={'npm i --prefix ./.hachime-cli --ignore-scripts ./' + archive} />
            <CopyValue label="2. 登录当前实例" value={cli + login} />
            {valid && !duplicate && <>
              <PublishDialogTarget local={local} project={target} slug={slug} previewOnly={previewOnly} onPreviewChange={setPreviewOnly} />
              <CopyValue key={slug + (previewOnly ? ':preview' : ':deploy')}
                label={previewOnly ? '3. 创建预览' : '3. 在站点目录中发布'}
                value={cli + ' deploy dist --project ' + slug + (previewOnly ? ' --preview' : '')} />
            </>}
            <p className="text-xs leading-5 text-ink-secondary">登录只需发布密钥。把 dist 换成构建目录，发布后刷新。</p>
            <button type="button" className="mofu-btn-ghost h-10 w-full" onClick={() => { onRefresh(slug); onClose(); }}>刷新工作台</button>
          </>}
        </fieldset>
        {(onBootstrap || onDispatch) && !unconfirmed && !previewOnly && <button type="button" disabled={busy} className="mofu-btn-ghost mt-3 h-10 w-full" onClick={onBootstrap || onDispatch}>
          <GitBranch size={15} />{onBootstrap ? '从 GitHub 模板创建' : '通过 GitHub 发起构建'}
        </button>}
      </form>}
  </dialog>;
}
