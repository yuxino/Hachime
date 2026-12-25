import 'reflect-metadata';
import { DataSource, type QueryRunner } from 'typeorm';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DomainBinding } from '../src/entities/domain-binding.entity';
import { ProjectRuntimeConfig } from '../src/entities/project-runtime-config.entity';
import { BuildRelease } from '../src/entities/build-release.entity';
import { ReleaseReservationService } from '../src/services/release-reservation.service';
import { buildProjectReleaseLockName } from '../src/utils/project-release-lock';

const TEST_STORAGE = {
  region: 'oss-cn-test',
  bucket: 'mofu-test',
  endpoint: null,
  publicBaseUrl: 'https://cdn.example.com',
};

function waitForTurn(): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, 1));
}

class FakeReservationDatabase {
  readonly releases: BuildRelease[] = [];
  createdRunners = 0;
  releasedLocks = 0;
  failNextSaveWithDeadlock = false;
  private nextId = 1;
  private readonly heldLocks = new Set<string>();
  private readonly waiters = new Map<string, Array<() => void>>();

  createQueryRunner(): QueryRunner {
    this.createdRunners += 1;
    let heldLock: string | null = null;
    let transactionActive = false;

    const repository = {
      findOne: async ({ where }: { where: { id?: number; project?: string; requestKey?: string } }) => {
        await waitForTurn();
        return this.releases.find(
          (release) =>
            (where.id === undefined || release.id === where.id) &&
            (where.project === undefined || release.project === where.project) &&
            (where.requestKey === undefined || release.requestKey === where.requestKey),
        ) || null;
      },
      find: async ({ where }: { where: { project: string } }) => {
        await waitForTurn();
        return this.releases.filter(
          (release) => release.project === where.project && release.requestKey === null,
        );
      },
      create: (value: Partial<BuildRelease>) => value as BuildRelease,
      save: async (release: BuildRelease) => {
        await waitForTurn();
        if (this.failNextSaveWithDeadlock) {
          this.failNextSaveWithDeadlock = false;
          throw Object.assign(new Error('deadlock'), { code: 'ER_LOCK_DEADLOCK' });
        }
        if (this.releases.some(
          (item) => item.project === release.project && item.requestKey === release.requestKey,
        )) {
          throw Object.assign(new Error('duplicate request key'), { code: 'ER_DUP_ENTRY' });
        }
        if (this.releases.some(
          (item) => item.project === release.project && item.version === release.version,
        )) {
          throw Object.assign(new Error('duplicate version'), { code: 'ER_DUP_ENTRY' });
        }

        release.id = this.nextId;
        this.nextId += 1;
        release.isCurrent = false;
        release.failureReason = null;
        release.activatedAt = null;
        release.createdAt = new Date();
        release.updatedAt = new Date();
        this.releases.push(release);
        return release;
      },
    };

    const queryBuilder = {
      project: '',
      select() {
        return this;
      },
      where(_sql: string, parameters: { project: string }) {
        this.project = parameters.project;
        return this;
      },
      getRawOne: async () => {
        await waitForTurn();
        const versions = this.releases
          .filter((release) => release.project === queryBuilder.project)
          .map((release) => release.version);
        return { maxVersion: versions.length > 0 ? String(Math.max(...versions)) : null };
      },
    };

    const runner = {
      connect: async () => undefined,
      startTransaction: async () => {
        transactionActive = true;
      },
      commitTransaction: async () => {
        transactionActive = false;
      },
      rollbackTransaction: async () => {
        transactionActive = false;
      },
      release: async () => undefined,
      get isTransactionActive() {
        return transactionActive;
      },
      query: async (sql: string, parameters: unknown[]) => {
        if (sql.startsWith('UPDATE `build_releases`')) {
          const requestKey = String(parameters[0]);
          const id = Number(parameters[1]);
          const release = this.releases.find((item) => item.id === id);
          if (release && release.requestKey === null) {
            (release as { requestKey: string | null }).requestKey = requestKey;
          }
          return { affectedRows: release ? 1 : 0 };
        }

        const lockName = String(parameters[0]);
        if (sql.includes('GET_LOCK')) {
          await this.acquire(lockName);
          heldLock = lockName;
          return [{ acquired: 1 }];
        }
        if (sql.includes('RELEASE_LOCK')) {
          if (heldLock === lockName) {
            this.releaseLock(lockName);
            heldLock = null;
            this.releasedLocks += 1;
            return [{ released: 1 }];
          }
          return [{ released: 0 }];
        }
        throw new Error(`Unexpected query: ${sql}`);
      },
      manager: {
        existsBy: async (target: unknown, where: { project: string }) => (
          target === BuildRelease && this.releases.some(item => item.project === where.project)
        ),
        getRepository: () => repository,
        createQueryBuilder: () => queryBuilder,
      },
    };

    return runner as unknown as QueryRunner;
  }

