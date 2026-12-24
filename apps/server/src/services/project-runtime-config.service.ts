import { acquireProjectReleaseLock, withSqliteConnection, type ProjectReleaseLock } from '../utils/project-release-lock';
import { Repository } from 'typeorm';
import {
  normalizeProjectRuntimeSettings,
  parseProjectRuntimeEnvConfig,
  ProjectAccessPolicy,
  ProjectRuntimeSettings,
  ProjectRoutingMode,
} from '../config/project-runtime';
import { normalizeProjectAnalyticsConfig, type ProjectAnalyticsConfig } from '../analytics/telemetry';
import { ensureDataSourceInitialized } from '../config/database';
import { ReleaseStateConflictError } from '../config/release-state';
import { BuildRelease } from '../entities/build-release.entity';
import { ProjectRuntimeConfig } from '../entities/project-runtime-config.entity';
import { assertProjectLabelAvailable } from './preview-label';

type UpdateProjectRuntimeConfigInput = {
  routingMode?: ProjectRoutingMode;
  indexFile?: string;
  assetPrefixes?: string[];
  accessPolicy?: ProjectAccessPolicy;
  displayName?: string | null;
  description?: string | null;
  analyticsConfig?: Partial<ProjectAnalyticsConfig> | null;
};

function normalizeProject(project: string): string {
  const normalized = project.trim().toLowerCase();
  if (!normalized) {
    throw new Error('project 不能为空');
  }
  return normalized;
}

function omitUndefined<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(
    Object.entries(input).filter(([, value]) => value !== undefined),
  ) as Partial<T>;
}

export function resolveRuntimeSettings(project: string, row: ProjectRuntimeConfig | null): ProjectRuntimeSettings {
  const configured = parseProjectRuntimeEnvConfig()[project];
  return normalizeProjectRuntimeSettings({
    ...configured,
    ...(row
      ? {
          routingMode: row.routingMode,
          indexFile: row.indexFile,
          assetPrefixes: row.assetPrefixes || undefined,
          accessPolicy: row.accessPolicy,
          displayName: row.displayName,
          description: row.description,
          ...(row.analyticsConfig ? { analyticsConfig: row.analyticsConfig } : {}),
        }
      : {}),
  });
}

// Hold the same project lock as environment creation and deletion. Reading
// a full row outside the lock would let an unrelated edit restore a stale
// access policy. Keep every statement on the connection that owns the lock.
export async function withProjectRuntimeWrite<T>(
  project: string,
  operation: (repository: Repository<ProjectRuntimeConfig>) => Promise<T>,
) {
  const db = await ensureDataSourceInitialized();
  const runner = db.createQueryRunner();
  let lock: ProjectReleaseLock | undefined;
  try {
    await runner.connect();
    lock = await acquireProjectReleaseLock(runner, project);
    return await withSqliteConnection(db, () => operation(runner.manager.getRepository(ProjectRuntimeConfig)));
  } finally {
    await lock?.release();
    await runner.release();
  }
}

class ProjectRuntimeConfigService {
  async getResolvedConfig(project: string): Promise<ProjectRuntimeSettings> {
    const normalizedProject = normalizeProject(project);
    const db = await ensureDataSourceInitialized();
    const row = await withSqliteConnection(db, () =>
      db.getRepository(ProjectRuntimeConfig).findOneBy({ project: normalizedProject }),
    );
    return resolveRuntimeSettings(normalizedProject, row);
  }

  async updateConfig(project: string, input: UpdateProjectRuntimeConfigInput, expectedCurrentBuildId?: number) {
    const normalizedProject = normalizeProject(project);
    return withProjectRuntimeWrite(normalizedProject, async (repository) => {
      if (expectedCurrentBuildId !== undefined) {
        // A delayed deploy must not change the policy of another live build.
        // This check and the write share the activation/rollback lock.
        const active = await repository.manager.find(BuildRelease, {
          where: { project: normalizedProject, isCurrent: true },
          select: { id: true, status: true },
          take: 2,
        });
        if (active.length !== 1 || active[0].id !== expectedCurrentBuildId || active[0].status !== 'active') {
          throw new ReleaseStateConflictError('线上版本已变化，未更改站点访问策略。请核对当前版本后重试。');
        }
      }
      const current = await repository.findOneBy({ project: normalizedProject });
      if (!current) await assertProjectLabelAvailable(repository.manager, normalizedProject);
      const settings = resolveRuntimeSettings(normalizedProject, current);
      const { analyticsConfig, ...changes } = omitUndefined(input);
      const nextConfig = normalizeProjectRuntimeSettings({
        ...settings,
        ...changes,
        ...(analyticsConfig ? {
          analyticsConfig: normalizeProjectAnalyticsConfig({ ...settings.analyticsConfig, ...analyticsConfig }),
        } : {}),
      });

      const entity = repository.create({
        id: current?.id,
        project: normalizedProject,
        ...nextConfig,
        analyticsConfig: nextConfig.analyticsConfig ?? null,
      });
      const saved = await repository.save(entity);
      return resolveRuntimeSettings(normalizedProject, saved);
    });
  }
}

export const projectRuntimeConfigService = new ProjectRuntimeConfigService();
