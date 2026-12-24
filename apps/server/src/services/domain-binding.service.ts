import { Repository } from 'typeorm';
import { ProjectEnvironment } from '../entities/project-environment.entity';
import { acquireProjectReleaseLock, withSqliteConnection, type ProjectReleaseLock } from '../utils/project-release-lock';
import { AppDataSource, ensureDataSourceInitialized } from '../config/database';
import { DomainBinding } from '../entities/domain-binding.entity';
import { extractHostname, isReservedPreviewLabel } from '../utils/project';
import { ReleaseStateConflictError } from '../config/release-state';

type CreateDomainBindingInput = {
  host: string;
  project: string;
  enabled?: boolean;
};

type UpdateDomainBindingInput = {
  host?: string;
  enabled?: boolean;
};

function normalizeProject(project: string): string {
  const normalized = project.trim().toLowerCase();
  if (!normalized) {
    throw new Error('project 不能为空');
  }
  return normalized;
}

function normalizeHost(host: string, existing?: string): string {
  const normalized = extractHostname(host);
  if (!normalized) {
    throw new Error('host 不能为空');
  }
  if (normalized !== existing && isReservedPreviewLabel(normalized.split('.')[0])) {
    throw new ReleaseStateConflictError('此域名保留给版本预览，不能绑定');
  }
  return normalized;
}

function omitUndefined<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
}

// Serialize aliases with new environment reservations, including disabled aliases.
// The first label is reserved across roots to match previewLabelInUse on creation.
async function saveBinding(binding: DomainBinding): Promise<DomainBinding>;
async function saveBinding(binding: DomainBinding, update: true): Promise<DomainBinding | null>;
async function saveBinding(binding: DomainBinding, update = false): Promise<DomainBinding | null> {
  const label = binding.host.split('.')[0];
  const runner = AppDataSource.createQueryRunner();
  const locks: ProjectReleaseLock[] = [];
  try {
    await runner.connect();
    for (const project of [...new Set([label, binding.project])].sort()) {
      locks.push(await acquireProjectReleaseLock(runner, project));
    }
    return await withSqliteConnection(runner.connection, async () => {
      if (await runner.manager.existsBy(ProjectEnvironment, { project: label })) {
        throw new ReleaseStateConflictError('此域名已由独立环境使用，请选择其他域名');
      }
      if (update) {
        // A stale settings panel must not recreate a binding removed with a project.
        const result = await runner.manager.update(DomainBinding,
          { id: binding.id, project: binding.project }, { host: binding.host, enabled: binding.enabled });
        return result.affected ? binding : null;
      }
      return await runner.manager.save(DomainBinding, binding);
    });
  } finally {
    for (const lock of locks.reverse()) await lock.release();
    await runner.release();
  }
}

class DomainBindingService {
  private async getRepository(): Promise<Repository<DomainBinding>> {
    await ensureDataSourceInitialized();
    return AppDataSource.getRepository(DomainBinding);
  }

  async listBindings(project?: string): Promise<DomainBinding[]> {
    const repository = await this.getRepository();
    if (project) {
      return repository.find({
        where: { project: normalizeProject(project) },
        order: { createdAt: 'ASC', id: 'ASC' },
      });
    }

    return repository.find({
      order: { createdAt: 'ASC', id: 'ASC' },
    });
  }

  async resolveProjectByHost(host?: string | null): Promise<{ project: string } | null> {
    const normalizedHost = extractHostname(host);
    if (!normalizedHost) {
      return null;
    }

    const repository = await this.getRepository();
    const binding = await repository.findOne({
      where: { host: normalizedHost, enabled: true },
    });

    if (!binding) {
      return null;
    }

    return { project: binding.project };
  }

  async createBinding(input: CreateDomainBindingInput): Promise<DomainBinding> {
    const repository = await this.getRepository();
    const entity = repository.create({
      host: normalizeHost(input.host),
      project: normalizeProject(input.project),
      enabled: input.enabled ?? true,
    });

    return saveBinding(entity);
  }

  async updateBinding(id: number, input: UpdateDomainBindingInput, project?: string): Promise<DomainBinding | null> {
    const repository = await this.getRepository();
    const where = project === undefined ? { id } : { id, project: normalizeProject(project) };
    const current = await repository.findOne({ where });
    if (!current) {
      return null;
    }

    const patch = omitUndefined({
      host: input.host !== undefined ? normalizeHost(input.host, current.host) : undefined,
      enabled: input.enabled,
    });

    const entity = repository.create({
      ...current,
      ...patch,
    });

    return saveBinding(entity, true);
  }

  async removeBinding(id: number, project: string): Promise<boolean> {
    const repository = await this.getRepository();
    const result = await withSqliteConnection(repository.manager?.connection, () =>
      repository.delete({ id, project: normalizeProject(project) }));
    return Boolean(result.affected);
  }
}

export const domainBindingService = new DomainBindingService();
