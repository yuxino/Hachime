// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { ADMIN_TOKEN_STORAGE_KEY } from '../utils/admin-session';
import SetupGate from './SetupGate';

afterEach(() => {
  cleanup();
  vi.useRealTimers();
  sessionStorage.clear();
  localStorage.clear();
  vi.unstubAllGlobals();
});

it('retires a slow setup probe even when the transport ignores abort and returns a late legacy 404', async () => {
  vi.useFakeTimers();
  let finish!: (value: Response) => void;
  vi.stubGlobal('fetch', vi.fn().mockImplementationOnce(() => new Promise<Response>(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(Response.json({ code: 0, data: { setupRequired: false } })));
  render(<SetupGate>工作台</SetupGate>);
  await act(async () => { await vi.advanceTimersByTimeAsync(15_000); });
  expect(screen.getByRole('alert')).toBeTruthy();
  await act(async () => finish(new Response(null, { status: 404 })));
  expect(screen.queryByText('工作台')).toBeNull();
  await act(async () => { fireEvent.click(screen.getByText('重新连接')); });
  expect(screen.getByText('工作台')).toBeTruthy();
});

it('lets the operator retry a failed status request before showing the console', async () => {
  const request = vi.fn().mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce(Response.json({ code: 0, data: { setupRequired: false } }));
  vi.stubGlobal('fetch', request);
  render(<SetupGate>工作台</SetupGate>);
  expect(await screen.findByRole('alert')).toBeTruthy();
  expect(screen.queryByText('工作台')).toBeNull();
  fireEvent.click(screen.getByText('重新连接'));
  expect(await screen.findByText('工作台')).toBeTruthy();
  expect(request).toHaveBeenCalledTimes(2);
});

it('shows masked credentials and saves only the admin session after confirmation', async () => {
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ code: 0, data: { setupRequired: true, providers: [{ driver: 'local' }] } }))
    .mockResolvedValueOnce(Response.json({ code: 0, data: {
      adminToken: 'admin-secret', releaseToken: 'release-secret', adminOrigin: 'http://localhost:2003',
    } }));
  vi.stubGlobal('fetch', request);
  render(<SetupGate>工作台</SetupGate>);
  fireEvent.change(await screen.findByLabelText('一次性 Setup Token'), { target: { value: 'setup-only' } });
  // Flush the async response and the beforeunload effect before testing the guard.
  await act(async () => { fireEvent.click(screen.getByText('初始化并生成密钥')); });
  const enter = screen.getByRole<HTMLButtonElement>('button', { name: '进入控制台' });
  expect(enter.disabled).toBe(true);
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(false);
  expect(sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBeNull();
  for (const label of ['管理员密钥', '发布密钥']) expect(screen.getByLabelText(label).getAttribute('type')).toBe('password');
  expect(screen.getByDisplayValue('hachime login --api http://localhost:2003/api/v1')).toBeTruthy();
  const options = request.mock.calls[1][1];
  expect(options.headers['X-Setup-Token']).toBe('setup-only');
  expect(options.body).not.toContain('setup-only');
  fireEvent.click(screen.getByRole('checkbox'));
  expect(window.dispatchEvent(new Event('beforeunload', { cancelable: true }))).toBe(true);
  fireEvent.click(enter);
  expect(await screen.findByText('工作台')).toBeTruthy();
  expect(sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBe('admin-secret');
  expect(JSON.stringify([localStorage, sessionStorage])).not.toContain('release-secret');
});

it('rechecks the instance after a lost response and never replays initialization', async () => {
  const request = vi.fn()
    .mockResolvedValueOnce(Response.json({ code: 0, data: { setupRequired: true, providers: [{ driver: 'local' }] } }))
    .mockRejectedValueOnce(new TypeError('offline'))
    .mockResolvedValueOnce(Response.json({ code: 0, data: { setupRequired: false } }));
  vi.stubGlobal('fetch', request);
  render(<SetupGate>工作台</SetupGate>);
  fireEvent.change(await screen.findByLabelText('一次性 Setup Token'), { target: { value: 'setup-only' } });
  fireEvent.click(screen.getByText('初始化并生成密钥'));
  const check = await screen.findByRole('button', { name: '核对初始化状态' });
  expect(screen.queryByText('初始化并生成密钥')).toBeNull();
  fireEvent.click(check);
  expect(await screen.findByText(/实例已初始化/)).toBeTruthy();
  expect(request.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
  expect(request.mock.calls.at(-1)?.[0]).toBe('/api/v1/setup/status');
  expect(request.mock.calls.at(-1)?.[1].headers).toBeUndefined();
  fireEvent.click(screen.getByRole('button', { name: '前往登录' }));
  expect(await screen.findByText('工作台')).toBeTruthy();
  expect(sessionStorage.getItem(ADMIN_TOKEN_STORAGE_KEY)).toBeNull();
});

it('keeps configuration while checking a failed request and requires a deliberate retry', async () => {
  const status = () => Response.json({ code: 0, data: { setupRequired: true, providers: [{ driver: 'local' }] } });
  const request = vi.fn().mockResolvedValueOnce(status())
    .mockResolvedValueOnce(new Response('gateway failure', { status: 504 }))
    .mockRejectedValueOnce(new TypeError('offline')).mockResolvedValueOnce(status());
  vi.stubGlobal('fetch', request);
  render(<SetupGate>工作台</SetupGate>);
  fireEvent.change(await screen.findByLabelText('一次性 Setup Token'), { target: { value: 'setup-only' } });
  fireEvent.change(screen.getByLabelText('站点根域名（可选）'), { target: { value: 'demo.example' } });
  fireEvent.click(screen.getByText('初始化并生成密钥'));
  fireEvent.click(await screen.findByText('核对初始化状态'));
  expect(await screen.findByText(/仍无法/)).toBeTruthy();
  fireEvent.click(screen.getByText('核对初始化状态'));
  expect(await screen.findByText('初始化并生成密钥')).toBeTruthy();
  expect(screen.getByDisplayValue('demo.example')).toBeTruthy();
  expect(request.mock.calls.filter(([, options]) => options.method === 'POST')).toHaveLength(1);
});
