import 'reflect-metadata';
import { cloudUploadPrefix, DEFAULT_PRESIGN_EXPIRES_SECONDS } from '../src/services/oss-upload.service';
import { storageDriverService } from '../src/services/storage-driver.service';

vi.mock('../src/services/storage-driver.service', () => ({
  storageDriverService: { removeStagedRelease: vi.fn() },
}));
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BuildRelease } from '../src/entities/build-release.entity';

const databaseMocks = vi.hoisted(() => ({
  createQueryRunner: vi.fn(),
  getRepository: vi.fn(),
  ensureDataSourceInitialized: vi.fn(async () => undefined),
}));
const ossMocks = vi.hoisted(() => ({
  removeReleasePrefix: vi.fn(async () => 0),
}));
const iconMocks = vi.hoisted(() => ({
  resolveReleaseIconUrl: vi.fn(async () => null as string | null),
}));

vi.mock('../src/config/database', () => ({
  AppDataSource: {
    createQueryRunner: databaseMocks.createQueryRunner,
    getRepository: databaseMocks.getRepository,
  },
  ensureDataSourceInitialized: databaseMocks.ensureDataSourceInitialized,
}));

vi.mock('../src/config/env', () => ({
  getEnvironment: () => ({
    storage: {
      region: 'oss-cn-test',
      bucket: 'managed-bucket',
      endpoint: null,
      publicBaseUrl: 'https://cdn.example.com',
    },
  }),
}));

// These tests isolate transaction and policy ordering. Storage is exercised
// through the real gateway in release-integrity.test.ts.
vi.mock('../src/services/release-integrity', () => ({ assertReleaseArtifacts: vi.fn() }));

vi.mock('../src/services/oss-cleanup.service', () => ({
  ossCleanupService: {
    removeReleasePrefix: ossMocks.removeReleasePrefix,
  },
}));

vi.mock('../src/utils/release-icon', () => ({
  resolveReleaseIconUrl: iconMocks.resolveReleaseIconUrl,
}));

import { ProjectReleasePolicy } from '../src/entities/project-release-policy.entity';
import { ReleaseService } from '../src/services/release.service';

function buildRelease(
  activationModeSnapshot: 'immediate' | 'stage',
  status: BuildRelease['status'] = 'pending',
): BuildRelease {
  return {
    id: 7,
    project: 'mofu',
    version: 3,
    requestKey: 'github:mofu:7',
    status,
    activationModeSnapshot,
    ossPrefix: 'fe-build/mofu/3/',
    ossBucket: 'old-bucket',
    ossRegion: 'old-region',
    ossEndpoint: 'https://old.example.com',
    publicUrl: 'https://old.example.com/fe-build/mofu/3/',
    isCurrent: false,
    buildInfo: {
      commit: 'old',
      releaseRequestKey: 'github:mofu:7',
      activationModeSnapshot: 'forged-old-value',
    },
    failureReason: null,
    activatedAt: null,
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  };
}

function installFinalizeHarness(
  release: BuildRelease,
  policy: ProjectReleasePolicy | null = null,
) {
  const repository = {
    findOne: vi.fn(async () => release),
    update: vi.fn(async () => ({ affected: 1 })),
    save: vi.fn(async (value: BuildRelease) => value),
  };
  const policyRepository = {
    findOne: vi.fn(async () => policy),
    save: vi.fn(async (value: ProjectReleasePolicy) => value),
  };
  let transactionActive = false;
  const queryRunner = {
    connect: vi.fn(async () => undefined),
    startTransaction: vi.fn(async () => {
      transactionActive = true;
    }),
    commitTransaction: vi.fn(async () => {
      transactionActive = false;
    }),
    rollbackTransaction: vi.fn(async () => {
      transactionActive = false;
    }),
    release: vi.fn(async () => undefined),
    query: vi.fn(async (sql: string) => (
      sql.includes('GET_LOCK') ? [{ acquired: 1 }] : [{ released: 1 }]
    )),
    manager: {
      getRepository: vi.fn((entity) => (
        entity === ProjectReleasePolicy ? policyRepository : repository
      )),
    },
    get isTransactionActive() {
      return transactionActive;
    },
  };
  databaseMocks.createQueryRunner.mockReturnValue(queryRunner);

  return { queryRunner, repository, policyRepository };
}

