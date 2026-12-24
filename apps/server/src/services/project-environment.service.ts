import { randomBytes } from 'node:crypto';
import type { EntityManager } from 'typeorm';
import { ensureDataSourceInitialized } from '../config/database';
import { parseProjectRuntimeEnvConfig } from '../config/project-runtime';
import { normalizeReleaseProject } from '../config/release';
import { ReleaseStateConflictError } from '../config/release-state';
import { BuildRelease } from '../entities/build-release.entity';
import { DomainBinding } from '../entities/domain-binding.entity';
import { ProjectEnvironment } from '../entities/project-environment.entity';
import { ProjectReleasePolicy } from '../entities/project-release-policy.entity';
import { ProjectRuntimeConfig } from '../entities/project-runtime-config.entity';
import { ProjectScriptConfig } from '../entities/project-script-config.entity';
import { isReservedPreviewLabel } from '../utils/project';
import { acquireProjectReleaseLock, beginReleaseTransaction, withSqliteConnection, type ReleaseTransaction, type ProjectReleaseLock } from '../utils/project-release-lock';
import { previewLabelInUse } from './preview-label';

export class EnvironmentRequestError extends Error {
  constructor(readonly statusCode: 400 | 404, message: string) {
    super(message);
    this.name = 'EnvironmentRequestError';
  }
}

function validateProject(input: string) {
  try {
    const project = normalizeReleaseProject(input);
    if (project === input && !project.endsWith('-')) return project;
  } catch {
    // Use the same error for a malformed project and a noncanonical alias.
  }
  throw new EnvironmentRequestError(400, '项目标识无效');
}

export function environmentProject(parentProject: string, label: unknown) {
  validateProject(parentProject);
  const reserved = /^(?:prod|production)$|(?:^|-)v[0-9]+$|(?:^|-)pv-[a-f0-9]{24}$/;
  if (typeof label !== 'string' || !/^[a-z0-9]+(?:-[a-z0-9]+)*$/.test(label) || reserved.test(label)) {
    throw new EnvironmentRequestError(400, '环境标识无效或已保留，请使用小写字母、数字和中划线');
  }
  const project = `${parentProject}-${label}`;
  if (project.length > 63 || isReservedPreviewLabel(project)) {
    throw new EnvironmentRequestError(400, '完整项目名超过 63 个字符或与预览域名冲突');
  }
  return project;
}

// Never convert a database error, a missing table or an invalid key to public access.
export async function getEnvironmentKey(project: string): Promise<string | null> {
  const db = await ensureDataSourceInitialized();
  const row = await withSqliteConnection(db, () => db.manager.findOne(ProjectEnvironment, {
    where: { project: normalizeReleaseProject(project) }, select: { environmentKey: true },
  }));
  if (!row) return null;
  if (!/^[0-9a-f]{32}$/.test(row.environmentKey)) throw new Error('Invalid environment key');
  return row.environmentKey;
}

export async function isEnvironment(project: string): Promise<boolean> {
  return (await getEnvironmentKey(project)) !== null;
}

// Called under the same parent lock used by createProjectEnvironment, before removing any files.
export async function assertNoProjectEnvironments(manager: EntityManager, project: string) {
  if (await manager.existsBy(ProjectEnvironment, { parentProject: project })) {
    throw new ReleaseStateConflictError('请先删除关联的环境项目，再删除生产项目');
  }
}

async function assertProjectExists(manager: EntityManager, project: string) {
  if (!await manager.existsBy(ProjectRuntimeConfig, { project }) && !await manager.existsBy(BuildRelease, { project })) {
    throw new EnvironmentRequestError(404, '项目不存在');
  }
}

export async function listProjectEnvironments(input: string) {
  const project = validateProject(input);
  const { manager } = await ensureDataSourceInitialized();
  await assertProjectExists(manager, project);
  const own = await manager.findOne(ProjectEnvironment, {
    where: { project }, select: { parentProject: true, label: true },
  });
  const environments = own ? [] : await manager.find(ProjectEnvironment, {
    where: { parentProject: project }, select: { label: true, project: true }, order: { label: 'ASC' },
  });
  return {
    parentProject: own?.parentProject ?? project,
    environment: own ? { project, label: own.label } : null,
    environments: environments.map(({ label, project }) => ({ label, project })),
  };
}

function duplicateKey(error: unknown) {
  const code = (error as { code?: string } | null)?.code;
  return code === 'ER_DUP_ENTRY' || code === 'SQLITE_CONSTRAINT_UNIQUE' || code === 'SQLITE_CONSTRAINT_PRIMARYKEY';
}

export async function createProjectEnvironment(parentProject: string, label: string) {
  const project = environmentProject(parentProject, label);
  const db = await ensureDataSourceInitialized();
  const runner = db.createQueryRunner();
  const locks: ProjectReleaseLock[] = [];
  let transaction: ReleaseTransaction | undefined;
  const conflict = () => new ReleaseStateConflictError('环境标识、项目名或域名已被占用，请更换标识');
  try {
    await runner.connect();
    // A child is always longer than its parent. Parent first is a stable lock order,
    // even for overlapping names such as app / app-test / app-test-eu.
    for (const name of [parentProject, project]) {
      locks.push(await acquireProjectReleaseLock(runner, name));
    }
    transaction = await beginReleaseTransaction(runner);
    const { manager } = runner;
    await assertProjectExists(manager, parentProject);
    if (await manager.existsBy(BuildRelease, { project: parentProject, status: 'deleting' })) {
      throw new ReleaseStateConflictError('项目存储待清理，请先重试删除。');
    }
    if (await manager.existsBy(ProjectEnvironment, { project: parentProject })) {
      throw new ReleaseStateConflictError('请从生产项目创建环境，环境下不能再建环境');
    }
    if (Object.prototype.hasOwnProperty.call(parseProjectRuntimeEnvConfig(), project)
      || await previewLabelInUse(manager, project)
      || await manager.existsBy(ProjectEnvironment, { project })
      || await manager.existsBy(DomainBinding, { project })
      || await manager.existsBy(ProjectReleasePolicy, { project })
      || await manager.existsBy(ProjectScriptConfig, { project })) {
      throw conflict();
    }

    // Insert, never upsert. Neither the parent's access policy nor its scripts are inherited.
    const result = await manager.insert(ProjectRuntimeConfig, { project });
    await manager.insert(ProjectEnvironment, {
      project, label, parentProject, runtimeId: result.identifiers[0].id, environmentKey: randomBytes(16).toString('hex'),
    });
    await runner.commitTransaction();
    return { project, label };
  } catch (error) {
    await transaction?.rollback();
    if (duplicateKey(error)) throw conflict();
    throw error;
  } finally {
    await transaction?.release();
    for (const lock of locks.reverse()) await lock.release();
    await runner.release();
  }
}
