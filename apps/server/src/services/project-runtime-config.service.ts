import { withSqliteConnection } from '../utils/project-release-lock';
import { Repository } from 'typeorm';
import {
  normalizeProjectRuntimeSettings,
  parseProjectRuntimeEnvConfig,
  ProjectAccessPolicy,
  ProjectRuntimeSettings,
  ProjectRoutingMode,
} from '../config/project-runtime';
import type { ProjectAnalyticsConfig } from '../analytics/telemetry';
import { AppDataSource, ensureDataSourceInitialized } from '../config/database';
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

class ProjectRuntimeConfigService {
  private async getRepository(): Promise<Repository<ProjectRuntimeConfig>> {
    await ensureDataSourceInitialized();
    return AppDataSource.getRepository(ProjectRuntimeConfig);
  }

  async getResolvedConfig(project: string): Promise<ProjectRuntimeSettings> {
    const normalizedProject = normalizeProject(project);
    const repository = await this.getRepository();
    const savedConfig = await repository.findOne({ where: { project: normalizedProject } });
    const envConfig = parseProjectRuntimeEnvConfig();

    return normalizeProjectRuntimeSettings({
      ...envConfig[normalizedProject],
      ...(savedConfig
        ? {
            routingMode: savedConfig.routingMode,
            indexFile: savedConfig.indexFile,
            assetPrefixes: savedConfig.assetPrefixes || undefined,
            accessPolicy: savedConfig.accessPolicy,
            displayName: savedConfig.displayName,
            description: savedConfig.description,
            ...(savedConfig.analyticsConfig ? { analyticsConfig: savedConfig.analyticsConfig } : {}),
          }
        : {}),
    });
  }

  async updateConfig(project: string, input: UpdateProjectRuntimeConfigInput) {
    const normalizedProject = normalizeProject(project);
    const repository = await this.getRepository();
    const current = await repository.findOne({ where: { project: normalizedProject } });
    if (!current) await assertProjectLabelAvailable(repository.manager, normalizedProject);
    const definedInput = omitUndefined(input);
    const { analyticsConfig: inputAnalyticsConfig, ...restInput } = definedInput;
    const mergedAnalyticsConfig = inputAnalyticsConfig === undefined
      ? current?.analyticsConfig ?? undefined
      : inputAnalyticsConfig === null
        ? undefined
        : {
            ...(current?.analyticsConfig || {}),
            ...inputAnalyticsConfig,
          } as ProjectAnalyticsConfig;
    const nextConfig = normalizeProjectRuntimeSettings({
      ...(current
        ? {
            routingMode: current.routingMode,
            indexFile: current.indexFile,
            assetPrefixes: current.assetPrefixes || undefined,
            accessPolicy: current.accessPolicy,
            displayName: current.displayName,
            description: current.description,
          }
        : {}),
      ...restInput,
      ...(mergedAnalyticsConfig !== undefined ? { analyticsConfig: mergedAnalyticsConfig } : {}),
    });

    const entity = repository.create({
      id: current?.id,
      project: normalizedProject,
      routingMode: nextConfig.routingMode,
      indexFile: nextConfig.indexFile,
      assetPrefixes: nextConfig.assetPrefixes,
      accessPolicy: nextConfig.accessPolicy,
      displayName: nextConfig.displayName,
      description: nextConfig.description,
      analyticsConfig: nextConfig.analyticsConfig ?? current?.analyticsConfig ?? null,
    });

    await withSqliteConnection(repository.manager?.connection, () => repository.save(entity));
    return this.getResolvedConfig(normalizedProject);
  }
}

export const projectRuntimeConfigService = new ProjectRuntimeConfigService();
