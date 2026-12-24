import { type EntityManager, Like } from 'typeorm';
import { parseProjectRuntimeEnvConfig } from '../config/project-runtime';
import { getEnvironment } from '../config/env';
import { ReleaseStateConflictError } from '../config/release-state';
import { BuildRelease } from '../entities/build-release.entity';
import { DomainBinding } from '../entities/domain-binding.entity';
import { ProjectRuntimeConfig } from '../entities/project-runtime-config.entity';
import { isReservedPreviewLabel } from '../utils/project';

async function projectExists(manager: EntityManager, project: string) {
  return await manager.existsBy(BuildRelease, { project })
    || await manager.existsBy(ProjectRuntimeConfig, { project });
}

// Existing projects keep their labels and can still publish new versions.
export async function assertProjectLabelAvailable(manager: EntityManager, project: string) {
  if (isReservedPreviewLabel(project) && !await projectExists(manager, project)) {
    throw new ReleaseStateConflictError('项目名与版本预览的保留域名冲突');
  }
}

// Include disabled aliases: their owners can enable them again later. Check
// the first label so changing the release root cannot shadow an old binding.
export async function previewLabelInUse(manager: EntityManager, label: string) {
  const origin = getEnvironment().adminOrigin;
  if (origin && new URL(origin).hostname.split('.')[0] === label) return true;
  return Object.prototype.hasOwnProperty.call(parseProjectRuntimeEnvConfig(), label)
    || await projectExists(manager, label)
    || await manager.existsBy(DomainBinding, { host: Like(`${label}.%`) });
}
