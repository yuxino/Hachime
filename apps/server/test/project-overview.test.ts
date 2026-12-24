import 'reflect-metadata';
import { FindOperator, type FindOneOptions, type FindOptionsWhere } from 'typeorm';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { BuildRelease } from '../src/entities/build-release.entity';

const mocks = vi.hoisted(() => ({
  getRepository: vi.fn(),
  getResolvedConfig: vi.fn(),
  resolveReleaseIconUrl: vi.fn(async () => null),
  environment: {
    releaseRootDomain: 'sites.example.com' as string | null,
    storage: { publicBaseUrl: 'https://cdn.example.com' },
  },
}));

vi.mock('../src/config/database', () => ({
  AppDataSource: { getRepository: mocks.getRepository },
  ensureDataSourceInitialized: vi.fn(async () => undefined),
}));
vi.mock('../src/config/env', () => ({ getEnvironment: () => mocks.environment }));
vi.mock('../src/services/project-runtime-config.service', () => ({
  projectRuntimeConfigService: { getResolvedConfig: mocks.getResolvedConfig },
}));
vi.mock('../src/services/oss-cleanup.service', () => ({ ossCleanupService: {} }));
vi.mock('../src/utils/release-icon', () => ({ resolveReleaseIconUrl: mocks.resolveReleaseIconUrl }));

import { ReleaseService } from '../src/services/release.service';

function release(
  version: number,
  status: BuildRelease['status'],
  overrides: Partial<BuildRelease> = {},
): BuildRelease {
  return {
    id: version,
    project: 'mofu',
    version,
    previewId: version.toString(16).repeat(24).slice(0,24),
    status,
    isCurrent: false,
    ossPrefix: `fe-build/mofu/${version}/`,
    publicUrl: `https://cdn.example.com/fe-build/mofu/${version}/`,
    buildInfo: { iconUrl: `https://cdn.example.com/fe-build/mofu/${version}/icon.svg` },
    createdAt: new Date(`2026-01-${String(version).padStart(2, '0')}T00:00:00Z`),
    ...overrides,
  } as BuildRelease;
}

function installOverviewHarness(releases: BuildRelease[], projects = ['mofu']) {
  const repository = {
    findOne: vi.fn(async (options: FindOneOptions<BuildRelease>) => {
      const where = options.where as FindOptionsWhere<BuildRelease>;
      const matches = releases.filter((build) => Object.entries(where).every(([key, expected]) => {
        const value = build[key as keyof BuildRelease];
        if (expected instanceof FindOperator) {
          if (expected.type !== 'in') throw new Error(`Unsupported test operator: ${expected.type}`);
          return expected.value.includes(value);
        }
        return value === expected;
      }));
      if (options.order?.version === 'DESC') matches.sort((left, right) => right.version - left.version);
      const result = matches[0] ?? null;
      return result && Array.isArray(options.select)
        ? Object.fromEntries(options.select.map((key) => [key, result[key]])) as BuildRelease
        : result;
    }),
    find: vi.fn(),
  };
  mocks.getRepository.mockReturnValue(repository);
  const service = new ReleaseService();
  vi.spyOn(service, 'getAllProjects').mockResolvedValue(projects);
  return { service, repository };
}

