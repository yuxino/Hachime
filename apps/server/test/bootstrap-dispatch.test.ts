import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const ciTaskMocks = vi.hoisted(() => ({
  findActiveTask: vi.fn(),
  upsertTask: vi.fn(),
  withDispatchLock: vi.fn(),
}));

vi.mock('../src/services/release.service', () => ({
  releaseService: {
    getAllProjects: vi.fn().mockResolvedValue(['mofu']),
  },
}));

vi.mock('../src/services/ci-task.service', () => ({
  ciTaskService: ciTaskMocks,
}));

import { BootstrapDispatchService } from '../src/services/bootstrap-dispatch.service';
import {
  DispatchCorrelationError,
  DispatchTaskPersistenceError,
} from '../src/utils/github-workflow';

const SOURCE_SHA = 'a'.repeat(40);

function githubResponse(payload: unknown, status = 200): Response {
  return new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  });
}

type DispatchResponder = (
  url: string,
  init?: RequestInit,
) => Response | Promise<Response>;

function createBuildFetch(
  dispatchResponder: DispatchResponder,
  options: { central?: boolean; sourceSha?: string } = {},
) {
  const sourceSha = options.sourceSha || SOURCE_SHA;
  return vi.fn((input: string | URL | Request, init?: RequestInit) => {
    const url = typeof input === 'string'
      ? input
      : input instanceof URL
        ? input.toString()
        : input.url;
    if (url.endsWith('/repos/acme-labs/mofu/commits/main')) {
      return Promise.resolve(githubResponse({ sha: sourceSha }));
    }
    if (url.includes('/repos/acme-labs/mofu/contents/.mofu-build.json?ref=')) {
      return Promise.resolve(options.central
        ? githubResponse({ type: 'file', path: '.mofu-build.json', size: 128 })
        : githubResponse({ message: 'Not Found' }, 404));
    }
    return Promise.resolve(dispatchResponder(url, init));
  });
}

