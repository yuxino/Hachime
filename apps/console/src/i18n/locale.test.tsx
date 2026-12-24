// @vitest-environment jsdom
import { act, cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import type { ReactNode } from 'react';
import { afterEach, expect, it, vi } from 'vitest';
import AdminUnlock from '../components/AdminUnlock';
import SetupGate from '../components/SetupGate';
import App from '../App';
import { BuildArtifactPanel } from '../features/projects/BuildArtifactPanel';
import { dimensionValue } from '../features/analytics/analytics-model';
import { normalizeScriptCategory, suggestScriptCategory } from '../features/scripts/script-category';
import { locale, message, numberFormatter, preferenceKey, setLocale } from './locale';
import { DocumentLanguage } from './DocumentLanguage';

function mount(node: ReactNode) {
  const client = new QueryClient({defaultOptions: { queries: { retry: false } }});
  render(<QueryClientProvider client={client}><DocumentLanguage />{node}</QueryClientProvider>);
}
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  setLocale('zh-CN');
  localStorage.clear();
  sessionStorage.clear();
});

it.each([
  ['该版本未生成逐项产物清单。', 'This version has no itemized artifact manifest.'],
  ['未找到该版本的产物清单。', 'No artifact manifest was found for this version.'],
  ['请先启用管理员认证，再查看产物清单。', 'Enable administrator authentication to view the artifact manifest.'],
])('translates a cached manifest error in both directions without a new request (%s)', (source, translated) => {
  const build = { id: 9, version: 2, versionLabel: 'Dawn', status: 'active' as const, isCurrent: true, createdAt: '', activatedAt: null };
  render(<BuildArtifactPanel build={build} error={source} />);
  expect(screen.getByText(source)).toBeTruthy();
  act(() => setLocale('en'));
  expect(screen.getByText(translated)).toBeTruthy();
  act(() => setLocale('zh-CN'));
  expect(screen.getByText(source)).toBeTruthy();
});

it('keeps the same session, route, query, hash, raw project data and component instance', async () => {
  const project = { project: 'sora', displayName: '项目', description: '灰度', routingMode: 'history', indexFile: 'index.html',
    accessPolicy: 'public', liveUrl: 'https://sora.test/', currentVersion: 4, currentStatus: 'active', lastBuildStatus: 'active' };
  const fetchMock = vi.fn(async (input: string) => Response.json({ code: 0,
    data: String(input).endsWith('/releases/projects/overview') ? [project] : [],
  }));
  vi.stubGlobal('fetch', fetchMock);
  const entry = '/projects?q=sora&sort=name#detail';
  const router = createMemoryRouter([{ path: '*', element: <App adminAuthRequired={false} /> }], { initialEntries: [entry] });
  mount(<RouterProvider router={router} />);
  const link = await screen.findByRole('button', {name: '打开项目 项目'});
  expect(locale()).toBe('zh-CN');
  const requests = fetchMock.mock.calls.length;
  fireEvent.click(screen.getByRole('button', {name: 'Switch to English'}));
  expect(screen.getByRole('button', {name: 'Open project 项目'})).toBe(link);
  expect(link.textContent).toContain('灰度');
  expect(screen.getByRole('heading', {name: 'Project workspace'})).toBeTruthy();
  expect(screen.getByRole('navigation', {name: 'Main navigation'}).textContent).toContain('Projects');
  expect(screen.getByRole('button', {name: 'New project'})).toBeTruthy();
  expect(document.documentElement.lang).toBe('en');
  expect(document.title).toContain('Deployment console');
  expect(localStorage.getItem(preferenceKey)).toBe('en');
  expect(router.state.location.pathname + router.state.location.search + router.state.location.hash).toBe(entry);
  expect(fetchMock.mock.calls).toHaveLength(requests);
  fireEvent.click(screen.getByRole('button', {name: '切换到简体中文'}));
  expect(screen.getByRole('button', {name: '打开项目 项目'})).toBe(link);
  expect(document.documentElement.lang).toBe('zh-CN');
  expect(document.title).toContain('发布控制台');
});

