import { assertNoProjectEnvironments } from './project-environment.service';
import { ProjectEnvironment } from '../entities/project-environment.entity';
import { In, IsNull, Not, Repository } from 'typeorm';
import { AppDataSource, ensureDataSourceInitialized, isSqliteDataSource } from '../config/database';
import {
  assertManagedReleasePrefix,
  buildDomainUrl,
  buildProjectDomain,
  buildReleaseIndexUrl,
  buildVersionDomain,
  deriveManagedReleaseStorage,
  normalizeReleaseProject,
  resolveReleasePublicUrl,
} from '../config/release';
import { getEnvironment } from '../config/env';
import { isPreviewId } from '../utils/project';
import { isVersionTag, versionLabel } from '../utils/version-label';
import {
  ReleaseStateConflictError,
  classifyActivateTransition,
  classifyFailTransition,
  classifyFinalizeTransition,
} from '../config/release-state';
import { BuildRelease, BuildReleaseStatus } from '../entities/build-release.entity';
import { DomainBinding } from '../entities/domain-binding.entity';
import { ProjectRuntimeConfig } from '../entities/project-runtime-config.entity';
import { ProjectScriptConfig } from '../entities/project-script-config.entity';
import { ProjectReleasePolicy } from '../entities/project-release-policy.entity';
import type { ProjectAccessPolicy } from '../config/project-runtime';
import { projectRuntimeConfigService } from './project-runtime-config.service';
import { resolveReleaseIconUrl } from '../utils/release-icon';
import { ossCleanupService } from './oss-cleanup.service';
import type { ProjectDeleteResult } from '../entities/project-delete-result';
import {
  ReleaseReservationService,
  type ReserveBuildInput,
} from './release-reservation.service';
import { projectReleasePolicyService } from './project-release-policy.service';
import {
  acquireProjectReleaseLock,
  beginReleaseTransaction,
  type ReleaseTransaction,
  getPessimisticWriteLockOption,
  type ProjectReleaseLock,
} from '../utils/project-release-lock';
import { ciTaskService } from './ci-task.service';

type FinalizeBuildInput = {
  buildInfo?: Record<string, unknown>;
};

type FailBuildInput = {
  failureReason: string;
  buildInfo?: Record<string, unknown>;
};

function normalizeProject(project: string): string {
  return normalizeReleaseProject(project);
}

function mergeBuildInfo(
  currentValue: Record<string, unknown> | null,
  nextValue?: Record<string, unknown>,
): Record<string, unknown> | null {
  if (!currentValue && !nextValue) {
    return null;
  }

  const safeCurrentValue = { ...(currentValue || {}) };
  const safeNextValue = { ...(nextValue || {}) };
  delete safeCurrentValue.activationModeSnapshot;
  delete safeCurrentValue.previewId;
  delete safeCurrentValue.legacyPreview;
  delete safeNextValue.releaseRequestKey;
  delete safeNextValue.previewId;
  delete safeNextValue.legacyPreview;
  delete safeNextValue.activationModeSnapshot;

  return {
    ...safeCurrentValue,
    ...safeNextValue,
  };
}

function shouldRefreshStoredIconUrl(release: BuildRelease): boolean {
  const iconUrl = typeof release.buildInfo?.iconUrl === 'string' ? release.buildInfo.iconUrl : null;
  const publicUrl = resolveReleasePublicUrl(release);
  if (!iconUrl || !publicUrl) {
    return true;
  }

  try {
    const icon = new URL(iconUrl);
    const base = new URL(publicUrl);
    if (icon.origin !== base.origin) {
      return false;
    }

    const normalizedBasePath = base.pathname.endsWith('/') ? base.pathname : `${base.pathname}/`;
    if (icon.pathname.startsWith(normalizedBasePath)) {
      return false;
    }

    return /^\/favicon\.(svg|ico|png|jpg|jpeg|webp)$/i.test(icon.pathname);
  } catch {
    return true;
  }
}