describe('project overview latest available version', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mocks.environment.releaseRootDomain = 'sites.example.com';
    mocks.getResolvedConfig.mockResolvedValue({
      displayName: 'Hachime',
      description: null,
      routingMode: 'history',
      indexFile: 'index.html',
      accessPolicy: 'public',
    });
  });

  it('opens the newest uploaded version despite newer pending or failed builds, without changing production', async () => {
    const { service, repository } = installOverviewHarness([
      release(4, 'active', { isCurrent: true }),
      release(6, 'uploaded', { buildInfo: null }),
      release(7, 'failed'),
      release(8, 'pending'),
      release(9, 'uploaded', { project: 'other' }),
    ]);

    expect(await service.getProjectOverviews()).toEqual([
      expect.objectContaining({
        project: 'mofu',
        currentVersion: 4,
        currentVersionUrl: 'https://pv-' + '4'.repeat(24) + '.sites.example.com',
        lastBuildVersion: 8,
        lastBuildStatus: 'pending',
        latestAvailableVersion: 6,
        latestAvailableUrl: 'https://pv-' + '6'.repeat(24) + '.sites.example.com',
      }),
    ]);
    expect(repository.find).not.toHaveBeenCalled();
    const availableQuery = repository.findOne.mock.calls.find(([options]) => (
      (options.where as FindOptionsWhere<BuildRelease>).status instanceof FindOperator
    ))?.[0];
    expect(availableQuery).toMatchObject({ order: { version: 'DESC' }, select: ['version', 'previewId', 'buildInfo'] });
    expect(mocks.resolveReleaseIconUrl).not.toHaveBeenCalled();
  });

  it('keeps version numbers separate from the live and staged preview addresses', async () => {
    const { service } = installOverviewHarness([
      release(4, 'active', { isCurrent: true, previewId: 'a'.repeat(24) }),
      release(6, 'uploaded', { previewId: 'b'.repeat(24), buildInfo: { gitCommit: '123456789abcdef' } }),
      release(8, 'failed', { previewId: 'c'.repeat(24), buildInfo: { tag: 'stable-rc2' } }),
    ]);
    expect((await service.getProjectOverviews())[0]).toMatchObject({
      currentVersion: 4, latestAvailableVersion: 6,
      currentPreviewId: 'a'.repeat(24), currentVersionLabel: 'a'.repeat(10),
      latestAvailablePreviewId: 'b'.repeat(24), latestAvailableLabel: '12345678',
      lastBuildPreviewId: 'c'.repeat(24), lastBuildLabel: 'stable-rc2',
      currentVersionUrl: 'https://pv-' + 'a'.repeat(24) + '.sites.example.com',
      latestAvailableUrl: 'https://pv-' + 'b'.repeat(24) + '.sites.example.com',
    });
  });

  it('uses the highest completed version number instead of creation time or current status', async () => {
    const { service } = installOverviewHarness([
      release(9, 'active', { isCurrent: true, createdAt: new Date('2026-03-01T00:00:00Z') }),
      release(10, 'uploaded', { createdAt: new Date('2026-01-01T00:00:00Z') }),
    ]);

    expect((await service.getProjectOverviews())[0]).toMatchObject({
      currentVersion: 9,
      latestAvailableVersion: 10,
      latestAvailableUrl: 'https://pv-' + 'a'.repeat(24) + '.sites.example.com',
    });
  });

  it('includes historical active records even when a rollback made another version current', async () => {
    const { service } = installOverviewHarness([
      release(3, 'active', { isCurrent: true }),
      release(6, 'active', { isCurrent: false }),
      release(7, 'failed'),
    ]);

    expect((await service.getProjectOverviews())[0]).toMatchObject({
      currentVersion: 3,
      latestAvailableVersion: 6,
      latestAvailableUrl: 'https://pv-' + '6'.repeat(24) + '.sites.example.com',
    });
  });

  it('opens the active production version when it is the newest completed build', async () => {
    const { service } = installOverviewHarness([release(4, 'active', { isCurrent: true })]);

    expect((await service.getProjectOverviews())[0]).toMatchObject({
      currentVersion: 4,
      latestAvailableVersion: 4,
      latestAvailableUrl: 'https://pv-' + '4'.repeat(24) + '.sites.example.com',
    });
  });

  it.each([
    { name: 'a project with no builds', releases: [] },
    { name: 'a project with only pending and failed builds', releases: [release(1, 'failed'), release(2, 'pending')] },
  ])('returns explicit nulls for $name', async ({ releases }) => {
    const { service } = installOverviewHarness(releases);

    expect((await service.getProjectOverviews())[0]).toMatchObject({
      latestAvailableVersion: null,
      latestAvailableUrl: null,
    });
  });

  it('never falls back to an unguarded asset URL when the managed version domain is unavailable', async () => {
    mocks.environment.releaseRootDomain = null;
    mocks.getResolvedConfig.mockResolvedValue({ accessPolicy: 'passcode' });
    const { service } = installOverviewHarness([
      release(4, 'uploaded', { publicUrl: 'https://legacy.example.com/private-site/' }),
    ]);

    expect((await service.getProjectOverviews())[0]).toMatchObject({
      accessPolicy: 'passcode',
      latestAvailableVersion: 4,
      latestAvailableUrl: null,
    });
    expect(mocks.resolveReleaseIconUrl).not.toHaveBeenCalled();
  });
});