describe('project build dispatch', () => {
  beforeEach(() => {
    process.env.MOFU_BOOTSTRAP_GITHUB_TOKEN = 'github-token';
    ciTaskMocks.findActiveTask.mockResolvedValue(null);
    ciTaskMocks.withDispatchLock.mockImplementation(async (_project, _kind, operation) => (
      operation()
    ));
    ciTaskMocks.upsertTask.mockImplementation(async (input) => ({
      id: 9,
      ...input,
      displayName: input.displayName || null,
      workflowRunId: String(input.workflowRunId),
      workflowUrl: `https://github.com/${input.repository}/actions/runs/${input.workflowRunId}`,
      status: 'queued',
      conclusion: null,
      createdAt: '2026-08-25T00:00:00.000Z',
      runStartedAt: null,
      completedAt: null,
      jobs: [],
    }));
  });

  afterEach(() => {
    delete process.env.MOFU_BOOTSTRAP_GITHUB_TOKEN;
    vi.clearAllMocks();
    vi.unstubAllGlobals();
  });

  it('rejects project names that cannot be released on the managed domain', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      new BootstrapDispatchService().dispatchProjectBuild(`a${'-'.repeat(63)}`),
    ).rejects.toThrow('长度不能超过 63 个字符');
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('requests and returns the exact GitHub workflow run identity', async () => {
    const fetchMock = createBuildFetch(() => githubResponse({
      workflow_run_id: 123,
      run_url: 'https://api.github.com/repos/acme-labs/mofu/actions/runs/123',
      html_url: 'https://github.com/acme-labs/mofu/actions/runs/123',
    }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await new BootstrapDispatchService().dispatchProjectBuild('mofu');

    expect(result).toMatchObject({
      project: 'mofu',
      workflowRunId: 123,
      workflowUrl: 'https://github.com/acme-labs/mofu/actions/runs/123',
      task: {
        kind: 'release',
        workflowRunId: '123',
        status: 'queued',
      },
    });
    expect(fetchMock.mock.calls[0]?.[0]).toBe(
      'https://api.github.com/repos/acme-labs/mofu/commits/main',
    );
    expect(fetchMock.mock.calls[1]?.[0]).toBe(
      `https://api.github.com/repos/acme-labs/mofu/contents/.mofu-build.json?ref=${SOURCE_SHA}`,
    );
    const [, init] = fetchMock.mock.calls[2] as [string, RequestInit];
    expect(init.headers).toMatchObject({
      'X-GitHub-Api-Version': '2026-03-10',
    });
    expect(JSON.parse(String(init.body))).toEqual({
      ref: 'main',
    });
  });

  it('dispatches the central workflow with the exact selected source commit', async () => {
    const fetchMock = createBuildFetch(() => githubResponse({
      workflow_run_id: 124,
      run_url: 'https://api.github.com/repos/acme-labs/mofu-api/actions/runs/124',
      html_url: 'https://github.com/acme-labs/mofu-api/actions/runs/124',
    }), { central: true });
    vi.stubGlobal('fetch', fetchMock);

    const result = await new BootstrapDispatchService().dispatchProjectBuild('mofu');

    expect(result).toMatchObject({
      project: 'mofu',
      repositoryUrl: 'https://github.com/acme-labs/mofu',
      workflowRunId: 124,
      workflowUrl: 'https://github.com/acme-labs/mofu-api/actions/runs/124',
      task: {
        project: 'mofu',
        repository: 'acme-labs/mofu-api',
        workflowRunId: '124',
      },
    });
    expect(fetchMock.mock.calls[2]?.[0]).toBe(
      'https://api.github.com/repos/acme-labs/mofu-api/actions/workflows/release-project.yml/dispatches',
    );
    const [, init] = fetchMock.mock.calls[2] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      ref: 'main',
      inputs: {
        project: 'mofu',
        source_sha: SOURCE_SHA,
      },
    });
    expect(ciTaskMocks.upsertTask).toHaveBeenCalledWith({
      kind: 'release',
      project: 'mofu',
      repository: 'acme-labs/mofu-api',
      workflowRunId: 124,
    });
  });

  it('fails closed when the central build marker probe is forbidden', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(githubResponse({ sha: SOURCE_SHA }))
      .mockResolvedValueOnce(githubResponse({ message: 'Forbidden' }, 403));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      new BootstrapDispatchService().dispatchProjectBuild('mofu'),
    ).rejects.toThrow('Forbidden');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(ciTaskMocks.upsertTask).not.toHaveBeenCalled();
  });

  it('fails closed for a malformed central build marker response', async () => {
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(githubResponse({ sha: SOURCE_SHA }))
      .mockResolvedValueOnce(githubResponse({
        type: 'dir',
        path: '.mofu-build.json',
        size: 128,
      }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      new BootstrapDispatchService().dispatchProjectBuild('mofu'),
    ).rejects.toThrow('无效的中央构建配置文件');
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(ciTaskMocks.upsertTask).not.toHaveBeenCalled();
  });

  it('fails before probing metadata when GitHub returns a malformed main commit', async () => {
    const fetchMock = vi.fn().mockResolvedValueOnce(githubResponse({ sha: 'main' }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      new BootstrapDispatchService().dispatchProjectBuild('mofu'),
    ).rejects.toThrow('main commit SHA 不合法');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(ciTaskMocks.upsertTask).not.toHaveBeenCalled();
  });

  it('captures and persists the exact bootstrap run while preserving response fields', async () => {
    const runId = 4_294_967_297;
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Not Found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        workflow_run_id: runId,
        run_url: `https://api.github.com/repos/acme-labs/mofu-bootstrap/actions/runs/${runId}`,
        html_url: `https://github.com/acme-labs/mofu-bootstrap/actions/runs/${runId}`,
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    vi.stubGlobal('fetch', fetchMock);

    const result = await new BootstrapDispatchService().dispatchProjectCreation({
      project: 'new-project',
      displayName: '新项目',
      template: 'react-ts',
    });

    expect(result).toMatchObject({
      project: 'new-project',
      repositoryUrl: 'https://github.com/acme-labs/new-project',
      workflowUrl: `https://github.com/acme-labs/mofu-bootstrap/actions/runs/${runId}`,
      workflowRunId: runId,
      task: {
        kind: 'bootstrap',
        project: 'new-project',
        displayName: '新项目',
        repository: 'acme-labs/mofu-bootstrap',
        workflowRunId: String(runId),
      },
    });
    expect(ciTaskMocks.upsertTask).toHaveBeenCalledWith({
      kind: 'bootstrap',
      project: 'new-project',
      displayName: '新项目',
      repository: 'acme-labs/mofu-bootstrap',
      workflowRunId: runId,
    });
  });

  it('reports an accepted bootstrap run as non-retryable when task persistence fails', async () => {
    const runId = 4_294_967_299;
    vi.stubGlobal('fetch', vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Not Found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        workflow_run_id: runId,
        html_url: `https://github.com/acme-labs/mofu-bootstrap/actions/runs/${runId}`,
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      })));
    ciTaskMocks.upsertTask.mockRejectedValueOnce(new Error('database-secret-must-not-leak'));

    const error = await new BootstrapDispatchService().dispatchProjectCreation({
      project: 'new-project',
      displayName: '新项目',
      template: 'react-ts',
    }).catch((caught) => caught as DispatchTaskPersistenceError);

    expect(error).toMatchObject({
      name: 'DispatchTaskPersistenceError',
      statusCode: 409,
      details: {
        errorCode: 'DISPATCH_TASK_PERSISTENCE_FAILED',
        retryable: false,
        dispatchStatus: 'accepted',
        workflowRunId: String(runId),
        workflowUrl: `https://github.com/acme-labs/mofu-bootstrap/actions/runs/${runId}`,
      },
    });
    expect(error).toBeInstanceOf(DispatchCorrelationError);
    expect(JSON.stringify({ message: error.message, details: error.details })).not.toContain(
      'database-secret-must-not-leak',
    );
  });

  it('reports an accepted release run as non-retryable when task persistence fails', async () => {
    const runId = 4_294_967_301;
    vi.stubGlobal('fetch', createBuildFetch(() => githubResponse({
      workflow_run_id: runId,
      html_url: `https://github.com/acme-labs/mofu/actions/runs/${runId}`,
    })));
    ciTaskMocks.upsertTask.mockRejectedValueOnce(new Error('database-secret-must-not-leak'));

    const error = await new BootstrapDispatchService().dispatchProjectBuild('mofu')
      .catch((caught) => caught as DispatchTaskPersistenceError);

    expect(error).toMatchObject({
      name: 'DispatchTaskPersistenceError',
      statusCode: 409,
      details: {
        errorCode: 'DISPATCH_TASK_PERSISTENCE_FAILED',
        retryable: false,
        dispatchStatus: 'accepted',
        workflowRunId: String(runId),
        workflowUrl: `https://github.com/acme-labs/mofu/actions/runs/${runId}`,
      },
    });
    expect(error).toBeInstanceOf(DispatchCorrelationError);
    expect(JSON.stringify({ message: error.message, details: error.details })).not.toContain(
      'database-secret-must-not-leak',
    );
  });

  it('marks an accepted response without run details as non-retryable', async () => {
    vi.stubGlobal('fetch', createBuildFetch(() => githubResponse({})));

    await expect(
      new BootstrapDispatchService().dispatchProjectBuild('mofu'),
    ).rejects.toMatchObject({
      name: 'DispatchCorrelationError',
      statusCode: 409,
      details: {
        errorCode: 'DISPATCH_CORRELATION_UNKNOWN',
        retryable: false,
        dispatchStatus: 'accepted_or_unknown',
      },
    } satisfies Partial<DispatchCorrelationError>);
  });

  it('treats a dropped dispatch response as accepted-or-unknown', async () => {
    vi.stubGlobal('fetch', createBuildFetch(() => {
      throw new TypeError('connection reset');
    }));

    await expect(
      new BootstrapDispatchService().dispatchProjectBuild('mofu'),
    ).rejects.toMatchObject({
      name: 'DispatchCorrelationError',
      statusCode: 409,
      details: {
        errorCode: 'DISPATCH_CORRELATION_UNKNOWN',
        retryable: false,
      },
    });
  });

  it('bounds a hanging GitHub dispatch and returns accepted-or-unknown without retrying', async () => {
    let dispatchSignal: AbortSignal | undefined;
    const fetchMock = createBuildFetch((_url: string, init?: RequestInit) => {
      dispatchSignal = init?.signal || undefined;
      return new Promise<Response>(() => undefined);
    });
    vi.stubGlobal('fetch', fetchMock);

    await expect(
      new BootstrapDispatchService({ githubRequestTimeoutMs: 5 }).dispatchProjectBuild('mofu'),
    ).rejects.toMatchObject({
      name: 'DispatchCorrelationError',
      statusCode: 409,
      details: {
        errorCode: 'DISPATCH_CORRELATION_UNKNOWN',
        retryable: false,
        dispatchStatus: 'accepted_or_unknown',
      },
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(dispatchSignal?.aborted).toBe(true);
  });

  it('reuses an active bootstrap task without dispatching GitHub again', async () => {
    const activeTask = {
      id: 21,
      kind: 'bootstrap',
      project: 'new-project',
      displayName: '新项目',
      repository: 'acme-labs/mofu-bootstrap',
      workflowRunId: '4294967297',
      workflowUrl: 'https://github.com/acme-labs/mofu-bootstrap/actions/runs/4294967297',
      status: 'in_progress',
      conclusion: null,
      createdAt: '2026-08-25T00:00:00.000Z',
      runStartedAt: '2026-08-25T00:01:00.000Z',
      completedAt: null,
      jobs: [],
    };
    ciTaskMocks.findActiveTask.mockResolvedValueOnce(activeTask);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await new BootstrapDispatchService().dispatchProjectCreation({
      project: 'new-project',
      displayName: '新项目',
      template: 'react-ts',
    });

    expect(result).toMatchObject({
      project: 'new-project',
      workflowRunId: 4_294_967_297,
      workflowUrl: activeTask.workflowUrl,
      task: activeTask,
    });
    expect(ciTaskMocks.withDispatchLock).toHaveBeenCalledWith(
      'new-project',
      'bootstrap',
      expect.any(Function),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ciTaskMocks.upsertTask).not.toHaveBeenCalled();
  });

  it('reuses an active release task without dispatching GitHub again', async () => {
    const activeTask = {
      id: 22,
      kind: 'release',
      project: 'mofu',
      displayName: null,
      repository: 'acme-labs/mofu',
      workflowRunId: '9223372036854775807',
      workflowUrl: 'https://github.com/acme-labs/mofu/actions/runs/9223372036854775807',
      status: 'queued',
      conclusion: null,
      createdAt: '2026-08-25T00:00:00.000Z',
      runStartedAt: null,
      completedAt: null,
      jobs: [],
    };
    ciTaskMocks.findActiveTask.mockResolvedValueOnce(activeTask);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);

    const result = await new BootstrapDispatchService().dispatchProjectBuild('mofu');

    expect(result).toMatchObject({
      project: 'mofu',
      workflowRunId: '9223372036854775807',
      workflowUrl: activeTask.workflowUrl,
      task: activeTask,
    });
    expect(ciTaskMocks.withDispatchLock).toHaveBeenCalledWith(
      'mofu',
      'release',
      expect.any(Function),
    );
    expect(fetchMock).not.toHaveBeenCalled();
    expect(ciTaskMocks.upsertTask).not.toHaveBeenCalled();
  });

  it('serializes concurrent bootstrap requests and dispatches only once', async () => {
    let activeTask: Record<string, unknown> | null = null;
    let lockTail = Promise.resolve();
    ciTaskMocks.withDispatchLock.mockImplementation((_project, _kind, operation) => {
      const result = lockTail.then(operation);
      lockTail = result.then(() => undefined, () => undefined);
      return result;
    });
    ciTaskMocks.findActiveTask.mockImplementation(async () => activeTask);
    ciTaskMocks.upsertTask.mockImplementationOnce(async (input) => {
      activeTask = {
        id: 23,
        ...input,
        displayName: input.displayName || null,
        workflowRunId: String(input.workflowRunId),
        workflowUrl: `https://github.com/${input.repository}/actions/runs/${input.workflowRunId}`,
        status: 'queued',
        conclusion: null,
        createdAt: '2026-08-25T00:00:00.000Z',
        runStartedAt: null,
        completedAt: null,
        jobs: [],
      };
      return activeTask;
    });
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({ message: 'Not Found' }), {
        status: 404,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({
        workflow_run_id: 301,
        html_url: 'https://github.com/acme-labs/mofu-bootstrap/actions/runs/301',
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    vi.stubGlobal('fetch', fetchMock);
    const service = new BootstrapDispatchService();
    const input = {
      project: 'new-project',
      displayName: '新项目',
      template: 'react-ts' as const,
    };

    const [first, second] = await Promise.all([
      service.dispatchProjectCreation(input),
      service.dispatchProjectCreation(input),
    ]);

    expect(first.workflowRunId).toBe(301);
    expect(second.workflowRunId).toBe(301);
    expect(first.task).toEqual(second.task);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(ciTaskMocks.upsertTask).toHaveBeenCalledTimes(1);
  });

  it('serializes concurrent release requests and dispatches only once', async () => {
    let activeTask: Record<string, unknown> | null = null;
    let lockTail = Promise.resolve();
    ciTaskMocks.withDispatchLock.mockImplementation((_project, _kind, operation) => {
      const result = lockTail.then(operation);
      lockTail = result.then(() => undefined, () => undefined);
      return result;
    });
    ciTaskMocks.findActiveTask.mockImplementation(async () => activeTask);
    ciTaskMocks.upsertTask.mockImplementationOnce(async (input) => {
      activeTask = {
        id: 24,
        ...input,
        displayName: null,
        workflowRunId: String(input.workflowRunId),
        workflowUrl: `https://github.com/${input.repository}/actions/runs/${input.workflowRunId}`,
        status: 'queued',
        conclusion: null,
        createdAt: '2026-08-25T00:00:00.000Z',
        runStartedAt: null,
        completedAt: null,
        jobs: [],
      };
      return activeTask;
    });
    const fetchMock = createBuildFetch(() => githubResponse({
      workflow_run_id: 302,
      html_url: 'https://github.com/acme-labs/mofu/actions/runs/302',
    }));
    vi.stubGlobal('fetch', fetchMock);
    const service = new BootstrapDispatchService();

    const [first, second] = await Promise.all([
      service.dispatchProjectBuild('mofu'),
      service.dispatchProjectBuild('mofu'),
    ]);

    expect(first.workflowRunId).toBe(302);
    expect(second.workflowRunId).toBe(302);
    expect(first.task).toEqual(second.task);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(ciTaskMocks.upsertTask).toHaveBeenCalledTimes(1);
  });
});
