import type { QueryRunner } from 'typeorm';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  acquireProjectReleaseLock,
  buildProjectReleaseLockName,
  ProjectReleaseLockBusyError,
} from '../src/utils/project-release-lock';

function createRunner(query: QueryRunner['query']): QueryRunner {
  return { query } as unknown as QueryRunner;
}

describe('project release advisory lock', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses one deterministic MySQL-safe name per project', () => {
    const first = buildProjectReleaseLockName('mofu');
    expect(first).toBe(buildProjectReleaseLockName('mofu'));
    expect(first).not.toBe(buildProjectReleaseLockName('other-project'));
    expect(first).toHaveLength(61);
    expect(first).toMatch(/^mofu:release-reserve:[a-f0-9]{40}$/);
  });

  it('acquires and releases on the same query runner exactly once', async () => {
    const query = vi.fn(async (sql: string) => (
      sql.includes('GET_LOCK') ? [{ acquired: 1 }] : [{ released: 1 }]
    ));
    const lock = await acquireProjectReleaseLock(createRunner(query), 'mofu', 7);

    await lock.release();
    await lock.release();

    expect(query).toHaveBeenCalledTimes(2);
    expect(query).toHaveBeenNthCalledWith(
      1,
      'SELECT GET_LOCK(?, ?) AS acquired',
      [lock.name, 7],
    );
    expect(query).toHaveBeenNthCalledWith(
      2,
      'SELECT RELEASE_LOCK(?) AS released',
      [lock.name],
    );
  });

  it('returns a stable busy error when MySQL does not grant the mutex', async () => {
    const query = vi.fn(async () => [{ acquired: 0 }]);
    await expect(acquireProjectReleaseLock(createRunner(query), 'mofu')).rejects.toEqual(
      expect.objectContaining<ProjectReleaseLockBusyError>({
        name: 'ProjectReleaseLockBusyError',
        statusCode: 503,
      }),
    );
  });

  it('does not replace a completed mutation when cleanup loses its connection', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const query = vi.fn(async (sql: string) => {
      if (sql.includes('GET_LOCK')) return [{ acquired: 1 }];
      throw new Error('connection closed');
    });
    const lock = await acquireProjectReleaseLock(createRunner(query), 'mofu');

    await expect(lock.release()).resolves.toBeUndefined();
    expect(console.error).toHaveBeenCalledWith('释放项目发布互斥锁失败: mofu');
  });
});
