// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ADMIN_TOKEN_STORAGE_KEY, getAdminToken, saveAdminToken } from '../../utils/admin-session';
import { PreviewActions } from './PreviewActions';

const origin = 'https://pv-1234567890abcdef12345678.example.org';
const environment = 'http://sora-stg.localhost:4173';
const fragment = 'A'.repeat(42) + '_';
const admin = 'B'.repeat(43);
const ticket = (host: string) => ({ url: host + '/__hachime/access#' + fragment, expiresAt: new Date(Date.now() + 300_000).toISOString() });
const ok = (data: unknown) => Response.json({ code: 0, data });
const fetchMock = vi.fn<typeof fetch>();
function mockTab() {
  const tab = {
    opener: window, closed: false, close: vi.fn(), sessionStorage: { removeItem: vi.fn() },
    location: { href: 'about:blank', replace: vi.fn() },
  };
  vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
  return tab;
}

function view(version: number | null = 7, href = origin) {
  return <PreviewActions project="sora-stg" version={version} href={href} className="" manage>打开</PreviewActions>;
}

beforeEach(() => {
  saveAdminToken(admin);
  vi.stubGlobal('fetch', fetchMock);
});

afterEach(() => {
  cleanup();
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  fetchMock.mockReset();
});

describe('protected preview access', () => {
  it.each([[7, origin], [null, environment]] as const)('opens only a private grant for version %s', async (version, href) => {
    const tab = mockTab();
    fetchMock.mockResolvedValueOnce(ok(ticket(href)));
    render(view(version, href));
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '打开' }));
    expect(window.open).toHaveBeenCalledWith('about:blank', '_blank');
    expect(tab.opener).toBeNull();
    expect(tab.sessionStorage.removeItem).toHaveBeenCalledWith(ADMIN_TOKEN_STORAGE_KEY);
    expect(getAdminToken()).toBe(admin);
    const [path, init] = fetchMock.mock.calls[0];
    expect(path).toBe('/api/v1/admin/previews');
    expect(init).toMatchObject({ method: 'POST', cache: 'no-store', redirect: 'error' });
    expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer ' + admin);
    expect(JSON.parse(String(init?.body))).toEqual({ project: 'sora-stg', version, mode: 'private' });
    await waitFor(() => expect(tab.location.replace).toHaveBeenCalledWith(ticket(href).url));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(document.body.innerHTML).not.toContain(fragment);
    expect(document.body.innerHTML).not.toContain(admin);
  });

  it('does not mint a ticket when a new tab is blocked', () => {
    vi.spyOn(window, 'open').mockReturnValue(null);
    render(view());
    fireEvent.click(screen.getByRole('button', { name: '打开' }));
    expect(screen.getByRole('alert').textContent).toContain('允许弹窗');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('generates a share link only on explicit request and confirms revocation for this environment', async () => {
    const granted = ticket(environment);
    fetchMock.mockResolvedValueOnce(ok(granted)).mockResolvedValueOnce(ok({ revoked: true }));
    render(view(null, environment));
    fireEvent.click(screen.getByRole('button', { name: '管理环境访问' }));
    expect(screen.getByText(/环境链接跟随版本切换/)).toBeTruthy();
    expect(screen.getByText(/访客仍须验证/)).toBeTruthy();
    expect(fetchMock).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: '生成分享链接' }));
    const input = await screen.findByLabelText('分享链接') as HTMLInputElement;
    expect(input.type).toBe('password');
    expect(input.value).toBe(granted.url);
    expect(JSON.parse(String(fetchMock.mock.calls[0][1]?.body))).toEqual({ project: 'sora-stg', version: null, mode: 'share' });
    expect(JSON.stringify(sessionStorage)).not.toContain(fragment);
    expect(JSON.stringify(localStorage)).not.toContain(fragment);
    fireEvent.click(screen.getByRole('button', { name: '撤销全部访问' }));
    expect(fetchMock).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: '确认撤销' }));
    await screen.findByText('已撤销全部访问。');
    expect(fetchMock.mock.calls[1][1]?.method).toBe('DELETE');
    expect(JSON.parse(String(fetchMock.mock.calls[1][1]?.body))).toEqual({ project: 'sora-stg', version: null });
    expect(screen.queryByLabelText('分享链接')).toBeNull();
  });

  it('clears private access when switching targets, even after a late response', async () => {
    const tab = mockTab();
    let resolve!: (response: Response) => void;
    fetchMock.mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const ui = render(view());
    fireEvent.click(screen.getByRole('button', { name: '打开' }));
    ui.rerender(view(null, environment));
    expect(fetchMock.mock.calls[0][1]?.signal?.aborted).toBe(true);
    expect(tab.close).toHaveBeenCalled();
    resolve(ok(ticket(origin)));
    await new Promise(done => setTimeout(done));
    expect(tab.location.replace).not.toHaveBeenCalled();
  });

  it.each([
    ticket('https://somewhere-else.example.org'),
    { ...ticket(origin), url: ticket(origin).url.replace('#', '?query#') },
    { ...ticket(origin), url: ticket(origin).url.replace(fragment, admin) },
    { ...ticket(origin), expiresAt: '2020-01-01T00:00:00Z' },
  ])('rejects an unexpected, expired or unsafe grant without leaking it', async (invalid) => {
    const tab = mockTab();
    fetchMock.mockResolvedValueOnce(ok(invalid));
    render(view());
    fireEvent.click(screen.getByRole('button', { name: '打开' }));
    await screen.findByRole('alert');
    expect(tab.close).toHaveBeenCalled();
    expect(tab.location.replace).not.toHaveBeenCalled();
    expect(document.body.innerHTML).not.toContain(fragment);
    expect(document.body.innerHTML).not.toContain(admin);
  });

  it('does not display raw error details or persist a share link after closing', async () => {
    fetchMock.mockResolvedValueOnce(Response.json({ code: 409, message: admin }, { status: 409 }))
      .mockResolvedValueOnce(ok(ticket(origin)));
    render(view());
    fireEvent.click(screen.getByRole('button', { name: '管理 v7 预览' }));
    fireEvent.click(screen.getByRole('button', { name: '生成分享链接' }));
    expect((await screen.findByRole('alert')).textContent).not.toContain(admin);
    expect(screen.getByRole('alert').textContent).toContain('组织登录允许的地址');
    fireEvent.click(screen.getByRole('button', { name: '生成分享链接' }));
    await screen.findByLabelText('分享链接');
    fireEvent.click(screen.getByRole('button', { name: '关闭' }));
    fireEvent.click(screen.getByRole('button', { name: '管理 v7 预览' }));
    expect(screen.queryByLabelText('分享链接')).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });
});