it('preserves the admin key field and validation feedback without sending another login request', async () => {
  const request = vi.fn(async () => Response.json({code:401}, {status:401}));
  vi.stubGlobal('fetch', request);
  mount(<AdminUnlock>private</AdminUnlock>);
  const field = await screen.findByPlaceholderText('输入管理员密钥');
  fireEvent.change(field, { target: { value: '密钥-123' } });
  fireEvent.click(screen.getByRole('button', {name: 'Switch to English'}));
  expect(screen.getByPlaceholderText('Enter your admin key')).toBe(field);
  expect(field).toHaveProperty('value', '密钥-123');
  expect(field).toHaveProperty('type', 'password');
  expect(request).toHaveBeenCalledTimes(1);
  fireEvent.click(screen.getByRole('button', {name: 'Unlock console'}));
  expect((await screen.findByRole('alert')).textContent).toContain('characters');
  expect(request).toHaveBeenCalledTimes(1);
  expect(sessionStorage.length).toBe(0);
  fireEvent.change(field, { target: { value: 'invalid-token' } });
  fireEvent.click(screen.getByRole('button', {name: 'Unlock console'}));
  expect((await screen.findByRole('alert')).textContent).toContain('invalid or expired');
  fireEvent.click(screen.getByRole('button', {name: '切换到简体中文'}));
  expect(screen.getByRole('alert').textContent).toContain('管理员密钥无效');
  expect(request).toHaveBeenCalledTimes(2);
});

it('keeps unsaved setup values when storage is blocked and renders the English first-run controls', async () => {
  const request = vi.fn(async () => Response.json({code:0, data: {setupRequired:true, providers:[{driver:'local'}, {driver:'aliyun-oss',label:'阿里云 OSS'}]}}));
  vi.stubGlobal('fetch', request);
  mount(<SetupGate>ready</SetupGate>);
  const field = await screen.findByLabelText('一次性 Setup Token');
  fireEvent.change(field, {target:{value:'setup-token'}});
  vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('storage unavailable'); });
  fireEvent.click(screen.getByRole('button', {name: 'Switch to English'}));
  expect(screen.getByLabelText('One-time setup token')).toBe(field);
  expect(field).toHaveProperty('value','setup-token');
  expect(screen.getByText('Alibaba Cloud OSS')).toBeTruthy();
  expect(screen.getByRole('button',{name:'Set up and generate keys'})).toBeTruthy();
  expect(request).toHaveBeenCalledOnce();
});

it('translates template copy once and keeps storage keys, script categories and geography inputs intact', () => {
  const formatter = numberFormatter({notation:'compact'});
  expect(formatter.format(10000)).toBe('1万');
  setLocale('en');
  expect(formatter.format(10000)).toBe('10K');
  expect(message('打开 {0} · v{1}（新标签页）', '项目 $& {1}', 4)).toBe('Open 项目 $& {1} · v4 (new tab)');
  expect(message('打开 {0} · {1}（新标签页）', '项目 $& {1}', 'v2.7.0')).toBe('Open 项目 $& {1} · v2.7.0 (new tab)');
  expect(dimensionValue('country', 'CN')).toBe('China');
  expect(dimensionValue('city', 'London', 'GB')).toBe('London');
  expect(normalizeScriptCategory(null)).toBe('其他');
  expect(suggestScriptCategory({ name:'监控', description:null, scriptContent:'' })).toBe('监控');
});

it('uses English empty states and keeps the quick jump dialog open on mobile', async () => {
  setLocale('en');
  vi.stubGlobal('fetch', vi.fn(async () => Response.json({code:0,data:[]})));
  const router = createMemoryRouter([{path:'*',element:<App adminAuthRequired={false} />}],{initialEntries:['/projects']});
  mount(<RouterProvider router={router} />);
  expect(await screen.findByRole('heading', {name:'Deploy your first site'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Search workspace'}));
  const dialog = screen.getByRole('dialog',{name:'Quick jump'});
  fireEvent.click(within(dialog).getByRole('button',{name:'切换到简体中文'}));
  expect(screen.getByRole('dialog',{name:'快速跳转'})).toBe(dialog);
  expect(screen.getByRole('heading', {name:'发布第一个站点'})).toBeTruthy();
});
