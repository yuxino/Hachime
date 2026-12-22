import { randomUUID } from 'node:crypto';
import {
  chmod,
  lstat,
  mkdir,
  open,
  readFile,
  rename,
  unlink,
} from 'node:fs/promises';
import { basename, dirname, join } from 'node:path';
import type {
  CiTask,
  CiTaskJob,
  CiTaskKind,
  CiTaskStatus,
  CiTaskStep,
} from '../models/ci-task';

const DOCUMENT_VERSION = 1;
const MAX_DOCUMENT_BYTES = 64 * 1024 * 1024;
const PROJECT_PATTERN = /^[a-z0-9-]{1,100}$/;
const REPOSITORY_PATTERN = /^[a-z0-9_.-]{1,100}\/[a-z0-9_.-]{1,100}$/;
const DECIMAL_ID_PATTERN = /^\d{1,32}$/;

type StoredCiTask = Omit<
  CiTask,
  'providerUpdatedAt' | 'runStartedAt' | 'completedAt' | 'createdAt' | 'updatedAt'
> & {
  providerUpdatedAt: string | null;
  runStartedAt: string | null;
  completedAt: string | null;
  createdAt: string;
  updatedAt: string;
};

type CiTaskDocument = {
  version: typeof DOCUMENT_VERSION;
  nextId: number;
  tasks: StoredCiTask[];
};

export type CiTaskUpdate = Partial<Pick<
  CiTask,
  'displayName' | 'status' | 'conclusion' | 'jobs' | 'providerUpdatedAt' |
  'runStartedAt' | 'completedAt'
>>;

export type CiTaskRepository = {
  find(): Promise<CiTask[]>;
  findOneBy(where: Partial<CiTask>): Promise<CiTask | null>;
  create(value: Partial<CiTask>): CiTask;
  save(value: CiTask): Promise<CiTask>;
  update(id: number, changes: CiTaskUpdate): Promise<CiTask>;
};

type CiTaskFileStoreOptions = {
  now?: () => Date;
};

function isRecord(value: unknown): value is Record<string, unknown> {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value);
}

function requireString(
  value: unknown,
  field: string,
  maxLength: number,
  pattern?: RegExp,
): string {
  if (typeof value !== 'string' || value.length === 0 || value.length > maxLength) {
    throw new Error(`Invalid CI task store field: ${field}`);
  }
  if (pattern && !pattern.test(value)) {
    throw new Error(`Invalid CI task store field: ${field}`);
  }
  return value;
}

function nullableString(value: unknown, field: string, maxLength: number): string | null {
  if (value === null) return null;
  return requireString(value, field, maxLength);
}

function positiveSafeInteger(value: unknown, field: string): number {
  if (!Number.isSafeInteger(value) || Number(value) <= 0) {
    throw new Error(`Invalid CI task store field: ${field}`);
  }
  return Number(value);
}

function decimalId(value: unknown, field: string): string {
  const id = requireString(value, field, 32, DECIMAL_ID_PATTERN);
  if (BigInt(id) <= 0n || id !== id.replace(/^0+(?=\d)/, '')) {
    throw new Error(`Invalid CI task store field: ${field}`);
  }
  return id;
}

function parseDate(value: unknown, field: string, nullable: true): Date | null;
function parseDate(value: unknown, field: string, nullable: false): Date;
function parseDate(value: unknown, field: string, nullable: boolean): Date | null {
  if (nullable && value === null) return null;
  if (typeof value !== 'string') {
    throw new Error(`Invalid CI task store field: ${field}`);
  }
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime()) || parsed.toISOString() !== value) {
    throw new Error(`Invalid CI task store field: ${field}`);
  }
  return parsed;
}

function parseStep(value: unknown, field: string): CiTaskStep {
  if (!isRecord(value)) throw new Error(`Invalid CI task store field: ${field}`);
  const number = Number(value.number);
  if (!Number.isSafeInteger(number) || number < 0) {
    throw new Error(`Invalid CI task store field: ${field}.number`);
  }
  return {
    number,
    name: requireString(value.name, `${field}.name`, 200),
    status: requireString(value.status, `${field}.status`, 50),
    conclusion: nullableString(value.conclusion, `${field}.conclusion`, 50),
    startedAt: value.startedAt === undefined
      ? null
      : parseDate(value.startedAt, `${field}.startedAt`, true)?.toISOString() ?? null,
    completedAt: value.completedAt === undefined
      ? null
      : parseDate(value.completedAt, `${field}.completedAt`, true)?.toISOString() ?? null,
  };
}

