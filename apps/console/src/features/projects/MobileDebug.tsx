import { useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { ArrowUpRight, Clock3, Loader2, QrCode, Smartphone, X } from 'lucide-react';
import { QRCodeSVG } from 'qrcode.react';
import type { ReleaseBuild } from '../../types';
import { ADMIN_TOKEN_STORAGE_KEY, getAdminToken } from '../../utils/admin-session';
import { ApiError, request } from '../../utils/api';
import { projectPageUrl } from '../../utils/project-preview';
import { isPreviewId, releaseLabel } from '../../utils/release-identity';

type Props = { project: string; build: ReleaseBuild; className: string };
type Ticket = { url: string; expiresAt: string };
type Status = { state: 'inactive' | 'waiting' | 'connected'; expiresAt: string | null };
type Session = { state: 'waiting' | 'connected'; expiresAt: string; url?: string };
type Action = 'issue' | 'revoke' | 'status';
const endpoint = '/admin/previews/debug';

function validTicket(ticket: Ticket, origin: string) {
  const target = projectPageUrl(ticket?.url);
  if (!target || typeof ticket.expiresAt !== 'string' || !(Date.parse(ticket.expiresAt) > Date.now())) return false;
  const label = target.hostname.split('.')[0];
  const match = /^(pv-[a-f0-9]{24})-[a-f0-9]{24}$/.exec(label);
  if (!match || target.origin.replace(label, match[1]) !== origin) return false;
  const token = target.hash.slice(1);
  return /^[a-zA-Z0-9_-]{43}$/.test(token) && token !== getAdminToken() &&
    ticket.url === target.origin + '/__hachime/access#' + token;
}

function errorMessage(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 401) return '登录已失效，请重新登录。';
    if (error.status === 403) return '当前账号没有操作权限。';
    if (error.status === 409) return '无法调试。请核对预览域名，确保版本从未上线，站点未下线且无需口令或组织登录。';
    if (error.status === 429) return '请求过于频繁，请稍后重试。';
  }
  return '未能确认调试状态。请刷新状态，或直接撤销调试。';
}

export function MobileDebug({ project, build, className }: Props) {
  // Anonymous development consoles cannot manage debug grants.
  if (!getAdminToken()) return null;
  const target = projectPageUrl(build.versionUrl);
  if (build.status !== 'uploaded' || build.isCurrent !== false || build.activatedAt !== null ||
    (build.project != null && build.project !== project) || !Number.isSafeInteger(build.version) || build.version < 1 ||
    !isPreviewId(build.previewId) || !target?.hostname.startsWith('pv-' + build.previewId + '.') ||
    (target.protocol !== 'https:' && !target.hostname.endsWith('.localhost'))) return null;

  return <DebugAction key={[project, build.version, target.origin].join('/')} project={project}
    version={build.version} previewId={build.previewId} label={releaseLabel(build)} origin={target.origin} className={className} />;
}

type Target = { project: string; version: number; previewId: string; label: string; origin: string };

function DebugAction({ className, ...target }: Target & { className: string }) {
  const [open, setOpen] = useState(false);
  return <>
    <button type="button" className={className} aria-haspopup="dialog" onClick={() => setOpen(true)}>
      <Smartphone size={16} aria-hidden="true" />手机调试
    </button>
    {open && <DebugDialog {...target} close={() => setOpen(false)} />}
  </>;
}

