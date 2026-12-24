import { createHash, randomBytes } from 'node:crypto';
import { readFileSync } from 'node:fs';
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise';
import { expect, it } from 'vitest';
import { runGateBrandMigration } from '../src/migrations/gate-brand';
import { runPreviewGrantMigration } from '../src/migrations/preview-grant';
import { runPreviewIdMigration } from '../src/migrations/preview-id';
import { runProjectEnvironmentMigration } from '../src/migrations/project-environment';
import { versionLabel } from '../src/utils/version-label';

// Match the disposable service in .github/workflows/ci.yml exactly. Never
// connect to an environment-supplied DSN or select the other suites' databases.
const password = 'ci-only-disposable-password';
const enabled = process.env.CI === 'true' && process.env.GITHUB_ACTIONS === 'true'
  && process.env.MOFU_RUN_MYSQL_INTEGRATION === '1'
  && process.env.MOFU_TEST_MYSQL_URL === `mysql://root:${password}@127.0.0.1:3306/mofu_api_reservation_test`
  && process.env.MOFU_ANALYTICS_TEST_DATABASE === '1'
  && process.env.MOFU_ANALYTICS_TEST_USER === 'root'
  && process.env.MOFU_ANALYTICS_TEST_PASSWORD === password;

async function seedLegacyDatabase(db: Connection) {
  // Byte-for-byte copy of git show fbe67f4:deploy/mysql-init.sql for shallow CI checkouts.
  const sql = readFileSync(new URL('./fixtures/mysql-core-fbe67f4.sql', import.meta.url), 'utf8');
  expect(createHash('sha256').update(sql).digest('hex')).toBe(
    '7b2caa5aa3ff748fbaa14c575fc0689907cf357848926c43ff6f639b865f461b',
  );
  for (const statement of sql.split(';')) {
    if (statement.trim()) await db.query(statement);
  }

  await db.query(`INSERT INTO build_releases
    (id, project, version, requestKey, status, activationModeSnapshot, ossPrefix, isCurrent, buildInfo, activatedAt, updatedAt)
    VALUES
    (17, 'sora', 1, NULL, 'uploaded', 'immediate', 'sora/1/', 0, NULL, NULL, '2025-01-01 12:00:00.123456'),
    (41, 'sora', 2, 'main:old', 'active', 'immediate', 'sora/2/', 1, '{"gitTag":"v1.2.3"}', '2025-02-01 12:00:00', '2025-02-01 12:00:00.123456'),
    (81, 'sora', 3, 'main:next', 'uploaded', 'stage', 'sora/3/', 0, '{"tag":"v1.3.0-rc.1","commit":"abcdef9"}', NULL, '2025-03-01 12:00:00.123456'),
    (93, 'sora-stg', 1, 'main:old', 'active', 'immediate', 'sora-stg/1/', 1, '{"tag":"自定义"}', '2025-04-01 12:00:00', '2025-04-01 12:00:00.123456')`);
  await db.query(`INSERT INTO project_release_policies (project, buildMode, candidateBuildId, enabled, revision, rules)
    VALUES ('sora', 'stage', 81, 1, 7, ?)`, [JSON.stringify({
    schemaVersion: 1,
    groups: [{
      id: 'early', name: 'Canary', enabled: true, match: 'all', action: 'candidate',
      conditions: [{ source: 'percentage', percent: 10 }],
    }],
  })]);
  await db.query(`INSERT INTO project_runtime_configs (project, accessPolicy, displayName)
    VALUES ('sora', 'public', 'Sora'), ('sora-stg', 'offline', 'Independent project')`);
  await db.query("INSERT INTO domain_bindings (project, host) VALUES ('sora-stg', 'independent.example.test')");
  await db.query("INSERT INTO script_library (id, name, scriptContent) VALUES (8, 'notice', '/* example */')");
  await db.query("INSERT INTO project_script_configs (project, scriptId) VALUES ('sora', 8)");
}

async function migrate(db: Connection, mode: 'apply' | 'check') {
  await runPreviewIdMigration(db, mode);
  await runProjectEnvironmentMigration(db, mode);
  await runPreviewGrantMigration(db, mode);
  await runGateBrandMigration(db, mode);
}