export function buildDomainPayload(
  project: string, version: number, previewId: string | null, info?: BuildRelease['buildInfo'],
) {
  const liveDomain = buildProjectDomain(project);
  const versionDomain = buildVersionDomain(project, version, previewId);

  return {
    liveDomain,
    previewId,
    versionLabel: versionLabel(previewId, info),
    liveUrl: buildDomainUrl(liveDomain),
    versionDomain,
    versionUrl: buildDomainUrl(versionDomain),
  };
}

function normalizePresentationStatus(release: Pick<BuildRelease, 'status' | 'isCurrent'>): BuildReleaseStatus {
  if (release.status === 'active' && !release.isCurrent) {
    return 'uploaded';
  }

  return release.status;
}

export type ProjectDeploySource = 'github' | 'gitlab' | 'cli' | 'console';

export function resolveDeploySource(
  buildInfo: Record<string, unknown> | null | undefined,
): ProjectDeploySource {
  if (!buildInfo || typeof buildInfo !== 'object') {
    return 'github';
  }
  if (buildInfo.deploySource === 'gitlab') return 'gitlab';
  if (buildInfo.deploySource === 'console') return 'console';
  if (buildInfo.deploySource === 'cli') {
    return 'cli';
  }
  if (buildInfo.deploySource === 'github') {
    return 'github';
  }
  if (
    typeof buildInfo.releaseRequestKey === 'string' &&
    buildInfo.releaseRequestKey.startsWith('cli:')
  ) {
    return 'cli';
  }
  return 'github';
}

function buildRuntimePayload(release: BuildRelease) {
  const publicUrl = resolveReleasePublicUrl(release);
  const indexUrl = buildReleaseIndexUrl(release.ossPrefix, publicUrl);

  return {
    id: release.id,
    project: release.project,
    version: release.version,
    status: normalizePresentationStatus(release),
    isCurrent: release.isCurrent,
    deploySource: resolveDeploySource(release.buildInfo),
    ossPrefix: release.ossPrefix,
    publicUrl,
    indexUrl,
    assetBaseUrl: publicUrl,
    activatedAt: release.activatedAt,
    buildInfo: release.buildInfo,
    createdAt: release.createdAt,
    updatedAt: release.updatedAt,
    failureReason: release.failureReason,
    iconUrl: typeof release.buildInfo?.iconUrl === 'string' ? release.buildInfo.iconUrl : null,
    legacyPreview: release.legacyPreview,
    ...buildDomainPayload(release.project, release.version, release.previewId, release.buildInfo),
  };
}

type ProjectOverview = {
  project: string;
  displayName: string | null;
  description: string | null;
  routingMode: string;
  indexFile: string;
  accessPolicy: ProjectAccessPolicy;
  liveDomain: string | null;
  liveUrl: string | null;
  currentVersion: number | null;
  currentPreviewId: string | null;
  currentVersionLabel: string | null;
  currentVersionDomain: string | null;
  currentVersionUrl: string | null;
  latestAvailableVersion: number | null;
  latestAvailablePreviewId: string | null;
  latestAvailableLabel: string | null;
  latestAvailableUrl: string | null;
  currentStatus: BuildReleaseStatus | null;
  iconUrl: string | null;
  lastBuildVersion: number | null;
  lastBuildPreviewId: string | null;
  lastBuildLabel: string | null;
  lastBuildStatus: BuildReleaseStatus | null;
  lastBuildActivatedAt: Date | null;
  lastBuildAt: Date | null;
  deploySource: ProjectDeploySource;
};

const PROJECT_OVERVIEW_CONCURRENCY = 3;

// An all-numeric commit prefix can start with zero. Keep it as text beyond the version limit.
export function parseBuildHistoryVersion(search: string): number | null {
  return /^v?\d{1,10}$/i.test(search) ? Number(search.replace(/^v/i, '')) : null;
}

export function isBuildHistorySearch(search: string): boolean {
  if (!search) return true;
  const version = parseBuildHistoryVersion(search);
  if (version != null) return version >= 1;
  if (/^v\d+$/i.test(search)) return false;
  return isVersionTag(search) || /^[a-f\d]{4,64}$/i.test(search);
}

