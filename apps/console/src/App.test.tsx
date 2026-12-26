// @vitest-environment jsdom

import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { renderToString } from 'react-dom/server';
import { createMemoryRouter, MemoryRouter, RouterProvider, useLocation, useNavigate } from 'react-router-dom';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CiTask, ProjectOverview, ProjectReleasePolicy, ProjectRuntimeSettings, ReleaseBuild } from './types';
import {
  BOOTSTRAP_DISPATCH_RECOVERY_POLL_INTERVAL_MS,
  BOOTSTRAP_DISPATCH_RECOVERY_STORAGE_KEY,
} from './utils/bootstrap-dispatch-recovery';
import { BUILD_DISPATCH_FEEDBACK_STORAGE_KEY } from './utils/build-dispatch';
import App from './App';
import { browserDirectoryFixture } from './features/analytics/browser-directory-fixture.test-data';
import { dashboardFixture } from './features/analytics/analytics-fixture.test-data';
import { parseAnalyticsSearch } from './features/analytics/analytics-model';

function NavigationProbe() {
  const location = useLocation();
  const navigate = useNavigate();

  return (
    <>
      <output data-testid="current-path">{location.pathname}</output>
      <output data-testid="current-search">{location.search}</output>
      <button type="button" onClick={() => navigate(-1)}>模拟系统返回</button>
    </>
  );
}

function renderApp(adminAuthRequired: boolean) {
  const queryClient = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });

  return renderToString(
    <QueryClientProvider client={queryClient}>
      <MemoryRouter initialEntries={['/projects']}>
        <App adminAuthRequired={adminAuthRequired} />
      </MemoryRouter>
    </QueryClientProvider>,
  );
}

