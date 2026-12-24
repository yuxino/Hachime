import { withSqliteConnection } from '../utils/project-release-lock';
import { Repository } from 'typeorm';
import { AppDataSource, ensureDataSourceInitialized } from '../config/database';
import { ScriptLibrary, ScriptVariableDefinition } from '../entities/script-library.entity';
import { InjectPosition } from '../entities/project-script-config.entity';
import { getEnvironment } from '../config/env';
import { ScriptCategoryStore } from '../storage/script-category-store';
import { validateHtmlSnippet } from '../utils/html-snippet-validator';
import { normalizeScriptCategory, suggestScriptCategory } from '../utils/script-category';

type CreateScriptInput = {
  name: string;
  description?: string | null;
  category?: string | null;
  scriptContent: string;
  scriptVariables?: ScriptVariableDefinition[];
  defaultInjectPosition?: InjectPosition;
  defaultEnabled?: boolean;
};

type UpdateScriptInput = Partial<CreateScriptInput>;

function normalizeScriptVariables(input?: ScriptVariableDefinition[] | null): ScriptVariableDefinition[] {
  const seen = new Set<string>();
  const variables = (input || [])
    .map((item) => ({
      key: String(item?.key || '').trim(),
      label: String(item?.label || '').trim(),
    }))
    .filter((item) => item.key);

  for (const variable of variables) {
    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(variable.key)) {
      throw new Error(`变量名不合法：${variable.key}`);
    }

    if (seen.has(variable.key)) {
      throw new Error(`变量名重复：${variable.key}`);
    }

    seen.add(variable.key);
  }

  return variables.map((item) => ({
    key: item.key,
    label: item.label || item.key,
  }));
}

class ScriptLibraryService {
  private readonly categoryStore = new ScriptCategoryStore(getEnvironment().scriptCategoryStorePath);

  private async getRepository(): Promise<Repository<ScriptLibrary>> {
    await ensureDataSourceInitialized();
    return AppDataSource.getRepository(ScriptLibrary);
  }

  async getAllScripts(): Promise<ScriptLibrary[]> {
    const repository = await this.getRepository();
    const scripts = await repository.find({
      order: { createdAt: 'DESC' },
    });
    return this.categoryStore.hydrate(scripts);
  }

  async getScriptById(id: number): Promise<ScriptLibrary | null> {
    const repository = await this.getRepository();
    const script = await repository.findOne({
      where: { id },
    });
    if (!script) return null;
    const [hydrated] = await this.categoryStore.hydrate([script]);
    return hydrated;
  }

  async createScript(input: CreateScriptInput): Promise<ScriptLibrary> {
    const repository = await this.getRepository();
    const normalizedContent = input.scriptContent.trim();
    const validation = validateHtmlSnippet(normalizedContent);
    if (!validation.valid) {
      throw new Error(validation.error);
    }

    const category = input.category == null
      ? suggestScriptCategory(input)
      : normalizeScriptCategory(input.category);
    const script = repository.create({
      name: input.name.trim(),
      description: input.description?.trim() || null,
      scriptContent: normalizedContent,
      scriptVariables: normalizeScriptVariables(input.scriptVariables),
      defaultInjectPosition: input.defaultInjectPosition || 'head-end',
      defaultEnabled: input.defaultEnabled ?? false,
    });
    const saved = await withSqliteConnection(repository.manager?.connection, () => repository.save(script));
    saved.category = await this.categoryStore.set(saved.id, category);
    return saved;
  }

  async updateScript(id: number, input: UpdateScriptInput): Promise<ScriptLibrary | null> {
    const repository = await this.getRepository();
    const script = await this.getScriptById(id);
    if (!script) return null;

    if (input.name !== undefined) {
      script.name = input.name.trim();
    }
    if (input.description !== undefined) {
      script.description = input.description?.trim() || null;
    }
    if (input.scriptContent !== undefined) {
      const normalizedContent = input.scriptContent.trim();
      const validation = validateHtmlSnippet(normalizedContent);
      if (!validation.valid) {
        throw new Error(validation.error);
      }

      script.scriptContent = normalizedContent;
    }
    if (input.scriptVariables !== undefined) {
      script.scriptVariables = normalizeScriptVariables(input.scriptVariables);
    }
    if (input.defaultInjectPosition !== undefined) {
      script.defaultInjectPosition = input.defaultInjectPosition;
    }
    if (input.defaultEnabled !== undefined) {
      script.defaultEnabled = input.defaultEnabled;
    }

    const saved = await withSqliteConnection(repository.manager?.connection, () => repository.save(script));
    if (input.category !== undefined) {
      saved.category = await this.categoryStore.set(saved.id, normalizeScriptCategory(input.category));
      return saved;
    }
    const [hydrated] = await this.categoryStore.hydrate([saved]);
    return hydrated;
  }

  async deleteScript(id: number): Promise<boolean> {
    const repository = await this.getRepository();
    const result = await withSqliteConnection(repository.manager?.connection, () => repository.delete(id));
    const deleted = result.affected ? result.affected > 0 : false;
    if (deleted) await this.categoryStore.delete(id);
    return deleted;
  }
}

export const scriptLibraryService = new ScriptLibraryService();