export type BuildHistoryOptions = {
  limit?: number;
  beforeVersion?: number;
  status?: 'all' | 'ready' | 'pending' | 'failed';
  query?: string;
};

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;

  async function runWorker() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index], index);
    }
  }

  const workerCount = Math.min(Math.max(1, concurrency), items.length);
  await Promise.all(Array.from({ length: workerCount }, () => runWorker()));
  return results;
}

export class ReleaseService {
  private readonly reservationService = new ReleaseReservationService({
    createQueryRunner: () => AppDataSource.createQueryRunner(),
    getStorage: () => getEnvironment().storage,
    getBuildMode: (project, manager) => (
      projectReleasePolicyService.getBuildMode(project, manager)
    ),
  });

  private async getRepository(): Promise<Repository<BuildRelease>> {
    await ensureDataSourceInitialized();
    return AppDataSource.getRepository(BuildRelease);
  }

  async reserveBuild(input: ReserveBuildInput): Promise<BuildRelease> {
    await ensureDataSourceInitialized();
    const release = await this.reservationService.reserveBuild(input);
    try {
      await ciTaskService.upsertReleaseFromBuildInfo(release.project, input.buildInfo);
    } catch {
      // CI task capture is observational. A durable version reservation may already be consumed
      // by the real workflow, so tracking failure must not turn that successful mutation into a
      // retryable API failure. Keep the warning fixed and omit both the error and buildInfo.
      console.warn(`构建版本已预留，但 CI 任务跟踪记录失败: ${release.project}`);
    }
    return release;
  }

  async finalizeBuild(id: number, input: FinalizeBuildInput): Promise<BuildRelease> {
    await ensureDataSourceInitialized();
    const queryRunner = AppDataSource.createQueryRunner();
    await queryRunner.connect();
    let projectLock: ProjectReleaseLock | null = null;
    let transaction: ReleaseTransaction | undefined;

    try {
      const repository = queryRunner.manager.getRepository(BuildRelease);
      const releaseIdentity = await repository.findOne({
        where: { id },
        select: { project: true },
      });
      if (!releaseIdentity) {
        throw new Error(`未找到构建记录: ${id}`);
      }

      projectLock = await acquireProjectReleaseLock(queryRunner, releaseIdentity.project);
      transaction = await beginReleaseTransaction(queryRunner);

      // All release mutations lock in this order: project advisory mutex, project policy,
      // target build, then current builds. The advisory mutex also protects projects that do
      // not have a policy row yet, regardless of the MySQL transaction isolation level.
      const lockedPolicy = await projectReleasePolicyService.lockProjectPolicy(
        releaseIdentity.project,
        queryRunner.manager,
      );
      const release = await repository.findOne({
        where: { id },
        ...getPessimisticWriteLockOption(queryRunner.manager),
      });

      if (!release) {
        throw new Error(`未找到构建记录: ${id}`);
      }

      const transition = classifyFinalizeTransition(release);
      if (transition === 'idempotent') {
        await queryRunner.commitTransaction();
        return release;
      }

      assertManagedReleasePrefix(release.project, release.version, release.ossPrefix);

      if (transition === 'activate') {
        await repository.update(
          { project: release.project, isCurrent: true },
          { isCurrent: false, status: 'uploaded' },
        );
      }

      release.status = transition === 'activate' ? 'active' : 'uploaded';
      release.isCurrent = transition === 'activate';
      const managedStorage = deriveManagedReleaseStorage(
        release.project,
        release.version,
        getEnvironment().storage,
      );
      release.ossPrefix = managedStorage.ossPrefix;
      release.ossBucket = managedStorage.ossBucket;
      release.ossRegion = managedStorage.ossRegion;
      release.ossEndpoint = managedStorage.ossEndpoint;
      release.publicUrl = managedStorage.publicUrl;
      release.buildInfo = mergeBuildInfo(release.buildInfo, input.buildInfo);
      release.failureReason = null;
      release.activatedAt = transition === 'activate' ? new Date() : null;

      const savedRelease = await repository.save(release);
      if (transition === 'activate') {
        await projectReleasePolicyService.invalidateForFullActivation(
          lockedPolicy,
          queryRunner.manager,
        );
      }
      await queryRunner.commitTransaction();
      return savedRelease;
    } catch (error) {
      await transaction?.rollback();
      throw error;
    } finally {
      await transaction?.release();
      await projectLock?.release();
      await queryRunner.release();
    }
  }