function parseJob(
  value: unknown,
  field: string,
  repository: string,
  workflowRunId: string,
  workflowUrl: string,
): CiTaskJob {
  if (!isRecord(value)) throw new Error(`Invalid CI task store field: ${field}`);
  const id = decimalId(value.id, `${field}.id`);
  const exactJobUrl = `https://github.com/${repository}/actions/runs/${workflowRunId}/job/${id}`;
  const htmlUrl = requireString(value.htmlUrl, `${field}.htmlUrl`, 500);
  if (htmlUrl !== workflowUrl && htmlUrl !== exactJobUrl) {
    throw new Error(`Invalid CI task store field: ${field}.htmlUrl`);
  }
  if (!Array.isArray(value.steps) || value.steps.length > 200) {
    throw new Error(`Invalid CI task store field: ${field}.steps`);
  }
  return {
    id,
    name: requireString(value.name, `${field}.name`, 200),
    status: requireString(value.status, `${field}.status`, 50),
    conclusion: nullableString(value.conclusion, `${field}.conclusion`, 50),
    htmlUrl,
    steps: value.steps.map((step, index) => parseStep(step, `${field}.steps[${index}]`)),
  };
}

function parseTask(value: unknown, index: number): CiTask {
  const field = `tasks[${index}]`;
  if (!isRecord(value)) throw new Error(`Invalid CI task store field: ${field}`);
  if (value.provider !== 'github') {
    throw new Error(`Invalid CI task store field: ${field}.provider`);
  }
  if (value.kind !== 'bootstrap' && value.kind !== 'release') {
    throw new Error(`Invalid CI task store field: ${field}.kind`);
  }
  if (!['queued', 'in_progress', 'completed', 'unknown'].includes(String(value.status))) {
    throw new Error(`Invalid CI task store field: ${field}.status`);
  }

  const repository = requireString(
    value.repository,
    `${field}.repository`,
    201,
    REPOSITORY_PATTERN,
  );
  const workflowRunId = decimalId(value.workflowRunId, `${field}.workflowRunId`);
  const expectedWorkflowUrl = `https://github.com/${repository}/actions/runs/${workflowRunId}`;
  if (value.workflowUrl !== expectedWorkflowUrl) {
    throw new Error(`Invalid CI task store field: ${field}.workflowUrl`);
  }
  if (!Array.isArray(value.jobs) || value.jobs.length > 100) {
    throw new Error(`Invalid CI task store field: ${field}.jobs`);
  }

  return {
    id: positiveSafeInteger(value.id, `${field}.id`),
    provider: 'github',
    kind: value.kind as CiTaskKind,
    project: requireString(value.project, `${field}.project`, 100, PROJECT_PATTERN),
    displayName: nullableString(value.displayName, `${field}.displayName`, 200),
    repository,
    workflowRunId,
    workflowUrl: expectedWorkflowUrl,
    status: value.status as CiTaskStatus,
    conclusion: nullableString(value.conclusion, `${field}.conclusion`, 50),
    jobs: value.jobs.map((job, jobIndex) => parseJob(
      job,
      `${field}.jobs[${jobIndex}]`,
      repository,
      workflowRunId,
      expectedWorkflowUrl,
    )),
    providerUpdatedAt: parseDate(value.providerUpdatedAt, `${field}.providerUpdatedAt`, true),
    runStartedAt: parseDate(value.runStartedAt, `${field}.runStartedAt`, true),
    completedAt: parseDate(value.completedAt, `${field}.completedAt`, true),
    createdAt: parseDate(value.createdAt, `${field}.createdAt`, false),
    updatedAt: parseDate(value.updatedAt, `${field}.updatedAt`, false),
  };
}

function serializeTask(task: CiTask): StoredCiTask {
  return {
    ...task,
    providerUpdatedAt: task.providerUpdatedAt?.toISOString() || null,
    runStartedAt: task.runStartedAt?.toISOString() || null,
    completedAt: task.completedAt?.toISOString() || null,
    createdAt: task.createdAt.toISOString(),
    updatedAt: task.updatedAt.toISOString(),
  };
}

