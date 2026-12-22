import { randomUUID } from 'node:crypto';
import { chmod, lstat, mkdir, open, readFile, rename, unlink } from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type { ScriptLibrary } from '../entities/script-library.entity';
import { normalizeScriptCategory, suggestScriptCategory } from '../utils/script-category';

const DOCUMENT_VERSION = 1;
const MAX_DOCUMENT_BYTES = 1024 * 1024;

type ScriptCategoryDocument = {
  version: typeof DOCUMENT_VERSION;
  categories: Record<string, string>;
};

function parseDocument(value: unknown): ScriptCategoryDocument {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error('脚本分类存储格式无效');
  }
  const version = Reflect.get(value, 'version');
  const rawCategories = Reflect.get(value, 'categories');
  if (version !== DOCUMENT_VERSION || !rawCategories || typeof rawCategories !== 'object' || Array.isArray(rawCategories)) {
    throw new Error('脚本分类存储格式无效');
  }

  const categories: Record<string, string> = {};
  for (const [id, category] of Object.entries(rawCategories)) {
    if (!/^[1-9]\d*$/.test(id)) throw new Error('脚本分类存储包含无效 ID');
    categories[id] = normalizeScriptCategory(category);
  }
  return { version: DOCUMENT_VERSION, categories };
}

export class ScriptCategoryStore {
  private operationTail: Promise<void> = Promise.resolve();

  constructor(private readonly storePath: string) {}

  async hydrate<T extends ScriptLibrary>(scripts: T[]): Promise<T[]> {
    return this.exclusive(async () => {
      const document = await this.load();
      let changed = false;
      for (const script of scripts) {
        const key = String(script.id);
        if (!document.categories[key]) {
          document.categories[key] = suggestScriptCategory(script);
          changed = true;
        }
        script.category = document.categories[key];
      }
      if (changed) await this.write(document);
      return scripts;
    });
  }

  async set(scriptId: number, category: string): Promise<string> {
    return this.exclusive(async () => {
      const document = await this.load();
      const normalized = normalizeScriptCategory(category);
      document.categories[String(scriptId)] = normalized;
      await this.write(document);
      return normalized;
    });
  }

  async delete(scriptId: number): Promise<void> {
    await this.exclusive(async () => {
      const document = await this.load();
      if (delete document.categories[String(scriptId)]) await this.write(document);
    });
  }

  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const predecessor = this.operationTail;
    let release!: () => void;
    this.operationTail = new Promise<void>((resolve) => { release = resolve; });
    await predecessor;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  private async load(): Promise<ScriptCategoryDocument> {
    await mkdir(dirname(this.storePath), { recursive: true, mode: 0o700 });
    try {
      const file = await lstat(this.storePath);
      if (file.isSymbolicLink() || !file.isFile()) {
        throw new Error('SCRIPT_CATEGORY_STORE_PATH 必须指向普通文件');
      }
      if (file.size > MAX_DOCUMENT_BYTES) throw new Error('脚本分类存储超过大小限制');
      const document = parseDocument(JSON.parse(await readFile(this.storePath, 'utf8')));
      await chmod(this.storePath, 0o600);
      return document;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error;
      const empty: ScriptCategoryDocument = { version: DOCUMENT_VERSION, categories: {} };
      await this.write(empty);
      return empty;
    }
  }

  private async write(document: ScriptCategoryDocument): Promise<void> {
    const directory = dirname(this.storePath);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const temporaryPath = join(directory, `.${basename(this.storePath)}.${process.pid}.${randomUUID()}.tmp`);
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    try {
      handle = await open(temporaryPath, 'wx', 0o600);
      await handle.writeFile(`${JSON.stringify(document)}\n`, 'utf8');
      await handle.sync();
      await handle.close();
      handle = null;
      await rename(temporaryPath, this.storePath);
    } finally {
      await handle?.close().catch(() => undefined);
      await unlink(temporaryPath).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
  }
}