  async failBuild(id: number, input: FailBuildInput): Promise<BuildRelease> {
    await ensureDataSourceInitialized();
    const queryRunner = AppDataSource.createQueryRunner();
    await queryRunner.connect();
    let transaction: ReleaseTransaction | undefined;

    try {
      transaction = await beginReleaseTransaction(queryRunner);
      const repository = queryRunner.manager.getRepository(BuildRelease);
      const release = await repository.findOne({
        where: { id },
        ...getPessimisticWriteLockOption(queryRunner.manager),
      });

      if (!release) {
        throw new Error(`未找到构建记录: ${id}`);
      }

      if (classifyFailTransition(release) === 'idempotent') {
        await queryRunner.commitTransaction();
        return release;
      }

      release.status = 'failed';
      release.failureReason = input.failureReason;
      release.buildInfo = mergeBuildInfo(release.buildInfo, input.buildInfo);
      release.isCurrent = false;

      const savedRelease = await repository.save(release);
      await queryRunner.commitTransaction();
      return savedRelease;
    } catch (error) {
      await transaction?.rollback();
      throw error;
    } finally {
      await transaction?.release();
      await queryRunner.release();
    }
  }

  activateBuild(project: string, id: number): Promise<BuildRelease> {
    return this.switchBuild(project, { id });
  }

  rollbackPrevious(project: string, expectedCurrentBuildId: number): Promise<BuildRelease> {
    return this.switchBuild(project, { expectedCurrentBuildId });
  }

  private async switchBuild(
    project: string, target: { id: number } | { expectedCurrentBuildId: number },
  ): Promise<BuildRelease> {
    const normalizedProject = normalizeProject(project);
    await ensureDataSourceInitialized();

    const queryRunner = AppDataSource.createQueryRunner();
    await queryRunner.connect();
    let projectLock: ProjectReleaseLock | null = null;
    let transaction: ReleaseTransaction | undefined;

    try {
      projectLock = await acquireProjectReleaseLock(queryRunner, normalizedProject);
      transaction = await beginReleaseTransaction(queryRunner);
      const lockedPolicy = await projectReleasePolicyService.lockProjectPolicy(
        normalizedProject,
        queryRunner.manager,
      );
      const repository = queryRunner.manager.getRepository(BuildRelease);
      const lock = getPessimisticWriteLockOption(queryRunner.manager);
      let release: BuildRelease;
      if ('expectedCurrentBuildId' in target) {
        // "uploaded" also includes never-live staged builds. Resolve the target
        // inside the project lock so a concurrent deployment cannot be undone.
        const current = await repository.findOne({
          where: { project: normalizedProject, isCurrent: true, status: 'active' }, ...lock,
        });
        if (!current || current.id !== target.expectedCurrentBuildId) {
          throw new ReleaseStateConflictError('线上版本已变化，请刷新版本列表后再回滚。');
        }
        const history = await repository.find({
          where: {
            project: normalizedProject, isCurrent: false, status: In(['uploaded', 'active']),
            activatedAt: Not(IsNull()),
          },
          order: { activatedAt: 'DESC', id: 'DESC' }, take: 2, ...lock,
        });
        if (!history.length) throw new ReleaseStateConflictError('没有可回滚的历史上线版本。');
        // Legacy MySQL schemas store activation timestamps at second precision.
        if (history[1] && history[0].activatedAt!.getTime() === history[1].activatedAt!.getTime()) {
          throw new ReleaseStateConflictError('多个版本的上线时间相同，请明确指定回滚版本。');
        }
        release = history[0];
      } else {
        const selected = await repository.findOne({
          where: { project: normalizedProject, id: target.id }, ...lock,
        });
        if (!selected) throw new ReleaseStateConflictError('未找到该项目的目标版本，请刷新版本列表。');
        release = selected;
      }

      if (classifyActivateTransition(release) === 'idempotent') {
        await projectReleasePolicyService.invalidateForFullActivation(
          lockedPolicy,
          queryRunner.manager,
        );
        await queryRunner.commitTransaction();
        return release;
      }

      await repository.update(
        { project: normalizedProject, isCurrent: true },
        { isCurrent: false, status: 'uploaded' },
      );

      release.isCurrent = true;
      release.status = 'active';
      release.failureReason = null;
      release.activatedAt = new Date();

      const savedRelease = await repository.save(release);
      await projectReleasePolicyService.invalidateForFullActivation(
        lockedPolicy,
        queryRunner.manager,
      );
      await queryRunner.commitTransaction();
      return savedRelease;
    } catch (error) {
      await transaction?.rollback();
      throw error;
    } finally {
      await transaction?.release();
      await projectLock?.release();
      await queryRunner.release();
    }
  }

