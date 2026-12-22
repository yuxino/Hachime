import {
  mkdtempSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CiTask } from '../src/models/ci-task';
import { CiTaskFileStore } from '../src/storage/ci-task-file-store';

const RUN_ID = '9223372036854775807';
const NOW = new Date('2026-08-26T08:00:00.000Z');
const temporaryDirectories: string[] = [];

function temporaryStorePath(): string {
  const directory = mkdtempSync(join(tmpdir(), 'mofu-api-ci-tasks-'));
  temporaryDirectories.push(directory);
  return join(directory, 'nested', 'ci-tasks.json');
}

function task(store: CiTaskFileStore, overrides: Partial<CiTask> = {}): CiTask {
  return store.create({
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
    ...overrides,
  });
}

afterEach(() => {
  vi.restoreAllMocks();
  while (temporaryDirectories.length > 0) {
    rmSync(temporaryDirectories.pop()!, { recursive: true, force: true });
  }
});

describe('CI task atomic file store', () => {
  it('loads the same task and 64-bit run ID after a process-style restart', async () => {
    const storePath = temporaryStorePath();
    const first = new CiTaskFileStore(storePath, { now: () => NOW });
    const saved = await first.save(task(first, {
      jobs: [{
        id: '97904667524',
        name: 'Build',
        status: 'in_progress',
        conclusion: null,
        htmlUrl: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}/job/97904667524`,
        steps: [{
          number: 1,
          name: 'Legacy step',
          status: 'completed',
          conclusion: 'success',
        }],
      }],
    }));

    const restarted = new CiTaskFileStore(storePath, { now: () => new Date(NOW.getTime() + 1_000) });
    await expect(restarted.findOneBy({ id: saved.id })).resolves.toMatchObject({
      id: 1,
      workflowRunId: RUN_ID,
      createdAt: NOW,
      jobs: [{
        id: '97904667524',
        htmlUrl: `https://github.com/acme-labs/mofu/actions/runs/${RUN_ID}/job/97904667524`,
        steps: [{ startedAt: null, completedAt: null }],
      }],
    });

    expect(statSync(storePath).mode & 0o777).toBe(0o600);
    expect(statSync(dirname(storePath)).mode & 0o777).toBe(0o700);

    const document = JSON.parse(readFileSync(storePath, 'utf8')) as {
      version: number;
      nextId: number;
      tasks: Array<{ workflowRunId: string }>;
    };
    expect(document).toMatchObject({
      version: 1,
      nextId: 2,
      tasks: [{ workflowRunId: RUN_ID }],
    });
  });

  it('serializes concurrent duplicate saves into one durable identity and stable ID', async () => {
    const storePath = temporaryStorePath();
    const store = new CiTaskFileStore(storePath, { now: () => NOW });

    const results = await Promise.all(
      Array.from({ length: 40 }, (_value, index) => store.save(task(store, {
        displayName: `Attempt ${index}`,
      }))),
    );

    expect(new Set(results.map((result) => result.id))).toEqual(new Set([1]));
    await expect(store.find()).resolves.toHaveLength(1);
    const document = JSON.parse(readFileSync(storePath, 'utf8')) as { tasks: unknown[] };
    expect(document.tasks).toHaveLength(1);
  });

  it('never lets concurrent first writers relabel one GitHub Run', async () => {
    const store = new CiTaskFileStore(temporaryStorePath(), { now: () => NOW });
    const [first, second] = await Promise.all([
      store.save(task(store, {
        kind: 'release',
        project: 'mofu',
      })),
      store.save(task(store, {
        kind: 'bootstrap',
        project: 'other',
      })),
    ]);

    expect(first).toMatchObject({ project: 'mofu', kind: 'release' });
    expect(second).toMatchObject({ project: 'mofu', kind: 'release' });
    const stored = await store.find();
    expect(stored).toMatchObject([{ project: 'mofu', kind: 'release' }]);
  });

  it('preserves the durable snapshot and permits later updates after rejecting an invalid patch', async () => {
    const storePath = temporaryStorePath();
    const store = new CiTaskFileStore(storePath, { now: () => NOW });
    const saved = await store.save(task(store));
    const originalBytes = readFileSync(storePath, 'utf8');

    await expect(store.update(saved.id, { displayName: 'x'.repeat(201) }))
      .rejects.toThrow('displayName');

    expect(readFileSync(storePath, 'utf8')).toBe(originalBytes);
    await expect(store.update(saved.id, { displayName: 'Recovered' }))
      .resolves.toMatchObject({ id: saved.id, displayName: 'Recovered', status: 'queued' });
    const restarted = new CiTaskFileStore(storePath);
    await expect(restarted.find()).resolves.toMatchObject([{
      id: saved.id,
      displayName: 'Recovered',
      status: 'queued',
      project: 'mofu',
      workflowRunId: RUN_ID,
    }]);
  });

  it('quarantines corrupt bytes without logging them and recreates a writable store', async () => {
    const storePath = temporaryStorePath();
    const secretMarker = 'corrupt-secret-that-must-not-be-logged';
    mkdirSync(dirname(storePath), { recursive: true, mode: 0o700 });
    writeFileSync(storePath, `{not-json:${secretMarker}`, { mode: 0o600 });
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const store = new CiTaskFileStore(storePath, { now: () => NOW });

    await expect(store.save(task(store))).resolves.toMatchObject({ id: 1 });

    const siblings = readdirSync(join(storePath, '..'));
    const quarantine = siblings.find((name) => name.startsWith('ci-tasks.json.corrupt-'));
    expect(quarantine).toBeDefined();
    expect(readFileSync(join(storePath, '..', quarantine!), 'utf8')).toContain(secretMarker);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(secretMarker);
    expect(JSON.parse(readFileSync(storePath, 'utf8'))).toMatchObject({
      version: 1,
      nextId: 2,
      tasks: [{ id: 1 }],
    });
  });

  it('refuses a directory target without moving or replacing that directory', async () => {
    const directoryPath = mkdtempSync(join(tmpdir(), 'mofu-api-ci-task-directory-'));
    temporaryDirectories.push(directoryPath);
    const store = new CiTaskFileStore(directoryPath, { now: () => NOW });

    await expect(store.initialize()).rejects.toThrow('普通文件');
    expect(statSync(directoryPath).isDirectory()).toBe(true);
  });
});
