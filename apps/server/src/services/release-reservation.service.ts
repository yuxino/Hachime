import { randomBytes } from 'node:crypto';
import { IsNull, type EntityManager, type QueryRunner } from 'typeorm';
import { isPreviewId } from '../utils/project';
import { assertProjectLabelAvailable, previewLabelInUse } from './preview-label';
import {
  deriveManagedReleaseStorage,
  normalizeReleaseProject,
  normalizeReleaseRequestKey,
} from '../config/release';
import { ReleaseStateConflictError } from '../config/release-state';
import { BuildRelease } from '../entities/build-release.entity';
import type { ProjectBuildMode } from '../entities/project-release-policy.entity';
import {
  acquireProjectReleaseLock,
  beginReleaseTransaction,
  type ReleaseTransaction,
  getPessimisticWriteLockOption,
  type ProjectReleaseLock,
} from '../utils/project-release-lock';

const PROJECT_LOCK_TIMEOUT_SECONDS = 5;
const MAX_RESERVATION_ATTEMPTS = 3;

type ReservationStorage = {
  region: string;
  bucket: string;
  endpoint: string | null;
  publicBaseUrl: string;
};

export type ReserveBuildInput = {
  project: string;
  requestKey: string;
  buildInfo?: Record<string, unknown>;
  previewOnly?: boolean;
  expectedPreviewId?: string;
};

type ReleaseReservationServiceOptions = {
  generatePreviewId?: () => string;
  createQueryRunner: () => QueryRunner;
  getStorage: () => ReservationStorage;
  getBuildMode: (project: string, manager: EntityManager) => Promise<ProjectBuildMode>;
  lockTimeoutSeconds?: number;
  maxAttempts?: number;
};

class PreviewLabelCollision extends Error {}

function isRetryableReservationError(error: unknown): boolean {
  if (error instanceof PreviewLabelCollision) return true;
  if (!error || typeof error !== 'object') {
    return false;
  }

  const candidate = error as {
    code?: unknown;
    errno?: unknown;
    driverError?: { code?: unknown; errno?: unknown };
  };
  const code = String(candidate.code || candidate.driverError?.code || '');
  const errno = Number(candidate.errno || candidate.driverError?.errno || 0);

  return (
    ['ER_DUP_ENTRY', 'ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT', 'SQLITE_CONSTRAINT_UNIQUE'].includes(code) ||
    [1062, 1205, 1213].includes(errno)
  );
}

function buildCompatibleReservationInfo(
  requestKey: string,
  previewOnly: boolean,
  buildInfo?: Record<string, unknown>,
): Record<string, unknown> {
  const sanitized = { ...(buildInfo || {}) };
  delete sanitized.releaseRequestKey;
  delete sanitized.stagedUpload;
  delete sanitized.previewId;
  delete sanitized.legacyPreview;
  delete sanitized.activationModeSnapshot;
  delete sanitized.previewOnly;
  return {
    ...sanitized,
    ...(previewOnly && { previewOnly: true }),
    // Transitional mirror for workers from the previous release, which discover idempotency
    // keys only in buildInfo. The immutable column above remains authoritative.
    releaseRequestKey: requestKey,
  };
}

function checkReservationIntent(release: BuildRelease, previewOnly: boolean, expectedPreviewId?: string) {
  if ((release.buildInfo?.previewOnly === true) !== previewOnly ||
      (expectedPreviewId !== undefined && expectedPreviewId !== release.previewId) ||
      (previewOnly && (release.activationModeSnapshot !== 'stage' || !isPreviewId(release.previewId)))) {
    throw new ReleaseStateConflictError('本次发布方式与已预留的版本不一致，请核对原请求后重试。');
  }
}

export class ReleaseReservationService {
  private readonly lockTimeoutSeconds: number;
  private readonly maxAttempts: number;

  constructor(private readonly options: ReleaseReservationServiceOptions) {
    this.lockTimeoutSeconds = options.lockTimeoutSeconds ?? PROJECT_LOCK_TIMEOUT_SECONDS;
    this.maxAttempts = options.maxAttempts ?? MAX_RESERVATION_ATTEMPTS;
  }

