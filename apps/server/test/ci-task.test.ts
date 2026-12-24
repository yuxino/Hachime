import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { CiTask } from '../src/models/ci-task';
import type { CiTaskUpdate } from '../src/storage/ci-task-file-store';

const databaseMocks = vi.hoisted(() => ({
  createQueryRunner: vi.fn(),
  getRepository: vi.fn(),
  ensureDataSourceInitialized: vi.fn(async () => undefined),
}));

vi.mock('../src/config/database', () => ({
  AppDataSource: {
    createQueryRunner: databaseMocks.createQueryRunner,
    getRepository: databaseMocks.getRepository,
  },
  ensureDataSourceInitialized: databaseMocks.ensureDataSourceInitialized,
}));

import { CiTaskService } from '../src/services/ci-task.service';
import { buildProjectReleaseLockName } from '../src/utils/project-release-lock';

const RUN_ID = '9223372036854775807';
const TOKEN = 'github-secret-that-must-never-leak';
const NOW = new Date('2026-08-25T00:02:01.000Z');

function task(overrides: Partial<CiTask> = {}): CiTask {
  return {
    id: 1,
    provider: 'github',
    kind: 'release',
    project: 'mofu',
    displayName: null,
    repository: 'acme-labs/mofu',
    workflowRunId: RUN_ID,
    workflowUrl: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}`,
    status: 'queued',
    conclusion: null,
    jobs: [],
    providerUpdatedAt: null,
    runStartedAt: null,
    completedAt: null,
    createdAt: new Date('2026-08-25T00:00:00.000Z'),
    updatedAt: new Date('2026-08-25T00:00:00.000Z'),
    ...overrides,
  };
}

function createRepository(initial: CiTask[] = [task()]) {
  const rows = initial.map((row) => ({ ...row }));
  return {
    rows,
    find: vi.fn(async () => [...rows].sort((left, right) => right.id - left.id)),
    findOneBy: vi.fn(async (where: Partial<CiTask>) => rows.find((row) => (
      Object.entries(where).every(([key, value]) => row[key as keyof CiTask] === value)
    )) || null),
    save: vi.fn(async (value: CiTask) => {
      const index = rows.findIndex((row) => row.id === value.id);
      const saved = { ...value, id: value.id || Math.max(0, ...rows.map((row) => row.id)) + 1 };
      if (index >= 0) rows[index] = saved;
      else rows.push(saved);
      return saved;
    }),
    update: vi.fn(async (id: number, changes: CiTaskUpdate) => {
      const index = rows.findIndex((row) => row.id === id);
      if (index < 0) throw new Error('CI task does not exist');
      const updated = { ...rows[index], ...changes };
      rows[index] = updated;
      return updated;
    }),
    create: vi.fn((value: Partial<CiTask>) => ({ ...task({ id: 0 }), ...value }) as CiTask),
  };
}

function githubResponse(payload: unknown, status = 200) {
  return Promise.resolve(new Response(JSON.stringify(payload), {
    status,
    headers: { 'Content-Type': 'application/json' },
  }));
}

describe('ci task service', () => {
  beforeEach(() => {
    process.env.MOFU_BOOTSTRAP_GITHUB_TOKEN = TOKEN;
  });

  afterEach(() => {
    delete process.env.MOFU_BOOTSTRAP_GITHUB_TOKEN;
    vi.clearAllMocks();
    vi.restoreAllMocks();
  });

  it('holds the persistent MySQL project mutex around a dispatch decision', async () => {
    const query = vi.fn(async (sql: string) => (
      sql.includes('GET_LOCK') ? [{ acquired: 1 }] : [{ released: 1 }]
    ));
    const queryRunner = {
      connect: vi.fn(async () => undefined),
      query,
      release: vi.fn(async () => undefined),
    };
    databaseMocks.createQueryRunner.mockReturnValueOnce(queryRunner);
    const operation = vi.fn(async () => 'dispatched');
    const service = new CiTaskService();

    await expect(service.withDispatchLock('MOFU', 'release', operation)).resolves.toBe(
      'dispatched',
    );

    expect(databaseMocks.ensureDataSourceInitialized).toHaveBeenCalledOnce();
    expect(queryRunner.connect).toHaveBeenCalledOnce();
    expect(query).toHaveBeenNthCalledWith(
      1,
      'SELECT GET_LOCK(?, ?) AS acquired',
      [buildProjectReleaseLockName('mofu'), 45],
    );
    expect(operation).toHaveBeenCalledOnce();
    expect(query).toHaveBeenNthCalledWith(
      2,
      'SELECT RELEASE_LOCK(?) AS released',
      [buildProjectReleaseLockName('mofu')],
    );
    expect(queryRunner.release).toHaveBeenCalledOnce();
  });

  it('normalizes an in-progress run, jobs, steps, dates, and 64-bit ids as strings', async () => {
    const repository = createRepository();
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => githubResponse({
        id: RUN_ID,
        status: 'in_progress',
        conclusion: null,
        html_url: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}`,
        run_started_at: '2026-08-25T00:01:00.000Z',
        updated_at: '2026-08-25T00:02:00.000Z',
      }))
      .mockImplementationOnce(() => githubResponse({
        jobs: [{
          id: RUN_ID,
          name: 'release',
          status: 'in_progress',
          conclusion: null,
          html_url: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}/job/${RUN_ID}`,
          steps: [
            {
              number: 1,
              name: 'Checkout',
              status: 'completed',
              conclusion: 'success',
              started_at: '2026-08-25T00:01:02.000Z',
              completed_at: '2026-08-25T00:01:10.000Z',
            },
            {
              number: 2,
              name: 'Build',
              status: 'in_progress',
              conclusion: null,
              started_at: '2026-08-25T00:01:10.000Z',
              completed_at: null,
            },
          ],
        }],
      }));
    const service = new CiTaskService({
      getRepository: async () => repository,
      fetchImpl: fetchMock,
      cacheTtlMs: 5_000,
      now: () => NOW,
    });

    const result = await service.getTask(1);

    expect(result).toMatchObject({
      id: 1,
      workflowRunId: RUN_ID,
      status: 'in_progress',
      conclusion: null,
      runStartedAt: '2026-08-25T00:01:00.000Z',
      completedAt: null,
      jobs: [{
        id: RUN_ID,
        name: 'release',
        status: 'in_progress',
        htmlUrl: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}/job/${RUN_ID}`,
        steps: [
          {
            number: 1,
            name: 'Checkout',
            status: 'completed',
            conclusion: 'success',
            startedAt: '2026-08-25T00:01:02.000Z',
            completedAt: '2026-08-25T00:01:10.000Z',
          },
          {
            number: 2,
            name: 'Build',
            status: 'in_progress',
            conclusion: null,
            startedAt: '2026-08-25T00:01:10.000Z',
            completedAt: null,
          },
        ],
      }],
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[0][0])).toContain(RUN_ID);
    expect(fetchMock.mock.calls[0][1]).toMatchObject({
      headers: expect.objectContaining({ Authorization: `Bearer ${TOKEN}` }),
    });

    await service.getTask(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('downloads logs only for a Job that belongs to the stored task', async () => {
    const repository = createRepository([task({
      jobs: [{
        id: '501',
        name: 'Build',
        status: 'in_progress',
        conclusion: null,
        htmlUrl: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}/job/501`,
        steps: [],
      }],
    })]);
    const fetchMock = vi.fn().mockResolvedValue(new Response('line 1\r\nline 2\r\n'));
    const service = new CiTaskService({
      getRepository: async () => repository,
      fetchImpl: fetchMock,
      now: () => NOW,
    });

    await expect(service.getJobLogs(1, '501')).resolves.toEqual({
      taskId: 1,
      jobId: '501',
      available: true,
      content: 'line 1\nline 2\n',
      truncated: false,
      fetchedAt: NOW.toISOString(),
      source: 'github',
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.github.com/repos/acme-labs/mofu/actions/jobs/501/logs',
      expect.objectContaining({
        redirect: 'follow',
        headers: expect.objectContaining({ Authorization: `Bearer ${TOKEN}` }),
      }),
    );

    await expect(service.getJobLogs(1, '999')).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('reports logs as temporarily unavailable when GitHub has not generated them', async () => {
    const repository = createRepository([task({
      jobs: [{
        id: '501',
        name: 'Build',
        status: 'in_progress',
        conclusion: null,
        htmlUrl: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}/job/501`,
        steps: [],
      }],
    })]);
    const service = new CiTaskService({
      getRepository: async () => repository,
      fetchImpl: vi.fn().mockResolvedValue(new Response(null, { status: 404 })),
      now: () => NOW,
    });

    await expect(service.getJobLogs(1, '501')).resolves.toEqual({
      taskId: 1,
      jobId: '501',
      available: false,
      content: '',
      truncated: false,
      fetchedAt: NOW.toISOString(),
      source: 'github',
    });
  });

  it('uses monotonic runner snapshots while an active GitHub log is unavailable', async () => {
    const repository = createRepository([task({
      jobs: [{
        id: '501',
        name: 'Build',
        status: 'in_progress',
        conclusion: null,
        htmlUrl: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}/job/501`,
        steps: [],
      }],
    })]);
    const service = new CiTaskService({
      getRepository: async () => repository,
      fetchImpl: vi.fn().mockResolvedValue(new Response(null, { status: 404 })),
      now: () => NOW,
    });

    await expect(service.ingestLiveJobLog({
      repository: 'acme-labs/mofu',
      workflowRunId: RUN_ID,
      streamId: '1:release',
      sequence: 2,
      content: 'upload 2',
    })).resolves.toMatchObject({ source: 'runner', content: 'upload 2' });
    await expect(service.ingestLiveJobLog({
      repository: 'acme-labs/mofu',
      workflowRunId: RUN_ID,
      streamId: '1:release',
      sequence: 1,
      content: 'stale upload 1',
    })).resolves.toMatchObject({ source: 'runner', content: 'upload 2' });
    await expect(service.getJobLogs(1, '501')).resolves.toMatchObject({
      source: 'runner',
      content: 'upload 2',
      available: true,
    });
    await expect(service.ingestLiveJobLog({
      repository: 'acme-labs/mofu',
      workflowRunId: RUN_ID,
      streamId: '1:report-failure',
      sequence: 1,
      content: 'failure reporter started',
    })).resolves.toMatchObject({ content: 'failure reporter started' });
  });

  it.each([
    ['queued', null, 'queued', null],
    ['completed', 'success', 'completed', 'success'],
    ['completed', 'failure', 'completed', 'failure'],
  ])('normalizes %s/%s to %s/%s', async (githubStatus, githubConclusion, status, conclusion) => {
    const repository = createRepository();
    const jobs = githubStatus === 'completed' ? [{
      id: '42',
      name: 'release',
      status: 'completed',
      conclusion: githubConclusion,
      html_url: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}/job/42`,
      steps: [{ number: 1, name: 'Release', status: 'completed', conclusion: githubConclusion }],
    }] : [];
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => githubResponse({
        status: githubStatus,
        conclusion: githubConclusion,
        run_started_at: null,
        updated_at: '2026-08-25T00:03:00.000Z',
      }))
      .mockImplementationOnce(() => githubResponse({ jobs }));
    const service = new CiTaskService({
      getRepository: async () => repository,
      fetchImpl: fetchMock,
      cacheTtlMs: 0,
      now: () => NOW,
    });

    await expect(service.getTask(1)).resolves.toMatchObject({ status, conclusion });
  });

  it('rejects a forged job html_url and falls back to the validated workflow run link', async () => {
    const repository = createRepository();
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => githubResponse({
        status: 'in_progress',
        conclusion: null,
        updated_at: '2026-08-25T00:02:00.000Z',
      }))
      .mockImplementationOnce(() => githubResponse({
        jobs: [{
          id: '77',
          name: 'Build',
          status: 'in_progress',
          conclusion: null,
          html_url: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}/job/77/forged-${TOKEN}`,
          steps: [],
        }],
      }));
    const service = new CiTaskService({
      getRepository: async () => repository,
      fetchImpl: fetchMock,
      cacheTtlMs: 0,
      now: () => NOW,
    });

    const result = await service.getTask(1);

    expect(result?.jobs[0].htmlUrl).toBe(
      `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}`,
    );
    expect(JSON.stringify(result)).not.toContain(TOKEN);
  });

  it('does not accept the obsolete plural runs/jobs URL shape', async () => {
    const repository = createRepository();
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => githubResponse({
        status: 'in_progress',
        conclusion: null,
        updated_at: '2026-08-25T00:02:00.000Z',
      }))
      .mockImplementationOnce(() => githubResponse({
        jobs: [{
          id: '77',
          name: 'Build',
          status: 'in_progress',
          conclusion: null,
          html_url: `https://github.com/acme-labs/mofu/runs/${RUN_ID}/jobs/77`,
          steps: [],
        }],
      }));
    const service = new CiTaskService({
      getRepository: async () => repository,
      fetchImpl: fetchMock,
      cacheTtlMs: 0,
      now: () => NOW,
    });

    await expect(service.getTask(1)).resolves.toMatchObject({
      jobs: [{
        htmlUrl: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}`,
      }],
    });
  });

  it.each([false, true])('keeps the last known snapshot and omits credentials when GitHub fails (durable reread fails: %s)', async (rereadFails) => {
    const repository = createRepository([task({
      status: 'in_progress',
      jobs: [{
        id: '88',
        name: 'Build',
        status: 'in_progress',
        conclusion: null,
        htmlUrl: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}/job/88`,
        steps: [],
      }],
    })]);
    if (rereadFails) {
      repository.findOneBy
        .mockResolvedValueOnce(repository.rows[0])
        .mockRejectedValueOnce(new Error(`storage unavailable: ${TOKEN}`));
    }
    const service = new CiTaskService({
      getRepository: async () => repository,
      fetchImpl: vi.fn().mockResolvedValue(new Response(JSON.stringify({
        message: `bad credential ${TOKEN}`,
      }), { status: 401 })),
      cacheTtlMs: 0,
      now: () => NOW,
    });

    const result = await service.getTask(1);

    expect(result).toMatchObject({ status: 'in_progress', jobs: [{ name: 'Build' }] });
    expect(JSON.stringify(result)).not.toContain(TOKEN);
    expect(repository.findOneBy).toHaveBeenCalledTimes(2);
  });

  it('keeps the last known snapshot when a refreshed file write fails', async () => {
    const repository = createRepository([task({
      status: 'in_progress',
      jobs: [{
        id: '88',
        name: 'Build',
        status: 'in_progress',
        conclusion: null,
        htmlUrl: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}/job/88`,
        steps: [],
      }],
    })]);
    repository.update.mockRejectedValueOnce(new Error('file-write-secret-must-not-leak'));
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => githubResponse({
        status: 'completed',
        conclusion: 'success',
        updated_at: '2026-08-25T00:03:00.000Z',
      }))
      .mockImplementationOnce(() => githubResponse({
        jobs: [{
          id: '88',
          name: 'Build',
          status: 'completed',
          conclusion: 'success',
          html_url: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}/job/88`,
          steps: [{ number: 1, name: 'Build', status: 'completed', conclusion: 'success' }],
        }],
      }));
    const service = new CiTaskService({
      getRepository: async () => repository,
      fetchImpl: fetchMock,
      cacheTtlMs: 0,
      now: () => NOW,
    });

    const result = await service.getTask(1);

    expect(result).toMatchObject({
      status: 'in_progress',
      conclusion: null,
      jobs: [{ status: 'in_progress' }],
    });
    expect(repository.rows[0]).toMatchObject({ status: 'in_progress' });
    expect(JSON.stringify(result)).not.toContain('file-write-secret-must-not-leak');
  });

  it('times out a hanging GitHub request and returns the durable last-known snapshot', async () => {
    const repository = createRepository([task({
      status: 'in_progress',
      jobs: [{
        id: '88',
        name: 'Build',
        status: 'in_progress',
        conclusion: null,
        htmlUrl: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}/job/88`,
        steps: [],
      }],
    })]);
    const fetchMock = vi.fn(() => new Promise<Response>(() => undefined));
    const service = new CiTaskService({
      getRepository: async () => repository,
      fetchImpl: fetchMock,
      cacheTtlMs: 0,
      githubRequestTimeoutMs: 5,
      now: () => NOW,
    });

    await expect(service.getTask(1)).resolves.toMatchObject({
      status: 'in_progress',
      jobs: [{ id: '88', name: 'Build' }],
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(repository.update).not.toHaveBeenCalled();
  });

  it('reuses an active project task and preserves its last-known snapshot when refresh fails', async () => {
    const repository = createRepository([task({
      status: 'in_progress',
      jobs: [{
        id: '88',
        name: 'Build',
        status: 'in_progress',
        conclusion: null,
        htmlUrl: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}/job/88`,
        steps: [],
      }],
    })]);
    const fetchMock = vi.fn().mockResolvedValue(new Response('{}', { status: 503 }));
    const service = new CiTaskService({
      getRepository: async () => repository,
      fetchImpl: fetchMock,
      cacheTtlMs: 0,
      now: () => NOW,
    });

    await expect(service.findActiveTask('mofu', 'release')).resolves.toMatchObject({
      id: 1,
      status: 'in_progress',
      jobs: [{ id: '88', name: 'Build' }],
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['completed', 'success'],
    ['unknown', 'stale'],
  ] as const)('does not reuse a %s/%s task', async (status, conclusion) => {
    const repository = createRepository([task({ status, conclusion })]);
    const fetchMock = vi.fn();
    const service = new CiTaskService({
      getRepository: async () => repository,
      fetchImpl: fetchMock,
      cacheTtlMs: 0,
      now: () => NOW,
    });

    await expect(service.findActiveTask('mofu', 'release')).resolves.toBeNull();
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('does not reuse a task that becomes terminal during the locked refresh', async () => {
    const repository = createRepository();
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => githubResponse({
        status: 'completed',
        conclusion: 'success',
        updated_at: '2026-08-25T00:02:00.000Z',
      }))
      .mockImplementationOnce(() => githubResponse({
        jobs: [{
          id: '42',
          name: 'Release',
          status: 'completed',
          conclusion: 'success',
          html_url: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}/job/42`,
          steps: [{ number: 1, name: 'Release', status: 'completed', conclusion: 'success' }],
        }],
      }));
    const service = new CiTaskService({
      getRepository: async () => repository,
      fetchImpl: fetchMock,
      cacheTtlMs: 0,
      now: () => NOW,
    });

    await expect(service.findActiveTask('mofu', 'release')).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('bypasses a cached active snapshot before deciding whether dispatch is blocked', async () => {
    const repository = createRepository();
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => githubResponse({
        status: 'queued',
        conclusion: null,
        updated_at: '2026-08-25T00:01:00.000Z',
      }))
      .mockImplementationOnce(() => githubResponse({ jobs: [] }))
      .mockImplementationOnce(() => githubResponse({
        status: 'completed',
        conclusion: 'success',
        updated_at: '2026-08-25T00:02:00.000Z',
      }))
      .mockImplementationOnce(() => githubResponse({
        jobs: [{
          id: '42',
          name: 'Release',
          status: 'completed',
          conclusion: 'success',
          html_url: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}/job/42`,
          steps: [{ number: 1, name: 'Release', status: 'completed', conclusion: 'success' }],
        }],
      }));
    const service = new CiTaskService({
      getRepository: async () => repository,
      fetchImpl: fetchMock,
      cacheTtlMs: 5_000,
      now: () => NOW,
    });

    await expect(service.getTask(1)).resolves.toMatchObject({ status: 'queued' });
    await expect(service.findActiveTask('mofu', 'release')).resolves.toBeNull();
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('continues past a newly terminal task and reuses another active task', async () => {
    const olderActive = task({ id: 1, workflowRunId: '1001', status: 'in_progress' });
    const newerTerminal = task({ id: 2, workflowRunId: '1002', status: 'queued' });
    const repository = createRepository([olderActive, newerTerminal]);
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => githubResponse({
        status: 'completed',
        conclusion: 'success',
        updated_at: '2026-08-25T00:02:00.000Z',
      }))
      .mockImplementationOnce(() => githubResponse({
        jobs: [{
          id: '42',
          name: 'Release',
          status: 'completed',
          conclusion: 'success',
          html_url: 'https://github.com/acme-labs/mofu/actions/runs/1002/job/42',
          steps: [{ number: 1, name: 'Release', status: 'completed', conclusion: 'success' }],
        }],
      }))
      .mockImplementationOnce(() => githubResponse({}, 503));
    const service = new CiTaskService({
      getRepository: async () => repository,
      fetchImpl: fetchMock,
      cacheTtlMs: 0,
      now: () => NOW,
    });

    await expect(service.findActiveTask('mofu', 'release')).resolves.toMatchObject({
      id: 1,
      workflowRunId: '1001',
      status: 'in_progress',
    });
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it('keeps refreshing when the run is completed before its jobs and steps converge', async () => {
    const repository = createRepository();
    const runResponse = {
      status: 'completed',
      conclusion: 'success',
      run_started_at: '2026-08-25T00:01:00.000Z',
      updated_at: '2026-08-25T00:02:00.000Z',
    };
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => githubResponse(runResponse))
      .mockImplementationOnce(() => githubResponse({
        jobs: [{
          id: '42',
          name: 'Release',
          status: 'in_progress',
          conclusion: null,
          html_url: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}/job/42`,
          steps: [{ number: 1, name: 'Upload', status: 'in_progress', conclusion: null }],
        }],
      }))
      .mockImplementationOnce(() => githubResponse(runResponse))
      .mockImplementationOnce(() => githubResponse({
        jobs: [{
          id: '42',
          name: 'Release',
          status: 'completed',
          conclusion: 'success',
          html_url: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}/job/42`,
          steps: [{ number: 1, name: 'Upload', status: 'completed', conclusion: 'success' }],
        }],
      }));
    const service = new CiTaskService({
      getRepository: async () => repository,
      fetchImpl: fetchMock,
      cacheTtlMs: 0,
      now: () => NOW,
    });

    await expect(service.getTask(1)).resolves.toMatchObject({
      status: 'in_progress',
      conclusion: null,
      completedAt: null,
      jobs: [{ status: 'in_progress', steps: [{ status: 'in_progress' }] }],
    });
    await expect(service.getTask(1)).resolves.toMatchObject({
      status: 'completed',
      conclusion: 'success',
      completedAt: '2026-08-25T00:02:00.000Z',
      jobs: [{ status: 'completed', steps: [{ status: 'completed' }] }],
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('allows a completed run with no jobs only after one unchanged provider snapshot', async () => {
    const repository = createRepository();
    const runResponse = {
      status: 'completed',
      conclusion: 'cancelled',
      run_started_at: '2026-08-25T00:01:00.000Z',
      updated_at: '2026-08-25T00:02:00.000Z',
    };
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => githubResponse(runResponse))
      .mockImplementationOnce(() => githubResponse({ jobs: [] }))
      .mockImplementationOnce(() => githubResponse(runResponse))
      .mockImplementationOnce(() => githubResponse({ jobs: [] }));
    const service = new CiTaskService({
      getRepository: async () => repository,
      fetchImpl: fetchMock,
      cacheTtlMs: 0,
      now: () => NOW,
    });

    await expect(service.getTask(1)).resolves.toMatchObject({
      status: 'in_progress',
      conclusion: null,
      completedAt: null,
      jobs: [],
    });
    expect(repository.rows[0].providerUpdatedAt?.toISOString()).toBe(
      '2026-08-25T00:02:00.000Z',
    );

    await expect(service.getTask(1)).resolves.toMatchObject({
      status: 'completed',
      conclusion: 'cancelled',
      completedAt: '2026-08-25T00:02:00.000Z',
      jobs: [],
    });
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it('does not let stale GitHub data regress a newer stored snapshot', async () => {
    const repository = createRepository([task({
      status: 'in_progress',
      providerUpdatedAt: new Date('2026-08-25T00:05:00.000Z'),
      jobs: [{
        id: '99',
        name: 'Deploy',
        status: 'in_progress',
        conclusion: null,
        htmlUrl: 'https://github.com/acme-labs/mofu/actions/runs/99/job/99',
        steps: [],
      }],
    })]);
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => githubResponse({
        status: 'queued',
        conclusion: null,
        updated_at: '2026-08-25T00:04:00.000Z',
      }))
      .mockImplementationOnce(() => githubResponse({ jobs: [] }));
    const service = new CiTaskService({
      getRepository: async () => repository,
      fetchImpl: fetchMock,
      cacheTtlMs: 0,
      now: () => NOW,
    });

    await expect(service.getTask(1)).resolves.toMatchObject({
      status: 'in_progress',
      jobs: [{ name: 'Deploy' }],
    });
    expect(repository.update).not.toHaveBeenCalled();
  });

  it('does not create a GitHub task from mixed GitLab CI metadata', async () => {
    const mixed = new CiTaskService({ getRepository: async () => createRepository([]) });
    await expect(mixed.upsertReleaseFromBuildInfo('mofu', {
      deploySource: 'gitlab',
      github: { repository: 'acme-labs/mofu', runId: RUN_ID },
    })).resolves.toBeNull();
  });

  it('upserts legacy and central release tasks without trusting a forged identity', async () => {
    const repository = createRepository([]);
    const service = new CiTaskService({
      getRepository: async () => repository,
      now: () => NOW,
    });
    const valid = await service.upsertReleaseFromBuildInfo('mofu', {
      github: {
        repository: 'acme-labs/mofu',
        runId: RUN_ID,
        runUrl: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}`,
      },
    });
    const central = await service.upsertReleaseFromBuildInfo('mofu', {
      sourceRepository: 'acme-labs/mofu',
      github: {
        repository: 'acme-labs/mofu-api',
        runId: '4294967299',
        runUrl: 'https://github.com/acme-labs/mofu-api/actions/runs/4294967299',
      },
    });
    const mismatchedCentralSource = await service.upsertReleaseFromBuildInfo('mofu', {
      sourceRepository: 'acme-labs/other',
      github: {
        repository: 'acme-labs/mofu-api',
        runId: '4294967300',
        runUrl: 'https://github.com/acme-labs/mofu-api/actions/runs/4294967300',
      },
    });
    const invalid = await service.upsertReleaseFromBuildInfo('mofu', {
      github: {
        repository: 'acme-labs/other',
        runId: RUN_ID,
        runUrl: `https://attacker.example/${TOKEN}`,
      },
    });

    expect(valid).toMatchObject({
      kind: 'release',
      project: 'mofu',
      repository: 'acme-labs/mofu',
      workflowRunId: RUN_ID,
    });
    expect(central).toMatchObject({
      kind: 'release',
      project: 'mofu',
      repository: 'acme-labs/mofu-api',
      workflowRunId: '4294967299',
    });
    expect(mismatchedCentralSource).toBeNull();
    expect(invalid).toBeNull();
    expect(JSON.stringify(repository.rows)).not.toContain(TOKEN);
  });

  it('never reassigns one GitHub run to another project or task kind', async () => {
    const repository = createRepository();
    const service = new CiTaskService({
      getRepository: async () => repository,
      now: () => NOW,
    });

    await expect(service.upsertTask({
      kind: 'release',
      project: 'other',
      repository: 'acme-labs/mofu',
      workflowRunId: RUN_ID,
    })).rejects.toThrow('该 GitHub Run 已关联到其他 CI 任务');
    await expect(service.upsertTask({
      kind: 'bootstrap',
      project: 'mofu',
      repository: 'acme-labs/mofu',
      workflowRunId: RUN_ID,
    })).rejects.toThrow('该 GitHub Run 已关联到其他 CI 任务');
    expect(repository.rows[0]).toMatchObject({ project: 'mofu', kind: 'release' });
    expect(repository.save).not.toHaveBeenCalled();
    expect(repository.update).not.toHaveBeenCalled();
  });

  it('rejects a conflicting winner returned by an atomic concurrent insert', async () => {
    const winner = task({ kind: 'bootstrap', project: 'other' });
    const repository = createRepository([winner]);
    repository.findOneBy
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(winner);
    repository.save.mockResolvedValueOnce(winner);
    const service = new CiTaskService({
      getRepository: async () => repository,
      now: () => NOW,
    });

    await expect(service.upsertTask({
      kind: 'release',
      project: 'mofu',
      repository: 'acme-labs/mofu',
      workflowRunId: RUN_ID,
    })).rejects.toThrow('该 GitHub Run 已关联到其他 CI 任务');
    expect(repository.rows[0]).toMatchObject({ kind: 'bootstrap', project: 'other' });
  });

  it('does not hide a durable write failure while capturing release buildInfo', async () => {
    const repository = createRepository([]);
    repository.save.mockRejectedValueOnce(new Error('database unavailable'));
    const service = new CiTaskService({
      getRepository: async () => repository,
      now: () => NOW,
    });

    await expect(service.upsertReleaseFromBuildInfo('mofu', {
      github: {
        repository: 'acme-labs/mofu',
        runId: RUN_ID,
        runUrl: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}`,
      },
    })).rejects.toThrow('database unavailable');
  });

  it('lists every active task plus recent terminal tasks without retaining old history', async () => {
    const repository = createRepository([
      task({
        id: 1,
        status: 'queued',
        createdAt: new Date(NOW.getTime() - 2 * 60 * 60 * 1_000),
      }),
      task({
        id: 2,
        status: 'completed',
        conclusion: 'success',
        createdAt: new Date(NOW.getTime() - 30 * 60 * 1_000),
      }),
      task({
        id: 3,
        status: 'completed',
        conclusion: 'failure',
        createdAt: new Date(NOW.getTime() - 2 * 60 * 60 * 1_000),
      }),
    ]);
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => githubResponse({
        status: 'queued',
        conclusion: null,
        updated_at: NOW.toISOString(),
      }))
      .mockImplementationOnce(() => githubResponse({ jobs: [] }));
    const service = new CiTaskService({
      getRepository: async () => repository,
      fetchImpl: fetchMock,
      now: () => NOW,
      recentWindowMs: 60 * 60 * 1_000,
      staleAfterMs: 24 * 60 * 60 * 1_000,
    });

    await expect(service.listTasks()).resolves.toMatchObject([
      { id: 1, status: 'queued' },
      { id: 2, status: 'completed' },
    ]);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('keeps active work ahead of newer terminal history when applying the list limit', async () => {
    const active = task({
      id: 1,
      status: 'in_progress',
      createdAt: new Date(NOW.getTime() - 2 * 60 * 60 * 1_000),
    });
    const completed = Array.from({ length: 100 }, (_, index) => task({
      id: index + 2,
      repository: 'acme-labs/history',
      workflowRunId: String(20_000 + index),
      status: 'completed',
      conclusion: 'success',
      createdAt: new Date(NOW.getTime() - index * 1_000),
    }));
    const repository = createRepository([active, ...completed]);
    const service = new CiTaskService({
      getRepository: async () => repository,
      fetchImpl: vi.fn().mockResolvedValue(new Response('{}', { status: 503 })),
      resolveReleaseAssociations: async () => new Map(),
      now: () => NOW,
    });

    const result = await service.listTasks({ limit: 100 });

    expect(result).toHaveLength(100);
    expect(result[0]).toMatchObject({ id: 1, status: 'in_progress' });
    expect(result.some((item) => item.id === 101)).toBe(false);
  });

  it('resolves an old terminal task by exact project and version before applying limits', async () => {
    const oldHachimeTask = task({
      id: 1,
      status: 'completed',
      conclusion: 'success',
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    });
    const otherTasks = Array.from({ length: 100 }, (_, index) => task({
      id: index + 2,
      project: 'other',
      repository: 'acme-labs/other',
      workflowRunId: String(10_000 + index),
      status: 'completed',
      conclusion: 'success',
      createdAt: new Date(NOW.getTime() - index * 1_000),
    }));
    const repository = createRepository([...otherTasks, oldHachimeTask]);
    const resolveReleaseForVersion = vi.fn(async () => ({
      releaseId: 88,
      version: 7,
      requestKey: `github:acme-labs/mofu:${RUN_ID}`,
    }));
    const service = new CiTaskService({
      getRepository: async () => repository,
      resolveReleaseForVersion,
      now: () => NOW,
      recentWindowMs: 60 * 60 * 1_000,
    });

    await expect(service.listTasks({ project: 'mofu', version: 7, limit: 1 })).resolves.toMatchObject([
      {
        id: 1,
        project: 'mofu',
        releaseId: 88,
        version: 7,
        workflowRunId: RUN_ID,
      },
    ]);
    expect(resolveReleaseForVersion).toHaveBeenCalledWith('mofu', 7);
  });

  it('derives the version from the immutable release request key', async () => {
    const repository = createRepository([task({ status: 'completed', conclusion: 'success' })]);
    const findRelease = vi.fn(async () => ({
      id: 88,
      version: 7,
      requestKey: `github:acme-labs/mofu:${RUN_ID}`,
    }));
    databaseMocks.getRepository.mockReturnValueOnce({ findOne: findRelease });
    const service = new CiTaskService({
      getRepository: async () => repository,
      now: () => NOW,
    });

    await expect(service.listTasks({ project: 'mofu', version: 7 })).resolves.toMatchObject([
      { id: 1, releaseId: 88, version: 7 },
    ]);
    expect(findRelease).toHaveBeenCalledWith({
      select: { id: true, version: true, requestKey: true },
      where: { project: 'mofu', version: 7 },
    });
  });

  it('uses the project-prefixed request-key index when enriching a project activity list', async () => {
    const repository = createRepository([task({ status: 'completed', conclusion: 'success' })]);
    const findReleases = vi.fn(async () => [{
      id: 88,
      project: 'mofu',
      version: 7,
      requestKey: `github:acme-labs/mofu:${RUN_ID}`,
    }]);
    databaseMocks.getRepository.mockReturnValueOnce({ find: findReleases });
    const service = new CiTaskService({
      getRepository: async () => repository,
      now: () => NOW,
    });

    await expect(service.listTasks({ project: 'mofu' })).resolves.toMatchObject([
      { id: 1, releaseId: 88, version: 7 },
    ]);
    expect(findReleases).toHaveBeenCalledWith({
      select: { id: true, project: true, version: true, requestKey: true },
      where: { project: 'mofu', requestKey: expect.anything() },
    });
  });

  it('propagates an exact-version association outage instead of reporting false empty history', async () => {
    const repository = createRepository([task({ status: 'completed', conclusion: 'success' })]);
    const service = new CiTaskService({
      getRepository: async () => repository,
      resolveReleaseForVersion: async () => {
        throw new Error('release database unavailable');
      },
      now: () => NOW,
    });

    await expect(service.listTasks({ project: 'mofu', version: 7 }))
      .rejects.toThrow('release database unavailable');
  });

  it('keeps unmatched release tasks explicit instead of guessing a version', async () => {
    const repository = createRepository([task({ status: 'completed', conclusion: 'success' })]);
    const service = new CiTaskService({
      getRepository: async () => repository,
      resolveReleaseAssociations: async () => new Map(),
      resolveReleaseForVersion: async () => null,
      now: () => NOW,
    });

    await expect(service.getTask(1)).resolves.toMatchObject({
      releaseId: null,
      version: null,
      workflowRunId: RUN_ID,
    });
    await expect(service.listTasks({ project: 'mofu', version: 7 })).resolves.toEqual([]);
  });

  it('ends refresh polling with an honest unknown/stale snapshot after the bounded window', async () => {
    const repository = createRepository([task({
      status: 'in_progress',
      createdAt: new Date('2026-08-23T00:00:00.000Z'),
    })]);
    const fetchMock = vi.fn();
    const service = new CiTaskService({
      getRepository: async () => repository,
      fetchImpl: fetchMock,
      now: () => NOW,
      staleAfterMs: 24 * 60 * 60 * 1_000,
    });

    await expect(service.getTask(1)).resolves.toMatchObject({
      status: 'unknown',
      conclusion: 'stale',
      completedAt: null,
    });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(repository.update).toHaveBeenCalledTimes(1);

    await service.getTask(1);
    expect(fetchMock).not.toHaveBeenCalled();
    expect(repository.update).toHaveBeenCalledTimes(1);
  });
});
