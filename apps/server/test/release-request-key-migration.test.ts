import { describe, expect, it } from 'vitest';
import type { Connection } from 'mysql2/promise';
import {
  assertReleaseRequestKeyMigrationComplete,
  assertReleaseRequestKeySchema,
  extractLegacyReleaseRequestKey,
  planReleaseRequestKeyMigration,
  runReleaseRequestKeyMigration,
} from '../src/migrations/release-request-key';

class FakeMigrationConnection {
  columnReady = false;
  indexReady = false;
  readonly ddl: string[] = [];
  readonly rows = [
    {
      id: 1,
      project: 'mofu',
      requestKey: null as string | null,
      buildInfo: JSON.stringify({ releaseRequestKey: 'github:mofu:migrate-one' }),
    },
    { id: 2, project: 'legacy', requestKey: null as string | null, buildInfo: null },
  ];

  async query(sql: string): Promise<[unknown, unknown[]]> {
    if (sql.startsWith('SHOW FULL COLUMNS')) {
      return [[
        { Field: 'id', Type: 'int', Collation: null, Null: 'NO' },
        ...(this.columnReady ? [{
          Field: 'requestKey',
          Type: 'varchar(200)',
          Collation: 'ascii_bin',
          Null: 'YES',
        }] : []),
      ], []];
    }
    if (sql.startsWith('SHOW INDEX')) {
      return [this.indexReady ? [
        {
          Key_name: 'UQ_build_releases_project_request_key',
          Non_unique: 0,
          Seq_in_index: 1,
          Column_name: 'project',
        },
        {
          Key_name: 'UQ_build_releases_project_request_key',
          Non_unique: 0,
          Seq_in_index: 2,
          Column_name: 'requestKey',
        },
      ] : [], []];
    }
    if (sql.startsWith('SELECT `id`')) {
      return [this.rows.map((row) => ({
        ...row,
        requestKey: this.columnReady ? row.requestKey : null,
      })), []];
    }
    if (sql.includes('ADD COLUMN `requestKey`')) {
      this.columnReady = true;
      this.ddl.push('column');
      return [{}, []];
    }
    if (sql.includes('MODIFY COLUMN `requestKey`')) {
      this.columnReady = true;
      this.ddl.push('column');
      return [{}, []];
    }
    if (sql.includes('ADD UNIQUE INDEX')) {
      this.indexReady = true;
      this.ddl.push('index');
      return [{}, []];
    }
    throw new Error(`Unexpected query: ${sql}`);
  }

  async execute(_sql: string, parameters: unknown[]): Promise<[unknown, unknown[]]> {
    const requestKey = String(parameters[0]);
    const id = Number(parameters[1]);
    const row = this.rows.find((item) => item.id === id);
    if (row && row.requestKey === null) {
      row.requestKey = requestKey;
      return [{ affectedRows: 1 }, []];
    }
    return [{ affectedRows: 0 }, []];
  }
}

describe('release request-key migration', () => {
  it('backfills only valid legacy keys and preserves historical rows without a key', () => {
    const plan = planReleaseRequestKeyMigration([
      {
        id: 1,
        project: 'mofu',
        requestKey: null,
        buildInfo: JSON.stringify({ releaseRequestKey: 'github:mofu:100:1' }),
      },
      { id: 2, project: 'mofu', requestKey: null, buildInfo: '{malformed' },
      { id: 3, project: 'legacy', requestKey: null, buildInfo: null },
      {
        id: 4,
        project: 'mofu',
        requestKey: 'github:mofu:101:1',
        buildInfo: null,
      },
    ]);

    expect(plan).toMatchObject({ rows: 4, legacyKeys: 1, existingKeys: 1 });
    expect(plan.updates).toEqual([{ id: 1, requestKey: 'github:mofu:100:1' }]);
    expect(extractLegacyReleaseRequestKey({ releaseRequestKey: '../bad' })).toBeNull();
  });

  it('stops before DDL when effective legacy keys would violate uniqueness', () => {
    expect(() => planReleaseRequestKeyMigration([
      {
        id: 10,
        project: 'Mofu',
        requestKey: null,
        buildInfo: { releaseRequestKey: 'github:mofu:duplicate' },
      },
      {
        id: 11,
        project: 'mofu',
        requestKey: 'github:mofu:duplicate',
        buildInfo: null,
      },
    ])).toThrow('ids 10,11');
  });

  it('keeps request-key matching case-sensitive like the service validator', () => {
    expect(() => planReleaseRequestKeyMigration([
      {
        id: 20,
        project: 'mofu',
        requestKey: 'github:Mofu:case-key',
        buildInfo: null,
      },
      {
        id: 21,
        project: 'mofu',
        requestKey: 'github:mofu:case-key',
        buildInfo: null,
      },
    ])).not.toThrow();
  });

  it('requires the binary nullable column and a composite unique index', () => {
    const columns = [{
      Field: 'requestKey',
      Type: 'varchar(200)',
      Collation: 'ascii_bin',
      Null: 'YES' as const,
    }];
    const indexes = [
      {
        Key_name: 'any_compatible_unique_name',
        Non_unique: 0,
        Seq_in_index: 1,
        Column_name: 'project',
      },
      {
        Key_name: 'any_compatible_unique_name',
        Non_unique: 0,
        Seq_in_index: 2,
        Column_name: 'requestKey',
      },
    ];

    expect(() => assertReleaseRequestKeySchema(columns, indexes)).not.toThrow();
    expect(() => assertReleaseRequestKeySchema(
      [{ ...columns[0], Collation: 'utf8mb4_general_ci' }],
      indexes,
    )).toThrow('ascii_bin');
    expect(() => assertReleaseRequestKeySchema(
      columns,
      indexes.map((index) => ({ ...index, Non_unique: 1 })),
    )).toThrow('唯一索引');
  });

  it('applies and safely re-runs the resumable DDL/backfill sequence', async () => {
    const fake = new FakeMigrationConnection();
    const connection = fake as unknown as Connection;

    await runReleaseRequestKeyMigration(connection, true, () => undefined);
    expect(fake.ddl).toEqual(['column', 'index']);
    expect(fake.rows[0].requestKey).toBe('github:mofu:migrate-one');
    await expect(assertReleaseRequestKeyMigrationComplete(connection)).resolves.toBeUndefined();

    await runReleaseRequestKeyMigration(connection, true, () => undefined);
    expect(fake.ddl).toEqual(['column', 'index']);
  });
});
