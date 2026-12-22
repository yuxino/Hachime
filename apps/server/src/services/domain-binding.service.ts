import { Repository } from 'typeorm';
import { AppDataSource, ensureDataSourceInitialized } from '../config/database';
import { DomainBinding } from '../entities/domain-binding.entity';
import { extractHostname } from '../utils/project';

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

function normalizeHost(host: string): string {
  const normalized = extractHostname(host);
  if (!normalized) {
    throw new Error('host 不能为空');
  }
  return normalized;
}

function omitUndefined<T extends Record<string, unknown>>(input: T): Partial<T> {
  return Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)) as Partial<T>;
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

    return repository.save(entity);
  }

  async updateBinding(id: number, input: UpdateDomainBindingInput): Promise<DomainBinding | null> {
    const repository = await this.getRepository();
    const current = await repository.findOne({ where: { id } });
    if (!current) {
      return null;
    }

    const patch = omitUndefined({
      host: input.host !== undefined ? normalizeHost(input.host) : undefined,
      enabled: input.enabled,
    });

    const entity = repository.create({
      ...current,
      ...patch,
    });

    return repository.save(entity);
  }

  async removeBinding(id: number): Promise<boolean> {
    const repository = await this.getRepository();
    const result = await repository.delete({ id });
    return Boolean(result.affected);
  }
}

export const domainBindingService = new DomainBindingService();
