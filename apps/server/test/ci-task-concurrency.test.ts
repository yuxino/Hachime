import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/config/database', () => ({
  AppDataSource: {},
  ensureDataSourceInitialized: vi.fn(async () => undefined),
}));

import { CiTaskService } from '../src/services/ci-task.service';
import { CiTaskFileStore } from '../src/storage/ci-task-file-store';

const NOW = new Date('2026-09-08T00:00:00.000Z');
const RUN_ID = '9007199254740993';
const REPOSITORY = 'acme-labs/mofu';
const input = {
  kind: 'release' as const,
  project: 'mofu',
  repository: REPOSITORY,
  workflowRunId: RUN_ID,
};
const temporaryDirectories: string[] = [];

function gate() {
  let resolve!: () => void;
  const promise = new Promise<void>((done) => { resolve = done; });
  return { promise, resolve };
}

function completedRun() {
  return new Response(JSON.stringify({
    status: 'completed',
    conclusion: 'cancelled',
    updated_at: NOW.toISOString(),
  }));
}

function completedJobs() {
  return new Response(JSON.stringify({
    jobs: [{
      id: '42',
      name: 'Build',
      status: 'completed',
      conclusion: 'cancelled',
      html_url: `https://github.com/${REPOSITORY}/actions/runs/${RUN_ID}/job/42`,
      steps: [{ number: 1, name: 'Build', status: 'completed', conclusion: 'cancelled' }],
    }],
  }));
}

async function harness(fetchImpl: typeof fetch, cacheTtlMs = 0) {
  const directory = await mkdtemp(join(tmpdir(), 'mofu-api-ci-concurrency-'));
  temporaryDirectories.push(directory);
  const storePath = join(directory, 'ci-tasks.json');
  const store = new CiTaskFileStore(storePath, { now: () => NOW });
  const service = new CiTaskService({
    getRepository: async () => store,
    resolveReleaseAssociations: async () => new Map(),
    fetchImpl,
    now: () => NOW,
    cacheTtlMs,
  });
  const saved = await service.upsertTask(input);
  return { store, service, storePath, id: saved.id };
}

afterEach(async () => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  await Promise.all(temporaryDirectories.splice(0).map((directory) => (
    rm(directory, { recursive: true, force: true })
  )));
});

describe('CI task metadata and status concurrency', () => {
  it.each([undefined, 'Release dashboard'])('preserves terminal progress when a duplicate upsert resumes with %s', async (displayName) => {
    vi.stubEnv('MOFU_BOOTSTRAP_GITHUB_TOKEN', 'ci-concurrency-test-token');
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(completedRun())
      .mockResolvedValueOnce(completedJobs());
    const { store, service, storePath, id } = await harness(fetchMock);
    const metadataRead = gate();
    const resumeUpsert = gate();
    const findOneBy = store.findOneBy.bind(store);
    vi.spyOn(store, 'findOneBy').mockImplementationOnce(async (where) => {
      const snapshot = await findOneBy(where);
      metadataRead.resolve();
      await resumeUpsert.promise;
      return snapshot;
    });

    const duplicate = service.upsertTask({ ...input, displayName });
    await metadataRead.promise;
    await expect(service.getTask(id)).resolves.toMatchObject({
      status: 'completed', conclusion: 'cancelled',
    });
    resumeUpsert.resolve();

    await expect(duplicate).resolves.toMatchObject({
      status: 'completed',
      conclusion: 'cancelled',
      displayName: displayName ?? null,
      completedAt: NOW.toISOString(),
      jobs: [{ status: 'completed' }],
    });
    const restarted = new CiTaskFileStore(storePath);
    await expect(restarted.findOneBy({ id })).resolves.toMatchObject({
      status: 'completed', conclusion: 'cancelled', displayName: displayName ?? null,
    });
  });

  it('preserves a new display name when an older provider refresh finishes later', async () => {
    vi.stubEnv('MOFU_BOOTSTRAP_GITHUB_TOKEN', 'ci-concurrency-test-token');
    const providerStarted = gate();
    const resumeProvider = gate();
    const fetchMock = vi.fn()
      .mockImplementationOnce(async () => {
        providerStarted.resolve();
        await resumeProvider.promise;
        return completedRun();
      })
      .mockResolvedValueOnce(completedJobs());
    const { service, storePath, id } = await harness(fetchMock);

    const refresh = service.getTask(id);
    await providerStarted.promise;
    await expect(service.upsertTask({ ...input, displayName: 'New display name' }))
      .resolves.toMatchObject({ displayName: 'New display name' });
    resumeProvider.resolve();

    await expect(refresh).resolves.toMatchObject({
      status: 'completed', conclusion: 'cancelled', displayName: 'New display name',
    });
    const restarted = new CiTaskFileStore(storePath);
    await expect(restarted.findOneBy({ id })).resolves.toMatchObject({
      status: 'completed', conclusion: 'cancelled', displayName: 'New display name',
    });
  });

  it.each(['failed', 'outdated'] as const)('keeps the latest durable name in the response and cache after a %s provider refresh', async (outcome) => {
    vi.stubEnv('MOFU_BOOTSTRAP_GITHUB_TOKEN', 'ci-concurrency-test-token');
    const providerStarted = gate();
    const resumeProvider = gate();
    const fetchMock = vi.fn().mockImplementationOnce(async () => {
      providerStarted.resolve();
      await resumeProvider.promise;
      if (outcome === 'failed') throw new Error('Provider unavailable');
      return new Response(JSON.stringify({
        status: 'queued',
        conclusion: null,
        updated_at: new Date(NOW.getTime() - 1_000).toISOString(),
      }));
    });
    const { service, store, id } = await harness(fetchMock, 5_000);
    await store.update(id, {
      status: 'in_progress',
      providerUpdatedAt: NOW,
      displayName: 'Old display name',
    });

    const refresh = service.getTask(id);
    await providerStarted.promise;
    try {
      await expect(service.upsertTask({ ...input, displayName: 'New display name' }))
        .resolves.toMatchObject({ displayName: 'New display name' });
    } finally {
      resumeProvider.resolve();
    }

    const expected = {
      status: 'in_progress', conclusion: null, displayName: 'New display name',
    };
    await expect(refresh).resolves.toMatchObject(expected);
    await expect(store.findOneBy({ id })).resolves.toMatchObject(expected);
    await expect(service.getTask(id)).resolves.toMatchObject(expected);
    expect(fetchMock).toHaveBeenCalledOnce();
  });
});