describe('release failure transaction cleanup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('releases the connection when transaction startup fails before becoming active', async () => {
    const release = buildRelease('stage');
    const { queryRunner, repository } = installFinalizeHarness(release);
    const failure = new Error('transaction startup failed');
    queryRunner.startTransaction.mockRejectedValueOnce(failure);

    await expect(new ReleaseService().failBuild(release.id, { failureReason: 'Cancelled' }))
      .rejects.toBe(failure);

    expect(queryRunner.release).toHaveBeenCalledOnce();
    expect(queryRunner.rollbackTransaction).not.toHaveBeenCalled();
    expect(repository.findOne).toHaveBeenCalledExactlyOnceWith({ where: { id: release.id }, select: { project: true } });
    expect(repository.save).not.toHaveBeenCalled();
    expect(release.status).toBe('pending');
  });

  it('rolls back and releases a transaction that became active before startup rejected', async () => {
    const release = buildRelease('stage');
    const { queryRunner, repository } = installFinalizeHarness(release);
    const startTransaction = queryRunner.startTransaction.getMockImplementation()!;
    const failure = new Error('transaction startup hook failed');
    queryRunner.startTransaction.mockImplementationOnce(async () => {
      await startTransaction();
      throw failure;
    });

    await expect(new ReleaseService().failBuild(release.id, { failureReason: 'Cancelled' }))
      .rejects.toBe(failure);

    expect(queryRunner.rollbackTransaction).toHaveBeenCalledOnce();
    expect(queryRunner.release).toHaveBeenCalledOnce();
    expect(repository.findOne).toHaveBeenCalledExactlyOnceWith({ where: { id: release.id }, select: { project: true } });
    expect(repository.save).not.toHaveBeenCalled();
    expect(release.status).toBe('pending');
  });

  it('distinguishes a late temporary write from an explicit failure retry', async () => {
    vi.useFakeTimers();
    try {
      const previewId = 'a'.repeat(24);
      const release = { ...buildRelease('stage'), previewId, buildInfo: { stagedUpload: true } };
      const { repository } = installFinalizeHarness(release);
      const service = new ReleaseService();
      const key = cloudUploadPrefix(previewId) + 'index.html';
      const other = cloudUploadPrefix('b'.repeat(24)) + 'index.html';
      const published = release.ossPrefix + 'index.html';
      const objects = new Set([key, other, published]);
      const cleanup = vi.mocked(storageDriverService.removeStagedRelease);
      cleanup.mockImplementation(async id => Number(objects.delete(cloudUploadPrefix(id) + 'index.html')));
      const fail = (failureReason: string) => service.failBuild(release.id, { failureReason });
      // A request was accepted before the client lost its connection.
      let complete!: () => void;
      const inFlight = new Promise<void>(resolve => { complete = resolve; }).then(() => objects.add(key));
      await fail('disconnected');
      expect(release.status).toBe('failed');
      expect(cleanup).toHaveBeenCalledExactlyOnceWith(previewId);
      expect(objects).toEqual(new Set([other, published]));
      const decision = JSON.stringify(release);
      await vi.advanceTimersByTimeAsync((DEFAULT_PRESIGN_EXPIRES_SECONDS + 1) * 1000);
      // The mock provider has not yet committed the object. No release
      // field distinguishes this state from a completed, idle session.
      expect(JSON.stringify(release)).toBe(decision);
      complete();
      await inFlight;
      expect(objects.has(key)).toBe(true);
      await vi.advanceTimersByTimeAsync(24 * 60 * 60 * 1000);
      expect(JSON.stringify(release)).toBe(decision);
      const residualBeforeRetry = objects.has(key);
      await fail('retry');
      await fail('duplicate retry');
      expect(cleanup.mock.calls).toEqual([[previewId], [previewId], [previewId]]);
      expect(objects).toEqual(new Set([other, published]));
      expect(repository.save).toHaveBeenCalledOnce();
      expect(release.failureReason).toBe('disconnected');
      // Diagnostic only. A day is an observation window, not a deletion policy.
      expect(residualBeforeRetry, 'late object present before explicit retry').toBe(true);
    } finally {
      vi.mocked(storageDriverService.removeStagedRelease).mockReset();
      vi.useRealTimers();
    }
  });

  it('commits a pending failure once and preserves its original reason on a retry', async () => {
    const release = buildRelease('stage');
    const { queryRunner, repository } = installFinalizeHarness(release);
    const service = new ReleaseService();

    await expect(service.failBuild(release.id, { failureReason: 'Cancelled by user' }))
      .resolves.toMatchObject({ status: 'failed', isCurrent: false, failureReason: 'Cancelled by user' });
    await expect(service.failBuild(release.id, { failureReason: 'Late retry' }))
      .resolves.toMatchObject({ status: 'failed', failureReason: 'Cancelled by user' });

    expect(repository.save).toHaveBeenCalledOnce();
    expect(queryRunner.commitTransaction).toHaveBeenCalledTimes(2);
    expect(queryRunner.release).toHaveBeenCalledTimes(2);
    expect(queryRunner.rollbackTransaction).not.toHaveBeenCalled();
  });

  it.each(['uploaded', 'active'] as const)('keeps a %s release intact when a late failure report arrives', async (status) => {
    const release = buildRelease('stage', status);
    release.isCurrent = status === 'active';
    const { queryRunner, repository } = installFinalizeHarness(release);

    await expect(new ReleaseService().failBuild(release.id, { failureReason: 'Late failure' }))
      .rejects.toMatchObject({ statusCode: 409 });

    expect(release).toMatchObject({ status, isCurrent: status === 'active', failureReason: null });
    expect(repository.save).not.toHaveBeenCalled();
    expect(queryRunner.commitTransaction).not.toHaveBeenCalled();
    expect(queryRunner.rollbackTransaction).toHaveBeenCalledOnce();
    expect(queryRunner.release).toHaveBeenCalledOnce();
  });
});

