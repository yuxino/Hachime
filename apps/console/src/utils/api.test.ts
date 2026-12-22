import { afterEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_ACCESS_FORBIDDEN_EVENT, ADMIN_SESSION_INVALIDATED_EVENT, ADMIN_TOKEN_STORAGE_KEY, invalidateAdminSession, saveAdminToken } from './admin-session';
import {
  ApiError,
  getCiJobLogs,
  getCiTask,
  getCiTasks,
  getProjectOverviews,
  getReleaseBuilds,
  updateProjectRuntimeSettings,
  verifyAdminSession,
} from './api';

class MemoryStorage implements Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  private readonly values = new Map<string, string>();

  getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string) {
    this.values.set(key, value);
  }

  removeItem(key: string) {
    this.values.delete(key);
  }
}

function apiResponse(status: number, body: unknown) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

describe('API authentication', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([200, 401, 403])('ignores a late %s response after request cancellation', async status => {
    const sessionStorage = new MemoryStorage();
    sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, 'current-session');
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { sessionStorage, dispatchEvent });
    let resolveResponse!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn(() => new Promise<Response>(resolve => { resolveResponse = resolve; })));
    const controller = new AbortController();
    const request = getCiJobLogs(41, '501', controller.signal);
    controller.abort();
    resolveResponse(apiResponse(status, { code: status === 200 ? 0 : status, data: {} }));
    await expect(request).rejects.toMatchObject({ name: 'AbortError' });
    expect(dispatchEvent).not.toHaveBeenCalled();
    expect(sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBe('current-session');
  });

  it('attaches the admin bearer token without putting it in the URL or body', async () => {
    const sessionStorage = new MemoryStorage();
    sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, 'session-secret');
    vi.stubGlobal('window', { sessionStorage, dispatchEvent: vi.fn() });
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(
      apiResponse(200, { code: 0, data: [] }),
    ));
    vi.stubGlobal('fetch', fetchMock);

    await getProjectOverviews();

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = new Headers(init.headers);
    expect(url).not.toContain('session-secret');
    expect(init.body).toBeUndefined();
    expect(headers.get('Authorization')).toBe('Bearer session-secret');
  });

  it('keeps bodyless GET requests simple when no bearer token is required', async () => {
    const sessionStorage = new MemoryStorage();
    vi.stubGlobal('window', { sessionStorage, dispatchEvent: vi.fn() });
    const fetchMock = vi.fn().mockResolvedValue(apiResponse(200, { code: 0, data: [] }));
    vi.stubGlobal('fetch', fetchMock);

    await getProjectOverviews();

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = new Headers(init.headers);
    expect(init.method).toBeUndefined();
    expect(init.body).toBeUndefined();
    expect(headers.has('Content-Type')).toBe(false);
  });

  it('requests only the ten newest builds for the project workspace', async () => {
    const sessionStorage = new MemoryStorage();
    vi.stubGlobal('window', { sessionStorage, dispatchEvent: vi.fn() });
    const fetchMock = vi.fn().mockResolvedValue(apiResponse(200, { code: 0, data: [] }));
    vi.stubGlobal('fetch', fetchMock);

    await getReleaseBuilds('mofu');

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      '/api/v1/releases/projects/mofu/builds?limit=10',
    );
  });

  it('requests the global CI task list and an exact task detail', async () => {
    const sessionStorage = new MemoryStorage();
    vi.stubGlobal('window', { sessionStorage, dispatchEvent: vi.fn() });
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(
      apiResponse(200, { code: 0, data: [] }),
    ));
    vi.stubGlobal('fetch', fetchMock);

    await getCiTasks();
    await getCiTask(41);

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/ci/tasks');
    expect(fetchMock.mock.calls[1]?.[0]).toBe('/api/v1/ci/tasks/41');
  });

  it('requests an exact CI Job log without placing credentials in the URL', async () => {
    const sessionStorage = new MemoryStorage();
    sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, 'session-secret');
    vi.stubGlobal('window', { sessionStorage, dispatchEvent: vi.fn() });
    const fetchMock = vi.fn().mockResolvedValue(apiResponse(200, {
      code: 0,
      data: {
        taskId: 41,
        jobId: '501',
        available: true,
        content: 'Build complete',
        truncated: false,
        fetchedAt: '2026-08-25T00:00:00.000Z',
        source: 'runner',
      },
    }));
    vi.stubGlobal('fetch', fetchMock);

    await getCiJobLogs(41, '501');

    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/ci/tasks/41/jobs/501/logs');
    expect(fetchMock.mock.calls[0]?.[0]).not.toContain('session-secret');
    expect(new Headers(fetchMock.mock.calls[0]?.[1]?.headers).get('Authorization')).toBe(
      'Bearer session-secret',
    );
  });

  it('requests a project version CI scope with explicit kind and limit filters', async () => {
    const sessionStorage = new MemoryStorage();
    vi.stubGlobal('window', { sessionStorage, dispatchEvent: vi.fn() });
    const fetchMock = vi.fn().mockResolvedValue(apiResponse(200, { code: 0, data: [] }));
    vi.stubGlobal('fetch', fetchMock);

    await getCiTasks({ project: 'mofu', kind: 'release', version: 7, limit: 25 });

    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      '/api/v1/ci/tasks?project=mofu&kind=release&version=7&limit=25',
    );
  });

  it('sets JSON content type for requests that send a body', async () => {
    const sessionStorage = new MemoryStorage();
    vi.stubGlobal('window', { sessionStorage, dispatchEvent: vi.fn() });
    const fetchMock = vi.fn().mockResolvedValue(apiResponse(200, {
      code: 0,
      data: { routingMode: 'history' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    await updateProjectRuntimeSettings('mofu', { routingMode: 'history' });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    const headers = new Headers(init.headers);
    expect(init.method).toBe('PUT');
    expect(init.body).toBe(JSON.stringify({ routingMode: 'history' }));
    expect(headers.get('Content-Type')).toBe('application/json');
  });

  it('clears the session and exposes a typed status on 401', async () => {
    const sessionStorage = new MemoryStorage();
    const dispatchEvent = vi.fn();
    sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, 'expired-secret');
    vi.stubGlobal('window', { sessionStorage, dispatchEvent });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      apiResponse(401, { code: 401, message: 'Unauthorized', data: null }),
    ));

    try {
      await getProjectOverviews();
      throw new Error('Expected the request to fail');
    } catch (error) {
      expect(error).toBeInstanceOf(ApiError);
      expect(error).toMatchObject({ status: 401, message: 'Unauthorized' });
    }
    expect(sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBeNull();
    expect(dispatchEvent).toHaveBeenCalledOnce();
    expect(dispatchEvent.mock.calls[0]?.[0]).toMatchObject({
      type: ADMIN_SESSION_INVALIDATED_EVENT,
    });
  });

  it('invalidates an anonymous open session when a management request returns 401', async () => {
    const sessionStorage = new MemoryStorage();
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { sessionStorage, dispatchEvent });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      apiResponse(401, { code: 401, message: 'Unauthorized', data: null }),
    ));

    await expect(getProjectOverviews()).rejects.toMatchObject({ status: 401 });
    expect(dispatchEvent).toHaveBeenCalledOnce();
    expect(dispatchEvent.mock.calls[0]?.[0]).toMatchObject({
      type: ADMIN_SESSION_INVALIDATED_EVENT,
    });
  });

  it('lets the admin-session probe own its 401 handling', async () => {
    const sessionStorage = new MemoryStorage();
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { sessionStorage, dispatchEvent });
    const fetchMock = vi.fn().mockResolvedValue(
      apiResponse(401, { code: 401, message: 'Unauthorized', data: null }),
    );
    vi.stubGlobal('fetch', fetchMock);

    await expect(verifyAdminSession()).rejects.toMatchObject({ status: 401 });
    expect(dispatchEvent).not.toHaveBeenCalled();
    expect(fetchMock.mock.calls[0]?.[1]).toMatchObject({ cache: 'no-store' });
  });

  it('keeps the session on a non-authentication server error', async () => {
    const sessionStorage = new MemoryStorage();
    const dispatchEvent = vi.fn();
    sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, 'session-secret');
    vi.stubGlobal('window', { sessionStorage, dispatchEvent });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      apiResponse(503, { code: 503, message: 'Service unavailable', data: null }),
    ));

    await expect(getProjectOverviews()).rejects.toMatchObject({ status: 503 });
    expect(sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBe('session-secret');
    expect(dispatchEvent).not.toHaveBeenCalled();
  });

  it('preserves structured non-retryable error details', async () => {
    const sessionStorage = new MemoryStorage();
    sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, 'session-secret');
    vi.stubGlobal('window', { sessionStorage, dispatchEvent: vi.fn() });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(
      apiResponse(409, {
        code: 409,
        message: 'Dispatch accepted but correlation is unknown',
        data: {
          errorCode: 'DISPATCH_CORRELATION_UNKNOWN',
          retryable: false,
          dispatchStatus: 'accepted_or_unknown',
        },
      }),
    ));

    await expect(getProjectOverviews()).rejects.toMatchObject({
      status: 409,
      data: {
        errorCode: 'DISPATCH_CORRELATION_UNKNOWN',
        retryable: false,
      },
    });
  });

  it('keeps a replacement token when an older request returns 401 late', async () => {
    const sessionStorage = new MemoryStorage();
    const dispatchEvent = vi.fn();
    sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, 'old-secret');
    vi.stubGlobal('window', { sessionStorage, dispatchEvent });

    let resolveRequest!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => new Promise<Response>((resolve) => {
      resolveRequest = resolve;
    })));

    const pendingRequest = getProjectOverviews();
    sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, 'replacement-secret');
    resolveRequest(apiResponse(401, { code: 401, message: 'Unauthorized', data: null }));

    await expect(pendingRequest).rejects.toMatchObject({ status: 401 });
    expect(sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBe('replacement-secret');
    expect(dispatchEvent).not.toHaveBeenCalled();
  });

  it('keeps a new token when an anonymous request returns 401 late', async () => {
    const sessionStorage = new MemoryStorage();
    const dispatchEvent = vi.fn();
    vi.stubGlobal('window', { sessionStorage, dispatchEvent });

    let resolveRequest!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => new Promise<Response>((resolve) => {
      resolveRequest = resolve;
    })));

    const pendingRequest = getProjectOverviews();
    sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, 'replacement-secret');
    resolveRequest(apiResponse(401, { code: 401, message: 'Unauthorized', data: null }));

    await expect(pendingRequest).rejects.toMatchObject({ status: 401 });
    expect(sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBe('replacement-secret');
    expect(dispatchEvent).not.toHaveBeenCalled();
  });

  it('discards a successful old response even after signing in again with the same token', async () => {
    const sessionStorage = new MemoryStorage();
    vi.stubGlobal('window', { sessionStorage, dispatchEvent: vi.fn() });
    saveAdminToken('same-secret');
    let resolveRequest!: (response: Response) => void;
    vi.stubGlobal('fetch', vi.fn().mockImplementation(() => new Promise<Response>((resolve) => { resolveRequest = resolve; })));
    const pending = getProjectOverviews();
    invalidateAdminSession();
    saveAdminToken('same-secret');
    resolveRequest(apiResponse(200, { code: 0, data: [{ secret: 'old-data' }] }));
    await expect(pending).rejects.toMatchObject({ status: 401, data: null });
    expect(sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBe('same-secret');
  });

  it('keeps a valid token on 403, signals a permission failure, and drops error response data', async () => {
    const sessionStorage = new MemoryStorage();
    const dispatchEvent = vi.fn();
    sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, 'limited-secret');
    vi.stubGlobal('window', { sessionStorage, dispatchEvent });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(apiResponse(403, { code: 403, message: 'Forbidden', data: { sensitive: true } })));
    await expect(getProjectOverviews()).rejects.toMatchObject({ status: 403, data: null });
    expect(sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBe('limited-secret');
    expect(dispatchEvent.mock.calls[0]?.[0]).toMatchObject({ type: ADMIN_ACCESS_FORBIDDEN_EVENT });
  });


  it('discards another request successful response after a permission denial without clearing the token', async () => {
    const sessionStorage = new MemoryStorage();
    sessionStorage.setItem(ADMIN_TOKEN_STORAGE_KEY, 'limited-secret');
    vi.stubGlobal('window', { sessionStorage, dispatchEvent: vi.fn() });
    let resolveLateRequest!: (response: Response) => void;
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => new Promise<Response>((resolve) => { resolveLateRequest = resolve; }))
      .mockResolvedValueOnce(apiResponse(403, { code: 403, message: 'Forbidden', data: null }));
    vi.stubGlobal('fetch', fetchMock);
    const lateRequest = getProjectOverviews();
    await expect(getReleaseBuilds()).rejects.toMatchObject({ status: 403 });
    resolveLateRequest(apiResponse(200, { code: 0, data: [{ secret: 'old-data' }] }));
    await expect(lateRequest).rejects.toMatchObject({ status: 401, data: null });
    expect(sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBe('limited-secret');
  });

});
