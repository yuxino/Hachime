// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { useLayoutEffect } from 'react';
import { createRoot } from 'react-dom/client';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import App from './App';
import type { ProjectOverview, ProjectScriptConfig, ScriptLibrary, ScriptProjectStatus } from './types';

vi.mock('./components/ScriptCodeEditor', () => ({
  default: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => (
    <textarea aria-label="脚本代码" value={value} onChange={event => onChange(event.target.value)} />
  ),
}));

function script(id: number, name: string): ScriptLibrary {
  return {
    id, name, description: '', category: '工具', scriptContent: `<p>${name}</p>`,
    scriptVariables: [{ key: 'site_id', label: '站点 ID' }],
    defaultEnabled: false, defaultInjectPosition: 'head-end',
    createdAt: '2026-09-01T00:00:00Z', updatedAt: '2026-09-01T00:00:00Z',
  };
}
function project(name: string): ProjectOverview {
  return {
    project: name, displayName: name, description: null, routingMode: 'history', indexFile: 'index.html',
    accessPolicy: 'public', liveDomain: null, liveUrl: null, iconUrl: null, currentVersion: null,
    currentVersionDomain: null, currentVersionUrl: null, currentStatus: null,
    lastBuildVersion: null, lastBuildStatus: null, lastBuildAt: null,
  };
}
function status(id: number, target = 'fixture'): ScriptProjectStatus {
  return {
    project: target, displayName: target, liveDomain: null, defaultEnabled: false,
    effectiveEnabled: true, inherited: false, localConfigId: 100 + id, localEnabled: true,
    localVariableKeys: ['site_id'], matchesDefault: false, hasVariableValues: true,
    defaultInjectPosition: 'head-end', customInjectPosition: 'body-end', effectiveInjectPosition: 'body-end',
  };
}
function config(item: ScriptLibrary, target: string): ProjectScriptConfig {
  return {
    id: 100 + item.id, project: target, scriptId: item.id, script: item,
    enabled: true, defaultEnabled: false, customInjectPosition: 'body-end', variableValues: { site_id: 'saved' },
    source: 'project', inherited: false, createdAt: item.createdAt, updatedAt: item.updatedAt,
  };
}
function response(data: unknown, message?: string) {
  return new Response(JSON.stringify({ code: message ? 500 : 0, data, message }), {
    status: message ? 500 : 200, headers: { 'Content-Type': 'application/json' },
  });
}
function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