describe('release finalization build mode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    iconMocks.resolveReleaseIconUrl.mockResolvedValue(null);
  });

  it('stores a staged upload without replacing the current release', async () => {
    const release = buildRelease('stage');
    const { queryRunner, repository } = installFinalizeHarness(release);

    const result = await new ReleaseService().finalizeBuild(release.id, {
      buildInfo: {
        commit: 'new',
        releaseRequestKey: 'forged-request-key',
        activationModeSnapshot: 'immediate',
      },
    });

    expect(repository.update).not.toHaveBeenCalled();
    expect(repository.save).toHaveBeenCalledOnce();
    expect(result).toMatchObject({
      status: 'uploaded',
      isCurrent: false,
      activationModeSnapshot: 'stage',
      ossPrefix: 'fe-build/mofu/3/',
      ossBucket: 'managed-bucket',
      ossRegion: 'oss-cn-test',
      publicUrl: 'https://cdn.example.com/fe-build/mofu/3/',
      activatedAt: null,
      buildInfo: {
        commit: 'new',
        releaseRequestKey: 'github:mofu:7',
      },
    });
    expect(result.buildInfo).not.toHaveProperty('activationModeSnapshot');
    expect(queryRunner.commitTransaction).toHaveBeenCalledOnce();
    expect(queryRunner.rollbackTransaction).not.toHaveBeenCalled();
  });

  it('preserves immediate activation behavior', async () => {
    const release = buildRelease('immediate');
    const policy = {
      project: 'mofu',
      enabled: true,
      candidateBuildId: 8,
      revision: 5,
    } as ProjectReleasePolicy;
    const { repository, policyRepository } = installFinalizeHarness(release, policy);

    const result = await new ReleaseService().finalizeBuild(release.id, {});

    expect(repository.update).toHaveBeenCalledWith(
      { project: 'mofu', isCurrent: true },
      { isCurrent: false, status: 'uploaded' },
    );
    expect(result.status).toBe('active');
    expect(result.isCurrent).toBe(true);
    expect(result.activatedAt).toBeInstanceOf(Date);
    expect(policy).toMatchObject({
      enabled: false,
      candidateBuildId: null,
      revision: 6,
    });
    expect(policyRepository.save).toHaveBeenCalledWith(policy);
  });

  it('treats a repeated staged finalize as a read-only success', async () => {
    const release = buildRelease('stage', 'uploaded');
    const { queryRunner, repository } = installFinalizeHarness(release);

    const result = await new ReleaseService().finalizeBuild(release.id, {
      buildInfo: { commit: 'retry' },
    });

    expect(result).toBe(release);
    expect(repository.update).not.toHaveBeenCalled();
    expect(repository.save).not.toHaveBeenCalled();
    expect(queryRunner.commitTransaction).toHaveBeenCalledOnce();
  });

  it('rolls back and releases the project mutex when finalize is rejected', async () => {
    const release = buildRelease('stage', 'failed');
    const { queryRunner } = installFinalizeHarness(release);

    await expect(new ReleaseService().finalizeBuild(release.id, {})).rejects.toThrow();

    expect(queryRunner.rollbackTransaction).toHaveBeenCalledOnce();
    expect(queryRunner.query).toHaveBeenLastCalledWith(
      'SELECT RELEASE_LOCK(?) AS released',
      [expect.stringMatching(/^mofu:release-reserve:/)],
    );
    expect(queryRunner.release).toHaveBeenCalledOnce();
  });

  it('locks policy before build and current rows when activating a candidate', async () => {
    const release = buildRelease('stage', 'uploaded');
    const policy = {
      project: 'mofu',
      enabled: true,
      candidateBuildId: release.id,
      revision: 2,
    } as ProjectReleasePolicy;
    const lockOrder: string[] = [];
    const policyRepository = {
      findOne: vi.fn(async () => {
        lockOrder.push('policy');
        return policy;
      }),
      save: vi.fn(async (value: ProjectReleasePolicy) => {
        lockOrder.push('policy-save');
        return value;
      }),
    };
    const buildRepository = {
      findOne: vi.fn(async () => {
        lockOrder.push('build');
        return release;
      }),
      update: vi.fn(async () => {
        lockOrder.push('current');
        return { affected: 1 };
      }),
      save: vi.fn(async (value: BuildRelease) => {
        lockOrder.push('save');
        return value;
      }),
    };
    let transactionActive = false;
    const queryRunner = {
      connect: vi.fn(async () => undefined),
      startTransaction: vi.fn(async () => {
        transactionActive = true;
      }),
      commitTransaction: vi.fn(async () => {
        transactionActive = false;
      }),
      rollbackTransaction: vi.fn(async () => {
        transactionActive = false;
      }),
      release: vi.fn(async () => undefined),
      query: vi.fn(async (sql: string) => {
        if (sql.includes('GET_LOCK')) {
          lockOrder.push('project-lock');
          return [{ acquired: 1 }];
        }
        lockOrder.push('project-unlock');
        return [{ released: 1 }];
      }),
      manager: {
        getRepository: vi.fn((entity) => (
          entity === ProjectReleasePolicy ? policyRepository : buildRepository
        )),
      },
      get isTransactionActive() {
        return transactionActive;
      },
    };
    databaseMocks.createQueryRunner.mockReturnValue(queryRunner);

    const result = await new ReleaseService().activateBuild('mofu', release.id);

    expect(lockOrder).toEqual([
      'project-lock', 'policy', 'build', 'current', 'save', 'policy-save', 'project-unlock',
    ]);
    expect(policyRepository.findOne).toHaveBeenCalledWith({
      where: { project: 'mofu' },
      lock: { mode: 'pessimistic_write' },
    });
    expect(result).toMatchObject({ status: 'active', isCurrent: true });
    expect(policy).toMatchObject({ enabled: false, candidateBuildId: null, revision: 3 });
  });

  it('refreshes icon metadata from the latest locked row without rewinding release state', async () => {
    const staleRelease = buildRelease('stage', 'uploaded');
    staleRelease.publicUrl = 'https://cdn.example.com/fe-build/mofu/3/';
    const promotedRelease = {
      ...staleRelease,
      status: 'active' as const,
      isCurrent: true,
      activatedAt: new Date('2026-08-23T00:00:00Z'),
      buildInfo: { commit: 'promoted' },
    };
    iconMocks.resolveReleaseIconUrl.mockResolvedValue(
      'https://cdn.example.com/fe-build/mofu/3/favicon.ico',
    );
    databaseMocks.getRepository.mockReturnValue({
      findOne: vi.fn(async () => staleRelease),
    });
    const lockedRepository = {
      findOne: vi.fn(async () => promotedRelease),
      save: vi.fn(async (value: BuildRelease) => value),
    };
    let transactionActive = false;
    const queryRunner = {
      connect: vi.fn(async () => undefined),
      startTransaction: vi.fn(async () => {
        transactionActive = true;
      }),
      commitTransaction: vi.fn(async () => {
        transactionActive = false;
      }),
      rollbackTransaction: vi.fn(async () => {
        transactionActive = false;
      }),
      release: vi.fn(async () => undefined),
      query: vi.fn(async (sql: string) => (
        sql.includes('GET_LOCK') ? [{ acquired: 1 }] : [{ released: 1 }]
      )),
      manager: {
        getRepository: vi.fn(() => lockedRepository),
      },
      get isTransactionActive() {
        return transactionActive;
      },
    };
    databaseMocks.createQueryRunner.mockReturnValue(queryRunner);

    const service = new ReleaseService();
    const result = await service.getBuildDetail('mofu', staleRelease.version);

    expect(result).toMatchObject({
      status: 'active',
      isCurrent: true,
      iconUrl: 'https://cdn.example.com/fe-build/mofu/3/favicon.ico',
      buildInfo: {
        commit: 'promoted',
        iconUrl: 'https://cdn.example.com/fe-build/mofu/3/favicon.ico',
      },
    });
    expect(lockedRepository.findOne).toHaveBeenCalledWith({
      where: { id: staleRelease.id, project: staleRelease.project },
      lock: { mode: 'pessimistic_write' },
    });
    expect(lockedRepository.save).toHaveBeenCalledWith(expect.objectContaining({
      status: 'active',
      isCurrent: true,
    }));
    expect(staleRelease).toMatchObject({ status: 'uploaded', isCurrent: false });

    lockedRepository.findOne.mockResolvedValueOnce(null);
    lockedRepository.save.mockClear();
    const afterDeletion = await service.getBuildDetail('mofu', staleRelease.version);
    expect(afterDeletion).toMatchObject({ status: 'uploaded', isCurrent: false });
    expect(lockedRepository.save).not.toHaveBeenCalled();
  });

  it('deletes the project policy before builds so a recreated project starts clean', async () => {
    const deleteOrder: unknown[] = [];
    let transactionActive = false;
    const queryRunner = {
      connect: vi.fn(async () => undefined),
      startTransaction: vi.fn(async () => {
        transactionActive = true;
      }),
      commitTransaction: vi.fn(async () => {
        transactionActive = false;
      }),
      rollbackTransaction: vi.fn(async () => {
        transactionActive = false;
      }),
      release: vi.fn(async () => undefined),
      query: vi.fn(async (sql: string) => (
        sql.includes('GET_LOCK') ? [{ acquired: 1 }] : [{ released: 1 }]
      )),
      manager: {
        existsBy: vi.fn(async () => false),
        findOneBy: vi.fn(async () => null),
        getRepository: vi.fn(() => ({
          find: vi.fn(async () => []),
        })),
        delete: vi.fn(async (entity: unknown) => {
          deleteOrder.push(entity);
          return { affected: entity === ProjectReleasePolicy ? 1 : 0 };
        }),
      },
      get isTransactionActive() {
        return transactionActive;
      },
    };
    databaseMocks.createQueryRunner.mockReturnValue(queryRunner);

    const result = await new ReleaseService().deleteProject('mofu');

    expect(deleteOrder[0]).toBe(ProjectReleasePolicy);
    expect(deleteOrder[1]).toBe(BuildRelease);
    expect(result.deletedReleasePolicyCount).toBe(1);
    expect(queryRunner.commitTransaction).toHaveBeenCalledOnce();
    expect(queryRunner.query).toHaveBeenNthCalledWith(
      1,
      'SELECT GET_LOCK(?, ?) AS acquired',
      [expect.stringMatching(/^mofu:release-reserve:/), 5],
    );
    expect(queryRunner.query).toHaveBeenLastCalledWith(
      'SELECT RELEASE_LOCK(?) AS released',
      [expect.stringMatching(/^mofu:release-reserve:/)],
    );
  });
});
