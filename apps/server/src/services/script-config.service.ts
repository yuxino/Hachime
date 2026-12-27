import { withSqliteConnection } from '../utils/project-release-lock';
import { Repository } from 'typeorm';
import { AppDataSource, ensureDataSourceInitialized } from '../config/database';
import { InjectPosition, ProjectScriptConfig } from '../entities/project-script-config.entity';
import { ScriptLibrary } from '../entities/script-library.entity';
import { releaseService } from './release.service';
import { scriptLibraryService } from './script-library.service';

type AddProjectScriptInput = {
  scriptId: number;
  customInjectPosition?: InjectPosition | null;
  enabled?: boolean;
  variableValues?: Record<string, string> | null;
};

type UpdateProjectScriptInput = Partial<Omit<AddProjectScriptInput, 'scriptId'>>;

type ScriptProjectStatus = {
  project: string;
  displayName: string | null;
  liveDomain: string | null;
  defaultEnabled: boolean;
  effectiveEnabled: boolean;
  inherited: boolean;
  localConfigId: number | null;
  localEnabled: boolean | null;
  localVariableValues: Record<string, string> | null;
  matchesDefault: boolean;
  hasVariableValues: boolean;
  defaultInjectPosition: InjectPosition;
  customInjectPosition: InjectPosition | null;
  effectiveInjectPosition: InjectPosition;
};

type ScriptUsageSummary = {
  scriptId: number;
  enabledProjectCount: number;
  disabledProjectCount: number;
  totalProjectCount: number;
  overriddenProjectCount: number;
};

function normalizeProject(project: string): string {
  const normalized = project.trim().toLowerCase();
  if (!normalized) {
    throw new Error('project 不能为空');
  }
  return normalized;
}

function compareProjects(
  left: { displayName: string | null; project: string },
  right: { displayName: string | null; project: string },
) {
  const leftLabel = (left.displayName || left.project).trim().toLowerCase();
  const rightLabel = (right.displayName || right.project).trim().toLowerCase();
  return leftLabel.localeCompare(rightLabel, 'zh-Hans-CN');
}

function normalizeVariableValues(input?: Record<string, string> | null, script?: ScriptLibrary): Record<string, string> | null {
  if (!input) {
    return null;
  }

  const allowedKeys = new Set((script?.scriptVariables || []).map((item) => item.key));
  const normalizedEntries = Object.entries(input)
    .map(([key, value]) => [String(key).trim(), String(value ?? '').trim()] as const)
    .filter(([key, value]) => key && value && (!script || allowedKeys.has(key)));

  if (normalizedEntries.length === 0) {
    return null;
  }

  return Object.fromEntries(normalizedEntries);
}

function renderScriptContent(
  content: string,
  script: ScriptLibrary,
  variableValues?: Record<string, string> | null,
) {
  const values = normalizeVariableValues(variableValues, script) || {};
  return content.replace(/\{\{\s*([a-zA-Z_][a-zA-Z0-9_]*)\s*\}\}/g, (_, key: string) => values[key] || '');
}

class ScriptConfigService {
  private async getRepository(): Promise<Repository<ProjectScriptConfig>> {
    await ensureDataSourceInitialized();
    return AppDataSource.getRepository(ProjectScriptConfig);
  }

  private getDefaultEnabled(script: ScriptLibrary) {
    return script.defaultEnabled;
  }

  private buildScriptProjectStatus(
    script: ScriptLibrary,
    project: { project: string; displayName: string | null; liveDomain: string | null },
    localConfig: ProjectScriptConfig | null,
  ): ScriptProjectStatus {
    const defaultEnabled = this.getDefaultEnabled(script);
    const effectiveEnabled = localConfig ? localConfig.enabled : defaultEnabled;

    return {
      project: project.project,
      displayName: project.displayName,
      liveDomain: project.liveDomain,
      defaultEnabled,
      effectiveEnabled,
      inherited: !localConfig,
      localConfigId: localConfig?.id ?? null,
      localEnabled: localConfig?.enabled ?? null,
      localVariableValues: localConfig?.variableValues ?? null,
      matchesDefault: localConfig ? localConfig.enabled === defaultEnabled : true,
      hasVariableValues: Boolean(localConfig?.variableValues && Object.keys(localConfig.variableValues).length > 0),
      defaultInjectPosition: script.defaultInjectPosition,
      customInjectPosition: localConfig?.customInjectPosition ?? null,
      effectiveInjectPosition: localConfig?.customInjectPosition || script.defaultInjectPosition,
    };
  }

  async getProjectScripts(project: string): Promise<ProjectScriptConfig[]> {
    const repository = await this.getRepository();
    return repository.find({
      where: { project: normalizeProject(project) },
      order: { createdAt: 'ASC' },
    });
  }

  async getResolvedProjectScripts(project: string) {
    const normalizedProject = normalizeProject(project);
    const [projectConfigs, allScripts] = await Promise.all([
      this.getProjectScripts(normalizedProject),
      scriptLibraryService.getAllScripts(),
    ]);

    const projectConfigMap = new Map(projectConfigs.map((config) => [config.scriptId, config]));
    const resolvedItems = [];

    for (const script of allScripts) {
      const localConfig = projectConfigMap.get(script.id) || null;
      const defaultEnabled = this.getDefaultEnabled(script);
      const effectiveEnabled = localConfig ? localConfig.enabled : defaultEnabled;

      if (localConfig) {
        resolvedItems.push({
          id: localConfig.id,
          project: localConfig.project,
          scriptId: script.id,
          enabled: effectiveEnabled,
          defaultEnabled,
          customInjectPosition: localConfig.customInjectPosition,
          variableValues: localConfig.variableValues,
          script,
          source: 'project' as const,
          inherited: false,
          createdAt: localConfig.createdAt,
          updatedAt: localConfig.updatedAt,
        });
        continue;
      }

      resolvedItems.push({
        id: null,
        project: normalizedProject,
        scriptId: script.id,
        enabled: effectiveEnabled,
        defaultEnabled,
        customInjectPosition: null,
        variableValues: null,
        script,
        source: 'global' as const,
        inherited: true,
        createdAt: script.createdAt,
        updatedAt: script.updatedAt,
      });
    }

    return resolvedItems;
  }