  async getBuildById(id: number): Promise<BuildRelease | null> {
    if (!Number.isSafeInteger(id) || id <= 0) {
      return null;
    }
    const repository = await this.getRepository();
    return repository.findOne({ where: { id } });
  }

  async findPreviewTarget(previewId: string): Promise<{
    project: string; version: number; previewId: string;
  } | null> {
    if (!isPreviewId(previewId)) return null;
    const repository = await this.getRepository();
    const release = await repository.findOne({
      where: { previewId, status: In(['active', 'uploaded']) },
      select: ['project', 'version', 'previewId'],
    });
    return release?.previewId === previewId
      ? { project: release.project, version: release.version, previewId }
      : null;
  }

  async findVersionTarget(project: string, version: number): Promise<{
    project: string; version: number; previewId: string; legacyPreview: boolean; isCurrent: boolean;
  } | null> {
    if (!Number.isSafeInteger(version) || version < 1) return null;
    let normalizedProject: string;
    try {
      normalizedProject = normalizeProject(project);
    } catch {
      return null;
    }
    const repository = await this.getRepository();
    const release = await repository.findOne({
      where: { project: normalizedProject, version, status: In(['active', 'uploaded']) },
      select: ['project', 'version', 'previewId', 'legacyPreview', 'isCurrent', 'status'],
    });
    if (!release || !isPreviewId(release.previewId)) return null;
    return {
      project: release.project, version: release.version, previewId: release.previewId,
      legacyPreview: release.legacyPreview === true,
      isCurrent: release.isCurrent && release.status === 'active',
    };
  }

  async getCurrentBuild(project: string): Promise<BuildRelease | null> {
    const repository = await this.getRepository();
    return repository.findOne({
      where: {
        project: normalizeProject(project),
        isCurrent: true,
      },
      order: {
        version: 'DESC',
      },
    });
  }

  async getBuildByVersion(project: string, version: number): Promise<BuildRelease | null> {
    const repository = await this.getRepository();
    const release = await repository.findOne({
      where: {
        project: normalizeProject(project),
        version: version,
      },
    });

    return release
      ? ({ ...release, status: normalizePresentationStatus(release) } as BuildRelease)
      : null;
  }

  async listBuilds(project: string, limit?: number): Promise<BuildRelease[]> {
    const repository = await this.getRepository();
    const releases = await repository.find({
      where: { project: normalizeProject(project) },
      order: { version: 'DESC' },
      ...(limit === undefined ? {} : { take: limit }),
    });

    const enriched = await Promise.all(releases.map((release) => this.ensureBuildPresentationMeta(release)));

    return enriched.map((release) => ({
      ...release,
      status: normalizePresentationStatus(release),
      deploySource: resolveDeploySource(release.buildInfo),
      publicUrl: resolveReleasePublicUrl(release),
      iconUrl: typeof release.buildInfo?.iconUrl === 'string' ? release.buildInfo.iconUrl : null,
      ...buildDomainPayload(release.project, release.version, release.previewId, release.buildInfo),
    }));
  }

