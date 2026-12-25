import { useEffect, useId, useRef, useState, type ReactNode } from 'react';
import { Loader2, Share2, X } from 'lucide-react';
import { CopyValue } from '../../components/ui/CopyValue';
import { locale } from '../../i18n/locale';
import { ADMIN_TOKEN_STORAGE_KEY, getAdminToken } from '../../utils/admin-session';
import { ApiError, request } from '../../utils/api';
import { isPrivatePreview, projectPageUrl } from '../../utils/project-preview';

type Props = {
  project: string;
  // An environment's live site is a distinct access target from its current build.
  version: number | null;
  versionLabel?: string;
  href: string;
  offline?: boolean;
  manage?: boolean;
  className: string;
  children: ReactNode;
  'aria-label'?: string;
  title?: string;
  rel?: string;
};

type Ticket = { url: string; expiresAt: string };
type Action = 'private' | 'share' | 'revoke';
type PendingRequest = { controller: AbortController; tab: Window | null };
const endpoint = '/admin/previews';

function validTicket(ticket: Ticket, origin: string) {
  const target = new URL(origin);
  if (target.protocol !== 'https:' && !target.hostname.endsWith('.localhost')) return false;
  const prefix = origin + '/__hachime/access#';
  if (typeof ticket?.url !== 'string' || !ticket.url.startsWith(prefix)) return false;
  const token = ticket.url.slice(prefix.length);
  return /^[a-zA-Z0-9_-]{43}$/.test(token) && token !== getAdminToken() &&
    typeof ticket.expiresAt === 'string' && Date.parse(ticket.expiresAt) > Date.now();
}

function errorMessage(error: unknown) {
  // An upstream response can include sensitive data. Never echo its message.
  if (error instanceof ApiError) {
    if (error.status === 401) return '登录已失效，请重新登录。';
    if (error.status === 403) return '当前账号没有操作权限。';
    if (error.status === 409) return '预览暂不可用。请检查站点状态、域名和组织登录允许的地址。';
    if (error.status === 429) return '请求过于频繁，请稍后重试。';
    if (error.outcomeUnknown) return '无法确认操作结果。如有疑虑，请撤销此目标的全部访问。';
  }
  return '预览服务不可用，请刷新项目后重试。';
}

export function PreviewActions(props: Props) {
  const { version, href, offline, children, className, title, rel = 'noreferrer' } = props;
  const target = projectPageUrl(href);
  if (!target || (version !== null && (!Number.isSafeInteger(version) || version < 1))) return null;
  if (version !== null && !isPrivatePreview(href)) {
    return offline ? null : <a href={href} target="_blank" rel={rel} className={className}
      aria-label={props['aria-label']} title={title}>{children}</a>;
  }
  // Remount on a target or policy change. Never keep another version's share link.
  return <PrivateActions key={JSON.stringify([props.project, version, href, offline])}
    {...props} origin={target.origin} />;
}

