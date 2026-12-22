import 'reflect-metadata';
import { describe, expect, it, vi } from 'vitest';
import type { BuildRelease } from '../src/entities/build-release.entity';

const databaseMocks = vi.hoisted(() => ({
  ensureDataSourceInitialized: vi.fn(async () => undefined),
}));
const ciTaskMocks = vi.hoisted(() => ({
  upsertReleaseFromBuildInfo: vi.fn(async () => null),
}));

vi.mock('../src/config/database', () => ({
  AppDataSource: { createQueryRunner: vi.fn(), getRepository: vi.fn() },
  ensureDataSourceInitialized: databaseMocks.ensureDataSourceInitialized,
}));

vi.mock('../src/config/env', () => ({
  getEnvironment: () => ({
    storage: {
      region: 'oss-cn-test', bucket: 'mofu-test', endpoint: null,
      publicBaseUrl: 'https://cdn.example.com',
    },
  }),
}));

vi.mock('../src/services/ci-task.service', () => ({
  ciTaskService: ciTaskMocks,
}));

import { ReleaseService } from '../src/services/release.service';

describe('release CI task capture', () => {
  it('upserts the push-triggered GitHub run after an idempotent reservation', async () => {
    const release = {
      id: 3,
      project: 'mofu',
      version: 8,
    } as BuildRelease;
    const service = new ReleaseService();
    const reservationService = (
      service as unknown as {
        reservationService: { reserveBuild: (input: unknown) => Promise<BuildRelease> };
      }
    ).reservationService;
    vi.spyOn(reservationService, 'reserveBuild').mockResolvedValue(release);
    const buildInfo = {
      github: {
        repository: 'acme-labs/mofu',
        runId: '4294967297',
        runUrl: 'https://github.com/acme-labs/mofu/actions/runs/4294967297',
      },
    };

    await expect(service.reserveBuild({
      project: 'mofu',
      requestKey: 'github:acme-labs/mofu:4294967297',
      buildInfo,
    })).resolves.toBe(release);

    expect(ciTaskMocks.upsertReleaseFromBuildInfo).toHaveBeenCalledWith('mofu', buildInfo);
  });

  it('keeps a successful reservation when observational CI task capture fails', async () => {
    const release = {
      id: 4,
      project: 'mofu',
      version: 9,
    } as BuildRelease;
    const service = new ReleaseService();
    const reservationService = (
      service as unknown as {
        reservationService: { reserveBuild: (input: unknown) => Promise<BuildRelease> };
      }
    ).reservationService;
    vi.spyOn(reservationService, 'reserveBuild').mockResolvedValue(release);
    ciTaskMocks.upsertReleaseFromBuildInfo.mockRejectedValueOnce(
      new Error('github-secret-must-not-leak'),
    );
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const buildInfo = {
      github: {
        repository: 'acme-labs/mofu',
        runId: '4294967299',
        runUrl: 'https://github.com/acme-labs/mofu/actions/runs/4294967299',
        token: 'github-secret-must-not-leak',
      },
    };

    await expect(service.reserveBuild({
      project: 'mofu',
      requestKey: 'github:acme-labs/mofu:4294967299',
      buildInfo,
    })).resolves.toBe(release);

    expect(warn).toHaveBeenCalledWith('构建版本已预留，但 CI 任务跟踪记录失败: mofu');
    expect(JSON.stringify(warn.mock.calls)).not.toContain('github-secret-must-not-leak');
  });
});