  async listBuildHistory(project: string, options: BuildHistoryOptions = {}) {
    const limit = options.limit ?? 25;
    const repository = await this.getRepository();
    const query = repository.createQueryBuilder('release')
      .where('release.project = :project', { project: normalizeProject(project) })
      .orderBy('release.version', 'DESC')
      .take(limit + 1);
    if (options.beforeVersion != null) {
      query.andWhere('release.version < :beforeVersion', { beforeVersion: options.beforeVersion });
    }
    if (options.status === 'ready') {
      query.andWhere('release.status IN (:...statuses)', { statuses: ['uploaded', 'active'] });
    } else if (options.status && options.status !== 'all') {
      query.andWhere('release.status = :status', { status: options.status });
    }
    const search = options.query?.trim();
    if (search) {
      const version = parseBuildHistoryVersion(search);
      // Match identifiers inside the project/status/cursor scope. A numeric
      // commit or locator prefix can also be a legacy release number.
      const sqlite = isSqliteDataSource();
      const fields = ['tag', 'gitTag', 'releaseTag'];
      const hashPrefix = /^[a-f\d]{4,64}$/i.test(search);
      if (hashPrefix) fields.push('commit', 'sha', 'gitCommit');
      const matches = fields.map((field) => {
        const value = `JSON_EXTRACT(release.buildInfo, '$.${field}')`;
        const text = sqlite ? value : `JSON_UNQUOTE(${value})`;
        return `LOWER(${text}) LIKE :prefix ESCAPE '!'`;
      });
      if (hashPrefix && search.length <= 24) matches.push('release.previewId LIKE :prefix');
      if (version != null) matches.push('release.version = :version');
      query.andWhere(`(${matches.join(' OR ')})`, {
        prefix: search.toLowerCase().replace(/[!_%]/g, '!$&') + '%',
        ...(version != null ? { version } : {}),
      });
    }
    const releases = await query.getMany();
    const hasMore = releases.length > limit;
    const page = releases.slice(0, limit);
    // History uses stored presentation data; paging must not read each version's assets.
    const items = page.map((release) => {
      let publicUrl: string | null = null;
      try { publicUrl = resolveReleasePublicUrl(release); } catch {
        // An unmigrated asset URL must not prevent paging through other historical records.
      }
      return {
        ...release,
        status: normalizePresentationStatus(release),
        deploySource: resolveDeploySource(release.buildInfo),
        publicUrl,
        iconUrl: typeof release.buildInfo?.iconUrl === 'string' ? release.buildInfo.iconUrl : null,
        ...buildDomainPayload(release.project, release.version, release.previewId, release.buildInfo),
      };
    });
    return { items, hasMore, nextCursor: hasMore ? String(page[page.length - 1].version) : null };
  }

  async getAllProjects(): Promise<string[]> {
    const repository = await this.getRepository();
    const runtimeRepository = AppDataSource.getRepository(ProjectRuntimeConfig);
    const [releaseResults, runtimeResults] = await Promise.all([
      repository
      .createQueryBuilder('release')
      .select('DISTINCT release.project', 'project')
      .getRawMany<{ project: string }>(),
      runtimeRepository
        .createQueryBuilder('runtime')
        .select('DISTINCT runtime.project', 'project')
        .getRawMany<{ project: string }>(),
    ]);

    const projects = new Set(
      [...releaseResults, ...runtimeResults]
        .map((item) => item.project)
        .filter(Boolean),
    );

    return Array.from(projects).sort((left, right) => left.localeCompare(right));
  }