function PrivateActions({ project, version, versionLabel = `v${version}`, origin, offline, manage, children, className, title, ...labels }: Props & { origin: string }) {
  const [pending, setPending] = useState<Action | null>(null);
  const [dialog, setDialog] = useState<'manage' | 'confirm' | 'error' | null>(null);
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [revoked, setRevoked] = useState(false);
  const [error, setError] = useState('');
  const inFlight = useRef<PendingRequest | null>(null);
  const modal = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const visible = dialog !== null;
  const label = version === null ? '管理环境访问' : `管理 ${versionLabel} 预览`;

  useEffect(() => () => {
    inFlight.current?.controller.abort();
    inFlight.current?.tab?.close();
  }, []);

  useEffect(() => {
    if (!visible) return;
    const element = modal.current!;
    if (element.showModal) element.showModal();
    else element.setAttribute('open', '');
    return () => element.close?.();
  }, [visible]);

  useEffect(() => {
    if (!ticket) return;
    const timer = window.setTimeout(() => setTicket(null), Date.parse(ticket.expiresAt) - Date.now());
    return () => window.clearTimeout(timer);
  }, [ticket]);

  function close() {
    if (inFlight.current) return;
    setDialog(null);
    setTicket(null);
    setError('');
    setRevoked(false);
  }

  async function run(action: Action) {
    if (inFlight.current || (offline && action !== 'revoke')) return;
    const controller = new AbortController();
    const requestState: PendingRequest = { controller, tab: null };
    inFlight.current = requestState;
    setPending(action);
    setError('');
    setRevoked(false);
    const options = { signal: controller.signal, redirect: 'error' as const };
    try {
      if (action === 'revoke') {
        const result = await request<{ revoked: boolean }>(endpoint, { ...options, method: 'DELETE', body: JSON.stringify({ project, version }) });
        if (result?.revoked !== true) throw new Error();
        setTicket(null);
        setRevoked(true);
        setDialog('manage');
        return;
      }
      if (action === 'private') {
        // Open within the click gesture. Detach the opener and remove the cloned
        // admin session before requesting a single-use ticket for this tab.
        const tab = window.open('about:blank', '_blank');
        if (!tab) {
          setError('浏览器阻止了新标签页。请允许弹窗后重试。');
          setDialog('error');
          return;
        }
        requestState.tab = tab;
        tab.opener = null;
        tab.sessionStorage?.removeItem(ADMIN_TOKEN_STORAGE_KEY);
      }
      const result = await request<Ticket>(endpoint, {
        ...options, method: 'POST', body: JSON.stringify({ project, version, mode: action }),
      });
      if (!validTicket(result, origin)) throw new Error();
      if (action === 'private') {
        const tab = requestState.tab!;
        if (!tab.closed && tab.location.href === 'about:blank') tab.location.replace(result.url);
        setDialog(null);
      } else {
        setTicket(result);
      }
    } catch (reason) {
      if (!controller.signal.aborted) {
        requestState.tab?.close();
        setError(errorMessage(reason));
        if (action === 'private') setDialog('error');
      }
    } finally {
      inFlight.current = null;
      setPending(null);
    }
  }

  return <>
    {!offline && <button type="button" disabled={!!pending} className={className} onClick={() => void run('private')}
      title={title ?? '私密预览 · 仅限本次打开'} aria-label={labels['aria-label']} aria-busy={pending === 'private'}>
      {children}
    </button>}
    {manage && <button type="button" onClick={() => setDialog('manage')} disabled={!!pending}
      aria-haspopup="dialog" className="mofu-btn-ghost h-10 w-10 shrink-0 p-0" title={label} aria-label={label}>
      <Share2 size={16} aria-hidden="true" />
    </button>}
    {visible && <dialog ref={modal} aria-labelledby={heading} onCancel={event => { event.preventDefault(); close(); }}
      className="m-auto max-h-[92dvh] w-[min(440px,calc(100%-1.5rem))] max-w-none space-y-4 overflow-y-auto rounded-2xl border border-edge/15 bg-panel p-5 text-left text-sm text-ink shadow-[var(--modal-shadow)] backdrop:bg-black/35">
      <header className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <h2 className="text-lg font-semibold" id={heading}>{dialog === 'error' ? '无法打开私密预览' : label}</h2>
          <p className="mt-1 break-all font-mono text-xs text-ink-secondary">{project}{version === null ? '' : ` · ${versionLabel}`}</p>
        </div>
        <button type="button" className="mofu-icon-button" disabled={!!pending} aria-label="关闭" onClick={close}><X size={16} /></button>
      </header>
      {error && <p role="alert" className="text-danger-text">{error}</p>}
      {dialog === 'manage' && <>
        {!offline && <>
          <p className="leading-6 text-ink-secondary">{version === null
            ? '环境链接跟随版本切换，有效期为 24 小时。请仅分享给可信任的人。'
            : '此链接固定预览当前选中的版本，有效期为 24 小时。请仅分享给可信任的人。'}</p>
          <p className="text-xs leading-5 text-ink-secondary">若已启用组织登录或口令，访客仍须验证。</p>
          {ticket ? <>
            <CopyValue label="分享链接" value={ticket.url} secret />
            <p role="status" className="text-xs text-ink-secondary">到期时间 · <time dateTime={ticket.expiresAt}>{new Date(ticket.expiresAt).toLocaleString(locale())}</time></p>
          </> : <button type="button" className="mofu-btn-primary min-h-11 w-full" disabled={!!pending} onClick={() => void run('share')}>
            {pending === 'share' && <Loader2 size={16} className="animate-spin" />}生成分享链接
          </button>}
        </>}
        {revoked ? <p role="status" className="text-success-text">已撤销全部访问。</p> :
          <button type="button" className="mofu-btn-ghost min-h-11 w-full text-danger-text" disabled={!!pending} onClick={() => { setDialog('confirm'); setError(''); }}>
            撤销全部访问
          </button>}
      </>}
      {dialog === 'confirm' && <>
        <p className="leading-6">{version === null
          ? '撤销后，此环境站点的所有分享链接和预览会话都会失效。各版本的独立预览不受影响。'
          : '撤销后，此版本的所有分享链接、预览和调试会话都会失效。线上站点和其他版本不受影响。'}</p>
        <div className="flex flex-wrap justify-end gap-2">
          <button type="button" className="mofu-btn-ghost min-h-11" disabled={!!pending} onClick={() => { setDialog('manage'); setError(''); }}>取消</button>
          <button type="button" className="mofu-btn-primary min-h-11" disabled={!!pending} onClick={() => void run('revoke')}>
            {pending === 'revoke' && <Loader2 size={16} className="animate-spin" />}确认撤销
          </button>
        </div>
      </>}
    </dialog>}
  </>;
}