function DebugDialog({ project, version, previewId, label, origin, close }: Target & { close: () => void }) {
  const modal = useRef<HTMLDialogElement>(null);
  const heading = useId();
  const inFlight = useRef<AbortController | null>(null);
  const [session, setSession] = useState<Session | null>(null);
  const [activity, setActivity] = useState<'checking' | 'ready' | 'ended' | 'issue' | 'revoke'>('checking');
  const [error, setError] = useState('');
  const busy = activity === 'issue' || activity === 'revoke';
  const local = new URL(origin).hostname.endsWith('.localhost');

  const run = useCallback(async (action: Action) => {
    if (action === 'status' && inFlight.current) return;
    // A background status read must never delay a revoke or restore an old QR.
    inFlight.current?.abort();
    const controller = new AbortController();
    inFlight.current = controller;
    const options = {
      signal: controller.signal, redirect: 'error' as const,
      method: action === 'revoke' ? 'DELETE' : 'POST',
      body: JSON.stringify({ project, version, previewId, status: action === 'status' || undefined }),
    };
    if (action !== 'status') setActivity(action);
    try {
      if (action === 'issue') {
        const ticket = await request<Ticket>(endpoint, options);
        if (!validTicket(ticket, origin)) throw new Error();
        setSession({ state: 'waiting', url: ticket.url, expiresAt: ticket.expiresAt });
        setActivity('ready');
      } else if (action === 'revoke') {
        const result = await request<{ revoked: boolean }>(endpoint, options);
        if (result?.revoked !== true) throw new Error();
        setSession(null);
        setActivity('ended');
      } else {
        const result = await request<Status>(endpoint, options);
        if (result?.state === 'inactive') {
          setSession(null);
          setActivity(previous => previous === 'checking' ? 'ready' : 'ended');
        } else {
          const { state, expiresAt } = result;
          if ((state !== 'waiting' && state !== 'connected') || !expiresAt || !(Date.parse(expiresAt) > Date.now())) throw new Error();
          // Status never returns a secret. Only this still-open window can show its own code.
          setSession(previous => state === 'waiting' && previous?.expiresAt === expiresAt && previous.state === state
            ? previous : { state, expiresAt });
          setActivity('ready');
        }
      }
      setError('');
    } catch (reason) {
      if (controller.signal.aborted) return;
      setSession(null);
      setActivity('ready');
      setError(errorMessage(reason));
    } finally {
      if (inFlight.current === controller) inFlight.current = null;
    }
  }, [project, version, previewId, origin]);

  useLayoutEffect(() => {
    const element = modal.current!;
    if (element.showModal) element.showModal();
    else element.setAttribute('open', '');
    return () => element.close?.();
  }, []);

  useEffect(() => {
    // StrictMode can remount before the first response. Start one read only.
    let mounted = true;
    void Promise.resolve().then(() => { if (mounted) void run('status'); });
    return () => {
      mounted = false;
      inFlight.current?.abort();
    };
  }, [run]);

  useEffect(() => {
    if (!session || busy) return;
    const poll = () => { if (!document.hidden) void run('status'); };
    const timer = window.setInterval(poll, 4000);
    const expiry = window.setTimeout(() => {
      inFlight.current?.abort();
      setSession(null);
      setActivity('ended');
    }, Date.parse(session.expiresAt) - Date.now());
    document.addEventListener('visibilitychange', poll);
    return () => {
      clearTimeout(expiry);
      clearInterval(timer);
      document.removeEventListener('visibilitychange', poll);
    };
  }, [session, busy, run]);

  function openHere() {
    if (!session?.url || Date.parse(session.expiresAt) <= Date.now()) return;
    const tab = window.open('about:blank', '_blank');
    try {
      if (!tab) throw new Error();
      tab.opener = null;
      tab.sessionStorage?.removeItem(ADMIN_TOKEN_STORAGE_KEY);
      tab.location.replace(session.url);
    } catch {
      tab?.close();
      setError('浏览器阻止了新标签页。请允许弹窗后重试。');
    }
  }

  return <dialog ref={modal} aria-labelledby={heading} onCancel={event => { event.preventDefault(); if (!busy) close(); }}
    className="m-auto max-h-[92dvh] w-[min(408px,calc(100%-1.5rem))] max-w-none space-y-4 overflow-y-auto rounded-2xl border border-edge/15 bg-panel p-5 text-left text-sm text-ink shadow-[var(--modal-shadow)] backdrop:bg-black/35">
    <header className="flex items-start justify-between gap-3">
      <div className="min-w-0">
        <h2 className="text-lg font-semibold" id={heading}>手机调试</h2>
        <p className="mt-1 break-all font-mono text-xs text-ink-secondary">{project} · {label}</p>
      </div>
      <button type="button" className="mofu-icon-button" disabled={busy} aria-label="关闭" onClick={close}><X size={16} /></button>
    </header>
    {session ? <section className="rounded-xl bg-raised p-3 text-center">
        {session.url && <QRCodeSVG value={session.url} level="M" marginSize={4} size={228}
          className="mx-auto mb-3 h-auto max-w-full rounded-lg" aria-label="一次性调试二维码" />}
        <p role="status" className="font-medium">{session.state === 'connected' ? '已授权，请在设备上查看调试面板'
          : session.url ? local ? '调试码已就绪 · 仅限一次' : '等待扫码 · 仅限一次' : '已有待使用的调试码'}</p>
        <Countdown key={session.expiresAt} expiresAt={session.expiresAt} />
      </section> : activity === 'ended' ? <p role="status" className="font-medium">调试已结束。</p> : null}
    <div className="space-y-1.5 leading-5 text-ink-secondary">
      {!session && <p>扫码查看启动日志、报错和请求耗时。仅用于自己的可信站点，日志留在调试设备上。</p>}
      {!session && <p className="text-xs">调试时只运行构建自带的站点脚本，跳过项目脚本。</p>}
      {local && <p className="text-xs">localhost 仅限本机打开。手机扫码需要可访问的 HTTPS 域名。</p>}
      <p className="text-xs">{!session ? '单次授权，10 分钟后失效。普通分享、灰度和线上站点不受影响。'
        : session.state === 'waiting' && !session.url ? '重新生成会使旧码和原会话失效。'
        : '关闭窗口不会结束调试。全量上线或撤销后，调试访问失效。'}</p>
    </div>
    {error && <p role="alert" className="text-danger-text">{error}</p>}
    <div className="flex flex-wrap gap-2">
      {activity === 'checking' ? <button type="button" className="mofu-btn-primary min-h-11 flex-auto px-3" disabled>
        <Loader2 size={16} className="animate-spin" />正在检查调试状态…
      </button> : session?.url ? <button className="mofu-btn-ghost min-h-11 flex-auto px-3" type="button" disabled={busy} onClick={openHere}>
        在本机打开 <ArrowUpRight size={15} aria-hidden="true" />
      </button> : error ? <button type="button" className="mofu-btn-ghost min-h-11 flex-auto px-3" disabled={busy} onClick={() => void run('status')}>
        刷新状态
      </button> : session?.state !== 'connected' && <button type="button" className="mofu-btn-primary min-h-11 flex-auto px-3" disabled={busy} onClick={() => void run('issue')}>
        {activity === 'issue' ? <Loader2 size={16} className="animate-spin" /> : <QrCode size={16} aria-hidden="true" />}
        {session ? '重新生成调试码' : '生成调试码'}
      </button>}
      {(session || error) && <button type="button" className="mofu-btn-ghost min-h-11 flex-auto px-3 text-danger-text" disabled={busy} onClick={() => void run('revoke')}>
        {activity === 'revoke' && <Loader2 size={16} className="animate-spin" />}撤销调试
      </button>}
    </div>
  </dialog>;
}

function Countdown({ expiresAt }: { expiresAt: string }) {
  const [now, setNow] = useState(Date.now);
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const seconds = Math.max(0, Math.ceil((Date.parse(expiresAt) - now) / 1000));
  const time = String(Math.floor(seconds / 60)).padStart(2, '0') + ':' + String(seconds % 60).padStart(2, '0');
  return <p className="mt-1 flex items-center justify-center gap-1.5 text-xs tabular-nums text-ink-secondary">
    <Clock3 size={13} aria-hidden="true" />{`剩余 ${time}`}
  </p>;
}