  async getProjectOverviews(): Promise<ProjectOverview[]> {
    const repository = await this.getRepository();
    const projects = await this.getAllProjects();

    const overviews = await mapWithConcurrency(
      projects,
      PROJECT_OVERVIEW_CONCURRENCY,
      async (project) => {
        const [settings, currentRelease, lastRelease, latestAvailableRelease] = await Promise.all([
          projectRuntimeConfigService.getResolvedConfig(project),
          this.getCurrentBuild(project),
          repository.findOne({
            where: { project: normalizeProject(project) },
            order: { version: 'DESC' },
          }),
          repository.findOne({
            where: { project: normalizeProject(project), status: In(['uploaded', 'active']) },
            order: { version: 'DESC' },
            select: ['version', 'previewId', 'buildInfo'],
          }),
        ]);

        const currentReleaseWithMeta = currentRelease
          ? await this.ensureBuildPresentationMeta(currentRelease)
          : null;

        const currentVersionDomain = currentReleaseWithMeta
          ? buildVersionDomain(project, currentReleaseWithMeta.version, currentReleaseWithMeta.previewId)
          : null;

        return {
          project,
          displayName: settings.displayName,
          description: settings.description,
          routingMode: settings.routingMode,
          indexFile: settings.indexFile,
          accessPolicy: settings.accessPolicy,
          liveDomain: buildProjectDomain(project),
          liveUrl: buildDomainUrl(buildProjectDomain(project)),
          currentVersion: currentReleaseWithMeta?.version ?? null,
          currentPreviewId: currentReleaseWithMeta?.previewId ?? null,
          currentVersionLabel: currentReleaseWithMeta
            ? versionLabel(currentReleaseWithMeta.previewId, currentReleaseWithMeta.buildInfo) : null,
          currentVersionDomain,
          currentVersionUrl: buildDomainUrl(currentVersionDomain),
          latestAvailableVersion: latestAvailableRelease?.version ?? null,
          latestAvailablePreviewId: latestAvailableRelease?.previewId ?? null,
          latestAvailableLabel: latestAvailableRelease
            ? versionLabel(latestAvailableRelease.previewId, latestAvailableRelease.buildInfo) : null,
          latestAvailableUrl: latestAvailableRelease
            ? buildDomainUrl(buildVersionDomain(project, latestAvailableRelease.version, latestAvailableRelease.previewId))
            : null,
          currentStatus: currentReleaseWithMeta?.status ?? null,
          iconUrl: typeof currentReleaseWithMeta?.buildInfo?.iconUrl === 'string'
            ? currentReleaseWithMeta.buildInfo.iconUrl
            : null,
          lastBuildVersion: lastRelease?.version ?? null,
          lastBuildPreviewId: lastRelease?.previewId ?? null,
          lastBuildLabel: lastRelease ? versionLabel(lastRelease.previewId, lastRelease.buildInfo) : null,
          lastBuildStatus: lastRelease?.status ?? null,
          lastBuildActivatedAt: lastRelease?.activatedAt ?? null,
          lastBuildAt: lastRelease?.createdAt ?? null,
          deploySource: resolveDeploySource(
            currentReleaseWithMeta?.buildInfo ?? lastRelease?.buildInfo,
          ),
        };
      },
    );

    return overviews.sort((left, right) => {
      const leftTime = left.lastBuildAt ? new Date(left.lastBuildAt).getTime() : 0;
      const rightTime = right.lastBuildAt ? new Date(right.lastBuildAt).getTime() : 0;

      if (leftTime !== rightTime) {
        return rightTime - leftTime;
      }

      return left.project.localeCompare(right.project);
    });
  }

  async getRuntimeConfig(project: string) {
    const release = await this.getCurrentBuild(project);

    if (!release) {
      return null;
    }

    return buildRuntimePayload(await this.ensureBuildPresentationMeta(release));
  }

  async getRuntimeConfigByVersion(project: string, version: number) {
    const release = await this.getBuildByVersion(project, version);

    if (!release || (release.status !== 'uploaded' && release.status !== 'active')) {
      return null;
    }

    return buildRuntimePayload(await this.ensureBuildPresentationMeta(release));
  }

  async getBuildDetail(project: string, reference: number | string) {
    const locator = isPreviewId(reference);
    if (!locator && (!/^[1-9]\d{0,9}$/.test(String(reference)) || !Number.isSafeInteger(Number(reference)))) {
      return null;
    }
    const release = locator
      ? await (await this.getRepository()).findOneBy({ project: normalizeProject(project), previewId: reference })
      : await this.getBuildByVersion(project, Number(reference));

    if (!release) {
      return null;
    }

    return buildRuntimePayload(await this.ensureBuildPresentationMeta(release));
  }

