// @vitest-environment jsdom
import { StrictMode } from 'react';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { setLocale } from '../../i18n/locale';
import type { ReleaseBuild } from '../../types';
import { ADMIN_TOKEN_STORAGE_KEY, clearAdminToken, getAdminToken, saveAdminToken } from '../../utils/admin-session';
import { MobileDebug } from './MobileDebug';

const previewId = '12ab'.repeat(6);
const host = 'pv-' + previewId;
const debugHost = host + '-' + '4'.repeat(24);
const token = 'q'.repeat(43);
const admin = 'm'.repeat(43);
const build: ReleaseBuild = {
  id: 3, version: 2, project: 'sample', status: 'uploaded', isCurrent: false, activatedAt: null,
  createdAt: '2026-08-25T00:00:00.000Z', previewId, versionUrl: 'https://' + host + '.example.org',
};
const target = { project: 'sample', version: 2, previewId };
const url = 'https://' + debugHost + '.example.org/__hachime/access#' + token;
const expires = (ms = 600000) => new Date(Date.now() + ms).toISOString();
const ok = (data: unknown) => Response.json({ code: 0, data });
const inactive = () => ok({ state: 'inactive', expiresAt: null });
const fetchMock = vi.fn<typeof fetch>();
const body = (index: number) => JSON.parse(String(fetchMock.mock.calls[index][1]?.body));
const view = (props: Partial<ReleaseBuild> = {}) => <MobileDebug project="sample" build={{ ...build, ...props }} className="" />;
const button = (name: string) => screen.getByRole('button', { name });
const qr = () => screen.queryByRole('img', { name: '一次性调试二维码' });

beforeEach(() => {
  saveAdminToken(admin);
  vi.stubGlobal('fetch', fetchMock);
  vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
});

afterEach(() => {
  cleanup();
  setLocale('zh-CN');
  sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  vi.useRealTimers();
  fetchMock.mockReset();
});

