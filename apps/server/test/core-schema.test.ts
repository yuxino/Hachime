import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise';
import { runGateBrandMigration } from '../src/migrations/gate-brand';
import { assertGrantSchema, runPreviewGrantMigration } from '../src/migrations/preview-grant';
import { assertPreviewIdsPopulated, runPreviewIdMigration } from '../src/migrations/preview-id';
import { assertProjectEnvironmentSchema, runProjectEnvironmentMigration } from '../src/migrations/project-environment';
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
it.skipIf(process.env.MOFU_ANALYTICS_TEST_DATABASE !== '1')('checks the fresh schema and upgrades pre-preview MySQL releases in the same isolated database', async () => {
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
    await runProjectEnvironmentMigration(db, 'check');
    await runPreviewGrantMigration(db, 'check');
    await runGateBrandMigration(db, 'check');
    await db.query('ALTER TABLE project_runtime_configs DROP COLUMN gateBrand');
    await expect(runGateBrandMigration(db, 'check')).rejects.toThrow(/gateBrand/);
    expect(await runGateBrandMigration(db, 'plan')).toContain('ADD COLUMN');
    await runGateBrandMigration(db, 'apply');
    await runGateBrandMigration(db, 'apply');
    await runGateBrandMigration(db, 'check');
    await runPreviewIdMigration(db, 'check');
    const source = { async query<T>(sql: string) { return (await db.query(sql))[0] as T; } };
    await assertGrantSchema(source);
    await assertProjectEnvironmentSchema(source);
    await assertPreviewIdsPopulated(source);

    // Reuse the disposable schema serially. Never drop a snapshot table created by another process.
    const [existing] = await db.query<RowDataPacket[]>(
      "SELECT 1 FROM information_schema.tables WHERE table_schema = DATABASE() AND table_name = 'hachime_preview_legacy_ids'",
    );
    expect(existing).toEqual([]);
    try {
      await exercisePreviewUpgrade(db);
      await assertPreviewIdsPopulated(source);
    } finally {
      await db.query('DROP TABLE IF EXISTS hachime_preview_legacy_ids');
    }
  } finally {
    try {
      for (const table of created) await db.query('DROP TABLE ??', [table]);
    } finally {
      await db.end();
    }
  }
}, 30_000);

async function exercisePreviewUpgrade(db: Connection) {
  await db.query('ALTER TABLE build_releases DROP INDEX UQ_build_releases_preview_id, DROP COLUMN previewId, DROP COLUMN legacyPreview');
  // Include a second page of old records, a foreign key and an ON UPDATE column.
  const records = Array.from({ length: 251 }, (_, i) => ['site', i + 1, 'uploaded', 'site/' + (i + 1) + '/', '2025-08-01 03:04:05.123456']);
  await db.query('INSERT INTO build_releases (project, version, status, ossPrefix, updatedAt) VALUES ?', [records]);
  await db.query("INSERT INTO project_release_policies (project, candidateBuildId, rules) VALUES ('site', 2, JSON_ARRAY())");
  await expect(runPreviewIdMigration(db, 'check')).rejects.toThrow(/migrate:preview-id/);
  expect(await runPreviewIdMigration(db, 'dry-run')).toContain('Backfill 251 preview IDs');
  await runPreviewIdMigration(db, 'apply');
  await runPreviewIdMigration(db, 'check');

  const readHistory = async () => (await db.query<RowDataPacket[]>(
    'SELECT id, version, previewId, legacyPreview, CAST(updatedAt AS CHAR) AS stamp FROM build_releases WHERE version <= 251 ORDER BY id',
  ))[0];
  const history = await readHistory();
  expect(history).toEqual(records.map((row, i) => ({
    id: i + 1, version: i + 1, previewId: expect.stringMatching(/^[a-f0-9]{24}$/), legacyPreview: 1, stamp: row[4],
  })));
  expect(new Set(history.map(row => row.previewId)).size).toBe(records.length);
  expect((await db.query('SELECT candidateBuildId FROM project_release_policies'))[0]).toEqual([{ candidateBuildId: 2 }]);
  const insert = (id: string | null) => db.query(
    "INSERT INTO build_releases (project, version, ossPrefix, previewId) VALUES ('other', 252, 'other/252/', ?)", [id],
  );
  await expect(insert(history[0].previewId)).rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
  // Simulate a late insert by an old worker. A resumed run must not enable its numeric alias.
  await insert(null);
  await expect(runPreviewIdMigration(db, 'check')).rejects.toThrow(/回填/);
  expect(await runPreviewIdMigration(db, 'apply')).toEqual([]);
  expect(await runPreviewIdMigration(db, 'check')).toEqual([]);
  expect(await readHistory()).toEqual(history);
  expect((await db.query('SELECT previewId, legacyPreview FROM build_releases WHERE version = 252'))[0]).toEqual([
    { previewId: expect.stringMatching(/^[a-f0-9]{24}$/), legacyPreview: 0 },
  ]);
}
