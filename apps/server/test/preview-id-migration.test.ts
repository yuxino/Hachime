import type { Connection } from 'mysql2/promise';
import { describe, expect, it } from 'vitest';
import { assertPreviewIdSchema, runPreviewIdMigration } from '../src/migrations/preview-id';

const column = { Field: 'previewId', Type: 'varchar(24)', Null: 'YES', Collation: 'ascii_bin', Default: null };
const legacy = { Field: 'legacyPreview', Type: 'tinyint(1)', Null: 'NO', Collation: null, Default: '0' };
const index = { Key_name: 'UQ_build_releases_preview_id', Column_name: 'previewId', Non_unique: 0, Sub_part: null };

// Exercise the DDL failure boundaries without needing a server. The optional
// MySQL suite runs these statements against an isolated pre-upgrade table.
function migrationFixture() {
  const state = {
    hasColumn: false, legacy: false, unique: false, invalid: false, lock: 1,
    failAfterSnapshot: false, collision: false, statements: [] as string[],
    builds: new Map<number, string | null>([[1, null], [2, null]]),
    snapshot: new Set<number>(), compatible: new Set<number>(),
  };
  const pending = () => Array.from(state.builds.keys()).filter(id => state.builds.get(id) === null);
  const connection = {
    async query(sql: string, args: unknown[] = []) {
      state.statements.push(sql);
      if (sql.startsWith('SELECT GET_LOCK')) return [[{ acquired: state.lock }]];
      if (sql.startsWith('SELECT RELEASE_LOCK')) return [[]];
      if (sql.startsWith('SHOW FULL')) return [[{ Field: 'updatedAt' },
        ...(state.hasColumn ? [column] : []), ...(state.legacy ? [legacy] : [])]];
      if (sql.startsWith('SHOW INDEX')) return [state.unique ? [index] : []];
      if (sql.startsWith('SELECT COUNT')) return [[{ pending: pending().length }]];
      if (sql.startsWith('SELECT 1 FROM build_releases')) {
        const incomplete = sql.includes('legacyPreview') && pending().length;
        return [state.invalid || incomplete ? [{}] : []];
      }
      if (sql.startsWith('CREATE TABLE IF NOT EXISTS hachime_preview_legacy_ids')) return [[]];
      if (sql.startsWith('SELECT id FROM hachime_preview_legacy_ids')) return [state.snapshot.has(0) ? [{ id: 0 }] : []];
      if (sql.startsWith('INSERT INTO hachime_preview_legacy_ids')) {
        state.snapshot = new Set([0, ...(sql.includes('previewId IS NULL') ? pending() : state.builds.keys())]);
        return [[]];
      }
      if (sql.startsWith('ALTER TABLE')) {
        if (state.failAfterSnapshot) throw new Error('interrupted');
        if (sql.includes('ADD COLUMN `previewId`')) state.hasColumn = true;
        if (sql.includes('ADD COLUMN `legacyPreview`')) state.legacy = true;
        if (sql.includes('ADD UNIQUE INDEX')) state.unique = true;
        return [[]];
      }
      if (sql.startsWith('SELECT 1 FROM information_schema.tables')) return [state.snapshot.size ? [{}] : []];
      if (sql.startsWith('UPDATE build_releases AS b JOIN')) {
        for (const id of pending()) if (state.snapshot.has(id)) state.compatible.add(id);
        return [[]];
      }
      if (sql.startsWith('SELECT id FROM build_releases')) {
        return [pending().filter(id => id > Number(args[0])).map(id => ({ id }))];
      }
      if (sql.includes(' AS label FROM ')) return [[]];
      if (sql.startsWith('UPDATE build_releases SET previewId')) {
        expect(sql).toContain('updatedAt = updatedAt WHERE id = ? AND previewId IS NULL');
        if (state.collision) {
          state.collision = false;
          throw Object.assign(new Error('collision'), { code: 'ER_DUP_ENTRY' });
        }
        state.builds.set(Number(args[1]), String(args[0]));
        return [[]];
      }
      if (sql.startsWith('DELETE FROM hachime_preview_legacy_ids WHERE id > 0')) {
        state.snapshot = new Set([0]);
        return [[]];
      }
      throw new Error(sql);
    },
  } as unknown as Connection;
  return { state, connection };
}