const clients: QueryClient[] = [];
afterEach(() => {
  cleanup();
  clients.forEach(client => client.clear());
  clients.length = 0;
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function mount(entry = '/scripts/1?mode=rollout', attachedIds = [1, 2], options: {
  status?: Partial<ScriptProjectStatus>;
  config?: Partial<ProjectScriptConfig>;
  read?: (project: string) => Promise<Response>;
  summary?: () => Response;
} = {}) {
  let library = [script(1, 'First script'), script(2, 'Second script')];
  const requests: Array<{ url: string; init: RequestInit; result: ReturnType<typeof deferred<Response>> }> = [];
  vi.stubGlobal('fetch', vi.fn((input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    if (init?.method && init.method !== 'GET') {
      const result = deferred<Response>();
      requests.push({ url, init, result });
      return result.promise;
    }
    let data: unknown = [];
    if (url.endsWith('/releases/projects/overview')) data = [project('fixture'), { ...project('another'), isEnvironment: true }];
    if (url.endsWith('/script-library')) data = library;
    const scriptId = url.match(/\/script-library\/(\d+)\/project-summaries$/)?.[1];
    if (scriptId && options.summary) return Promise.resolve(options.summary());
    if (scriptId) data = [{ ...status(Number(scriptId)), ...options.status }];
    if (/\/script-library\/\d+\/projects(?:\?|$)/.test(url)) {
      data = [{ ...status(1), localVariableValues: { site_id: 'private-legacy' } }];
    }
    const [, target, requested] = url.match(/\/releases\/projects\/([^/]+)\/(?:scripts|script-configs\/(\d+))$/) ?? [];
    if (target && options.read) return options.read(target);
    if (target) data = library.filter(item => attachedIds.includes(item.id) && (!requested || item.id === Number(requested)))
      .map(item => ({ ...config(item, target), ...options.config }));
    return Promise.resolve(response(data));
  }));
  const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  clients.push(queryClient);
  const router = createMemoryRouter([{ path: '*', element: <App adminAuthRequired={false} /> }], { initialEntries: [entry] });
  render(<QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>);
  return { router, queryClient, requests, setLibrary: (items: ScriptLibrary[]) => { library = items; } };
}

function rolloutRow() { return screen.getByRole('article'); }
async function navigate(router: ReturnType<typeof mount>['router'], path: string) {
  await act(async () => { await router.navigate(path); });
  await waitFor(() => expect(router.state.location.pathname).toBe(path.split('?')[0]));
}
async function settle(request: ReturnType<typeof mount>['requests'][number], message?: string) {
  await act(async () => { request.result.resolve(response(null, message)); });
}
function startRolloutAction(action: 'toggle' | 'position' | 'inherit') {
  const row = within(rolloutRow());
  if (action === 'toggle') fireEvent.click(row.getByRole('button', { name: '关闭 fixture 的脚本' }));
  if (action === 'position') fireEvent.change(row.getByRole('combobox'), { target: { value: 'head-start' } });
  if (action === 'inherit') {
    fireEvent.click(row.getByRole('button', { name: '恢复继承' }));
    fireEvent.click(row.getByRole('button', { name: '确认恢复继承' }));
  }
}

describe('script mutation ownership', () => {
  it.each([true, false])('pins the inherited switch at %s without briefly toggling it', async enabled => {
    const { requests } = mount(undefined, [1], { status: {
      project: 'another', displayName: 'QA', inherited: true, defaultEnabled: enabled, effectiveEnabled: enabled,
      localConfigId: null, localEnabled: null, customInjectPosition: null, hasVariableValues: false, localVariableKeys: [],
    } });
    const row = within(await screen.findByRole('article'));
    expect(row.getByText('独立环境')).toBeTruthy();
    fireEvent.click(row.getByRole('button', { name: enabled ? '固定为启用' : '固定为关闭' }));
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toContain('/releases/projects/another/scripts');
    expect(requests[0].init.method).toBe('POST');
    expect(JSON.parse(String(requests[0].init.body))).toEqual({ scriptId: 1, enabled });
    await settle(requests[0]);
  });

  it.each([
    () => new Response(null, { status: 404 }),
    () => new Response('<html>old gateway</html>'),
    () => response([{ ...status(1), localVariableValues: { site_id: 'private-legacy' } }]),
  ])('fails closed without a scoped summary and never requests the legacy list', async summary => {
    const { requests, queryClient } = mount(undefined, [1], { summary });
    await screen.findByText(/请使用与控制台配套的网关/);
    fireEvent.click(screen.getByRole('button', { name: '重试投放数据' }));
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/project-summaries'))).toHaveLength(2));
    expect(vi.mocked(fetch).mock.calls.filter(([url]) => String(url).endsWith('/project-summaries'))
      .every(([, init]) => init?.redirect === 'error')).toBe(true);
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).not.toContainEqual(
      expect.stringMatching(/\/script-library\/\d+\/projects(?:\?|$)|\/releases\/projects\/[^/]+\/scripts(?:\?|$)/),
    );
    expect(queryClient.getQueryData(['script-project-statuses', 1])).toBeUndefined();
    expect(screen.queryByRole('article')).toBeNull();
    expect(document.body.textContent).not.toContain('private-legacy');
    expect(requests).toHaveLength(0);
  });

  it('keeps the shared draft but blocks applying changes until scope can be checked', async () => {
    const { requests } = mount('/scripts/1', [1], { summary: () => new Response(null, { status: 404 }) });
    const editor = await screen.findByRole('textbox', { name: '脚本代码' });
    fireEvent.change(editor, { target: { value: '<p>Pending</p>' } });
    fireEvent.click(screen.getByRole('button', { name: '检查并应用' }));
    const apply = screen.getByRole('button', { name: '应用变更' });
    expect(apply.hasAttribute('disabled')).toBe(true);
    fireEvent.click(apply);
    expect(requests).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: '返回编辑' }));
    expect(editor).toHaveProperty('value', '<p>Pending</p>');
  });

  it('does not fall back to every script when the gateway changes before opening parameters', async () => {
    const { requests } = mount(undefined, [1], { read: async () => new Response(null, { status: 404 }) });
    const row = within(await screen.findByRole('article'));
    fireEvent.click(row.getByRole('button', { name: '参数' }));
    expect((await row.findByRole('alert')).textContent).toContain('请使用与控制台配套的网关');
    const reads = vi.mocked(fetch).mock.calls.filter(([url]) => String(url).includes('/projects/fixture/'));
    expect(reads.map(([url]) => String(url))).toEqual(['/api/v1/releases/projects/fixture/script-configs/1']);
    expect(reads[0][1]?.redirect).toBe('error');
    expect(screen.queryByRole('dialog', { name: '脚本参数' })).toBeNull();
    expect(requests).toHaveLength(0);
  });

  it('uses keys in the restore prompt and cancels without a write', async () => {
    const { requests, queryClient } = mount(undefined, [1]);
    const row = within(await screen.findByRole('article'));
    const cached = queryClient.getQueryData(['script-project-statuses', 1]);
    expect(cached).toMatchObject([{ localVariableKeys: ['site_id'] }]);
    expect(JSON.stringify(cached)).not.toContain('private-legacy');
    fireEvent.click(row.getByRole('button', { name: '恢复继承' }));
    expect(row.getByText(/恢复后将关闭脚本/)).toBeTruthy();
    expect(row.getByText(/删除本项目参数：site_id/)).toBeTruthy();
    expect(document.body.textContent).not.toContain('private-legacy');
    fireEvent.click(row.getByRole('button', { name: '保留覆盖' }));
    expect(requests).toHaveLength(0);
  });

  it.each(['variables', 'position'])('keeps the explicit switch when clearing %s', async field => {
    const { requests } = mount(undefined, [1], {
      status: { defaultEnabled: true, localVariableKeys: [], hasVariableValues: false },
      config: { defaultEnabled: true, customInjectPosition: null },
    });
    const row = within(await screen.findByRole('article'));
    if (field === 'variables') {
      fireEvent.click(row.getByRole('button', { name: '参数' }));
      const dialog = within(await screen.findByRole('dialog', { name: '脚本参数' }));
      const input = dialog.getByRole('textbox', { name: '站点 ID' });
      expect(input).toHaveProperty('value', 'saved');
      fireEvent.change(input, { target: { value: '' } });
      fireEvent.click(dialog.getByRole('button', { name: '保存' }));
    } else {
      fireEvent.change(row.getByRole('combobox'), { target: { value: '' } });
    }
    expect(requests[0].init.method).toBe('PUT');
    expect(JSON.parse(String(requests[0].init.body))).toEqual(field === 'variables'
      ? { variableValues: {} } : { customInjectPosition: null });
    await settle(requests[0]);
  });

  it('saves cleared parameters when the input event arrives during a React commit', async () => {
    const { requests } = mount(undefined, [1], {
      status: { defaultEnabled: true, localVariableKeys: [], hasVariableValues: false },
      config: { defaultEnabled: true, customInjectPosition: null },
    });
    const row = within(await screen.findByRole('article'));
    fireEvent.click(row.getByRole('button', { name: '参数' }));
    const dialog = within(await screen.findByRole('dialog', { name: '脚本参数' }));
    const input = dialog.getByRole('textbox', { name: '站点 ID' });
    expect(input).toHaveProperty('value', 'saved');

    // Delay the state update past controlled input restoration without changing the saved value.
    function ClearDuringCommit() {
      useLayoutEffect(() => {
        input.dispatchEvent(createEvent.change(input, { target: { value: '' } }));
      }, []);
      return null;
    }
    const root = createRoot(document.createElement('div'));
    try {
      await act(async () => { root.render(<ClearDuringCommit />); });
    } finally {
      await act(async () => { root.unmount(); });
    }

    fireEvent.click(dialog.getByRole('button', { name: '保存' }));
    expect(requests).toHaveLength(1);
    expect(requests[0].init.method).toBe('PUT');
    expect(JSON.parse(String(requests[0].init.body))).toEqual({ variableValues: {} });
    await settle(requests[0]);
  });

  it.each(['/scripts/1?mode=rollout', '/projects/fixture/settings/scripts'])('retains an explicit switch matching the default in %s', async path => {
    const { requests } = mount(path, [1], {
      status: { customInjectPosition: null, hasVariableValues: false, localVariableKeys: [] },
      config: { customInjectPosition: null, variableValues: null },
    });
    if (path.startsWith('/scripts')) {
      await screen.findByRole('article');
      startRolloutAction('toggle');
    } else {
      fireEvent.click(await screen.findByRole('switch', { name: 'First script 在本项目生效' }));
    }
    expect(requests[0].init.method).toBe('PUT');
    expect(JSON.parse(String(requests[0].init.body))).toEqual({ enabled: false });
    await settle(requests[0]);
  });

  it('loads only the chosen environment on demand and ignores its response after navigation', async () => {
    const late = deferred<Response>();
    const read = vi.fn(() => late.promise);
    const { router } = mount(undefined, [1], { status: { project: 'another' }, read });
    await screen.findByRole('article');
    expect(read).not.toHaveBeenCalled();
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).toContainEqual(expect.stringMatching(/\/script-library\/1\/project-summaries$/));
    fireEvent.click(within(rolloutRow()).getByRole('button', { name: '参数' }));
    expect(read.mock.calls).toEqual([['another']]);
    expect(vi.mocked(fetch).mock.calls.map(([url]) => String(url))).toContainEqual(
      expect.stringMatching(/\/releases\/projects\/another\/script-configs\/1$/),
    );
    await navigate(router, '/scripts/2?mode=rollout');
    await act(async () => { late.resolve(response([config(script(1, 'First script'), 'another')])); });
    expect(screen.queryByRole('dialog', { name: '脚本参数' })).toBeNull();
  });

  it.each([{ project: 'another' }, { id: 777 }, { scriptId: 2 }])('refuses to prefill parameters from a mismatched row %o', async mismatch => {
    mount(undefined, [1], { config: { ...mismatch, variableValues: { site_id: 'other-private-value' } } });
    await screen.findByRole('article');
    fireEvent.click(within(rolloutRow()).getByRole('button', { name: '参数' }));
    await within(rolloutRow()).findByRole('alert');
    expect(screen.queryByRole('dialog', { name: '脚本参数' })).toBeNull();
    expect(document.body.textContent).not.toContain('other-private-value');
  });

  it('discards a failed read and retries using only the chosen environment', async () => {
    const read = vi.fn().mockResolvedValueOnce(response(null, 'private-detail'))
      .mockResolvedValueOnce(response([config(script(1, 'First script'), 'another')]));
    const { requests } = mount(undefined, [1], { status: { project: 'another' }, read });
    const row = within(await screen.findByRole('article'));
    fireEvent.click(row.getByRole('button', { name: '参数' }));
    expect((await row.findByRole('alert')).textContent).not.toContain('private-detail');
    expect(screen.queryByRole('dialog', { name: '脚本参数' })).toBeNull();
    fireEvent.click(row.getByRole('button', { name: '参数' }));
    const dialog = within(await screen.findByRole('dialog', { name: '脚本参数' }));
    expect(read.mock.calls).toEqual([['another'], ['another']]);
    expect(dialog.getByRole('textbox', { name: '站点 ID' })).toHaveProperty('value', 'saved');
    fireEvent.click(dialog.getByRole('button', { name: '保存' }));
    expect(requests[0].url).toContain('/releases/projects/another/scripts/101');
    await settle(requests[0]);
  });

  it('ignores an old parameter read after leaving project scope in the same editor', async () => {
    const late = deferred<Response>();
    mount(undefined, [1], { read: () => late.promise });
    const row = within(await screen.findByRole('article'));
    fireEvent.click(row.getByRole('button', { name: '参数' }));
    fireEvent.click(screen.getByRole('button', { name: '内容' }));
    await act(async () => { late.resolve(response([config(script(1, 'First script'), 'fixture')])); });
    expect(screen.queryByRole('dialog', { name: '脚本参数' })).toBeNull();
  });

  it('refuses project settings from an unrelated environment before caching', async () => {
    const { queryClient } = mount('/projects/fixture/settings/scripts', [1], { config: { project: 'another' } });
    await screen.findByText('项目脚本配置已变化，请刷新后重试');
    expect(queryClient.getQueryData(['project-scripts', 'fixture'])).toBeUndefined();
    expect(screen.queryByRole('button', { name: '本项目参数' })).toBeNull();
  });

  it.each(['toggle', 'position', 'inherit'] as const)('keeps a late %s failure on its original script', async action => {
    const { router, requests } = mount();
    await screen.findByRole('article');
    startRolloutAction(action);
    expect(requests).toHaveLength(1);
    expect(requests[0].url).toContain('/releases/projects/fixture/scripts/101');
    await navigate(router, '/scripts/2?mode=rollout');
    await screen.findByRole('heading', { name: 'Second script', level: 2 });
    await settle(requests[0], 'First script request failed');
    expect(within(rolloutRow()).queryByText(/First script request failed/)).toBeNull();
  });

  it('allows the next script to work and keeps its request busy when an earlier request finishes', async () => {
    const { router, requests } = mount();
    await screen.findByRole('article');
    startRolloutAction('toggle');
    await navigate(router, '/scripts/2?mode=rollout');
    const secondToggle = within(rolloutRow()).getByRole('button', { name: '关闭 fixture 的脚本' });
    expect(secondToggle.hasAttribute('disabled')).toBe(false);
    fireEvent.click(secondToggle);
    expect(requests).toHaveLength(2);
    expect(requests[1].url).toContain('/releases/projects/fixture/scripts/102');
    await settle(requests[0]);
    expect(secondToggle.hasAttribute('disabled')).toBe(true);
    fireEvent.click(secondToggle);
    expect(requests).toHaveLength(2);
    await settle(requests[1], 'Second script request failed');
    expect(secondToggle.hasAttribute('disabled')).toBe(false);
    expect(within(rolloutRow()).getByRole('alert').textContent).toContain('Second script request failed');
    fireEvent.click(secondToggle);
    expect(requests).toHaveLength(3);
    await settle(requests[2]);
  });

  it('keeps project-script failures and pending operations with the project that started them', async () => {
    const { router, requests } = mount('/projects/fixture/settings/scripts');
    fireEvent.click(await screen.findByRole('switch', { name: 'First script 在本项目生效' }));
    await navigate(router, '/projects/another/settings/scripts');
    const toggle = await screen.findByRole('switch', { name: 'First script 在本项目生效' });
    expect(toggle.hasAttribute('disabled')).toBe(false);
    fireEvent.click(toggle);
    expect(requests).toHaveLength(2);
    expect(requests[0].url).toContain('/projects/fixture/scripts/101');
    expect(requests[1].url).toContain('/projects/another/scripts/101');
    await settle(requests[1], 'Current project failure');
    expect(screen.getByText('Current project failure')).toBeTruthy();
    await settle(requests[0]);
    expect(screen.getByText('Current project failure')).toBeTruthy();
  });

  it('does not close the current project binding dialog when an old binding completes', async () => {
    const { router, requests } = mount('/projects/fixture/settings/scripts', []);
    fireEvent.click(await screen.findByRole('button', { name: '添加脚本' }));
    fireEvent.click(within(screen.getByRole('dialog', { name: '添加脚本' })).getAllByRole('button', { name: '绑定' })[0]);
    expect(requests).toHaveLength(1);
    await navigate(router, '/projects/another/settings/scripts');
    fireEvent.click(await screen.findByRole('button', { name: '添加脚本' }));
    const dialog = screen.getByRole('dialog', { name: '添加脚本' });
    fireEvent.click(within(dialog).getAllByRole('button', { name: '绑定' })[0]);
    expect(requests).toHaveLength(2);
    expect(requests[1].url).toContain('/projects/another/scripts');
    await settle(requests[0]);
    expect(screen.getByRole('dialog', { name: '添加脚本' })).toBe(dialog);
    expect(within(dialog).getAllByRole('button', { name: '绑定' }).every(button => button.hasAttribute('disabled'))).toBe(true);
    await settle(requests[1]);
    expect(screen.queryByRole('dialog', { name: '添加脚本' })).toBeNull();
  });

  it('preserves a new parameter draft after leaving and returning while its previous save is in flight', async () => {
    const { router, requests } = mount();
    await screen.findByRole('article');
    fireEvent.click(within(rolloutRow()).getByRole('button', { name: '参数' }));
    const firstDialog = await screen.findByRole('dialog', { name: '脚本参数' });
    fireEvent.change(within(firstDialog).getByRole('textbox', { name: '站点 ID' }), { target: { value: 'first save' } });
    fireEvent.click(within(firstDialog).getByRole('button', { name: '保存' }));
    expect(JSON.parse(String(requests[0].init.body))).toEqual({ variableValues: { site_id: 'first save' } });
    await act(async () => { await router.navigate('/scripts'); });
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '丢弃并离开' }));
    await navigate(router, '/scripts/1?mode=rollout');
    fireEvent.click(within(rolloutRow()).getByRole('button', { name: '参数' }));
    const newDialog = await screen.findByRole('dialog', { name: '脚本参数' });
    const input = within(newDialog).getByRole('textbox', { name: '站点 ID' });
    expect(input.hasAttribute('disabled')).toBe(false);
    fireEvent.change(input, { target: { value: 'new unsaved draft' } });
    await settle(requests[0]);
    expect(screen.getByRole('dialog', { name: '脚本参数' })).toBe(newDialog);
    expect(input).toHaveProperty('value', 'new unsaved draft');
    fireEvent.click(within(newDialog).getByRole('button', { name: '保存' }));
    await settle(requests[1], 'Parameter save failed');
    expect(input).toHaveProperty('value', 'new unsaved draft');
    expect(input.hasAttribute('disabled')).toBe(false);
    fireEvent.click(within(newDialog).getByRole('button', { name: '保存' }));
    expect(requests[2].init.body).toBe(requests[1].init.body);
    await settle(requests[2]);
  });
});