afterEach(() => {
  cleanup();
  window.localStorage.clear();
  window.sessionStorage.clear();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('App admin session controls', () => {
  it('hides the lock control while admin authentication is disabled', () => {
    expect(renderApp(false)).not.toContain('aria-label="锁定控制台"');
  });

  it('keeps the lock control when admin authentication is required', () => {
    expect(renderApp(true)).toContain('aria-label="锁定控制台"');
  });

  it('does not expose theme switching in the light-only console', () => {
    const html = renderApp(false);

    expect(html).not.toContain('切换到深色模式');
    expect(html).not.toContain('切换到浅色模式');
  });

  it('keeps the redundant global CI activity trigger out of the header', () => {
    const html = renderApp(false);

    expect(html).not.toContain('aria-label="打开 CI 活动"');
  });

  it('shows an active bootstrap task as a persistent project placeholder', async () => {
    const bootstrapTask: CiTask = {
      id: 41,
      kind: 'bootstrap',
      project: 'whale',
      releaseId: null,
      version: null,
      displayName: 'Whale',
      repository: 'acme-labs/mofu-bootstrap',
      workflowRunId: '991',
      workflowUrl: 'https://github.com/acme-labs/mofu-bootstrap/actions/runs/991',
      status: 'in_progress',
      conclusion: null,
      createdAt: '2026-08-25T01:00:00.000Z',
      runStartedAt: '2026-08-25T01:00:10.000Z',
      completedAt: null,
      jobs: [{
        id: '501',
        name: 'Create project',
        status: 'in_progress',
        conclusion: null,
        htmlUrl: 'https://github.com/acme-labs/mofu-bootstrap/actions/runs/991/job/501',
        steps: [{ number: 2, name: '生成项目', status: 'in_progress', conclusion: null }],
      }],
    };
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith('/ci/tasks/41')) {
        return Promise.resolve(new Response(JSON.stringify({
          code: 503,
          message: 'CI detail temporarily unavailable',
          data: null,
        }), {
          status: 503,
          headers: { 'Content-Type': 'application/json' },
        }));
      }
      const data = url.endsWith('/ci/tasks')
        ? [bootstrapTask]
        : [];
      return Promise.resolve(new Response(JSON.stringify({ code: 0, data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/projects']}>
          <App adminAuthRequired={false} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('heading', { name: 'Whale' })).toBeTruthy();
    expect(screen.getByText('正在执行 · 生成项目')).toBeTruthy();
    expect(screen.getByRole('link', { name: '在 GitHub 查看 Whale 创建进度' }).getAttribute('href')).toBe(
      bootstrapTask.workflowUrl,
    );
    expect(screen.getByRole('link', { name: '打开 Whale 仓库' }).getAttribute('href')).toBe(
      'https://github.com/acme-labs/whale',
    );
    expect(screen.queryByRole('button', { name: /打开 CI 活动/ })).toBeNull();

    const placeholderButton = screen.getByRole('button', { name: '查看步骤' });
    placeholderButton.focus();
    fireEvent.click(placeholderButton);
    const activityDialog = await screen.findByRole('dialog', { name: 'Whale · 项目创建' });
    expect(within(activityDialog).getByText('正在执行 · 生成项目')).toBeTruthy();
    await waitFor(() => expect(vi.mocked(fetch).mock.calls.some(([input]) => (
      String(input).endsWith('/ci/tasks/41')
    ))).toBe(true));
    expect(await within(activityDialog).findByText(/暂时无法更新，下面保留上一次同步的状态/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '关闭 CI 活动' }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(placeholderButton);

    fireEvent.click(placeholderButton);
    expect(screen.getByRole('dialog', { name: 'Whale · 项目创建' })).toBeTruthy();
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.activeElement).toBe(placeholderButton);
    fireEvent.click(within(screen.getByRole('group', { name: '筛选项目状态' })).getByRole('button', { name: /已下线/ }));
    expect(screen.queryByRole('heading', { name: 'Whale' })).toBeNull();
    expect(await screen.findByRole('button', { name: '清除筛选' })).toBeTruthy();
  });

  it('keeps an accepted bootstrap run visible and blocks duplicate creation when tracking was not saved', async () => {
    const runUrl = 'https://github.com/acme-labs/mofu-bootstrap/actions/runs/991';
    let recoveryPoll: (() => void) | null = null;
    const setIntervalSpy = vi.spyOn(window, 'setInterval').mockImplementation(((handler: TimerHandler, timeout?: number) => {
      if (
        timeout === BOOTSTRAP_DISPATCH_RECOVERY_POLL_INTERVAL_MS &&
        typeof handler === 'function'
      ) {
        recoveryPoll = handler as () => void;
      }
      return 9_876;
    }) as typeof window.setInterval);
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/setup/status')) {
        return Promise.resolve(Response.json({ code: 0, data: { githubIntegrationEnabled: true, githubOwner: 'acme-labs' } }));
      }
      if (url.endsWith('/bootstrap/projects') && init?.method === 'POST') {
        return Promise.resolve(new Response(JSON.stringify({
          code: 500,
          message: 'CI task persistence failed',
          data: {
            errorCode: 'DISPATCH_TASK_PERSISTENCE_FAILED',
            retryable: false,
            dispatchStatus: 'accepted',
            workflowRunId: '991',
            workflowUrl: runUrl,
          },
        }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }));
      }

      return Promise.resolve(new Response(JSON.stringify({ code: 0, data: [] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/projects']}>
          <App adminAuthRequired={false} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    await screen.findByText('发布第一个站点');
    fireEvent.click(screen.getByRole('button', { name: '新建项目' }));
    fireEvent.click(await screen.findByRole('button', { name: '从 GitHub 模板创建' }));
    fireEvent.change(screen.getByRole('textbox', { name: '项目名' }), {
      target: { value: 'whale' },
    });
    fireEvent.change(screen.getByRole('textbox', { name: '显示名' }), {
      target: { value: 'Whale' },
    });
    fireEvent.click(within(screen.getByRole('dialog', { name: '创建项目' })).getByRole('button', { name: '创建项目' }));

    expect(await screen.findByRole('heading', { name: 'Whale' })).toBeTruthy();
    expect(screen.getByText('跟踪未保存')).toBeTruthy();
    expect(screen.getByText(/请不要重复创建该项目/)).toBeTruthy();
    expect(screen.queryByText('CI task persistence failed')).toBeNull();
    expect(screen.getByRole('link', { name: '在 GitHub 查看 Whale 创建运行 991' }).getAttribute('href')).toBe(runUrl);
    await waitFor(() => expect(
      window.sessionStorage.getItem(BOOTSTRAP_DISPATCH_RECOVERY_STORAGE_KEY),
    ).toContain(runUrl));

    await waitFor(() => expect(recoveryPoll).not.toBeNull());
    const overviewCallsBeforePoll = fetchMock.mock.calls.filter(([input]) => (
      String(input).endsWith('/releases/projects/overview')
    )).length;
    const ciCallsBeforePoll = fetchMock.mock.calls.filter(([input]) => (
      String(input).endsWith('/ci/tasks')
    )).length;
    await act(async () => {
      recoveryPoll?.();
      await Promise.resolve();
    });
    await waitFor(() => expect(fetchMock.mock.calls.filter(([input]) => (
      String(input).endsWith('/releases/projects/overview')
    )).length).toBeGreaterThan(overviewCallsBeforePoll));
    expect(fetchMock.mock.calls.filter(([input]) => (
      String(input).endsWith('/ci/tasks')
    )).length).toBeGreaterThan(ciCallsBeforePoll);
    expect(setIntervalSpy.mock.calls.filter(([, timeout]) => (
      timeout === BOOTSTRAP_DISPATCH_RECOVERY_POLL_INTERVAL_MS
    ))).toHaveLength(1);

    const clearIntervalSpy = vi.spyOn(window, 'clearInterval');
    const visibilitySpy = vi.spyOn(document, 'visibilityState', 'get').mockReturnValue('hidden');
    fireEvent(document, new Event('visibilitychange'));
    expect(clearIntervalSpy).toHaveBeenCalledWith(9_876);
    const hiddenOverviewCalls = fetchMock.mock.calls.filter(([input]) => (
      String(input).endsWith('/releases/projects/overview')
    )).length;
    await act(async () => recoveryPoll?.());
    expect(fetchMock.mock.calls.filter(([input]) => (
      String(input).endsWith('/releases/projects/overview')
    )).length).toBe(hiddenOverviewCalls);
    visibilitySpy.mockReturnValue('visible');

    fireEvent.click(screen.getByRole('button', { name: '新建项目' }));
    fireEvent.click(await screen.findByRole('button', { name: '从 GitHub 模板创建' }));
    fireEvent.change(screen.getByRole('textbox', { name: '项目名' }), {
      target: { value: 'whale' },
    });
    fireEvent.click(within(screen.getByRole('dialog', { name: '创建项目' })).getByRole('button', { name: '创建项目' }));
    expect(await screen.findByText(/GitHub 已启动该项目创建，请勿重复提交/)).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([input, init]) => (
      String(input).endsWith('/bootstrap/projects') && (init as RequestInit | undefined)?.method === 'POST'
    ))).toHaveLength(1);

    const observedProject: ProjectOverview = {
      project: 'whale',
      displayName: 'Whale',
      description: null,
      routingMode: 'history',
      indexFile: 'index.html',
      accessPolicy: 'public',
      liveDomain: null,
      liveUrl: null,
      iconUrl: null,
      currentVersion: null,
      currentVersionDomain: null,
      currentVersionUrl: null,
      currentStatus: null,
      lastBuildVersion: null,
      lastBuildStatus: null,
      lastBuildAt: null,
    };
    queryClient.setQueryData(['project-overviews'], [observedProject]);

    await waitFor(() => expect(screen.queryByText('跟踪未保存')).toBeNull());
    await waitFor(() => expect(window.sessionStorage.getItem(
      BOOTSTRAP_DISPATCH_RECOVERY_STORAGE_KEY,
    )).toBeNull());
  });

  it('keeps an accepted build run clickable and non-retryable when tracking was not saved', async () => {
    const runUrl = 'https://github.com/acme-labs/mofu/actions/runs/771';
    const project: ProjectOverview = {
      project: 'mofu',
      displayName: 'Hachime',
      description: null,
      routingMode: 'history',
      indexFile: 'index.html',
      accessPolicy: 'public',
      liveDomain: null,
      liveUrl: null,
      iconUrl: 'https://assets.example.com/mofu.png',
      currentVersion: null,
      currentVersionDomain: null,
      currentVersionUrl: null,
      currentStatus: null,
      lastBuildVersion: null,
      lastBuildStatus: null,
      lastBuildAt: null,
    };
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url.endsWith('/releases/projects/mofu/dispatch-build') && init?.method === 'POST') {
        return Promise.resolve(new Response(JSON.stringify({
          code: 500,
          message: 'CI task persistence failed',
          data: {
            errorCode: 'DISPATCH_TASK_PERSISTENCE_FAILED',
            retryable: false,
            dispatchStatus: 'accepted',
            workflowRunId: '771',
            workflowUrl: runUrl,
          },
        }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }));
      }

      let data: unknown = [];
      if (url.endsWith('/releases/projects/overview')) data = [project];
      if (url.endsWith('/releases/projects/mofu/runtime')) data = null;
      if (url.endsWith('/releases/projects/mofu/runtime-settings')) data = null;
      if (url.endsWith('/releases/projects/mofu/rollout-policy')) data = null;
      return Promise.resolve(new Response(JSON.stringify({ code: 0, data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const openSpy = vi.spyOn(window, 'open').mockImplementation(() => null);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/projects/mofu']}>
          <App adminAuthRequired={false} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    const projectAvatar = await screen.findByRole('img', { name: 'Hachime 项目图标' });
    expect(projectAvatar.querySelector('img')?.getAttribute('src')).toBe('https://assets.example.com/mofu.png');
    expect(screen.getAllByRole('heading', { name: 'Hachime' })).toHaveLength(1);
    expect(screen.getByRole('link', { name: '打开 Hachime 仓库' }).getAttribute('href')).toBe(
      'https://github.com/acme-labs/mofu',
    );

    const opener = await screen.findByRole('button', { name: '构建首个版本' });
    opener.focus();
    const initialOverflow = document.body.style.overflow;
    fireEvent.click(opener);
    const cancel = within(screen.getByRole('dialog', { name: '构建新版本' })).getByRole('button', { name: '取消' });
    const confirm = screen.getByRole('button', { name: '确认构建' });
    expect(document.activeElement).toBe(cancel);
    fireEvent.keyDown(cancel, { key: 'Tab', shiftKey: true });
    expect(document.activeElement).toBe(confirm);
    fireEvent.keyDown(confirm, { key: 'Tab' });
    expect(document.activeElement).toBe(cancel);
    fireEvent.keyDown(cancel, { key: 'Escape' });
    expect(screen.queryByRole('dialog', { name: '构建新版本' })).toBeNull();
    expect(document.activeElement).toBe(opener);
    expect(document.body.style.overflow).toBe(initialOverflow);
    expect(fetchMock.mock.calls.filter(([input, init]) => (
      String(input).endsWith('/releases/projects/mofu/dispatch-build') && (init as RequestInit | undefined)?.method === 'POST'
    ))).toHaveLength(0);

    fireEvent.click(opener);
    fireEvent.click(screen.getByRole('button', { name: '确认构建' }));
    expect(document.body.style.overflow).toBe(initialOverflow);

    expect(await screen.findByText('GitHub 已启动构建')).toBeTruthy();
    expect(screen.getByText(/Hachime 未能保存这次运行的跟踪记录/)).toBeTruthy();
    expect(screen.queryByText('CI task persistence failed')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '在 GitHub 查看' }));
    expect(openSpy).toHaveBeenCalledWith(runUrl, '_blank', 'noopener,noreferrer');
    expect(window.sessionStorage.getItem(BUILD_DISPATCH_FEEDBACK_STORAGE_KEY)).toContain(runUrl);
    expect(window.sessionStorage.getItem(BUILD_DISPATCH_FEEDBACK_STORAGE_KEY)).toContain(
      '"trackingPersistenceFailed":true',
    );
    expect(fetchMock.mock.calls.filter(([input, init]) => (
      String(input).endsWith('/releases/projects/mofu/dispatch-build') &&
      (init as RequestInit | undefined)?.method === 'POST'
    ))).toHaveLength(1);
  });

  it('blocks a duplicate build for active release CI work but allows stale tasks', async () => {
    const project: ProjectOverview = {
      project: 'mofu',
      displayName: 'Hachime',
      description: null,
      routingMode: 'history',
      indexFile: 'index.html',
      accessPolicy: 'public',
      liveDomain: null,
      liveUrl: null,
      iconUrl: null,
      currentVersion: null,
      currentVersionDomain: null,
      currentVersionUrl: null,
      currentStatus: null,
      lastBuildVersion: null,
      lastBuildStatus: null,
      lastBuildAt: null,
    };
    const activeReleaseTask: CiTask = {
      id: 71,
      kind: 'release',
      project: 'mofu',
      releaseId: null,
      version: null,
      displayName: 'Hachime',
      repository: 'acme-labs/mofu',
      workflowRunId: '772',
      workflowUrl: 'https://github.com/acme-labs/mofu/actions/runs/772',
      status: 'in_progress',
      conclusion: null,
      createdAt: '2026-08-26T09:00:00.000Z',
      runStartedAt: '2026-08-26T09:00:02.000Z',
      completedAt: null,
      jobs: [{
        id: '501',
        name: 'Build and release',
        status: 'in_progress',
        conclusion: null,
        htmlUrl: 'https://github.com/acme-labs/mofu/actions/runs/772/job/501',
        steps: [
          { number: 1, name: '构建产物', status: 'completed', conclusion: 'success' },
          { number: 2, name: '上传产物', status: 'in_progress', conclusion: null },
        ],
      }],
    };
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      let data: unknown = [];
      if (url.endsWith('/releases/projects/overview')) data = [project];
      if (url.endsWith('/releases/projects/mofu/runtime')) data = null;
      if (url.endsWith('/releases/projects/mofu/runtime-settings')) data = null;
      if (url.endsWith('/releases/projects/mofu/rollout-policy')) data = null;
      if (url.endsWith('/ci/tasks/71')) data = activeReleaseTask;
      if (url.endsWith('/releases/projects/mofu/dispatch-build') && init?.method === 'POST') {
        data = {
          project: 'mofu',
          workflowRunId: 773,
          workflowUrl: 'https://github.com/acme-labs/mofu/actions/runs/773',
        };
      }
      return Promise.resolve(new Response(JSON.stringify({ code: 0, data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/projects/mofu']}>
          <App adminAuthRequired={false} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    fireEvent.click(await screen.findByRole('button', { name: '构建首个版本' }));
    act(() => queryClient.setQueryData(['ci-tasks'], [activeReleaseTask]));
    const activeBuildEntry = await screen.findByRole('button', { name: '正在执行' });
    expect(activeBuildEntry.hasAttribute('disabled')).toBe(true);

    const inlineActivity = await screen.findByRole('region', { name: 'CI/CD 过程' });
    expect(within(inlineActivity).getByText('Build and release')).toBeTruthy();
    expect(within(inlineActivity).getAllByText('上传产物')).not.toHaveLength(0);
    expect(within(inlineActivity).queryByRole('button', { name: '关闭 CI 执行记录' })).toBeNull();
    expect(within(inlineActivity).queryByRole('button', { name: '刷新 CI 执行记录' })).toBeNull();
    expect(within(inlineActivity).queryByText('查看所有项目')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: '确认构建' }));
    expect(await screen.findByRole('region', { name: 'CI/CD 过程' })).toBeTruthy();
    expect(screen.getByText(/已有构建任务正在执行，已显示 CI 执行记录/)).toBeTruthy();
    expect(fetchMock.mock.calls.filter(([input, init]) => (
      String(input).endsWith('/releases/projects/mofu/dispatch-build') &&
      (init as RequestInit | undefined)?.method === 'POST'
    ))).toHaveLength(0);

    fireEvent.click(screen.getByRole('button', { name: '关闭 CI 执行记录' }));
    act(() => queryClient.setQueryData(['ci-tasks'], [{
      ...activeReleaseTask,
      status: 'unknown',
      conclusion: 'stale',
    }]));
    const buildEntryAfterStale = await screen.findByRole('button', { name: '构建首个版本' });
    expect(buildEntryAfterStale.hasAttribute('disabled')).toBe(false);
    fireEvent.click(buildEntryAfterStale);
    fireEvent.click(screen.getByRole('button', { name: '确认构建' }));
    await waitFor(() => expect(fetchMock.mock.calls.filter(([input, init]) => (
      String(input).endsWith('/releases/projects/mofu/dispatch-build') &&
      (init as RequestInit | undefined)?.method === 'POST'
    ))).toHaveLength(1));
  });

  it('keeps an unresolved active Run selected instead of mixing it with the production version', async () => {
    const project: ProjectOverview = {
      project: 'mofu',
      displayName: 'Hachime',
      description: null,
      routingMode: 'history',
      indexFile: 'index.html',
      accessPolicy: 'public',
      liveDomain: 'hachime.example.com',
      liveUrl: 'https://hachime.example.com',
      iconUrl: null,
      currentVersion: 3,
      currentVersionDomain: 'mofu-v3.example.com',
      currentVersionUrl: 'https://mofu-v3.example.com',
      currentStatus: 'active',
      lastBuildVersion: 3,
      lastBuildStatus: 'active',
      lastBuildAt: '2026-01-03T10:00:00.000Z',
    };
    const productionBuild: ReleaseBuild = {
      id: 3,
      project: 'mofu',
      version: 3,
      status: 'active',
      createdAt: '2026-01-03T10:00:00.000Z',
      activatedAt: '2026-01-03T10:05:00.000Z',
      isCurrent: true,
    };
    const activeTask: CiTask = {
      id: 73,
      kind: 'release',
      project: 'mofu',
      releaseId: null,
      version: null,
      displayName: 'Hachime',
      repository: 'acme-labs/mofu',
      workflowRunId: '773',
      workflowUrl: 'https://github.com/acme-labs/mofu/actions/runs/773',
      status: 'in_progress',
      conclusion: null,
      createdAt: '2026-08-26T09:00:00.000Z',
      runStartedAt: '2026-08-26T09:00:02.000Z',
      completedAt: null,
      jobs: [],
    };
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request) => {
      const url = String(input);
      let data: unknown = [];
      if (url.endsWith('/releases/projects/overview')) data = [project];
      if (url.endsWith('/releases/projects/mofu/builds?limit=10')) data = [productionBuild];
      if (url.endsWith('/releases/projects/mofu/runtime')) {
        data = {
          project: 'mofu',
          version: 3,
          status: 'active',
          indexUrl: 'https://hachime.example.com/index.html',
          liveUrl: 'https://hachime.example.com',
          activatedAt: '2026-01-03T10:05:00.000Z',
        };
      }
      if (url.endsWith('/releases/projects/mofu/runtime-settings')) data = null;
      if (url.endsWith('/releases/projects/mofu/rollout-policy')) data = null;
      if (url.endsWith('/ci/tasks')) data = [activeTask];
      return Promise.resolve(new Response(JSON.stringify({ code: 0, data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/projects/mofu']}>
          <App adminAuthRequired={false} />
          <NavigationProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('region', { name: '版本分配中 构建详情' })).toBeTruthy();
    expect(screen.getByTestId('current-path').textContent).toBe('/projects/mofu');
    expect(screen.queryByRole('region', { name: 'v3 构建详情' })).toBeNull();
    expect(screen.getByRole('button', { name: /版本分配中.*Run #773/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it.each([
    { adminAuthRequired: true, entry: 'version' },
    { adminAuthRequired: false, entry: 'version' },
    { adminAuthRequired: true, entry: 'project' },
    { adminAuthRequired: true, entry: 'missing' },
  ])('loads the selected preview manifest only with administrator authentication ($adminAuthRequired, $entry)', async ({ adminAuthRequired, entry }) => {
    let finishCi!: () => void;
    const pendingCi = new Promise<void>(resolve => { finishCi = resolve; });
    const previewId = 'bf431bc7150123456789abcd';
    const candidate = {
      id: 4, project: 'sora', version: 4, status: 'uploaded', isCurrent: false,
      previewId, versionLabel: 'Dawn', createdAt: '2026-06-01T10:00:00Z', activatedAt: null,
      publicUrl: 'https://storage.example/fe-build/sora/4/', versionUrl: 'https://pv-' + previewId + '.example.com',
      deploySource: 'cli', buildInfo: { deploySource: 'cli', fileCount: 1, artifactDir: 'dist' },
    };
    const endpoint = '/api/v1/releases/projects/sora/builds/version/' + previewId;
    const fetchMock = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (entry === 'project' && url.endsWith('/ci/tasks')) await pendingCi;
      if (entry === 'missing' && url === endpoint + '/manifest') {
        return Response.json({ code: 404, message: 'Not found' }, { status: 404 });
      }
      let data: unknown = [];
      if (url.endsWith('/releases/projects/overview')) data = [{
        project: 'sora', displayName: 'Sora', currentVersion: 3, currentStatus: 'active',
        lastBuildVersion: 4, lastBuildStatus: 'uploaded',
      }];
      if (url.endsWith('/sora/builds?limit=10')) data = [candidate];
      if (url === endpoint) data = candidate;
      if (url === endpoint + '/manifest') data = { project: 'sora', previewId, files: ['index.html'] };
      if (url.endsWith('/sora/runtime')) data = { ...candidate, version: 3, status: 'active' };
      if (url.endsWith('/sora/runtime-settings') || url.endsWith('/sora/rollout-policy')) data = null;
      return Response.json({ code: 0, data });
    });
    vi.stubGlobal('fetch', fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[entry === 'project' ? '/projects/sora' : '/projects/sora/versions/' + previewId]}>
          <App adminAuthRequired={adminAuthRequired} />
          <NavigationProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    );
    const panel = within(await screen.findByRole('region', { name: 'Dawn 构建产物' }));
    if (entry === 'project') {
      expect(screen.getByTestId('current-path').textContent).toBe('/projects/sora');
      expect(panel.queryByText('逐项产物清单不可用')).toBeNull();
      expect(panel.getByText('正在读取产物清单')).toBeTruthy();
      expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/manifest'))).toBe(false);
      await act(async () => { finishCi(); });
      await waitFor(() => expect(screen.getByTestId('current-path').textContent).toBe('/projects/sora/versions/' + previewId));
    }
    if (entry === 'missing') {
      expect(await panel.findByText('未找到该版本的产物清单。')).toBeTruthy();
      expect(panel.getByText('逐项产物清单不可用')).toBeTruthy();
      expect(panel.getByRole('button', { name: '重新读取' })).toBeTruthy();
    } else if (adminAuthRequired) {
      expect(await panel.findByRole('button', { name: '复制路径 index.html' })).toBeTruthy();
      expect(panel.queryByRole('link', { name: /打开资源/ })).toBeNull();
    } else {
      expect(await panel.findByText('请先启用管理员认证，再查看产物清单。')).toBeTruthy();
      expect(panel.queryByRole('button', { name: '重新读取' })).toBeNull();
    }
    const requests = fetchMock.mock.calls.map(([url]) => String(url));
    expect(requests.filter(url => url.endsWith('/manifest'))).toEqual(adminAuthRequired ? [endpoint + '/manifest'] : []);
    expect(requests.some(url => url.includes('storage.example'))).toBe(false);
  });

  it('uses the selected GitLab candidate repository when the live release came from GitHub', async () => {
    const projectUrl = 'https://forge.example/team/apps/site';
    const gitCommit = 'deadbeef'.repeat(5);
    const candidate: ReleaseBuild = {
      id: 7, project: 'site', version: 7, status: 'uploaded', isCurrent: false,
      createdAt: '2026-06-01T10:00:00Z', activatedAt: null, deploySource: 'gitlab',
      buildInfo: {
        deploySource: 'gitlab', gitCommit, gitBranch: 'release',
        gitlab: { serverUrl: 'https://forge.example', repository: 'team/apps/site', projectUrl, pipelineId: '110' },
      },
    };
    const live: ReleaseBuild = {
      ...candidate, id: 6, version: 6, status: 'active', isCurrent: true, deploySource: 'github',
      buildInfo: { deploySource: 'github', repository: 'org/site' },
    };
    vi.stubGlobal('fetch', vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      let data: unknown = [];
      if (url.endsWith('/releases/projects/overview')) data = [{
        project: 'site', displayName: 'Site', currentVersion: 6, currentStatus: 'active',
        deploySource: 'github', lastBuildVersion: 7, lastBuildStatus: 'uploaded',
      }];
      if (url.endsWith('/site/builds?limit=10')) data = [candidate, live];
      if (url.endsWith('/site/builds/version/7')) data = candidate;
      if (url.endsWith('/site/runtime')) data = live;
      if (url.endsWith('/site/runtime-settings') || url.endsWith('/site/rollout-policy')) data = null;
      return new Response(JSON.stringify({ code: 0, data }), { headers: { 'Content-Type': 'application/json' } });
    }));
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/projects/site/versions/7']}><App adminAuthRequired={false} /></MemoryRouter>
      </QueryClientProvider>,
    );
    const link = await screen.findByRole('link', { name: '打开 Site 仓库' });
    expect(link.getAttribute('href')).toBe(projectUrl);
    expect(screen.getByRole('link', { name: 'deadbee' }).getAttribute('href')).toBe(projectUrl + '/-/commit/' + gitCommit);
    expect(screen.getByRole('link', { name: /流水线 #110/ }).getAttribute('href')).toBe(projectUrl + '/-/pipelines/110');
    expect(screen.queryByText('构建过程')).toBeNull();
  });

  it.each([
    { entry: '/projects/mofu', selectedVersion: 4, label: 'defaults to the latest build while keeping the older production version separate' },
    { entry: '/projects/mofu/versions/3', selectedVersion: 3, label: 'preserves an explicit older version deep link outside the recent build list' },
  ])('$label', async ({ entry, selectedVersion }) => {
    const project: ProjectOverview = {
      project: 'mofu',
      displayName: 'Hachime',
      description: null,
      routingMode: 'history',
      indexFile: 'index.html',
      accessPolicy: 'public',
      liveDomain: 'hachime.example.com',
      liveUrl: 'https://hachime.example.com',
      iconUrl: null,
      currentVersion: 3,
      currentVersionDomain: 'mofu-v3.example.com',
      currentVersionUrl: 'https://mofu-v3.example.com',
      currentStatus: 'active',
      lastBuildVersion: 4,
      lastBuildStatus: 'uploaded',
      lastBuildAt: '2026-01-04T10:00:00.000Z',
    };
    const build = {
      id: 3,
      project: 'mofu',
      version: 3,
      status: 'active' as const,
      versionUrl: 'https://mofu-v3.example.com',
      createdAt: '2026-01-03T10:00:00.000Z',
      activatedAt: '2026-01-03T10:05:00.000Z',
      isCurrent: true,
      buildInfo: { branch: 'main', commit: 'abcdef3' },
    };
    const candidateBuild = {
      id: 4,
      project: 'mofu',
      version: 4,
      status: 'uploaded' as const,
      versionUrl: 'https://mofu-v4.example.com',
      createdAt: '2026-01-04T10:00:00.000Z',
      activatedAt: null,
      isCurrent: false,
      buildInfo: { branch: 'main', commit: 'abcdef4' },
    };
    const versionTask: CiTask = {
      id: 93,
      kind: 'release',
      project: 'mofu',
      releaseId: 3,
      version: 3,
      displayName: 'Hachime',
      repository: 'acme-labs/Hachime 服务端',
      workflowRunId: '903',
      workflowUrl: 'https://github.com/acme-labs/Hachime 服务端/actions/runs/903',
      status: 'completed',
      conclusion: 'success',
      createdAt: '2026-01-03T10:00:00.000Z',
      runStartedAt: '2026-01-03T10:00:02.000Z',
      completedAt: '2026-01-03T10:04:00.000Z',
      jobs: [],
    };
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request) => {
      const url = String(input);
      let data: unknown = [];
      if (url.endsWith('/releases/projects/overview')) data = [project];
      if (url.endsWith('/releases/projects/mofu/builds?limit=10')) data = [candidateBuild];
      if (url.endsWith('/releases/projects/mofu/builds/version/3')) data = build;
      if (url.endsWith('/releases/projects/mofu/builds/version/4')) data = candidateBuild;
      if (url.endsWith('/releases/projects/mofu/runtime')) {
        data = {
          project: 'mofu',
          version: 3,
          status: 'active',
          indexUrl: 'https://hachime.example.com/index.html',
          liveUrl: 'https://hachime.example.com',
          activatedAt: '2026-01-03T10:05:00.000Z',
        };
      }
      if (url.endsWith('/releases/projects/mofu/runtime-settings')) data = null;
      if (url.endsWith('/releases/projects/mofu/rollout-policy')) data = null;
      if (url.includes('/ci/tasks?project=mofu&kind=release&version=3')) data = [versionTask];
      if (url.includes('/ci/tasks?project=mofu&kind=release&version=4')) data = [{
        ...versionTask, id: 94, releaseId: 4, version: 4, workflowRunId: '904',
        workflowUrl: 'https://github.com/acme-labs/Hachime 服务端/actions/runs/904',
      }];
      const response = new Response(JSON.stringify({ code: 0, data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      });
      if (
        url.endsWith('/releases/projects/overview') ||
        url.endsWith('/releases/projects/mofu/builds?limit=10') ||
        url.endsWith('/releases/projects/mofu/runtime')
      ) {
        return new Promise<Response>((resolve) => window.setTimeout(() => resolve(response), 25));
      }
      return Promise.resolve(response);
    });
    vi.stubGlobal('fetch', fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    queryClient.setQueryData(['project-overviews'], [{
      ...project,
      currentVersion: 2,
      currentVersionDomain: 'mofu-v2.example.com',
      currentVersionUrl: 'https://mofu-v2.example.com',
    }], { updatedAt: 1 });
    queryClient.setQueryData(['project-builds', 'mofu'], [{
      ...build,
      id: 2,
      version: 2,
      versionUrl: 'https://mofu-v2.example.com',
    }], { updatedAt: 1 });
    queryClient.setQueryData(['project-runtime', 'mofu'], {
      project: 'mofu',
      version: 2,
      status: 'active',
      indexUrl: 'https://hachime.example.com/index.html',
      liveUrl: 'https://hachime.example.com',
      activatedAt: '2026-01-02T10:05:00.000Z',
    }, { updatedAt: 1 });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter
          initialEntries={[
            '/projects',
            entry,
          ]}
          initialIndex={1}
        >
          <App adminAuthRequired={false} />
          <NavigationProbe />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('region', { name: 'CI/CD 过程' })).toBeTruthy();
    await waitFor(() => expect(screen.getByTestId('current-path').textContent).toBe(`/projects/mofu/versions/${selectedVersion}`));
    expect(await within(screen.getByRole('region', { name: 'CI/CD 过程' })).findByText(`Run #90${selectedVersion}`, { selector: 'summary span' })).toBeTruthy();
    expect(screen.getByRole('region', { name: `v${selectedVersion} 构建详情` })).toBeTruthy();
    expect(screen.queryByRole('region', { name: `v${selectedVersion === 3 ? 4 : 3} 构建详情` })).toBeNull();
    if (selectedVersion === 3) {
      expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith('/builds/version/3'))).toBe(true);
    }
    expect(screen.queryByRole('button', { name: '查看版本 v3 CI 步骤' })).toBeNull();
    expect(screen.queryByText('读取该版本的独立活动')).toBeNull();

    const refreshButton = screen.getByRole('button', { name: '刷新数据' });
    await waitFor(() => expect(refreshButton.hasAttribute('disabled')).toBe(false));
    const versionCiRequestCount = fetchMock.mock.calls.filter(([input]) => (
      String(input).includes(`/ci/tasks?project=mofu&kind=release&version=${selectedVersion}`)
    )).length;
    fireEvent.click(refreshButton);
    await waitFor(() => expect(fetchMock.mock.calls.filter(([input]) => (
      String(input).includes(`/ci/tasks?project=mofu&kind=release&version=${selectedVersion}`)
    )).length).toBeGreaterThan(versionCiRequestCount));

    fireEvent.click(screen.getByRole('button', { name: '模拟系统返回' }));
    await waitFor(() => expect(screen.queryByRole('region', { name: 'CI/CD 过程' })).toBeNull());
    await waitFor(() => expect(screen.getByTestId('current-path').textContent).toBe('/projects'));
    expect(screen.queryByRole('button', { name: '查看版本 v3 CI 步骤' })).toBeNull();
  });

  it('keeps candidate rollout controls in project settings', async () => {
    const project: ProjectOverview = {
      project: 'mofu',
      displayName: 'Hachime',
      description: null,
      routingMode: 'history',
      indexFile: 'index.html',
      accessPolicy: 'public',
      liveDomain: 'hachime.example.com',
      liveUrl: 'https://hachime.example.com',
      iconUrl: null,
      currentVersion: 11,
      currentVersionDomain: 'mofu-v11.example.com',
      currentVersionUrl: 'https://mofu-v11.example.com',
      currentStatus: 'active',
      lastBuildVersion: 12,
      lastBuildStatus: 'uploaded',
      lastBuildAt: '2026-08-23T00:00:00.000Z',
    };
    const builds: ReleaseBuild[] = [
      {
        id: 12,
        project: 'mofu',
        version: 12,
        status: 'uploaded',
        createdAt: '2026-08-23T00:00:00.000Z',
        activatedAt: null,
        isCurrent: false,
        versionUrl: 'https://mofu-v12.example.com',
      },
      {
        id: 11,
        project: 'mofu',
        version: 11,
        status: 'active',
        createdAt: '2026-08-22T00:00:00.000Z',
        activatedAt: '2026-08-22T00:05:00.000Z',
        isCurrent: true,
      },
    ];
    const policy: ProjectReleasePolicy = {
      project: 'mofu',
      buildMode: 'stage',
      enabled: true,
      revision: 7,
      candidateBuildId: 12,
      rules: {
        schemaVersion: 1,
        groups: [{
          id: 'preview-link',
          name: '内部预览',
          enabled: true,
          match: 'all',
          action: 'candidate',
          conditions: [{ source: 'query', key: 'preview', operator: 'equals', value: 'yes' }],
        }],
      },
    };
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request) => {
      const url = String(input);
      let data: unknown = [];
      if (url.endsWith('/releases/projects/overview')) data = [project];
      if (url.endsWith('/releases/projects/mofu/builds?limit=10')) data = builds;
      if (url.endsWith('/releases/projects/mofu/runtime')) data = null;
      if (url.endsWith('/releases/projects/mofu/runtime-settings')) data = null;
      if (url.endsWith('/releases/projects/mofu/rollout-policy')) data = policy;
      return Promise.resolve(new Response(JSON.stringify({ code: 0, data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/projects/mofu/settings/release']}>
          <App adminAuthRequired={false} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('heading', { name: '灰度发布' })).toBeTruthy();
    expect(screen.getByText('线上 v11')).toBeTruthy();
    expect(screen.getByText('候选 v12')).toBeTruthy();
    expect(fetchMock.mock.calls.some(([input]) => (
      String(input).endsWith('/releases/projects/mofu/builds?limit=10')
    ))).toBe(true);
    expect(fetchMock.mock.calls.some(([input]) => (
      String(input).endsWith('/releases/projects/mofu/rollout-policy')
    ))).toBe(true);
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(5));
    for (const unusedPath of [
      '/releases/projects/mofu/runtime',
      '/releases/projects/mofu/runtime-settings',
      '/releases/projects/mofu/domain-bindings',
      '/releases/projects/mofu/scripts',
      '/script-library',
    ]) {
      expect(fetchMock.mock.calls.some(([input]) => String(input).endsWith(unusedPath))).toBe(false);
    }
  });

  it('keeps the settings shell visible while a newly selected section loads', async () => {
    const project: ProjectOverview = {
      project: 'mofu',
      displayName: 'Hachime',
      description: null,
      routingMode: 'history',
      indexFile: 'index.html',
      accessPolicy: 'public',
      liveDomain: 'hachime.example.com',
      liveUrl: 'https://hachime.example.com',
      iconUrl: null,
      currentVersion: 11,
      currentVersionDomain: 'mofu-v11.example.com',
      currentVersionUrl: 'https://mofu-v11.example.com',
      currentStatus: 'active',
      lastBuildVersion: 12,
      lastBuildStatus: 'uploaded',
      lastBuildAt: '2026-08-23T00:00:00.000Z',
    };
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request) => {
      const url = String(input);
      if (
        url.endsWith('/releases/projects/mofu/builds?limit=10') ||
        url.endsWith('/releases/projects/mofu/rollout-policy')
      ) {
        return new Promise<Response>(() => {});
      }

      let data: unknown = [];
      if (url.endsWith('/releases/projects/overview')) data = [project];
      if (url.endsWith('/releases/projects/mofu/runtime-settings')) {
        data = {
          routingMode: 'history',
          indexFile: 'index.html',
          assetPrefixes: [],
          accessPolicy: 'public',
          displayName: 'Hachime',
          description: null,
        };
      }
      return Promise.resolve(new Response(JSON.stringify({ code: 0, data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={['/projects/mofu/settings/runtime']}>
          <App adminAuthRequired={false} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('heading', { name: '访问与运行' })).toBeTruthy();
    fireEvent.click(screen.getAllByRole('button', { name: '发布策略' })[0]);

    expect((await screen.findByRole('status')).textContent).toContain('正在加载项目设置…');
    expect(screen.getAllByRole('button', { name: '发布策略' })).toHaveLength(2);
    expect(screen.getByRole('heading', { name: '项目设置' })).toBeTruthy();
  });

  it.each([
    {
      section: 'runtime',
      label: '访问与运行',
      failingPath: '/releases/projects/mofu/runtime-settings',
      forbiddenSelector: '[name="domain-binding-host"], [name="project-display-name"], button[aria-label="访问策略"]',
    },
    {
      section: 'release',
      label: '发布策略',
      failingPath: '/releases/projects/mofu/builds?limit=10',
      forbiddenSelector: '[aria-label="灰度发布"]',
    },
    {
      section: 'domains',
      label: '域名',
      failingPath: '/releases/projects/mofu/domain-bindings',
      forbiddenSelector: '[name="domain-binding-host"]',
    },
    {
      section: 'scripts',
      label: '脚本',
      failingPath: '/releases/projects/mofu/scripts',
      forbiddenSelector: 'button',
    },
    {
      section: 'info',
      label: '项目信息',
      failingPath: '/releases/projects/mofu/runtime-settings',
      forbiddenSelector: '[name="project-display-name"]',
    },
  ])('fails closed when $label data cannot be read', async ({
    section,
    label,
    failingPath,
    forbiddenSelector,
  }) => {
    const project: ProjectOverview = {
      project: 'mofu',
      displayName: 'Existing Hachime',
      description: 'Existing project description',
      routingMode: 'hash',
      indexFile: 'app.html',
      accessPolicy: 'passcode',
      liveDomain: 'hachime.example.com',
      liveUrl: 'https://hachime.example.com',
      iconUrl: null,
      currentVersion: 1,
      currentVersionDomain: 'mofu-v1.example.com',
      currentVersionUrl: 'https://mofu-v1.example.com',
      currentStatus: 'active',
      lastBuildVersion: 1,
      lastBuildStatus: 'active',
      lastBuildAt: '2026-08-23T00:00:00.000Z',
    };
    const policy: ProjectReleasePolicy = {
      project: 'mofu',
      buildMode: 'immediate',
      enabled: false,
      revision: 1,
      candidateBuildId: null,
      rules: { schemaVersion: 1, groups: [] },
    };
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request) => {
      const url = String(input);
      if (url.endsWith(failingPath)) {
        return Promise.resolve(new Response(JSON.stringify({
          code: 500,
          message: `${label}读取失败`,
          data: null,
        }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }));
      }

      let data: unknown = [];
      if (url.endsWith('/releases/projects/overview')) data = [project];
      if (url.endsWith('/releases/projects/mofu/runtime')) {
        data = {
          project: 'mofu',
          version: 1,
          status: 'active',
          indexUrl: 'https://hachime.example.com/index.html',
          activatedAt: '2026-08-23T00:00:00.000Z',
        };
      }
      if (url.endsWith('/releases/projects/mofu/runtime-settings')) {
        data = {
          routingMode: 'hash',
          indexFile: 'app.html',
          assetPrefixes: [],
          accessPolicy: 'passcode',
          displayName: 'Existing Hachime',
          description: 'Existing project description',
        };
      }
      if (url.endsWith('/releases/projects/mofu/builds?limit=10')) data = [];
      if (url.endsWith('/releases/projects/mofu/domain-bindings')) data = [];
      if (url.endsWith('/releases/projects/mofu/scripts')) data = [];
      if (url.endsWith('/script-library')) data = [];
      if (url.endsWith('/releases/projects/mofu/rollout-policy')) data = policy;
      if (url.endsWith('/ci/tasks')) data = [];
      return Promise.resolve(new Response(JSON.stringify({ code: 0, data }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });

    const view = render(
      <QueryClientProvider client={queryClient}>
        <MemoryRouter initialEntries={[`/projects/mofu/settings/${section}`]}>
          <App adminAuthRequired={false} />
        </MemoryRouter>
      </QueryClientProvider>,
    );

    expect(await screen.findByRole('heading', { name: `${label}加载失败` })).toBeTruthy();
    const failurePanel = screen.getByRole('heading', { name: `${label}加载失败` }).parentElement;
    expect(failurePanel?.textContent).toContain(`${label}读取失败`);
    if (section === 'scripts') {
      expect(within(failurePanel!).queryByRole('button', { name: '添加脚本' })).toBeNull();
    } else {
      expect(view.container.querySelector(forbiddenSelector)).toBeNull();
    }

    const requestCount = fetchMock.mock.calls.filter(([input]) => String(input).endsWith(failingPath)).length;
    fireEvent.click(within(failurePanel!).getByRole('button', { name: '重试' }));
    await waitFor(() => expect(
      fetchMock.mock.calls.filter(([input]) => String(input).endsWith(failingPath)).length,
    ).toBeGreaterThan(requestCount));
    expect(fetchMock.mock.calls.some(([, init]) => (
      init && typeof init === 'object' && 'method' in init && init.method !== undefined
    ))).toBe(false);
  });
});


describe('App analytics routing', () => {
  function mockAnalyticsRoutes() {
    const project: ProjectOverview = {
      project: 'lumen', displayName: 'Lumen', description: null, routingMode: 'history',
      indexFile: 'index.html', accessPolicy: 'public', liveDomain: null, liveUrl: null,
      iconUrl: null, currentVersion: null, currentVersionDomain: null, currentVersionUrl: null,
      currentStatus: null, lastBuildVersion: null, lastBuildStatus: null, lastBuildAt: null,
    };
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request) => {
      const url = String(input);
      let data: unknown = [];
      if (url.endsWith('/releases/projects/overview')) data = [project];
      if (url.endsWith('/runtime') || url.endsWith('/runtime-settings') || url.endsWith('/rollout-policy')) data = null;
      if (url.includes('/analytics/browsers')) {
        const { from, to, ...filters } = parseAnalyticsSearch(new URL(url, 'https://lumen.test').search);
        const directory = browserDirectoryFixture(3, { from, to, ...filters });
        for (const row of directory.browsers) { row.projects = [filters.project || 'lumen']; row.recentVisit.project = filters.project || 'lumen'; }
        data = directory;
      }
      if (url.includes('/analytics/dashboard')) {
        const { from, to, ...filters } = parseAnalyticsSearch(new URL(url, 'https://lumen.test').search);
        data = dashboardFixture({ range: { from, to }, filters });
      }
      return Promise.resolve(new Response(JSON.stringify({ code: 0, data }), { headers: { 'Content-Type': 'application/json' } }));
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }
  function mount(path: string) {
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><MemoryRouter initialEntries={[path]}><App adminAuthRequired={false} /><NavigationProbe /></MemoryRouter></QueryClientProvider>);
  }

  it('opens project statistics inside the project workspace tabs', async () => {
    const fetchMock = mockAnalyticsRoutes();
    mount('/projects/lumen');
    const nav = await screen.findByRole('navigation', { name: '项目功能导航' });
    fireEvent.click(within(nav).getByRole('button', { name: '统计' }));
    await waitFor(() => expect(screen.getByTestId('current-path').textContent).toBe('/projects/lumen/analytics'));
    expect(await screen.findByRole('heading', { name: 'Lumen 的访问统计' })).toBeTruthy();
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/analytics/dashboard?') && String(url).includes('project=lumen'))).toBe(true));
  });

  it('preserves a shared global analytics query rather than falling back to the selected project', async () => {
    const fetchMock = mockAnalyticsRoutes();
    mount('/analytics?project=archived-project&country=CN&path=%2Fdocs');
    expect(await screen.findByRole('heading', { name: 'archived-project 的访问统计' })).toBeTruthy();
    await waitFor(() => expect(fetchMock.mock.calls.some(([url]) => String(url).includes('/analytics/dashboard?') && String(url).includes('project=archived-project') && String(url).includes('country=CN') && String(url).includes('path=%2Fdocs'))).toBe(true));
    expect(screen.getByTestId('current-path').textContent).toBe('/analytics');
    expect(screen.getByTestId('current-search').textContent).toBe('?project=archived-project&country=CN&path=%2Fdocs');
    expect(screen.getByRole('combobox', { name: '筛选项目' }).getAttribute('aria-label')).toBe('筛选项目');
    expect(screen.getByRole('button', { name: '移除页面筛选' })).toBeTruthy();
  });
});

describe('App history and draft navigation', () => {
  const runtimeSettings: ProjectRuntimeSettings = {
    routingMode: 'history', indexFile: 'index.html', assetPrefixes: ['/assets/'],
    accessPolicy: 'public', displayName: 'Hachime', description: null,
  };
  function project(name: string, overrides: Partial<ProjectOverview> = {}): ProjectOverview {
    return {
      project: name.toLowerCase().replaceAll(' ', '-'), displayName: name, description: null,
      routingMode: 'history', indexFile: 'index.html', accessPolicy: 'public',
      liveDomain: null, liveUrl: null, iconUrl: null, currentVersion: null,
      currentVersionDomain: null, currentVersionUrl: null, currentStatus: null,
      lastBuildVersion: null, lastBuildStatus: null, lastBuildAt: null, ...overrides,
    };
  }
  function mockProjectRoutes(projects: ProjectOverview[], builds: ReleaseBuild[] = []) {
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request) => {
      const url = String(input);
      let data: unknown = [];
      if (url.endsWith('/releases/projects/overview')) data = projects;
      if (url.endsWith('/runtime') || url.endsWith('/rollout-policy')) data = null;
      if (url.endsWith('/runtime-settings')) data = runtimeSettings;
      if (url.endsWith('/builds?limit=10')) data = builds;
      if (url.includes('/builds/version/')) data = builds.find(build => url.endsWith(`/version/${build.version}`) || (build.previewId && url.endsWith(`/version/${build.previewId}`))) ?? null;
      return Promise.resolve(new Response(JSON.stringify({ code: 0, data }), { headers: { 'Content-Type': 'application/json' } }));
    });
    vi.stubGlobal('fetch', fetchMock);
    return fetchMock;
  }
  function mount(entries: string[], queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } })) {
    const router = createMemoryRouter([{ path: '*', element: <><App adminAuthRequired={false} /><NavigationProbe /></> }], {
      initialEntries: entries, initialIndex: entries.length - 1,
    });
    render(<QueryClientProvider client={queryClient}><RouterProvider router={router} /></QueryClientProvider>);
    return router;
  }

  it('keeps release status unknown on a cold load and visible during a background refetch', async () => {
    const version = { id: 4, project: 'sora', version: 4, versionLabel: 'Blue', previewId: 'b'.repeat(24),
      status: 'active', createdAt: '2026-10-15T00:00:00Z', isCurrent: true } as ReleaseBuild;
    const routes = mockProjectRoutes([project('Sora', { currentVersion: 4, currentStatus: 'active' })], [version]);
    let finish!: () => void;
    let network = new Promise<void>(resolve => { finish = resolve; });
    vi.stubGlobal('fetch', async (input: string | URL | Request) => {
      await network;
      return routes(input);
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mount(['/projects/sora/versions/' + version.previewId], client);
    const summary = () => screen.getByRole('region', { name: '项目发布摘要' });
    expect(summary().textContent).not.toMatch(/未上线|还没有线上版本/);
    expect(summary().getAttribute('aria-busy')).toBe('true');
    await act(async () => { finish(); });
    await waitFor(() => expect(within(summary()).getByText('Blue')).toBeTruthy());

    network = new Promise<void>(resolve => { finish = resolve; });
    let refreshed!: Promise<void>;
    await act(async () => { refreshed = client.refetchQueries({ queryKey: ['project-runtime', 'sora'] }); });
    expect(client.isFetching({ queryKey: ['project-runtime', 'sora'] })).toBe(1);
    expect(within(summary()).getByText('Blue')).toBeTruthy();
    expect(summary().getAttribute('aria-busy')).not.toBe('true');
    await act(async () => { finish(); await refreshed; });
  });

  it('loads only the gate design on its own settings route and protects a modified draft', async () => {
    const fetchMock = vi.fn(async (path: string) => {
      const data = path.endsWith('/overview') ? [project('Sora')] : path.endsWith('/gate-brand') ? { brand: null } : [];
      return Response.json({ code: 0, data });
    });
    vi.stubGlobal('fetch', fetchMock);
    const router = createMemoryRouter([{ path: '*', element: <App adminAuthRequired /> }], {
      initialEntries: ['/projects/sora/settings/gate'],
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
    fireEvent.change(await screen.findByRole('textbox', { name: '中文标题' }), { target: { value: '保留草稿' } });
    expect(fetchMock.mock.calls.some(([url]) => url.endsWith('/runtime-settings'))).toBe(false);
    expect(fetchMock.mock.calls.filter(([url]) => url.endsWith('/gate-brand'))).toHaveLength(1);
    fireEvent.click(screen.getAllByRole('button', { name: '项目信息' })[0]);
    expect(await screen.findByRole('alertdialog')).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: '继续编辑' }));
    expect(screen.getByRole('textbox', { name: '中文标题' })).toHaveProperty('value', '保留草稿');
    expect(router.state.location.pathname).toBe('/projects/sora/settings/gate');
  });

  it('reuses project-scoped SSO settings and only reads environment ownership for declared children', async () => {
    const child = project('Demo Stg', { isEnvironment: true });
    const ordinary = project('Docs Stg');
    const fetchMock = vi.fn(async (path: string) => {
      const data = path.endsWith('/overview') ? [child, ordinary]
        : path.endsWith('/demo-stg/gate-brand') ? { brand: null, sso: 'required' }
        : path.endsWith('/docs-stg/gate-brand') ? { brand: null, sso: 'off' }
        : path.endsWith('/environments') ? { parentProject: 'demo', environment: { project: 'demo-stg', label: 'stg' }, environments: [] }
        : path.endsWith('/runtime-settings') ? { ...runtimeSettings, accessPolicy: path.includes('demo-stg') ? 'passcode' : 'public' } : [];
      return Response.json({ code: 0, data });
    });
    vi.stubGlobal('fetch', fetchMock);
    const router = createMemoryRouter([{ path: '*', element: <App adminAuthRequired /> }], {
      initialEntries: ['/projects/demo-stg/settings/runtime'],
    });
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    render(<QueryClientProvider client={client}><RouterProvider router={router} /></QueryClientProvider>);
    expect(await screen.findByRole('link', { name: '返回生产项目 demo' })).toBeTruthy();
    expect(screen.getByLabelText('站点访问要求').textContent).toContain('环境授权组织登录实例共享口令');
    await act(() => router.navigate('/projects/demo-stg/settings/gate'));
    await screen.findByRole('textbox', { name: '中文标题' });
    expect(fetchMock.mock.calls.filter(([path]) => path.endsWith('/gate-brand'))).toHaveLength(1);
    await act(() => router.navigate('/projects/docs-stg/settings/runtime'));
    expect(await screen.findByText('无需登录或口令')).toBeTruthy();
    expect(screen.queryByText('环境授权')).toBeNull();
    expect(screen.queryByText('组织登录')).toBeNull();
    expect(fetchMock.mock.calls.filter(([path]) => path.endsWith('/environments'))).toHaveLength(1);
  });

  it('keeps sign-in design unavailable in instances with admin authentication disabled', async () => {
    const fetchMock = mockProjectRoutes([project('Sora')]);
    mount(['/projects/sora/settings/gate']);
    await screen.findByText(/请先启用管理员认证/);
    expect(fetchMock.mock.calls.some(([url]) => String(url).endsWith('/gate-brand'))).toBe(false);
  });

  it('retries only the failed resource without losing the project workspace', async () => {
    const routes = mockProjectRoutes([project('Preview')]);
    let attempts = 0;
    vi.stubGlobal('fetch', vi.fn((input: string | URL | Request) => {
      if (String(input).endsWith('/runtime-settings') && attempts++ === 0) {
        return Promise.resolve(Response.json({ code: 503, message: '设置服务暂时不可用' }, { status: 503 }));
      }
      return routes(input);
    }));
    mount(['/projects/preview']);
    const retry = await screen.findByRole('button', { name: '重试失败项' });
    expect(screen.getByText(/项目设置加载失败/)).toBeTruthy();
    expect(screen.getByRole('heading', { name: '版本时间线' })).toBeTruthy();
    const before = routes.mock.calls.filter(([path]) => String(path).endsWith('/builds?limit=10')).length;
    fireEvent.click(retry);
    await waitFor(() => expect(screen.queryByRole('button', { name: '重试失败项' })).toBeNull());
    expect(attempts).toBe(2);
    expect(routes.mock.calls.filter(([path]) => String(path).endsWith('/builds?limit=10'))).toHaveLength(before);
  });

  it('finds a project by hostname and clears all filters in one navigation', async () => {
    mockProjectRoutes([project('Preview', { liveUrl: 'https://docs.example.com/' }), project('Other')]);
    const search = '?q=docs.example&status=attention&sort=name';
    const router = mount(['/projects' + search]);
    expect(await screen.findByRole('button', { name: '打开项目 Preview' })).toBeTruthy();
    expect(screen.queryByRole('button', { name: '打开项目 Other' })).toBeNull();
    fireEvent.click(within(screen.getByRole('group', { name: '筛选项目状态' })).getByRole('button', { name: /已下线/ }));
    const clear = await screen.findByRole('button', { name: '清除筛选' });
    const filtered = router.state.location.search;
    fireEvent.click(clear);
    await waitFor(() => expect(router.state.location.search).toBe('?sort=name'));
    fireEvent.click(screen.getByText('模拟系统返回'));
    await waitFor(() => expect(router.state.location.search).toBe(filtered));
  });

  it.each(['模拟系统返回', '返回项目列表'])('restores the shared project query, status, sort and page with %s', async (returnAction) => {
    const projects = Array.from({ length: 12 }, (_, index) => project(`Preview ${String(index + 1).padStart(2, '0')}`));
    projects.push(project('Preview Healthy', { currentVersion: 1, currentStatus: 'active', lastBuildStatus: 'active' }), project('Unrelated'));
    mockProjectRoutes(projects);
    const search = '?q=Preview&status=attention&sort=name&page=2';
    const router = mount([`/projects${search}`]);
    expect(await screen.findByRole('button', { name: '打开项目 Preview 11' })).toBeTruthy();
    expect(screen.getByText('共 12 个匹配项目 · 第 2 / 2 页')).toBeTruthy();
    expect(screen.queryByRole('button', { name: '打开项目 Preview 01' })).toBeNull();
    expect(screen.queryByRole('button', { name: '打开项目 Preview Healthy' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: '打开项目 Preview 11' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/preview-11'));
    expect(await screen.findByRole('navigation', { name: '项目功能导航' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: returnAction }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'));
    expect(router.state.location.search).toBe(search);
    expect(await screen.findByRole('button', { name: '打开项目 Preview 11' })).toBeTruthy();
    expect(screen.getByText('共 12 个匹配项目 · 第 2 / 2 页')).toBeTruthy();
    expect((screen.getByPlaceholderText('搜索项目名称、标识或说明') as HTMLInputElement).value).toBe('Preview');
    expect((screen.getByRole('combobox', { name: '项目排序' }) as HTMLSelectElement).value).toBe('name');
    expect(within(screen.getByRole('group', { name: '筛选项目状态' })).getByRole('button', { name: /需关注/ }).getAttribute('aria-pressed')).toBe('true');
  });

  it('navigates by public preview ID while keeping numeric CI filters and release actions', async () => {
    const newest = 'fedcba9876543210fedcba98';
    const older = '012345678901234567890123';
    const builds: ReleaseBuild[] = [
      { id: 2485, project: 'sora', version: 42, versionLabel: 'v2.7.0', previewId: newest, status: 'active', createdAt: '2026-10-15T00:00:00Z', activatedAt: null, isCurrent: true },
      { id: 2469, project: 'sora', version: 38, versionLabel: 'abcdef1', previewId: older, status: 'uploaded', createdAt: '2026-10-14T00:00:00Z', activatedAt: '2026-10-14T01:00:00Z', isCurrent: false },
    ];
    const routes = mockProjectRoutes([project('Sora', { currentVersion: 42, currentVersionLabel: 'v2.7.0', currentStatus: 'active' })], builds);
    const router = mount(['/projects/sora']);
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/sora/versions/' + newest));
    expect(await screen.findByRole('region', { name: 'v2.7.0 构建详情' })).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /^abcdef1/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/sora/versions/' + older));
    const detail = await screen.findByRole('region', { name: 'abcdef1 构建详情' });
    expect(routes.mock.calls.some(([url]) => String(url).endsWith('/builds/version/' + older))).toBe(true);
    expect(routes.mock.calls.some(([url]) => String(url).includes('kind=release&version=38'))).toBe(true);
    expect(document.body.textContent).not.toMatch(/v42|v38|2485|2469/);
    fireEvent.click(within(detail).getByRole('button', { name: '回滚到 abcdef1' }));
    expect(screen.getByRole('heading', { name: '回滚到 abcdef1' })).toBeTruthy();
  });

  it.each(['runtime', 'policy'])('names the rollout scope and stops an outdated switch confirmation after a %s refresh', async (source) => {
    const previewId = 'd'.repeat(24);
    const target = { id: 42, project: 'demo-stg', version: 2, versionLabel: 'spring', previewId, legacyPreview: false,
      status: 'uploaded' as const, createdAt: '2026-10-15T00:00:00Z', activatedAt: null, isCurrent: false };
    const routes = mockProjectRoutes([project('Demo Stg', { isEnvironment: true, currentVersion: 1, currentStatus: 'active' })], [target]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const key = ['project-rollout-policy', 'demo-stg'];
    mount(['/projects/demo-stg/versions/' + previewId], client);
    await screen.findByRole('button', { name: '全量发布 spring' });
    const policy = { project: 'demo-stg', revision: 4, enabled: true, candidateBuildId: 42, candidateBuild: target,
      stableBuild: { id: 28, version: 1, status: 'active', isCurrent: true } };
    await act(async () => { client.setQueryData(key, policy); });
    await screen.findByRole('button', { name: '管理当前灰度' });
    fireEvent.click(screen.getByRole('button', { name: '全量发布 spring' }));
    const confirm = within(screen.getByRole('dialog', { name: '全量发布 spring' }));
    expect(confirm.getByText(/仅切换私密环境 demo-stg/)).toBeTruthy();
    expect(confirm.getByText(/正在进行的灰度会立即结束/)).toBeTruthy();
    expect(confirm.getByRole('button', { name: '确认全量发布' })).toHaveProperty('disabled', false);
    await act(async () => {
      if (source === 'runtime') client.setQueryData(['project-runtime', 'demo-stg'], { project: 'demo-stg', version: 3, status: 'active' });
      else client.setQueryData(key, { ...policy, revision: 5, enabled: false });
    });
    expect(await confirm.findByRole('alert')).toHaveProperty('textContent', expect.stringContaining('发布状态已变化'));
    const button = confirm.getByRole('button', { name: '确认全量发布' });
    expect(button).toHaveProperty('disabled', true);
    fireEvent.click(button);
    expect(routes.mock.calls.some(([url]) => /\/(activate|promote)$/.test(String(url)))).toBe(false);
  });

  it.each([null, { id: 28, version: 1 }])('binds direct activation to the live build and policy shown at confirmation', async stableBuild => {
    const target = { id: 42, project: 'site', version: 2, versionLabel: 'spring', previewId: 'd'.repeat(24),
      legacyPreview: false, status: 'uploaded' as const, createdAt: '2026-10-15T00:00:00Z', activatedAt: null, isCurrent: false };
    const routes = mockProjectRoutes([project('Site', {
      currentVersion: stableBuild?.version ?? null, currentStatus: stableBuild ? 'active' : null,
    })], [target]);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mount(['/projects/site/versions/' + target.previewId], client);
    await screen.findByRole('button', { name: '全量发布 spring' });
    await act(async () => { client.setQueryData(['project-rollout-policy', 'site'],
      { project: 'site', buildMode: 'stage', revision: 4, enabled: false, candidateBuildId: null, stableBuild }); });
    // The release button exists before the page has observed the policy.
    await screen.findByText('候选发布');
    fireEvent.click(screen.getByRole('button', { name: '全量发布 spring' }));
    fireEvent.click(screen.getByRole('button', { name: '确认全量发布' }));
    const writes = routes.mock.calls.filter(([url]) => String(url).endsWith('/builds/42/activate'));
    expect(writes).toHaveLength(1);
    expect(JSON.parse(writes[0][1].body)).toEqual({ expectedCurrentBuildId: stableBuild?.id ?? null, expectedRevision: 4 });
  });

  it('keeps list return context through automatic version selection, another build and project settings', async () => {
    const builds = [2, 1].map(version => ({ id: version, project: 'preview', version, status: 'uploaded', createdAt: '2026-10-15T00:00:00Z', isCurrent: false } as ReleaseBuild));
    mockProjectRoutes([project('Preview')], builds);
    const router = mount(['/projects?q=Preview&status=attention&sort=name']);
    fireEvent.click(await screen.findByRole('button', { name: '打开项目 Preview' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/preview/versions/2'));
    fireEvent.click(screen.getByRole('button', { name: /^v1已上传/ }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/preview/versions/1'));
    fireEvent.click(screen.getByRole('button', { name: '项目设置' }));
    await screen.findByRole('heading', { name: '访问与运行' });
    fireEvent.click(screen.getAllByRole('button', { name: '项目信息' })[0]);
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/preview/settings/info'));
    fireEvent.click(screen.getByRole('button', { name: '返回项目' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects/preview/versions/2'));
    fireEvent.click(screen.getByRole('button', { name: '返回项目列表' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'));
    expect(router.state.location.search).toBe('?q=Preview&status=attention&sort=name');
    expect(await screen.findByRole('button', { name: '打开项目 Preview' })).toBeTruthy();
  });

  it('returns a directly opened project to the unfiltered list', async () => {
    mockProjectRoutes([project('Preview')]);
    const router = mount(['/projects/preview']);
    fireEvent.click(await screen.findByRole('button', { name: '返回项目列表' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'));
    expect(router.state.location.search).toBe('');
  });

  it.each(['manual refresh', 'build completion', 'older build completion'])('refreshes visible full history after %s without dropping loaded pages', async (trigger) => {
    let builds = Array.from({ length: 26 }, (_, index) => ({ id: 26 - index, project: 'mofu', version: 26 - index, status: index === 0 || (trigger === 'older build completion' && index === 25) ? 'pending' : 'uploaded', createdAt: '2026-10-15T00:00:00Z', isCurrent: false } as ReleaseBuild));
    const fetchMock = vi.fn().mockImplementation((input: string | URL | Request) => {
      const url = new URL(String(input), 'https://hachime.example.com');
      let data: unknown = [];
      if (url.pathname.endsWith('/releases/projects/overview')) data = [project('Mofu')];
      if (url.pathname.endsWith('/runtime') || url.pathname.endsWith('/rollout-policy')) data = null;
      if (url.pathname.endsWith('/runtime-settings')) data = runtimeSettings;
      if (url.pathname.endsWith('/builds') && !url.searchParams.has('pagination')) data = builds.slice(0, 10);
      if (url.pathname.includes('/builds/version/')) data = builds.find(build => url.pathname.endsWith(`/version/${build.version}`)) ?? null;
      if (url.searchParams.get('pagination') === 'cursor') {
        const before = Number(url.searchParams.get('beforeVersion')) || Infinity;
        const remaining = builds.filter(build => build.version < before);
        const items = remaining.slice(0, 25);
        data = { items, hasMore: remaining.length > 25, nextCursor: remaining.length > 25 ? String(items.at(-1)!.version) : null };
      }
      return Promise.resolve(new Response(JSON.stringify({ code: 0, data }), { headers: { 'Content-Type': 'application/json' } }));
    });
    vi.stubGlobal('fetch', fetchMock);
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    mount([`/projects/mofu/versions/${trigger === 'older build completion' ? 1 : 26}`], client);
    fireEvent.click(await screen.findByRole('button', { name: /查看全部历史/ }));
    await screen.findByText('已加载 25 条');
    fireEvent.click(screen.getByRole('button', { name: '加载更早的构建' }));
    await screen.findByText('已加载 26 条 · 已到末尾');
    const history = within(screen.getByRole('list', { name: '历史构建记录' }));
    expect(history.getByRole('button', { name: /^v26 构建中/ })).toBeTruthy();
    if (trigger === 'manual refresh') {
      // Change a historical row outside the recent list: only full-history refresh can see it.
      builds = builds.map(build => build.version === 1 ? { ...build, status: 'failed' } : build);
      fireEvent.click(screen.getByRole('button', { name: '刷新数据' }));
      expect(await history.findByRole('button', { name: /^v1 失败/ })).toBeTruthy();
    } else if (trigger === 'older build completion') {
      builds = builds.map(build => build.version === 1 ? { ...build, status: 'uploaded' } : build);
      await act(async () => { client.setQueryData(['project-build-detail', 'mofu', 1], builds.at(-1)); });
      expect(await history.findByRole('button', { name: /^v1 已上传/ })).toBeTruthy();
    } else {
      builds = builds.map(build => build.version === 26 ? { ...build, status: 'uploaded' } : build);
      await act(async () => { client.setQueryData(['project-builds', 'mofu'], builds.slice(0, 10)); });
      expect(await history.findByRole('button', { name: /^v26 已上传/ })).toBeTruthy();
    }
    expect(screen.getByText('已加载 26 条 · 已到末尾')).toBeTruthy();
    expect(history.getAllByRole('listitem')).toHaveLength(26);
    expect(screen.getByRole('combobox', { name: '筛选历史构建状态' })).toHaveProperty('value', 'all');
  });

  it('wires runtime drafts into browser history protection and only discards after confirmation', async () => {
    const fetchMock = mockProjectRoutes([project('Mofu')]);
    const router = mount(['/projects?status=attention', '/projects/mofu/settings/runtime']);
    expect(await screen.findByRole('heading', { name: '访问与运行' })).toBeTruthy();
    fireEvent.click(screen.getByText('高级设置 · 入口与静态资源'));
    fireEvent.change(screen.getByRole('textbox', { name: '入口文件' }), { target: { value: 'draft.html' } });
    fireEvent.click(screen.getByRole('button', { name: '模拟系统返回' }));
    const leave = await screen.findByRole('alertdialog', { name: '还有未保存的修改' });
    expect(router.state.location.pathname).toBe('/projects/mofu/settings/runtime');
    fireEvent.click(within(leave).getByRole('button', { name: '继续编辑' }));
    expect((screen.getByRole('textbox', { name: '入口文件' }) as HTMLInputElement).value).toBe('draft.html');
    expect(fetchMock.mock.calls.some(([, init]) => (init as RequestInit | undefined)?.method === 'PUT')).toBe(false);
    fireEvent.click(screen.getByRole('button', { name: '模拟系统返回' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: '丢弃并离开' }));
    await waitFor(() => expect(router.state.location.pathname).toBe('/projects'));
    expect(router.state.location.search).toBe('?status=attention');
    await act(async () => { await router.navigate(1); });
    expect(await screen.findByRole('heading', { name: '访问与运行' })).toBeTruthy();
    fireEvent.click(screen.getByText('高级设置 · 入口与静态资源'));
    expect((screen.getByRole('textbox', { name: '入口文件' }) as HTMLInputElement).value).toBe('index.html');
  });
});
