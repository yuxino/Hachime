import { readFileSync } from 'node:fs';
import type { Connection } from 'mysql2/promise';
import { expect, it, vi } from 'vitest';
import { CREATE_PROJECT_ENVIRONMENTS, runProjectEnvironmentMigration } from '../src/migrations/project-environment';

function mockDatabase(tableExists: boolean, malformed = '') {
  const query = vi.fn(async (sql: string) => {
    if (sql === CREATE_PROJECT_ENVIRONMENTS) { tableExists = true; return [[]]; }
    if (sql.includes('schema.TABLES')) return [tableExists ? [{}] : []];
    if (sql.startsWith('SHOW COLUMNS')) {
      return [Object.entries({
        project: 'varchar(100)', parentProject: 'varchar(100)', label: 'varchar(63)',
        environmentKey: malformed === 'key' ? 'varchar(20)' : 'varchar(32)', runtimeId: 'int',
      }).map(([Field, Type]) => ({ Field, Type, Null: 'NO' }))];
    }
    if (sql.includes('schema.STATISTICS')) {
      return [['project', 'parentProject,label', 'environmentKey', 'runtimeId'].filter(fields => fields !== malformed).map(fields => ({ fields }))];
    }
    if (sql.includes('schema.KEY_COLUMN_USAGE')) return [malformed === 'cascade' ? [] : [{}]];
    if (sql.includes('LEFT JOIN project_runtime_configs')) return [malformed === 'owner' ? [{}] : []];
    throw new Error('Unexpected migration statement');
  });
  return { db: { query } as unknown as Connection, query };
}

it('keeps upgrades identical to the fresh MySQL schema and never infers environment ownership', async () => {
  expect(readFileSync('../../deploy/mysql-init.sql', 'utf8')).toContain(CREATE_PROJECT_ENVIRONMENTS + ';');
  const { db, query } = mockDatabase(false);
  await runProjectEnvironmentMigration(db, 'plan');
  await expect(runProjectEnvironmentMigration(db, 'check')).rejects.toThrow('Missing');
  expect(query.mock.calls.every(([sql]) => sql.startsWith('SELECT'))).toBe(true);
  await runProjectEnvironmentMigration(db, 'apply');
  await runProjectEnvironmentMigration(db, 'apply');
  await runProjectEnvironmentMigration(db, 'check');
  expect(query.mock.calls.filter(([sql]) => !/^(SELECT|SHOW)/.test(sql))).toEqual([[CREATE_PROJECT_ENVIRONMENTS]]);
});

it.each(['key', 'project', 'parentProject,label', 'environmentKey', 'runtimeId', 'cascade', 'owner'])(
  'refuses incompatible %s without writing', async problem => {
    const { db, query } = mockDatabase(true, problem);
    await expect(runProjectEnvironmentMigration(db, 'apply')).rejects.toThrow(/project_environments/);
    expect(query.mock.calls.every(([sql]) => /^(SELECT|SHOW)/.test(sql))).toBe(true);
  },
);