it.skipIf(!enabled)('upgrades a populated fbe67f4 MySQL 8 database in place without relinking history', async () => {
  const name = 'hachime_upgrade_test_' + randomBytes(12).toString('hex');
  const identifier = mysql.escapeId(name);
  const db = await mysql.createConnection({
    host: '127.0.0.1', port: 3306, user: 'root', password,
    charset: 'utf8mb4', dateStrings: true, connectTimeout: 8000,
  });
  const rows = async (sql: string) => (await db.query<RowDataPacket[]>(sql))[0];
  let created = false;
  try {
    expect((await rows('SELECT VERSION() AS v'))[0].v).toMatch(/^8\./);
    await db.query('CREATE DATABASE ' + identifier + ' CHARACTER SET utf8mb4');
    created = true;
    await db.query('USE ' + identifier);
    expect((await rows('SELECT DATABASE() AS db'))[0].db).toBe(name);
    await seedLegacyDatabase(db);

    // Capture every original column, including the microseconds of ON UPDATE timestamps.
    const tables = ['build_releases', 'project_release_policies', 'project_runtime_configs',
      'domain_bindings', 'script_library', 'project_script_configs'];
    const reads = await Promise.all(tables.map(async table => {
      const columns = (await rows('SHOW COLUMNS FROM ' + table)).map(c => mysql.escapeId(c.Field));
      return `SELECT ${columns.join(', ')} FROM ${table} ORDER BY id`;
    }));
    const legacyData = () => Promise.all(reads.map(sql => rows(sql)));
    const schema = () => rows(`SELECT TABLE_NAME, COLUMN_NAME, COLUMN_TYPE, IS_NULLABLE, COLUMN_KEY
      FROM information_schema.COLUMNS WHERE TABLE_SCHEMA = DATABASE() ORDER BY TABLE_NAME, ORDINAL_POSITION`);
    const before = await legacyData();
    const oldSchema = await schema();

    await db.query('START TRANSACTION READ ONLY');
    try {
      expect(await runPreviewIdMigration(db, 'dry-run')).toContain('Backfill 4 preview IDs');
      expect(await runProjectEnvironmentMigration(db, 'plan')).toContain('project_environments');
      expect(await runPreviewGrantMigration(db, 'plan')).toContain('preview_grants');
      expect(await runGateBrandMigration(db, 'plan')).toContain('gateBrand');
      await expect(runPreviewIdMigration(db, 'check')).rejects.toThrow(/previewId/);
      await expect(runProjectEnvironmentMigration(db, 'check')).rejects.toThrow(/project_environments/);
      await expect(runPreviewGrantMigration(db, 'check')).rejects.toMatchObject({ code: 'ER_NO_SUCH_TABLE' });
      await expect(runGateBrandMigration(db, 'check')).rejects.toThrow(/gateBrand/);
    } finally {
      await db.rollback();
    }
    expect(await schema()).toEqual(oldSchema);
    expect(await legacyData()).toEqual(before);

    await migrate(db, 'apply');
    await migrate(db, 'check');
    const locators = () => rows('SELECT id, previewId, legacyPreview FROM build_releases ORDER BY id');
    const historical = await locators();
    expect(historical).toEqual([17, 41, 81, 93].map(id => ({
      id, previewId: expect.stringMatching(/^[a-f0-9]{24}$/), legacyPreview: 1,
    })));
    expect(new Set(historical.map(row => row.previewId)).size).toBe(4);
    const builds = await rows('SELECT previewId, buildInfo FROM build_releases ORDER BY id');
    expect(builds.map(row => versionLabel(row.previewId, row.buildInfo && JSON.parse(row.buildInfo))))
      .toEqual([historical[0].previewId.slice(0, 10), 'v1.2.3', 'v1.3.0-rc.1', '自定义']);
    await expect(db.query('UPDATE build_releases SET previewId = ? WHERE id = 81', [historical[0].previewId]))
      .rejects.toMatchObject({ code: 'ER_DUP_ENTRY' });
    expect(await rows('SELECT * FROM project_environments')).toEqual([]);
    expect(await rows('SELECT * FROM preview_grants')).toEqual([]);
    expect(await rows('SELECT project FROM project_runtime_configs WHERE gateBrand IS NOT NULL')).toEqual([]);
    expect(await legacyData()).toEqual(before);
    const upgraded = await schema();
    await migrate(db, 'apply');
    await migrate(db, 'check');
    expect(await runPreviewIdMigration(db, 'dry-run')).toEqual([]);
    expect(await schema()).toEqual(upgraded);
    expect(await legacyData()).toEqual(before);
    expect(await locators()).toEqual(historical);

    // An old writer racing an upgrade must never grant a new build a numeric legacy URL.
    await db.query("INSERT INTO build_releases (id, project, version, ossPrefix) VALUES (109, 'sora', 4, 'sora/4/')");
    await expect(runPreviewIdMigration(db, 'check')).rejects.toThrow(/回填未完成/);
    await migrate(db, 'apply');
    await migrate(db, 'check');
    expect(await locators()).toEqual([...historical, {
      id: 109, previewId: expect.stringMatching(/^[a-f0-9]{24}$/), legacyPreview: 0,
    }]);
    expect(await rows('SELECT * FROM project_environments')).toEqual([]);
  } finally {
    try {
      if (created) await db.query('DROP DATABASE ' + identifier);
    } finally {
      await db.end();
    }
  }
}, 45_000);