describe('preview schema preflight on MySQL', () => {
  it('plans without writing and only accepts an indexed, fully populated schema', async () => {
    const { state, connection } = migrationFixture();
    expect(await runPreviewIdMigration(connection, 'dry-run')).toEqual([
      'ADD COLUMN `previewId` VARCHAR(24) CHARACTER SET ascii COLLATE ascii_bin NULL',
      'ADD COLUMN `legacyPreview` TINYINT(1) NOT NULL DEFAULT 0',
      'ADD UNIQUE INDEX `UQ_build_releases_preview_id` (`previewId`)',
      'Backfill 2 preview IDs',
    ]);
    await expect(runPreviewIdMigration(connection, 'check')).rejects.toThrow(/migrate:preview-id/);
    expect(state.statements.every(sql => /^(SHOW|SELECT COUNT)/.test(sql))).toBe(true);
    await runPreviewIdMigration(connection, 'apply');
    const original = new Map(state.builds);
    expect(new Set(original.values())).toHaveLength(2);
    for (const id of original.values()) expect(id).toMatch(/^[a-f0-9]{24}$/);
    expect(await runPreviewIdMigration(connection, 'apply')).toEqual([]);
    expect(await runPreviewIdMigration(connection, 'check')).toEqual([]);
    expect(state.statements.filter(sql => sql.startsWith('ALTER TABLE'))).toHaveLength(1);
    expect(state.builds).toEqual(original);
    state.builds.set(3, null);
    await expect(runPreviewIdMigration(connection, 'check')).rejects.toThrow(/回填/);
  });

  it('resumes a snapshot without granting compatibility to concurrent inserts and retries ID collisions', async () => {
    const { state, connection } = migrationFixture();
    state.failAfterSnapshot = true;
    await expect(runPreviewIdMigration(connection, 'apply')).rejects.toThrow('interrupted');
    expect(state.statements.at(-1)).toContain('RELEASE_LOCK');
    state.builds.set(3, null);
    state.builds.set(4, 'e'.repeat(24));
    state.failAfterSnapshot = false;
    state.collision = true;
    await runPreviewIdMigration(connection, 'apply');
    expect(state.compatible).toEqual(new Set([1, 2]));
    expect(state.builds.get(3)).toMatch(/^[a-f0-9]{24}$/);
    expect(state.builds.get(4)).toBe('e'.repeat(24));
    expect(state.statements.filter(sql => sql.startsWith('UPDATE build_releases SET previewId'))).toHaveLength(4);
    expect(state.snapshot).toEqual(new Set([0]));
  });

  it('refuses a busy lock or invalid data and preserves previously assigned IDs during a partial upgrade', async () => {
    const { state, connection } = migrationFixture();
    state.lock = 0;
    await expect(runPreviewIdMigration(connection, 'apply')).rejects.toThrow(/迁移锁/);
    expect(state.statements).toHaveLength(1);
    state.lock = 1;
    state.hasColumn = true;
    state.invalid = true;
    await expect(runPreviewIdMigration(connection, 'apply')).rejects.toThrow(/格式不合法/);
    expect(state.statements.at(-1)).toContain('RELEASE_LOCK');
    state.invalid = false;
    state.builds.set(1, 'f'.repeat(24));
    await runPreviewIdMigration(connection, 'apply');
    expect(state.builds.get(1)).toBe('f'.repeat(24));
    expect(state.compatible).toEqual(new Set([2]));
  });

  it('rejects wrong case semantics, unsafe defaults, composite, prefix and nonunique indexes', () => {
    expect(() => assertPreviewIdSchema([column, legacy], [index])).not.toThrow();
    expect(() => assertPreviewIdSchema([column, { ...legacy, Default: '1' }], [index])).toThrow(/不兼容/);
    for (const bad of [{ Collation: 'ascii_general_ci' }, { Null: 'NO' }, { Type: 'varchar(12)' }, { Default: '' }]) {
      expect(() => assertPreviewIdSchema([{ ...column, ...bad }, legacy], [index])).toThrow(/不兼容/);
    }
    for (const invalid of [[{ ...index, Non_unique: 1 }], [{ ...index, Sub_part: 6 }],
      [index, { ...index, Column_name: 'project' }], [{ ...index, Column_name: 'project' }]]) {
      expect(() => assertPreviewIdSchema([column, legacy], invalid)).toThrow(/不兼容/);
    }
  });
});
