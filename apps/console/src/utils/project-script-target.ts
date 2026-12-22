import type { ProjectScriptConfig } from '../types';

export function getProjectScriptTarget(
  config: Pick<ProjectScriptConfig, 'project'>,
) {
  const project = config.project.trim();
  if (!project) {
    throw new Error('脚本配置缺少目标项目，已停止保存');
  }

  return project;
}