  private async acquire(name: string): Promise<void> {
    if (!this.heldLocks.has(name)) {
      this.heldLocks.add(name);
      return;
    }

    await new Promise<void>((resolve) => {
      const queue = this.waiters.get(name) || [];
      queue.push(resolve);
      this.waiters.set(name, queue);
    });
  }

  private releaseLock(name: string): void {
    const queue = this.waiters.get(name) || [];
    const next = queue.shift();
    if (next) {
      this.waiters.set(name, queue);
      next();
      return;
    }

    this.waiters.delete(name);
    this.heldLocks.delete(name);
  }
}

function createFakeService(
  database: FakeReservationDatabase,
  buildMode: 'immediate' | 'stage' = 'immediate',
) {
  const options = {
    createQueryRunner: () => database.createQueryRunner(),
    getStorage: () => TEST_STORAGE,
    getBuildMode: async () => buildMode,
    lockTimeoutSeconds: 1,
  };
  return new ReleaseReservationService(options);
}

describe('release reservation concurrency', () => {
  it.each(['immediate', 'stage'] as const)('keeps preview requests distinct under %s policy', async mode => {
    const database = new FakeReservationDatabase();
    const service = createFakeService(database, mode);
    const request = { project: 'demo', requestKey: 'preview:once', previewOnly: true,
      buildInfo: { activationModeSnapshot: 'immediate', previewOnly: false } };
    const [first, retry] = await Promise.all([service.reserveBuild(request), service.reserveBuild(request)]);
    expect(first).toMatchObject({ id: retry.id, version: 1, activationModeSnapshot: 'stage',
      buildInfo: { previewOnly: true } });
    await expect(service.reserveBuild({ ...request, previewOnly: false })).rejects.toMatchObject({ statusCode: 409 });
    const normal = { project: 'demo', requestKey: 'normal:next', buildInfo: { previewOnly: true } };
    const next = await service.reserveBuild(normal);
    expect(next.activationModeSnapshot).toBe(mode);
    expect(next.buildInfo).not.toHaveProperty('previewOnly');
    await expect(service.reserveBuild({ ...normal, previewOnly: true })).rejects.toMatchObject({ statusCode: 409 });
    expect(database.releases).toHaveLength(2);
  });

  it('returns one durable row for many concurrent requests with the same key', async () => {
    const database = new FakeReservationDatabase();
    const service = createFakeService(database);
    const results = await Promise.all(Array.from({ length: 25 }, () => service.reserveBuild({
      project: 'Mofu',
      requestKey: 'github:mofu:shared-request',
      buildInfo: { commit: 'abc123', releaseRequestKey: 'forged:value' },
    })));

    expect(new Set(results.map((release) => release.id))).toEqual(new Set([1]));
    expect(database.releases).toHaveLength(1);
    expect(new Set(results.map(release => release.previewId)).size).toBe(1);
    expect(results[0].previewId).toMatch(/^[0-9a-f]{24}$/);
    expect(database.releases[0]).toMatchObject({
      project: 'mofu',
      version: 1,
      requestKey: 'github:mofu:shared-request',
      buildInfo: {
        commit: 'abc123',
        releaseRequestKey: 'github:mofu:shared-request',
      },
    });
    expect(database.releasedLocks).toBe(25);
  });

  it('serializes distinct request keys into gap-free unique project versions', async () => {
    const database = new FakeReservationDatabase();
    const service = createFakeService(database);
    const results = await Promise.all(Array.from({ length: 20 }, (_, index) => service.reserveBuild({
      project: 'mofu',
      requestKey: `github:mofu:request-${String(index).padStart(2, '0')}`,
    })));

    expect(results.map((release) => release.version).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 20 }, (_, index) => index + 1),
    );
    expect(new Set(results.map(release => release.previewId)).size).toBe(20);
    expect(new Set(database.releases.map((release) => release.requestKey)).size).toBe(20);
  });

  it('releases the mutex and retries a bounded transient deadlock', async () => {
    const database = new FakeReservationDatabase();
    database.failNextSaveWithDeadlock = true;
    const service = createFakeService(database);

    const release = await service.reserveBuild({
      project: 'mofu',
      requestKey: 'github:mofu:retry-deadlock',
    });

    expect(release.version).toBe(1);
    expect(database.createdRunners).toBe(2);
    expect(database.releasedLocks).toBe(2);
    expect(buildProjectReleaseLockName('mofu')).toHaveLength(61);
  });

  it('promotes and reuses a legacy JSON-only key during deployment overlap', async () => {
    const database = new FakeReservationDatabase();
    database.releases.push({
      id: 40,
      project: 'mofu',
      version: 7,
      requestKey: null,
      previewId: null,
      status: 'pending',
      ossPrefix: 'fe-build/mofu/7/',
      ossBucket: 'mofu-test',
      ossRegion: 'oss-cn-test',
      ossEndpoint: null,
      publicUrl: 'https://cdn.example.com/fe-build/mofu/7/',
      isCurrent: false,
      buildInfo: { releaseRequestKey: 'github:mofu:legacy-overlap' },
      failureReason: null,
      activatedAt: null,
      createdAt: new Date(),
      updatedAt: new Date(),
    });
    const service = createFakeService(database);

    const release = await service.reserveBuild({
      project: 'mofu',
      requestKey: 'github:mofu:legacy-overlap',
    });

    expect(release.id).toBe(40);
    expect(release.previewId).toBeNull();
    expect(release.requestKey).toBe('github:mofu:legacy-overlap');
    expect(database.releases).toHaveLength(1);
  });

  it('keeps the validated compatibility mirror for an old worker retrying after a new write', async () => {
    const database = new FakeReservationDatabase();
    const service = createFakeService(database);
    const release = await service.reserveBuild({
      project: 'mofu',
      requestKey: 'github:mofu:new-then-old',
      buildInfo: { releaseRequestKey: 'attacker-controlled-value' },
    });

    const oldWorkerMatch = database.releases.find(
      (item) => item.buildInfo?.releaseRequestKey === 'github:mofu:new-then-old',
    );
    expect(oldWorkerMatch?.id).toBe(release.id);
    expect(oldWorkerMatch?.requestKey).toBe('github:mofu:new-then-old');
  });

  it('snapshots the server-side project build mode and rejects a forged buildInfo snapshot', async () => {
    const database = new FakeReservationDatabase();
    const service = createFakeService(database, 'stage');

    const release = await service.reserveBuild({
      project: 'mofu',
      requestKey: 'github:mofu:stage-snapshot',
      buildInfo: {
        activationModeSnapshot: 'immediate',
        commit: 'abc123',
      },
    });

    expect(release).toMatchObject({
      activationModeSnapshot: 'stage',
      buildInfo: {
        commit: 'abc123',
      },
    });
    expect(release.buildInfo).not.toHaveProperty('activationModeSnapshot');
  });
});

