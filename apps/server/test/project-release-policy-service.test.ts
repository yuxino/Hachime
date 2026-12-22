import 'reflect-metadata';
import type { EntityManager } from 'typeorm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const databaseMocks = vi.hoisted(() => ({
  ensureDataSourceInitialized: vi.fn(async () => undefined),
  transaction: vi.fn(),
}));

vi.mock('../src/config/database', () => ({
  AppDataSource: { transaction: databaseMocks.transaction },
  ensureDataSourceInitialized: databaseMocks.ensureDataSourceInitialized,
}));

import { ProjectReleasePolicy } from '../src/entities/project-release-policy.entity';
import { ProjectReleasePolicyService } from '../src/services/project-release-policy.service';

function buildManager(buildMode: unknown) {
  const repository = {
    findOne: vi.fn(async () => (
      buildMode === null ? null : { buildMode }
    )),
  };
  const manager = {
    getRepository: vi.fn(() => repository),
  } as unknown as EntityManager;

  return { manager, repository };
}

describe('project release policy build mode', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('reads the normalized project policy through the supplied transaction manager', async () => {
    const { manager, repository } = buildManager('stage');

    const result = await new ProjectReleasePolicyService().getBuildMode(' Mofu ', manager);

    expect(manager.getRepository).toHaveBeenCalledWith(ProjectReleasePolicy);
    expect(repository.findOne).toHaveBeenCalledWith({
      where: { project: 'mofu' },
      select: { buildMode: true },
    });
    expect(result).toBe('stage');
  });

  it('defaults projects without a policy row to immediate activation', async () => {
    const { manager } = buildManager(null);

    await expect(
      new ProjectReleasePolicyService().getBuildMode('mofu', manager),
    ).resolves.toBe('immediate');
  });

  it('rejects a corrupted persisted build mode instead of creating a stuck release', async () => {
    const { manager } = buildManager('staged');

    await expect(
      new ProjectReleasePolicyService().getBuildMode('mofu', manager),
    ).rejects.toThrow('构建模式无效');
  });

  it('provides a shared transaction boundary for later policy updates', async () => {
    const manager = {} as EntityManager;
    databaseMocks.transaction.mockImplementation(async (operation) => operation(manager));
    const operation = vi.fn(async (receivedManager: EntityManager) => (
      receivedManager === manager ? 'committed' : 'wrong-manager'
    ));

    await expect(
      new ProjectReleasePolicyService().withTransaction(operation),
    ).resolves.toBe('committed');
    expect(databaseMocks.ensureDataSourceInitialized).toHaveBeenCalledOnce();
    expect(databaseMocks.transaction).toHaveBeenCalledWith(operation);
  });
});