function cloneTask(task: CiTask): CiTask {
  return parseTask(serializeTask(task), 0);
}

function parseDocument(value: unknown): { nextId: number; tasks: CiTask[] } {
  if (!isRecord(value) || value.version !== DOCUMENT_VERSION || !Array.isArray(value.tasks)) {
    throw new Error('Invalid CI task store document');
  }
  const nextId = positiveSafeInteger(value.nextId, 'nextId');
  const tasks = value.tasks.map(parseTask);
  const ids = new Set<number>();
  const identities = new Set<string>();
  let maximumId = 0;
  for (const task of tasks) {
    const identity = `${task.provider}\u0000${task.repository}\u0000${task.workflowRunId}`;
    if (ids.has(task.id) || identities.has(identity)) {
      throw new Error('Duplicate CI task store identity');
    }
    ids.add(task.id);
    identities.add(identity);
    maximumId = Math.max(maximumId, task.id);
  }
  if (nextId <= maximumId) throw new Error('Invalid CI task store nextId');
  return { nextId, tasks };
}

export class CiTaskFileStore implements CiTaskRepository {
  private readonly now: () => Date;
  private operationTail: Promise<void> = Promise.resolve();

  constructor(
    private readonly storePath: string,
    options: CiTaskFileStoreOptions = {},
  ) {
    this.now = options.now || (() => new Date());
  }

  async initialize(): Promise<void> {
    await this.exclusive(async () => {
      await this.loadState();
    });
  }

  async find(): Promise<CiTask[]> {
    return this.exclusive(async () => {
      const state = await this.loadState();
      return state.tasks.map(cloneTask);
    });
  }

  async findOneBy(where: Partial<CiTask>): Promise<CiTask | null> {
    return this.exclusive(async () => {
      const state = await this.loadState();
      const match = state.tasks.find((task) => Object.entries(where).every(
        ([key, expected]) => task[key as keyof CiTask] === expected,
      ));
      return match ? cloneTask(match) : null;
    });
  }

  create(value: Partial<CiTask>): CiTask {
    const timestamp = this.now();
    return {
      id: value.id || 0,
      provider: value.provider || 'github',
      kind: value.kind || 'release',
      project: value.project || '',
      displayName: value.displayName ?? null,
      repository: value.repository || '',
      workflowRunId: value.workflowRunId || '',
      workflowUrl: value.workflowUrl || '',
      status: value.status || 'queued',
      conclusion: value.conclusion ?? null,
      jobs: value.jobs || [],
      providerUpdatedAt: value.providerUpdatedAt ?? null,
      runStartedAt: value.runStartedAt ?? null,
      completedAt: value.completedAt ?? null,
      createdAt: value.createdAt || timestamp,
      updatedAt: value.updatedAt || timestamp,
    };
  }

  async save(value: CiTask): Promise<CiTask> {
    return this.exclusive(async () => {
      const state = await this.loadState();
      const identityIndex = state.tasks.findIndex((task) => (
        task.provider === value.provider &&
        task.repository === value.repository &&
        task.workflowRunId === value.workflowRunId
      ));
      const idIndex = value.id > 0
        ? state.tasks.findIndex((task) => task.id === value.id)
        : -1;
      if (identityIndex >= 0 && idIndex >= 0 && identityIndex !== idIndex) {
        throw new Error('CI task identity conflicts with an existing ID');
      }
      if (value.id <= 0 && identityIndex >= 0) {
        // Creating is insert-if-absent. A concurrent first writer owns the immutable provider
        // identity; a later candidate must never relabel that Run's project or task kind.
        return cloneTask(state.tasks[identityIndex]);
      }
      const existingIndex = idIndex >= 0 ? idIndex : identityIndex;
      const existing = existingIndex >= 0 ? state.tasks[existingIndex] : null;
      const candidate = this.create({
        ...value,
        id: existing?.id || state.nextId,
        createdAt: existing?.createdAt || value.createdAt,
        updatedAt: this.now(),
      });
      const normalized = parseTask(serializeTask(candidate), 0);
      const nextTasks = state.tasks.map(cloneTask);
      if (existingIndex >= 0) nextTasks[existingIndex] = normalized;
      else nextTasks.push(normalized);
      const nextState = {
        nextId: existing ? state.nextId : state.nextId + 1,
        tasks: nextTasks,
      };
      await this.writeState(nextState);
      return cloneTask(normalized);
    });
  }