const integrationUrl = process.env.MOFU_TEST_MYSQL_URL?.trim() || '';
const runMySqlIntegration = process.env.MOFU_RUN_MYSQL_INTEGRATION === '1';
if (runMySqlIntegration) {
  const databaseName = new URL(integrationUrl).pathname.replace(/^\//, '');
  if (databaseName !== 'mofu_api_reservation_test') {
    throw new Error(
      'MySQL integration tests require the dedicated mofu_api_reservation_test database',
    );
  }
}

describe.skipIf(!runMySqlIntegration)('release reservation against MySQL', () => {
  let dataSource: DataSource;

  beforeAll(async () => {
    dataSource = new DataSource({
      type: 'mysql',
      url: integrationUrl,
      charset: 'utf8mb4',
      entities: [BuildRelease, DomainBinding, ProjectRuntimeConfig],
      synchronize: true,
      dropSchema: true,
    });
    await dataSource.initialize();
  }, 30_000);

  afterAll(async () => {
    if (dataSource?.isInitialized) {
      await dataSource.destroy();
    }
  });

  it('enforces idempotency and version allocation across real pooled connections', async () => {
    const service = new ReleaseReservationService({
      createQueryRunner: () => dataSource.createQueryRunner(),
      getStorage: () => TEST_STORAGE,
      getBuildMode: async () => 'immediate',
    });

    const sameKey = await Promise.all(Array.from({ length: 12 }, () => service.reserveBuild({
      project: 'mofu',
      requestKey: 'github:mofu:mysql-shared',
    })));
    const distinctKeys = await Promise.all(Array.from({ length: 10 }, (_, index) => (
      service.reserveBuild({
        project: 'mofu',
        requestKey: `github:mofu:mysql-${String(index).padStart(2, '0')}`,
      })
    )));

    expect(new Set(sameKey.map((release) => release.id)).size).toBe(1);
    expect(new Set([...sameKey, ...distinctKeys].map(release => release.previewId)).size).toBe(11);
    expect(distinctKeys.map((release) => release.version).sort((a, b) => a - b)).toEqual(
      Array.from({ length: 10 }, (_, index) => index + 2),
    );
    expect(await dataSource.getRepository(BuildRelease).count()).toBe(11);

    const draft = { project: 'mofu', requestKey: 'mysql:preview', previewOnly: true };
    const candidate = await service.reserveBuild(draft);
    const [same, incompatible] = await Promise.allSettled([
      service.reserveBuild({ ...draft, expectedPreviewId: candidate.previewId! }),
      service.reserveBuild({ ...draft, previewOnly: false }),
    ]);
    expect(same).toMatchObject({ status: 'fulfilled', value: { id: candidate.id, activationModeSnapshot: 'stage' } });
    expect(incompatible).toMatchObject({ status: 'rejected', reason: { statusCode: 409 } });
    expect(await dataSource.getRepository(BuildRelease).count()).toBe(12);
  }, 30_000);
});