  async deleteProject(project: string): Promise<ProjectDeleteResult> {
    const normalizedProject = normalizeProject(project);
    await ensureDataSourceInitialized();
    const queryRunner = AppDataSource.createQueryRunner();
    await queryRunner.connect();
    let projectLock: ProjectReleaseLock | null = null;
    let transaction: ReleaseTransaction | undefined;

    try {
      projectLock = await acquireProjectReleaseLock(queryRunner, normalizedProject);
      await assertNoProjectEnvironments(queryRunner.manager, normalizedProject);
      const environment = await queryRunner.manager.existsBy(ProjectEnvironment, { project: normalizedProject });
      const builds = await queryRunner.manager.getRepository(BuildRelease).find({
        where: { project: normalizedProject },
        select: ['id', 'version', 'ossPrefix'],
      });

      let deletedOssObjectCount = 0;
      for (const build of builds) {
        deletedOssObjectCount += await ossCleanupService.removeReleasePrefix(
          normalizedProject,
          build.version,
          build.ossPrefix,
        );
      }

      transaction = await beginReleaseTransaction(queryRunner);
      const deletedReleasePolicyResult = await queryRunner.manager.delete(ProjectReleasePolicy, {
        project: normalizedProject,
      });
      const deletedBuildResult = await queryRunner.manager.delete(BuildRelease, {
        project: normalizedProject,
      });
      const deletedDomainBindingResult = await queryRunner.manager.delete(DomainBinding, {
        project: normalizedProject,
      });
      const deletedScriptConfigResult = await queryRunner.manager.delete(ProjectScriptConfig, {
        project: normalizedProject,
      });
      const deletedRuntimeConfigResult = await queryRunner.manager.delete(ProjectRuntimeConfig, {
        project: normalizedProject,
      });

      await queryRunner.commitTransaction();

      return {
        project: normalizedProject,
        ...(environment ? { isEnvironment: true } : {}),
        deletedReleasePolicyCount: deletedReleasePolicyResult.affected || 0,
        deletedBuildCount: deletedBuildResult.affected || 0,
        deletedDomainBindingCount: deletedDomainBindingResult.affected || 0,
        deletedScriptConfigCount: deletedScriptConfigResult.affected || 0,
        deletedRuntimeConfigCount: deletedRuntimeConfigResult.affected || 0,
        deletedOssObjectCount,
      };
    } catch (error) {
      await transaction?.rollback();
      throw error;
    } finally {
      await transaction?.release();
      await projectLock?.release();
      await queryRunner.release();
    }
  }

  private async ensureBuildPresentationMeta(release: BuildRelease): Promise<BuildRelease> {
    if (!shouldRefreshStoredIconUrl(release)) {
      return release;
    }

    let iconUrl: string | null = null;

    try {
      iconUrl = await resolveReleaseIconUrl(release);
    } catch (error) {
      console.warn(`刷新构建图标失败，已跳过: ${release.project}@v${release.version}`, error);
      return release;
    }

    if (!iconUrl) {
      return release;
    }

    const presentationRelease = {
      ...release,
      buildInfo: mergeBuildInfo(release.buildInfo, { iconUrl }),
    } as BuildRelease;
    const queryRunner = AppDataSource.createQueryRunner();
    await queryRunner.connect();
    let projectLock: ProjectReleaseLock | null = null;
    let transaction: ReleaseTransaction | undefined;

    try {
      projectLock = await acquireProjectReleaseLock(queryRunner, release.project);
      transaction = await beginReleaseTransaction(queryRunner);
      const repository = queryRunner.manager.getRepository(BuildRelease);
      const lockedRelease = await repository.findOne({
        where: { id: release.id, project: release.project },
        ...getPessimisticWriteLockOption(queryRunner.manager),
      });
      if (!lockedRelease) {
        await queryRunner.commitTransaction();
        return presentationRelease;
      }
      if (!shouldRefreshStoredIconUrl(lockedRelease)) {
        await queryRunner.commitTransaction();
        return lockedRelease;
      }

      lockedRelease.buildInfo = mergeBuildInfo(lockedRelease.buildInfo, { iconUrl });
      const savedRelease = await repository.save(lockedRelease);
      await queryRunner.commitTransaction();
      return savedRelease;
    } catch {
      await transaction?.rollback();
      // Icon discovery is presentation-only. A busy project or transient database failure must
      // not make runtime/read endpoints unavailable, and must never write a stale full entity.
      console.warn(`保存构建图标失败，已仅用于本次响应: ${release.project}@v${release.version}`);
      return presentationRelease;
    } finally {
      await transaction?.release();
      await projectLock?.release();
      await queryRunner.release();
    }
  }
}

export const releaseService = new ReleaseService();
