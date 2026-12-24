// @vitest-environment jsdom

import { StrictMode, type ReactNode } from 'react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_TOKEN_STORAGE_KEY } from '../utils/admin-session';
import { getProjectOverviews } from '../utils/api';
import AdminUnlock, { type AdminAccess } from './AdminUnlock';

function apiResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

function successfulSession(data: { authenticated: boolean; authRequired?: boolean }) {
  return apiResponse(200, {
    code: 0,
    message: '管理员会话状态',
    data,
  });
}

function renderGate(children: ReactNode | ((access: AdminAccess) => ReactNode)) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  render(
    <StrictMode>
      <QueryClientProvider client={queryClient}>
        <AdminUnlock>{children}</AdminUnlock>
      </QueryClientProvider>
    </StrictMode>,
  );
  return queryClient;
}

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('AdminUnlock in StrictMode', () => {
  it('times out a stalled session, ignores its late success and lets the same credential retry', async () => {
    vi.useFakeTimers();
    window.sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, 'stored-admin-token');
    let resolveStalled!: (response: Response) => void;
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveStalled = resolve; }))
      .mockResolvedValue(successfulSession({ authenticated: true, authRequired: true }));
    vi.stubGlobal('fetch', fetchMock);
    renderGate(<div>private dashboard</div>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const stalledSignal = fetchMock.mock.calls[0][1].signal as AbortSignal;
    await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
    expect(stalledSignal.aborted).toBe(true);
    expect(screen.getByText('连接超时，请检查网络后重试。')).toBeTruthy();
    expect(window.sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBe('stored-admin-token');
    await act(async () => {
      resolveStalled(successfulSession({ authenticated: true, authRequired: true }));
    });
    expect(screen.queryByText('private dashboard')).toBeNull();
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: '重试' })); });
    expect(screen.getByText('private dashboard')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('aborts an in-flight verification and clears its deadline when unmounted', async () => {
    vi.useFakeTimers();
    const fetchMock = vi.fn(() => new Promise<Response>(() => {}));
    vi.stubGlobal('fetch', fetchMock);
    renderGate(<div>private dashboard</div>);
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    const signal = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1].signal;
    cleanup();
    expect(signal?.aborted).toBe(true);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('verifies a stored token and treats a legacy response as auth-required', async () => {
    window.sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, 'stored-admin-token');
    const fetchMock = vi.fn().mockResolvedValue(
      successfulSession({ authenticated: true }),
    );
    vi.stubGlobal('fetch', fetchMock);

    renderGate(({ authRequired }) => (
      <div>{authRequired ? 'lock shown' : 'lock hidden'}</div>
    ));

    expect(await screen.findByText('lock shown')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalled();
    expect(new Headers(fetchMock.mock.calls.at(-1)?.[1]?.headers).get('Authorization')).toBe(
      'Bearer stored-admin-token',
    );
  });

  it('enters without a token only when the server explicitly disables admin auth', async () => {
    const fetchMock = vi.fn().mockResolvedValue(
      successfulSession({ authenticated: true, authRequired: false }),
    );
    vi.stubGlobal('fetch', fetchMock);

    renderGate(({ authRequired }) => (
      <div>{authRequired ? 'lock shown' : 'lock hidden'}</div>
    ));

    expect(await screen.findByText('lock hidden')).toBeTruthy();
    expect(screen.queryByText('解锁 Hachime 控制台')).toBeNull();
    const requestInit = fetchMock.mock.calls.at(-1)?.[1] as RequestInit;
    expect(new Headers(requestInit.headers).get('Authorization')).toBeNull();
    expect(requestInit.cache).toBe('no-store');
  });

  it('removes a stale token after the server disables admin auth', async () => {
    window.sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, 'stale-admin-token');
    const fetchMock = vi.fn().mockResolvedValue(
      successfulSession({ authenticated: true, authRequired: false }),
    );
    vi.stubGlobal('fetch', fetchMock);

    renderGate(<div>management queries</div>);

    expect(await screen.findByText('management queries')).toBeTruthy();
    expect(window.sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBeNull();
    expect(new Headers(fetchMock.mock.calls.at(-1)?.[1]?.headers).get('Authorization')).toBe(
      'Bearer stale-admin-token',
    );
  });

  it('fails closed when authRequired is missing and no token was presented', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      successfulSession({ authenticated: true }),
    ));

    renderGate(<div>management queries</div>);

    expect(await screen.findByText('解锁 Hachime 控制台')).toBeTruthy();
    expect(screen.queryByText('management queries')).toBeNull();
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('clears a rejected stored token and shows the locked state', async () => {
    window.sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, 'rejected-admin-token');
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      apiResponse(401, { code: 401, message: 'Unauthorized', data: null }),
    ));

    renderGate(<div>management queries</div>);

    expect(await screen.findByText('解锁 Hachime 控制台')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('管理员密钥无效');
    expect(window.sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBeNull();
  });

  it('keeps an open console ready when a late 401 is stale and admin auth is still disabled', async () => {
    let adminSessionCalls = 0;
    let resolveManagementRequest!: (response: Response) => void;
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.endsWith('/admin/session')) {
        adminSessionCalls += 1;
        return Promise.resolve(
          successfulSession({ authenticated: true, authRequired: false }),
        );
      }

      return new Promise<Response>((resolve) => {
        resolveManagementRequest = resolve;
      });
    });
    vi.stubGlobal('fetch', fetchMock);

    renderGate(<div>management queries</div>);
    expect(await screen.findByText('management queries')).toBeTruthy();

    const pendingRequest = getProjectOverviews();
    await act(async () => {
      resolveManagementRequest(
        apiResponse(401, { code: 401, message: 'Unauthorized', data: null }),
      );
      await expect(pendingRequest).rejects.toMatchObject({ status: 401 });
    });

    await waitFor(() => {
      expect(screen.getByText('management queries')).toBeTruthy();
    });
    expect(adminSessionCalls).toBe(2);
    expect(screen.queryByText('解锁 Hachime 控制台')).toBeNull();
  });

  it('locks an open console when the 401 recheck confirms admin auth is required', async () => {
    let adminSessionCalls = 0;
    const fetchMock = vi.fn().mockImplementation((url: string) => {
      if (url.endsWith('/admin/session')) {
        adminSessionCalls += 1;
        if (adminSessionCalls === 1) {
          return Promise.resolve(
            successfulSession({ authenticated: true, authRequired: false }),
          );
        }

        return Promise.resolve(
          apiResponse(401, { code: 401, message: 'Unauthorized', data: null }),
        );
      }

      return Promise.resolve(
        apiResponse(401, { code: 401, message: 'Unauthorized', data: null }),
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    renderGate(<div>management queries</div>);
    expect(await screen.findByText('management queries')).toBeTruthy();

    await act(async () => {
      await expect(getProjectOverviews()).rejects.toMatchObject({ status: 401 });
    });

    await waitFor(() => {
      expect(screen.getByText('解锁 Hachime 控制台')).toBeTruthy();
    });
    expect(adminSessionCalls).toBe(2);
    expect(screen.queryByText('management queries')).toBeNull();
  });

  it.each([401, 403])('hides protected content and clears cached data on %s without confusing permission and expiry', async (status) => {
    window.sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, 'valid-token');
    let denied = false;
    vi.stubGlobal('fetch', vi.fn().mockImplementation((url: string) => Promise.resolve(
      url.endsWith('/admin/session') && !denied
        ? successfulSession({ authenticated: true, authRequired: true })
        : apiResponse(status, { code: status, message: status === 401 ? 'Unauthorized' : 'Forbidden', data: null }),
    )));
    const queryClient = renderGate(<div>private dashboard</div>);
    expect(await screen.findByText('private dashboard')).toBeTruthy();
    queryClient.setQueryData(['private-projects'], [{ secret: 'private' }]);
    denied = true;
    await act(async () => {
      await expect(getProjectOverviews()).rejects.toMatchObject({ status, data: null });
    });
    expect(screen.queryByText('private dashboard')).toBeNull();
    expect(queryClient.getQueryData(['private-projects'])).toBeUndefined();
    expect(queryClient.getQueryCache().getAll()).toHaveLength(0);
    if (status === 401) {
      expect(window.sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBeNull();
      expect(await screen.findByText('解锁 Hachime 控制台')).toBeTruthy();
    } else {
      expect(window.sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBe('valid-token');
      expect(await screen.findByText(/当前凭据没有访问该资源的权限/)).toBeTruthy();
    }
  });

});

it('masks the next credential after failed verification and clears the obsolete warning on edit', async () => {
  vi.stubGlobal('fetch', vi.fn(async () => apiResponse(401, { code: 401, data: null })));
  renderGate(<div>private content</div>);
  const input = await screen.findByPlaceholderText('输入管理员密钥');
  fireEvent.change(input, { target: { value: 'bad-admin-token' } });
  fireEvent.click(screen.getByRole('button', { name: '显示密钥' }));
  fireEvent.click(screen.getByText('解锁控制台'));
  expect((await screen.findByRole('alert')).textContent).toContain('管理员密钥无效');
  const retry = screen.getByPlaceholderText('输入管理员密钥');
  expect(retry).toHaveProperty('type', 'password');
  fireEvent.change(retry, { target: { value: 'new' } });
  expect(screen.queryByRole('alert')).toBeNull();
});

it('distinguishes unavailable session storage from a missing credential', async () => {
  const fetcher = vi.fn(async () => apiResponse(401, { code: 401, data: null }));
  vi.stubGlobal('fetch', fetcher);
  renderGate(<div>private content</div>);
  const input = await screen.findByPlaceholderText('输入管理员密钥');
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('blocked'); });
  fireEvent.change(input, { target: { value: 'valid-admin-token' } });
  fireEvent.click(screen.getByText('解锁控制台'));
  expect(screen.getByRole('alert').textContent).toContain('会话存储');
  expect(fetcher).toHaveBeenCalledTimes(1);
});
