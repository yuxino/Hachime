import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import mysql from 'mysql2/promise';
import { expect, it } from 'vitest';
import { createDataSource } from '../src/config/database';
import { getEnvironment } from '../src/config/env';
import { assertProjectReleasePolicyMigrationComplete } from '../src/migrations/project-release-policy';
import { assertReleaseRequestKeyMigrationComplete } from '../src/migrations/release-request-key';

const ddl = readFileSync(resolve('../../deploy/mysql-init.sql'), 'utf8');
const statements = ddl.replace(/^--.*$/gm, '').split(';').map(sql => sql.trim()).filter(Boolean);

it('ships a create-only MySQL schema matching all core entities', async () => {
  const env = getEnvironment();
  const ds = createDataSource({ ...env, database: { ...env.database, type: 'sqlite', sqlitePath: ':memory:' } });
  await ds.initialize();
  try {
    expect(statements).toHaveLength(ds.entityMetadatas.length);
    for (const metadata of ds.entityMetadatas) {
      const sql = statements.find(item => item.startsWith('CREATE TABLE `' + metadata.tableName + '` ('));
      expect(sql).toBeTruthy();
      const columns = Array.from(sql!.matchAll(/^  `(\w+)` /gm), match => match[1]);
      expect(columns.sort()).toEqual(metadata.columns.map(column => column.databaseName).sort());
    }
  } finally {
    await ds.destroy();
  }
});

// Use only the disposable local CI database. Never accept the application DB_* settings.
it.skipIf(process.env.MOFU_ANALYTICS_TEST_DATABASE !== '1')('passes both release schema checks on a fresh MySQL 8 database', async () => {
  const db = await mysql.createConnection({
    host: '127.0.0.1', port: Number(process.env.MOFU_ANALYTICS_TEST_PORT || 3306),
    user: process.env.MOFU_ANALYTICS_TEST_USER || 'mofu_test',
    password: process.env.MOFU_ANALYTICS_TEST_PASSWORD || 'mofu_test_password',
    database: 'mofu_analytics_test',
  });
  const created: string[] = [];
  try {
    for (const statement of statements) {
      const table = /^CREATE TABLE `(\w+)` /.exec(statement)?.[1];
      if (!table) throw new Error('Expected CREATE TABLE');
      await db.query(statement);
      created.unshift(table);
    }
    await assertReleaseRequestKeyMigrationComplete(db);
    await assertProjectReleasePolicyMigrationComplete(db);
  } finally {
    try {
      for (const table of created) await db.query('DROP TABLE ??', [table]);
    } finally {
      await db.end();
    }
  }
});
