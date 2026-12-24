import { LanguageToggle } from '../i18n/LanguageToggle';
import { useLocale, formError } from '../i18n/locale';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { ArrowRight, Eye, EyeOff, KeyRound, Loader2 } from 'lucide-react';
import { ThemeToggle } from './ui/ThemeToggle';
import { ApiError, verifyAdminSession } from '../utils/api';
import {
  ADMIN_SESSION_INVALIDATED_EVENT,
  ADMIN_ACCESS_FORBIDDEN_EVENT,
  clearAdminToken,
  getAdminToken,
  invalidateAdminSession,
  canSendAccessKey,
  saveAdminToken,
} from '../utils/admin-session';

type UnlockState = 'locked' | 'checking' | 'ready' | 'unavailable';

export type AdminAccess = {
  authRequired: boolean;
};

type AdminUnlockProps = {
  children: React.ReactNode | ((access: AdminAccess) => React.ReactNode);
};

export default function AdminUnlock({ children }: AdminUnlockProps) {
  useLocale();
  const queryClient = useQueryClient();
  const [state, setState] = useState<UnlockState>('checking');
  const [authRequired, setAuthRequired] = useState(true);
  const [token, setToken] = useState('');
  const [showToken, setShowToken] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const verificationIdRef = useRef(0);
  const verificationControllerRef = useRef<AbortController | null>(null);

  const verifySession = useCallback(async (signal?: AbortSignal) => {
    verificationControllerRef.current?.abort();
    const controller = new AbortController();
    verificationControllerRef.current = controller;
    const cancel = () => controller.abort();
    signal?.addEventListener('abort', cancel, { once: true });
    if (signal?.aborted) controller.abort();
    const attemptedToken = getAdminToken();
    const verificationId = verificationIdRef.current + 1;
    verificationIdRef.current = verificationId;
    setState('checking');
    setError(null);
    const deadline = window.setTimeout(() => {
      if (controller.signal.aborted || verificationIdRef.current !== verificationId) return;
      // Retire this attempt before aborting, including fetch implementations
      // that still resolve after cancellation.
      verificationIdRef.current += 1;
      controller.abort();
      setError('连接超时，请检查网络后重试。');
      setState('unavailable');
    }, 15_000);
    const clearDeadline = () => window.clearTimeout(deadline);
    controller.signal.addEventListener('abort', clearDeadline, { once: true });
    if (controller.signal.aborted) clearDeadline();

    try {
      const session = await verifyAdminSession(controller.signal);
      if (controller.signal.aborted || verificationIdRef.current !== verificationId) return;

      if (session.authenticated !== true) {
        setAuthRequired(true);
        setError('管理接口返回了无效的会话状态。');
        setState('unavailable');
        return;
      }

      const nextAuthRequired = session.authRequired !== false;
      if (nextAuthRequired && !attemptedToken) {
        setAuthRequired(true);
        setToken('');
        setState('locked');
        return;
      }

      if (!nextAuthRequired) {
        clearAdminToken(attemptedToken);
      }

      setAuthRequired(nextAuthRequired);
      setToken('');
      setState('ready');
    } catch (caughtError) {
      if (controller.signal.aborted || verificationIdRef.current !== verificationId) return;
      if (caughtError instanceof ApiError && caughtError.status === 401) {
        clearAdminToken(attemptedToken);
        queryClient.clear();
        setAuthRequired(true);
        setToken('');
        setError(attemptedToken ? '管理员密钥无效或已失效，请重新输入。' : null);
        setState('locked');
        return;
      }

      setAuthRequired(true);
      setError(caughtError instanceof Error ? caughtError.message : '暂时无法连接管理接口');
      setState('unavailable');
    } finally {
      window.clearTimeout(deadline);
      controller.signal.removeEventListener('abort', clearDeadline);
      signal?.removeEventListener('abort', cancel);
      if (verificationControllerRef.current === controller) verificationControllerRef.current = null;
    }
  }, [queryClient]);

  useEffect(() => {
    const handleInvalidSession = () => {
      verificationIdRef.current += 1;
      queryClient.clear();
      setToken('');
      void verifySession();
    };

    const handleForbiddenAccess = () => {
      verificationIdRef.current += 1;
      verificationControllerRef.current?.abort();
      queryClient.clear();
      setToken('');
      setError('当前凭据没有访问该资源的权限，请联系管理员或使用其他密钥。');
      setState('unavailable');
    };

    window.addEventListener(ADMIN_SESSION_INVALIDATED_EVENT, handleInvalidSession);
    window.addEventListener(ADMIN_ACCESS_FORBIDDEN_EVENT, handleForbiddenAccess);
    return () => {
      verificationIdRef.current += 1;
      verificationControllerRef.current?.abort();
      window.removeEventListener(ADMIN_SESSION_INVALIDATED_EVENT, handleInvalidSession);
      window.removeEventListener(ADMIN_ACCESS_FORBIDDEN_EVENT, handleForbiddenAccess);
    };
  }, [queryClient, verifySession]);

  useEffect(() => {
    const controller = new AbortController();
    const timeout = window.setTimeout(() => void verifySession(controller.signal), 0);
    return () => {
      window.clearTimeout(timeout);
      controller.abort();
    };
  }, [verifySession]);

  function handleSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setShowToken(false);
    setError(null);

    if (!token.trim()) {
      setError('请输入管理员密钥。');
      return;
    }

    if (!canSendAccessKey(token.trim())) {
      setError('密钥含有浏览器无法发送的字符，请检查后重新输入。');
      return;
    }
    if (!saveAdminToken(token)) {
      setError('无法保存管理员密钥，请允许本站使用会话存储后重试。');
      return;
    }

    void verifySession();
  }

  if (state === 'ready') {
    return typeof children === 'function' ? children({ authRequired }) : children;
  }

  if (state === 'checking') {
    return (
      <main className="mofu-shell relative flex min-h-[100svh] items-center justify-center px-4 py-10 text-ink">
        <div className="fixed right-4 top-4 z-10 flex items-center gap-1">
          <LanguageToggle /><ThemeToggle variant="icon" />
        </div>
        <div className="flex flex-col items-center gap-4" role="status">
          <div className="flex h-20 w-20 items-center justify-center rounded-3xl border border-edge/10 bg-panel p-2 shadow-[var(--sheet-shadow)]">
            <img src={import.meta.env.BASE_URL + 'favicon.svg'} alt="" width={68} height={68} className="h-[68px] w-[68px] object-contain" />
          </div>
          <div className="flex items-center gap-2.5 text-sm text-ink-secondary">
            <Loader2 className="h-4 w-4 animate-spin text-ink" />
            正在连接 Hachime 控制台...
          </div>
        </div>
      </main>
    );
  }

  return (
    <main className="mofu-shell relative flex min-h-[100svh] flex-col items-center justify-center px-4 py-12 text-ink">
      <div className="fixed right-4 top-4 z-10 flex items-center gap-1">
        <LanguageToggle /><ThemeToggle variant="icon" />
      </div>

      <div className="w-full max-w-[400px]">
        <div className="mb-7 flex flex-col items-center text-center">
          <div className="flex h-[88px] w-[88px] items-center justify-center rounded-[26px] border border-edge/10 bg-panel p-2 shadow-[var(--sheet-shadow)]">
            <img src={import.meta.env.BASE_URL + 'favicon.svg'} alt="" width={74} height={74} className="h-[74px] w-[74px] object-contain" />
          </div>
          <p className="mt-4 max-w-full truncate font-mono text-xs tracking-wide text-ink-tertiary">
            {window.location.host}
          </p>
          <h1 className="mt-1.5 text-[26px] font-semibold tracking-[-0.035em] text-ink">解锁 Hachime 控制台</h1>
          <p className="mt-2 max-w-[320px] text-[13px] leading-5 text-ink-secondary">
            使用初始化时保存的管理员密钥。发布密钥仅用于上传站点。
          </p>
        </div>

        <section className="overflow-hidden rounded-2xl border border-edge/10 bg-panel shadow-[var(--sheet-shadow)]">
          {state === 'unavailable' ? (
            <div className="space-y-4 p-6">
              <div role="alert" className="rounded-xl border border-warning/30 bg-warning/10 px-4 py-3">
                <p className="text-sm font-medium text-warning-text">暂时无法验证</p>
                <p className="mt-1 break-words text-sm leading-6 text-warning-text">{formError(error)}</p>
              </div>
              <div className="flex flex-wrap justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    invalidateAdminSession();
                    setError(null);
                  }}
                  className="mofu-btn-ghost px-4 py-2.5"
                >
                  使用其他密钥
                </button>
                <button
                  type="button"
                  onClick={() => void verifySession()}
                  className="mofu-btn-primary px-4 py-2.5"
                >
                  重试
                </button>
              </div>
            </div>
          ) : (
            <form onSubmit={handleSubmit} className="space-y-4 p-6">
              <label className="block">
                <span className="mb-2 block text-xs font-medium text-ink-secondary">管理员密钥</span>
                <span className="relative block">
                  <KeyRound className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink-tertiary" />
                  <input
                    type={showToken ? 'text' : 'password'}
                    name="admin-token"
                    value={token}
                    onChange={(event) => { setToken(event.target.value); setError(null); }}
                    autoComplete="off"
                    autoFocus
                    spellCheck={false}
                    className="mofu-input min-h-11 py-3 !pl-10 !pr-12 font-mono !text-base sm:!text-sm"
                    placeholder="输入管理员密钥"
                    aria-invalid={!!error}
                    aria-describedby={error ? 'admin-token-error' : undefined}
                  />
                  <button
                    type="button"
                    onClick={() => setShowToken((current) => !current)}
                    className="absolute right-1 top-1/2 flex h-10 w-10 -translate-y-1/2 items-center justify-center rounded-lg text-ink-tertiary transition hover:bg-ink/[0.06] hover:text-ink"
                    aria-label={showToken ? '隐藏密钥' : '显示密钥'}
                    title={showToken ? '隐藏密钥' : '显示密钥'}
                  >
                    {showToken ? <EyeOff className="h-4 w-4" /> : <Eye className="h-4 w-4" />}
                  </button>
                </span>
              </label>
              {error ? (
                <p id="admin-token-error" role="alert" className="text-sm leading-6 text-danger-text">
                  {formError(error)}
                </p>
              ) : null}
              <button
                type="submit"
                className="mofu-btn-primary h-11 w-full px-4"
              >
                <span>解锁控制台</span>
                <ArrowRight className="h-4 w-4 opacity-75" aria-hidden="true" />
              </button>
              <p className="text-center text-xs leading-5 text-ink-secondary">登录状态随当前标签页关闭而清除。</p>
            </form>
          )}
        </section>
      </div>
    </main>
  );
}