describe('script editor sessions', () => {
  it('loads the latest saved definition when returning from the library to the same script', async () => {
    const { router, queryClient, setLibrary } = mount('/scripts/1');
    expect((await screen.findByRole('textbox', { name: '脚本代码' }) as HTMLTextAreaElement).value).toBe('<p>First script</p>');
    await navigate(router, '/scripts');
    const latest = { ...script(1, 'First script'), scriptContent: '<p>Latest saved version</p>', updatedAt: '2026-09-02T00:00:00Z' };
    setLibrary([latest, script(2, 'Second script')]);
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['script-library'] }); });
    await navigate(router, '/scripts/1');
    expect((await screen.findByRole('textbox', { name: '脚本代码' }) as HTMLTextAreaElement).value).toBe(latest.scriptContent);
    expect(screen.getByText('与已保存内容一致')).toBeTruthy();
  });

  it('keeps an in-progress draft intact when the library refreshes in the same editor session', async () => {
    const { queryClient, setLibrary } = mount('/scripts/1');
    const editor = await screen.findByRole('textbox', { name: '脚本代码' });
    fireEvent.change(editor, { target: { value: '<p>Unsaved local edit</p>' } });
    setLibrary([{ ...script(1, 'First script'), scriptContent: '<p>New server content</p>', updatedAt: '2026-09-02T00:00:00Z' }]);
    await act(async () => { await queryClient.invalidateQueries({ queryKey: ['script-library'] }); });
    expect((editor as HTMLTextAreaElement).value).toBe('<p>Unsaved local edit</p>');
    expect(screen.getByText('有未应用的草稿')).toBeTruthy();
  });

  it('does not carry a parameter-removal confirmation into another script', async () => {
    const { router } = mount('/scripts/1');
    await screen.findByRole('textbox', { name: '脚本代码' });
    fireEvent.click(screen.getByRole('button', { name: '参数与规则' }));
    fireEvent.click(screen.getByRole('button', { name: '移除变量 站点 ID' }));
    expect(screen.getByRole('button', { name: '移除定义' })).toBeTruthy();
    await navigate(router, '/scripts/2');
    fireEvent.click(screen.getByRole('button', { name: '参数与规则' }));
    expect(screen.queryByRole('button', { name: '移除定义' })).toBeNull();
    expect(screen.getByRole('textbox', { name: 'site_id 的显示名' })).toHaveProperty('value', '站点 ID');
  });

  it('does not carry a restore-inheritance confirmation into another script with the same project row', async () => {
    const { router } = mount();
    await screen.findByRole('article');
    fireEvent.click(within(rolloutRow()).getByRole('button', { name: '恢复继承' }));
    expect(within(rolloutRow()).getByRole('button', { name: '确认恢复继承' })).toBeTruthy();
    await navigate(router, '/scripts/2?mode=rollout');
    expect(within(rolloutRow()).queryByRole('button', { name: '确认恢复继承' })).toBeNull();
  });

  it('preserves the shared-definition draft on save failure and retries the same payload', async () => {
    const { requests } = mount('/scripts/1');
    const editor = await screen.findByRole('textbox', { name: '脚本代码' });
    fireEvent.change(editor, { target: { value: '<p>Changed content</p>' } });
    fireEvent.click(screen.getByRole('button', { name: '检查并应用' }));
    fireEvent.click(screen.getByRole('button', { name: '应用变更' }));
    expect(requests).toHaveLength(1);
    await settle(requests[0], 'Definition save failed');
    fireEvent.click(screen.getByRole('button', { name: '返回编辑' }));
    expect(editor).toHaveProperty('value', '<p>Changed content</p>');
    expect(screen.getByText('有未应用的草稿')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '检查并应用' }));
    fireEvent.click(screen.getByRole('button', { name: '应用变更' }));
    expect(requests).toHaveLength(2);
    expect(requests[1].init.body).toBe(requests[0].init.body);
    await act(async () => { requests[1].result.resolve(response({ ...script(1, 'First script'), scriptContent: '<p>Changed content</p>' })); });
    expect(screen.getByText('与已保存内容一致')).toBeTruthy();
  });
});