  async reserveBuild(input: ReserveBuildInput): Promise<BuildRelease> {
    const project = normalizeReleaseProject(input.project);
    const requestKey = normalizeReleaseRequestKey(input.requestKey);

    for (let attempt = 1; attempt <= this.maxAttempts; attempt += 1) {
      try {
        return await this.reserveBuildOnce({ ...input, project, requestKey });
      } catch (error) {
        if (attempt >= this.maxAttempts || !isRetryableReservationError(error)) {
          throw error;
        }

        // Yield before recreating the transaction. The project mutex keeps allocation ordered;
        // this bounded retry only handles transient deadlocks and unique-key races with old workers.
        await new Promise<void>((resolve) => setTimeout(resolve, attempt * 10));
      }
    }

    throw new Error('无法完成构建版本预留');
  }

  private async reserveBuildOnce({
    project, requestKey, buildInfo, previewOnly = false, expectedPreviewId,
  }: ReserveBuildInput): Promise<BuildRelease> {
    const queryRunner = this.options.createQueryRunner();
    let projectLock: ProjectReleaseLock | null = null;
    let transaction: ReleaseTransaction | undefined;

    await queryRunner.connect();

    try {
      projectLock = await acquireProjectReleaseLock(
        queryRunner,
        project,
        this.lockTimeoutSeconds,
      );

      transaction = await beginReleaseTransaction(queryRunner, this.lockTimeoutSeconds);
      const repository = queryRunner.manager.getRepository(BuildRelease);
      const cleanup = await repository.findOne({
        where: { project, status: 'deleting' }, select: { status: true },
      });
      if (cleanup?.status === 'deleting') {
        throw new ReleaseStateConflictError('项目存储待清理，请先重试删除，再发布新版本。');
      }
      const existingRelease = await repository.findOne({
        where: { project, requestKey },
        ...getPessimisticWriteLockOption(queryRunner.manager),
      });

      if (existingRelease) {
        checkReservationIntent(existingRelease, previewOnly, expectedPreviewId);
        await queryRunner.commitTransaction();
        return existingRelease;
      }

      // A recovery request must never recreate a deleted project or build.
      // One-off previews have always had a durable request key.
      if (expectedPreviewId !== undefined) {
        throw new ReleaseStateConflictError('未找到原预览版本，请核对项目和版本记录。');
      }

      // A previous application version stored the key only inside buildInfo. The explicit
      // migration backfills those rows, but this promotion also closes the small deployment
      // overlap in which an old worker may finish a reservation after migration preflight.
      const legacyReleases = await repository.find({
        where: { project, requestKey: IsNull() },
        ...getPessimisticWriteLockOption(queryRunner.manager),
      });
      const matchingLegacyRelease = legacyReleases.find(
        (release) => release.buildInfo?.releaseRequestKey === requestKey,
      );
      if (matchingLegacyRelease) {
        checkReservationIntent(matchingLegacyRelease, previewOnly);
        await queryRunner.query(
          'UPDATE `build_releases` SET `requestKey` = ? WHERE `id` = ? AND `requestKey` IS NULL',
          [requestKey, matchingLegacyRelease.id],
        );
        const promotedRelease = await repository.findOne({
          where: { id: matchingLegacyRelease.id, project, requestKey },
          ...getPessimisticWriteLockOption(queryRunner.manager),
        });
        if (!promotedRelease) {
          throw new Error(`无法迁移历史发布请求幂等键: ${matchingLegacyRelease.id}`);
        }

        await queryRunner.commitTransaction();
        return promotedRelease;
      }

      const rawResult = await queryRunner.manager
        .createQueryBuilder(BuildRelease, 'build')
        .select('MAX(build.version)', 'maxVersion')
        .where('build.project = :project', { project })
        .getRawOne<{ maxVersion: string | null }>();
      const version = Number(rawResult?.maxVersion || 0) + 1;
      await assertProjectLabelAvailable(queryRunner.manager, project);
      const previewId = this.options.generatePreviewId?.() ?? randomBytes(12).toString('hex');
      if (!isPreviewId(previewId)) throw new Error('无效的预览标识');
      if (await previewLabelInUse(queryRunner.manager, `pv-${previewId}`)) {
        throw new PreviewLabelCollision('预览域名与现有域名冲突，请重试');
      }
      const managedStorage = deriveManagedReleaseStorage(
        project,
        version,
        this.options.getStorage(),
      );
      const activationModeSnapshot = await this.options.getBuildMode(
        project,
        queryRunner.manager,
      );
      const release = repository.create({
        project,
        version,
        previewId,
        legacyPreview: false,
        requestKey,
        status: 'pending',
        activationModeSnapshot: previewOnly ? 'stage' : activationModeSnapshot,
        ...managedStorage,
        buildInfo: buildCompatibleReservationInfo(requestKey, previewOnly, buildInfo),
      });

      const savedRelease = await repository.save(release);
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
}