describe('mobile debugging', () => {
  it('does not offer debugging or probe for grants in an anonymous development console', () => {
    clearAdminToken();
    render(view());
    expect(screen.queryByRole('button', { name: '手机调试' })).toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('issues only on request, draws locally, retires the code on redemption and revokes only debugging', async () => {
    vi.useFakeTimers();
    const expiresAt = expires();
    let resolveStatus!: (response: Response) => void;
    fetchMock.mockResolvedValueOnce(inactive()).mockResolvedValueOnce(ok({ url, expiresAt }))
      .mockReturnValueOnce(new Promise(resolve => { resolveStatus = resolve; }))
      .mockResolvedValueOnce(ok({ revoked: true }));
    render(<StrictMode>{view()}</StrictMode>);
    expect(fetchMock).not.toHaveBeenCalled();
    await act(async () => { fireEvent.click(button('手机调试')); });
    expect(screen.getByText('生成调试码')).toBeTruthy();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(body(0)).toEqual({ ...target, status: true });
    expect(qr()).toBeNull();
    await act(async () => { fireEvent.click(button('生成调试码')); });
    expect(screen.getByText(/等待扫码/)).toBeTruthy();
    expect(qr()?.tagName).toBe('svg');
    expect(qr()?.querySelectorAll('path')).toHaveLength(2);
    expect(document.querySelector('img, image, a, input')).toBeNull();
    expect(document.body.innerHTML + JSON.stringify(sessionStorage) + JSON.stringify(localStorage)).not.toContain(token);
    expect(document.body.innerHTML).not.toContain(admin);
    expect(body(1)).toEqual(target);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    // The visibility change must trigger the status read without a polling tick.
    fireEvent(document, new Event('visibilitychange'));
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(body(2)).toEqual({ ...target, status: true });
    expect(screen.getByText(/等待扫码/)).toBeTruthy();
    expect(qr()).toBeTruthy();
    await act(async () => { resolveStatus(ok({ state: 'connected', expiresAt })); });
    expect(screen.getByText(/已授权/)).toBeTruthy();
    expect(qr()).toBeNull();
    expect(screen.queryByText('在本机打开')).toBeNull();

    await act(async () => { fireEvent.click(button('撤销调试')); });
    expect(screen.getByText('调试已结束。')).toBeTruthy();
    expect(screen.queryByText(/启动日志/)).toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(4);
    expect(body(3)).toEqual(target);
    for (const [index, [path, init]] of fetchMock.mock.calls.entries()) {
      expect(path).toBe('/api/v1/admin/previews/debug');
      expect(init).toMatchObject({ method: index === 3 ? 'DELETE' : 'POST', cache: 'no-store', redirect: 'error' });
      expect(new Headers(init?.headers).get('Authorization')).toBe('Bearer ' + admin);
    }
  });

  it('supports loopback testing without passing the admin session to the preview', async () => {
    const local = url.replace('https:', 'http:').replace('.example.org', '.localhost:4173');
    const tab = { opener: window, sessionStorage: { removeItem: vi.fn() }, location: { replace: vi.fn() } };
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window);
    fetchMock.mockResolvedValueOnce(inactive()).mockResolvedValueOnce(ok({ url: local, expiresAt: expires() }));
    render(view({ versionUrl: 'http://' + host + '.localhost:4173' }));
    fireEvent.click(button('手机调试'));
    expect(screen.getByText(/localhost 仅限本机打开/)).toBeTruthy();
    fireEvent.click(await screen.findByText('生成调试码'));
    fireEvent.click(await screen.findByText('在本机打开'));
    expect(window.open).toHaveBeenCalledWith('about:blank', '_blank');
    expect(tab.opener).toBeNull();
    expect(tab.sessionStorage.removeItem).toHaveBeenCalledWith(ADMIN_TOKEN_STORAGE_KEY);
    expect(tab.location.replace).toHaveBeenCalledWith(local);
    expect(getAdminToken()).toBe(admin);
  });

  it('drops a replaced code, checks on reopen, and never restores a ticket from status', async () => {
    const updated = { state: 'waiting', expiresAt: expires(500000), url };
    fetchMock.mockResolvedValueOnce(inactive()).mockResolvedValueOnce(ok({ url, expiresAt: expires() }))
      .mockResolvedValueOnce(ok(updated)).mockResolvedValueOnce(ok(updated));
    render(view());
    fireEvent.click(button('手机调试'));
    fireEvent.click(await screen.findByText('生成调试码'));
    await screen.findByText(/等待扫码/);
    fireEvent(document, new Event('visibilitychange'));
    await screen.findByText('重新生成调试码');
    expect(qr()).toBeNull();
    fireEvent.click(button('关闭'));
    fireEvent.click(button('手机调试'));
    await screen.findByText('重新生成调试码');
    expect(qr()).toBeNull();
    expect(body(3)).toEqual({ ...target, status: true });
  });

  it('polls and hides an expired QR even when the status request stalls', async () => {
    vi.useFakeTimers();
    fetchMock.mockResolvedValueOnce(inactive()).mockResolvedValueOnce(ok({ url, expiresAt: expires(5000) }))
      .mockReturnValueOnce(new Promise(() => {}));
    render(view());
    await act(async () => { fireEvent.click(button('手机调试')); });
    await act(async () => { fireEvent.click(button('生成调试码')); });
    expect(qr()).toBeTruthy();
    await act(() => vi.advanceTimersByTimeAsync(4000));
    expect(body(2)).toEqual({ ...target, status: true });
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(qr()).toBeNull();
    expect(fetchMock.mock.calls[2][1]?.signal?.aborted).toBe(true);
    expect(screen.getByText('调试已结束。')).toBeTruthy();
  });

  it('cancels a delayed grant when switching versions', async () => {
    let resolve!: (response: Response) => void;
    fetchMock.mockResolvedValueOnce(inactive()).mockReturnValueOnce(new Promise(done => { resolve = done; }));
    const ui = render(view());
    fireEvent.click(button('手机调试'));
    fireEvent.click(await screen.findByText('生成调试码'));
    ui.rerender(view({ version: 3 }));
    expect(fetchMock.mock.calls[1][1]?.signal?.aborted).toBe(true);
    await act(async () => { resolve(ok({ url, expiresAt: expires() })); });
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(qr()).toBeNull();
  });

  it.each([
    url.replace(previewId, 'a'.repeat(24)), url.replace(debugHost, host), url.replace('example.org', 'invalid.org'),
    url.replace('https:', 'http:'), url.replace(token, admin), url.replace('#', '?x#'), url.slice(0, -1),
  ])('refuses an unexpected ticket without disclosing it', async invalid => {
    fetchMock.mockResolvedValueOnce(inactive()).mockResolvedValueOnce(ok({ url: invalid, expiresAt: expires() }));
    render(view());
    fireEvent.click(button('手机调试'));
    fireEvent.click(await screen.findByText('生成调试码'));
    await screen.findByRole('alert');
    expect(qr()).toBeNull();
    expect(document.body.innerHTML).not.toContain(admin);
    expect(document.body.innerHTML).not.toContain(token);
    expect(screen.queryByText('在本机打开')).toBeNull();
  });

  it('reports an unavailable domain or protected site in English without upstream details', async () => {
    setLocale('en');
    fetchMock.mockResolvedValueOnce(Response.json({ code: 409, message: token }, { status: 409 }));
    render(view());
    fireEvent.click(button('Mobile debugging'));
    const message = await screen.findByRole('alert');
    expect(message.textContent).toContain('SSO');
    expect(document.body.textContent).not.toContain(token);
    expect(document.body.textContent).not.toMatch(/\p{Script=Han}/u);
    expect(screen.queryByText('Create debug code')).toBeNull();
  });
});
