import { createHash } from 'node:crypto';
import type { EntityManager, QueryRunner } from 'typeorm';

const DEFAULT_PROJECT_RELEASE_LOCK_TIMEOUT_SECONDS = 5;

export class ProjectReleaseLockBusyError extends Error {
  readonly statusCode = 503;

  constructor(project: string) {
    super(`项目 ${project} 正在处理发布操作，请稍后重试`);
    this.name = 'ProjectReleaseLockBusyError';
  }
}

export function buildProjectReleaseLockName(project: string): string {
  const digest = createHash('sha256').update(project).digest('hex').slice(0, 40);
  // Keep the existing reservation-lock namespace so old and new reserve calls still serialize
  // while a deployment is draining. The complete name stays below MySQL's 64-byte limit.
  return `mofu:release-reserve:${digest}`;
}

function readLockResult(rows: unknown, field: 'acquired' | 'released'): number {
  if (!Array.isArray(rows) || rows.length === 0 || !rows[0] || typeof rows[0] !== 'object') {
    return 0;
  }

  return Number((rows[0] as Record<string, unknown>)[field] || 0);
}

export type ProjectReleaseLock = {
  name: string;
  release: () => Promise<void>;
};

export function isSqliteDriver(target?: { connection?: { options?: { type?: string } } } | null): boolean {
  const driverType = target?.connection?.options?.type;
  return driverType === 'better-sqlite3' || driverType === 'sqlite';
}

export function getPessimisticWriteLockOption(
  manager?: Pick<EntityManager, 'connection'> | null,
): { lock: { mode: 'pessimistic_write' } } | Record<string, never> {
  if (isSqliteDriver(manager)) {
    return {};
  }
  return { lock: { mode: 'pessimistic_write' } };
}

type Waiter = {
  resolve: () => void;
  timer: ReturnType<typeof setTimeout>;
};

const inProcessLockState = new Map<string, { held: boolean; queue: Waiter[] }>();

async function acquireInProcessLock(
  name: string,
  project: string,
  timeoutSeconds: number,
): Promise<ProjectReleaseLock> {
  let state = inProcessLockState.get(name);
  if (!state) {
    state = { held: false, queue: [] };
    inProcessLockState.set(name, state);
  }

  if (state.held) {
    await new Promise<void>((resolve, reject) => {
      const waiter: Waiter = {
        resolve: () => {
          clearTimeout(waiter.timer);
          resolve();
        },
        timer: setTimeout(() => {
          const idx = state!.queue.indexOf(waiter);
          if (idx >= 0) state!.queue.splice(idx, 1);
          reject(new ProjectReleaseLockBusyError(project));
        }, Math.max(50, timeoutSeconds * 1000)),
      };
      state!.queue.push(waiter);
    });
  }

  state.held = true;
  let released = false;
  return {
    name,
    release: async () => {
      if (released) return;
      released = true;
      const current = inProcessLockState.get(name);
      if (!current) return;
      const next = current.queue.shift();
      if (next) {
        next.resolve();
      } else {
        current.held = false;
        inProcessLockState.delete(name);
      }
    },
  };
}

export async function acquireProjectReleaseLock(
  queryRunner: QueryRunner,
  project: string,
  timeoutSeconds = DEFAULT_PROJECT_RELEASE_LOCK_TIMEOUT_SECONDS,
): Promise<ProjectReleaseLock> {
  const name = buildProjectReleaseLockName(project);

  if (isSqliteDriver(queryRunner)) {
    return acquireInProcessLock(name, project, timeoutSeconds);
  }

  const rows = await queryRunner.query('SELECT GET_LOCK(?, ?) AS acquired', [
    name,
    timeoutSeconds,
  ]);
  if (readLockResult(rows, 'acquired') !== 1) {
    throw new ProjectReleaseLockBusyError(project);
  }

  let released = false;
  return {
    name,
    release: async () => {
      if (released) return;
      released = true;

      try {
        const releaseRows = await queryRunner.query('SELECT RELEASE_LOCK(?) AS released', [name]);
        if (readLockResult(releaseRows, 'released') !== 1) {
          console.error(`数据库未确认释放项目发布互斥锁: ${project}`);
        }
      } catch {
        // A failed RELEASE_LOCK normally means the connection is already gone. The driver will
        // discard it; cleanup must not replace the original mutation outcome.
        console.error(`释放项目发布互斥锁失败: ${project}`);
      }
    },
  };
}

// TypeORM returns the same SQLite query runner to every project. Acquire this
// connection slot only AFTER taking all project locks, never once per project.
// MySQL has independent connection/transaction state and needs no extra lock.
const sqliteSlots = new WeakMap<object, string>();
let nextSqliteSlot = 0;

async function acquireSqliteSlot(connection: QueryRunner['connection'], timeoutSeconds = DEFAULT_PROJECT_RELEASE_LOCK_TIMEOUT_SECONDS) {
  if (!isSqliteDriver({ connection })) return null;
  let name = sqliteSlots.get(connection);
  if (!name) {
    name = `sqlite:transaction:${++nextSqliteSlot}`;
    sqliteSlots.set(connection, name);
  }
  return acquireInProcessLock(name, 'SQLite', timeoutSeconds);
}

// Implicit repository.save() transactions and standalone statements must not
// join an unrelated writer's transaction or get undone by its rollback.
export async function withSqliteConnection<T>(connection: QueryRunner['connection'], operation: () => Promise<T>): Promise<T> {
  const slot = await acquireSqliteSlot(connection);
  try {
    return await operation();
  } finally {
    await slot?.release();
  }
}

export type ReleaseTransaction = Pick<ProjectReleaseLock, 'release'> & { rollback: () => Promise<void> };

export async function beginReleaseTransaction(runner: QueryRunner, timeoutSeconds?: number): Promise<ReleaseTransaction> {
  const slot = await acquireSqliteSlot(runner.connection, timeoutSeconds);
  const alreadyActive = runner.isTransactionActive;
  try {
    if (slot && alreadyActive) throw new ProjectReleaseLockBusyError('SQLite');
    await runner.startTransaction();
  } catch (error) {
    // A driver hook may reject after BEGIN. Only clean up our own transition.
    try {
      if (!alreadyActive && runner.isTransactionActive) await runner.rollbackTransaction();
    } finally {
      await slot?.release();
    }
    throw error;
  }

  // isTransactionActive alone cannot establish ownership on a shared runner.
  // A timed-out waiter or a failed BEGIN never receives this handle.
  return {
    rollback: async () => {
      if (runner.isTransactionActive) await runner.rollbackTransaction();
    },
    release: async () => { await slot?.release(); },
  };
}