  async getEnabledProjectScripts(project: string): Promise<Array<{ content: string; position: InjectPosition }>> {
    const scripts = await this.getResolvedProjectScripts(project);

    return scripts
      .filter((script) => script.enabled)
      .map((script) => ({
        content: renderScriptContent(script.script.scriptContent, script.script, script.variableValues),
        position: script.customInjectPosition || script.script.defaultInjectPosition,
      }));
  }

  async getScriptProjectStatuses(scriptId: number, summary = false) {
    const repository = await this.getRepository();
    const [script, projectOverviews, projectConfigs] = await Promise.all([
      scriptLibraryService.getScriptById(scriptId),
      releaseService.getProjectOverviews(),
      repository.find({ where: { scriptId } }),
    ]);

    if (!script) {
      return null;
    }

    const projectConfigMap = new Map(
      projectConfigs.map((config) => [normalizeProject(config.project), config]),
    );

    const statuses = projectOverviews
      .map((overview) =>
        this.buildScriptProjectStatus(
          script,
          {
            project: overview.project,
            displayName: overview.displayName,
            liveDomain: overview.liveDomain,
          },
          projectConfigMap.get(overview.project) || null,
        ),
      )
      .sort(compareProjects);

    // Older consoles edit values directly from this response. Only the summary omits them.
    if (!summary) return statuses;
    return statuses.map(({ localVariableValues, ...status }) => ({
      ...status,
      // Restoring inheritance also discards keys removed from the current definition.
      localVariableKeys: Object.keys(normalizeVariableValues(localVariableValues) ?? {}),
    }));
  }

  async getScriptUsageSummaries(): Promise<ScriptUsageSummary[]> {
    const repository = await this.getRepository();
    const [projects, allScripts, projectConfigs] = await Promise.all([
      releaseService.getAllProjects(),
      scriptLibraryService.getAllScripts(),
      repository.find(),
    ]);

    const projectConfigMap = new Map<string, ProjectScriptConfig>();
    for (const config of projectConfigs) {
      if (config.scriptId == null) {
        continue;
      }

      projectConfigMap.set(`${config.scriptId}:${normalizeProject(config.project)}`, config);
    }

    return allScripts.map((script) => {
      let enabledProjectCount = 0;
      let overriddenProjectCount = 0;

      for (const project of projects) {
        const localConfig = projectConfigMap.get(`${script.id}:${project}`) || null;
        const defaultEnabled = this.getDefaultEnabled(script);
        const effectiveEnabled = localConfig ? localConfig.enabled : defaultEnabled;

        if (effectiveEnabled) {
          enabledProjectCount += 1;
        }

        if (localConfig) {
          overriddenProjectCount += 1;
        }
      }

      return {
        scriptId: script.id,
        enabledProjectCount,
        disabledProjectCount: Math.max(projects.length - enabledProjectCount, 0),
        totalProjectCount: projects.length,
        overriddenProjectCount,
      };
    });
  }

  async addScriptToProject(project: string, input: AddProjectScriptInput): Promise<ProjectScriptConfig> {
    const normalizedProject = normalizeProject(project);
    const repository = await this.getRepository();

    // 检查脚本是否存在
    const script = await scriptLibraryService.getScriptById(input.scriptId);
    if (!script) {
      throw new Error('脚本不存在');
    }

    // 检查是否已经添加过
    const existing = await repository.findOne({
      where: { project: normalizedProject, scriptId: input.scriptId },
    });
    if (existing) {
      throw new Error('该脚本已经添加到项目中');
    }

    const config = repository.create({
      project: normalizedProject,
      scriptId: input.scriptId,
      enabled: input.enabled ?? script.defaultEnabled,
      customInjectPosition: input.customInjectPosition || null,
      variableValues: normalizeVariableValues(input.variableValues, script),
    });

    return withSqliteConnection(repository.manager?.connection, () => repository.save(config));
  }

  async updateProjectScript(project: string, configId: number, input: UpdateProjectScriptInput): Promise<ProjectScriptConfig | null> {
    const normalizedProject = normalizeProject(project);
    const repository = await this.getRepository();
    const config = await repository.findOne({
      where: { id: configId, project: normalizedProject },
    });
    if (!config) return null;

    if (input.enabled !== undefined) {
      config.enabled = input.enabled;
    }
    if (input.customInjectPosition !== undefined) {
      config.customInjectPosition = input.customInjectPosition;
    }
    if (input.variableValues !== undefined) {
      const script = await scriptLibraryService.getScriptById(config.scriptId!);
      config.variableValues = normalizeVariableValues(input.variableValues, script || undefined);
    }

    return withSqliteConnection(repository.manager?.connection, () => repository.save(config));
  }

  async removeScriptFromProject(project: string, configId: number): Promise<boolean> {
    const normalizedProject = normalizeProject(project);
    const repository = await this.getRepository();
    const result = await withSqliteConnection(repository.manager?.connection, () =>
      repository.delete({ id: configId, project: normalizedProject }));
    return result.affected ? result.affected > 0 : false;
  }

  async removeScriptConfigsByScriptId(scriptId: number): Promise<void> {
    const repository = await this.getRepository();
    await withSqliteConnection(repository.manager?.connection, () => repository.delete({ scriptId }));
  }
}

export const scriptConfigService = new ScriptConfigService();