  async update(id: number, changes: CiTaskUpdate): Promise<CiTask> {
    return this.exclusive(async () => {
      const state = await this.loadState();
      const index = state.tasks.findIndex((task) => task.id === id);
      if (index < 0) throw new Error('CI task does not exist');
      if (Object.keys(changes).length === 0) return cloneTask(state.tasks[index]);

      // Read and merge under the same mutation lock. Metadata registration and provider
      // refresh own different fields and must not replace one another's newer snapshot.
      const updated = parseTask(serializeTask({
        ...state.tasks[index],
        ...changes,
        updatedAt: this.now(),
      }), index);
      state.tasks[index] = updated;
      await this.writeState(state);
      return cloneTask(updated);
    });
  }

  private async exclusive<T>(operation: () => Promise<T>): Promise<T> {
    const predecessor = this.operationTail;
    let release!: () => void;
    this.operationTail = new Promise<void>((resolve) => {
      release = resolve;
    });
    await predecessor;
    try {
      return await operation();
    } finally {
      release();
    }
  }

  private async loadState(): Promise<{ nextId: number; tasks: CiTask[] }> {
    await mkdir(dirname(this.storePath), { recursive: true, mode: 0o700 });
    let file;
    try {
      file = await lstat(this.storePath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') {
        const empty = { nextId: 1, tasks: [] as CiTask[] };
        await this.writeState(empty);
        return empty;
      }
      throw error;
    }
    if (file.isSymbolicLink() || !file.isFile()) {
      throw new Error('CI_TASK_STORE_PATH 必须指向普通文件，不能是目录或符号链接');
    }
    if (file.size > MAX_DOCUMENT_BYTES) {
      return this.recoverCorruptStore();
    }

    const serialized = await readFile(this.storePath, 'utf8');
    let parsed: { nextId: number; tasks: CiTask[] };
    try {
      parsed = parseDocument(JSON.parse(serialized));
    } catch {
      return this.recoverCorruptStore();
    }
    await chmod(this.storePath, 0o600);
    return parsed;
  }

  private async recoverCorruptStore(): Promise<{ nextId: number; tasks: CiTask[] }> {
    await this.quarantineCorruptStore();
    const empty = { nextId: 1, tasks: [] as CiTask[] };
    await this.writeState(empty);
    return empty;
  }

  private async quarantineCorruptStore(): Promise<void> {
    const quarantinePath = `${this.storePath}.corrupt-${this.now().getTime()}-${randomUUID()}`;
    await rename(this.storePath, quarantinePath);
    console.warn(`CI 任务存储已隔离并重建: ${basename(quarantinePath)}`);
  }

  private async writeState(state: { nextId: number; tasks: CiTask[] }): Promise<void> {
    const directory = dirname(this.storePath);
    await mkdir(directory, { recursive: true, mode: 0o700 });
    const document: CiTaskDocument = {
      version: DOCUMENT_VERSION,
      nextId: state.nextId,
      tasks: state.tasks.map(serializeTask),
    };
    const temporaryPath = join(
      directory,
      `.${basename(this.storePath)}.${process.pid}.${randomUUID()}.tmp`,
    );
    let handle: Awaited<ReturnType<typeof open>> | null = null;
    try {
      handle = await open(temporaryPath, 'wx', 0o600);
      await handle.writeFile(`${JSON.stringify(document)}\n`, 'utf8');
      await handle.sync();
      await handle.close();
      handle = null;
      await rename(temporaryPath, this.storePath);
      await this.syncDirectory(directory);
    } finally {
      await handle?.close().catch(() => undefined);
      await unlink(temporaryPath).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error;
      });
    }
  }

  private async syncDirectory(directory: string): Promise<void> {
    const handle = await open(directory, 'r');
    try {
      await handle.sync();
    } catch (error) {
      if (!['EINVAL', 'ENOTSUP'].includes((error as NodeJS.ErrnoException).code || '')) {
        throw error;
      }
    } finally {
      await handle.close();
    }
  }
}
