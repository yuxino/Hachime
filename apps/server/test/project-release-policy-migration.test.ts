import { describe, expect, it } from 'vitest';
import type { Connection } from 'mysql2/promise';
import {
  assertProjectReleasePolicyMigrationComplete,
  assertProjectReleasePolicySchema,
  runProjectReleasePolicyMigration,
} from '../src/migrations/project-release-policy';

const compatibleBuildColumns = [
  {
    Field: 'activationModeSnapshot',
    Type: 'varchar(20)',
    Null: 'NO',
    Default: 'immediate',
    Extra: '',
  },
];

const compatiblePolicyColumns = [
  { Field: 'id', Type: 'int', Null: 'NO', Default: null, Extra: 'auto_increment' },
  { Field: 'project', Type: 'varchar(100)', Null: 'NO', Default: null, Extra: '' },
  { Field: 'buildMode', Type: 'varchar(20)', Null: 'NO', Default: 'immediate', Extra: '' },
  { Field: 'candidateBuildId', Type: 'int', Null: 'YES', Default: null, Extra: '' },
  { Field: 'enabled', Type: 'tinyint(1)', Null: 'NO', Default: '0', Extra: '' },
  { Field: 'revision', Type: 'int unsigned', Null: 'NO', Default: '0', Extra: '' },
  { Field: 'rules', Type: 'json', Null: 'NO', Default: null, Extra: '' },
  { Field: 'createdAt', Type: 'datetime(6)', Null: 'NO', Default: 'CURRENT_TIMESTAMP(6)', Extra: '' },
  {
    Field: 'updatedAt',
    Type: 'datetime(6)',
    Null: 'NO',
    Default: 'CURRENT_TIMESTAMP(6)',
    Extra: 'on update CURRENT_TIMESTAMP(6)',
  },
];

const compatiblePolicyIndexes = [
  { Key_name: 'PRIMARY', Non_unique: 0, Seq_in_index: 1, Column_name: 'id' },
  {
    Key_name: 'UQ_project_release_policies_project',
    Non_unique: 0,
    Seq_in_index: 1,
    Column_name: 'project',
  },
  {
    Key_name: 'IDX_project_release_policies_candidate_build_id',
    Non_unique: 1,
    Seq_in_index: 1,
    Column_name: 'candidateBuildId',
  },
];

const compatiblePolicyForeignKeys = [
  {
    Constraint_name: 'FK_project_release_policies_candidate_build_id',
    Column_name: 'candidateBuildId',
    Referenced_table_name: 'build_releases',
    Referenced_column_name: 'id',
    Referenced_current_schema: 1,
    Ordinal_position: 1,
    Delete_rule: 'SET NULL',
  },
];

class FakeProjectReleasePolicyConnection {
  buildColumnReady = false;
  policyTableReady = false;
  policyForeignKeys = compatiblePolicyForeignKeys;
  readonly ddl: string[] = [];

  async query(sql: string): Promise<[unknown, unknown[]]> {
    if (sql.startsWith('SHOW FULL COLUMNS FROM `build_releases`')) {
      return [[
        { Field: 'id', Type: 'int', Null: 'NO', Default: null, Extra: 'auto_increment' },
        ...(this.buildColumnReady ? compatibleBuildColumns : []),
      ], []];
    }
    if (sql.startsWith('SHOW TABLES LIKE')) {
      return [this.policyTableReady ? [{ table: 'project_release_policies' }] : [], []];
    }
    if (sql.startsWith('SHOW FULL COLUMNS FROM `project_release_policies`')) {
      return [this.policyTableReady ? compatiblePolicyColumns : [], []];
    }
    if (sql.startsWith('SHOW INDEX FROM `project_release_policies`')) {
      return [this.policyTableReady ? compatiblePolicyIndexes : [], []];
    }
    if (sql.includes('information_schema.KEY_COLUMN_USAGE')) {
      return [this.policyTableReady ? this.policyForeignKeys : [], []];
    }
    if (sql.includes('ADD COLUMN `activationModeSnapshot`')) {
      this.buildColumnReady = true;
      this.ddl.push('activation-mode-column');
      return [{}, []];
    }
    if (sql.startsWith('CREATE TABLE `project_release_policies`')) {
      this.policyTableReady = true;
      this.ddl.push('policy-table');
      return [{}, []];
    }
    throw new Error(`Unexpected query: ${sql}`);
  }
}

describe('project release-policy migration', () => {
  it('requires the immutable build-mode snapshot and the complete policy schema', () => {
    expect(() => assertProjectReleasePolicySchema(
      compatibleBuildColumns,
      compatiblePolicyColumns,
      compatiblePolicyIndexes,
      compatiblePolicyForeignKeys,
    )).not.toThrow();

    expect(() => assertProjectReleasePolicySchema(
      [{ ...compatibleBuildColumns[0], Null: 'YES' }],
      compatiblePolicyColumns,
      compatiblePolicyIndexes,
      compatiblePolicyForeignKeys,
    )).toThrow('activationModeSnapshot');
    expect(() => assertProjectReleasePolicySchema(
      compatibleBuildColumns,
      compatiblePolicyColumns.filter((column) => column.Field !== 'rules'),
      compatiblePolicyIndexes,
      compatiblePolicyForeignKeys,
    )).toThrow('rules');
    expect(() => assertProjectReleasePolicySchema(
      compatibleBuildColumns,
      compatiblePolicyColumns.map((column) => (
        column.Field === 'updatedAt' ? { ...column, Extra: '' } : column
      )),
      compatiblePolicyIndexes,
      compatiblePolicyForeignKeys,
    )).toThrow('updatedAt');
    expect(() => assertProjectReleasePolicySchema(
      compatibleBuildColumns,
      compatiblePolicyColumns,
      compatiblePolicyIndexes.filter((index) => index.Column_name !== 'project'),
      compatiblePolicyForeignKeys,
    )).toThrow('project 唯一索引');
  });

  it('requires the id primary key rather than accepting a plain unique index', () => {
    const indexesWithoutPrimary = [
      ...compatiblePolicyIndexes.filter((index) => index.Key_name !== 'PRIMARY'),
      { Key_name: 'UQ_policy_id', Non_unique: 0, Seq_in_index: 1, Column_name: 'id' },
    ];

    expect(() => assertProjectReleasePolicySchema(
      compatibleBuildColumns,
      compatiblePolicyColumns,
      indexesWithoutPrimary,
      compatiblePolicyForeignKeys,
    )).toThrow('缺少 id 主键');
  });

  it.each([
    ['missing', []],
    ['wrong table', [{ ...compatiblePolicyForeignKeys[0], Referenced_table_name: 'other_builds' }]],
    ['wrong column', [{ ...compatiblePolicyForeignKeys[0], Referenced_column_name: 'version' }]],
    ['wrong schema', [{ ...compatiblePolicyForeignKeys[0], Referenced_current_schema: 0 }]],
    ['wrong delete rule', [{ ...compatiblePolicyForeignKeys[0], Delete_rule: 'CASCADE' }]],
    ['composite', [
      compatiblePolicyForeignKeys[0],
      {
        ...compatiblePolicyForeignKeys[0],
        Column_name: 'project',
        Referenced_column_name: 'project',
        Ordinal_position: 2,
      },
    ]],
  ])('rejects a %s candidate-build foreign key', (_name, foreignKeys) => {
    expect(() => assertProjectReleasePolicySchema(
      compatibleBuildColumns,
      compatiblePolicyColumns,
      compatiblePolicyIndexes,
      foreignKeys,
    )).toThrow('candidateBuildId 外键必须指向 build_releases(id) 且 ON DELETE SET NULL');
  });

  it('applies the additive migration and safely re-runs it', async () => {
    const fake = new FakeProjectReleasePolicyConnection();
    const connection = fake as unknown as Connection;

    const dryRun = await runProjectReleasePolicyMigration(connection, false, () => undefined);
    expect(dryRun).toEqual({
      activationModeSnapshotReady: false,
      policyTableReady: false,
      changes: ['add-activation-mode-snapshot', 'create-project-release-policies'],
    });
    expect(fake.ddl).toEqual([]);

    await runProjectReleasePolicyMigration(connection, true, () => undefined);
    expect(fake.ddl).toEqual(['activation-mode-column', 'policy-table']);
    await expect(assertProjectReleasePolicyMigrationComplete(connection)).resolves.toBeUndefined();

    const rerun = await runProjectReleasePolicyMigration(connection, true, () => undefined);
    expect(rerun.changes).toEqual([]);
    expect(fake.ddl).toEqual(['activation-mode-column', 'policy-table']);
  });

  it('fails check mode before the schema is installed', async () => {
    const fake = new FakeProjectReleasePolicyConnection();
    await expect(assertProjectReleasePolicyMigrationComplete(
      fake as unknown as Connection,
    )).rejects.toThrow('activationModeSnapshot');
  });

  it('fails check and apply-fast when an existing table is missing its foreign key', async () => {
    const fake = new FakeProjectReleasePolicyConnection();
    fake.buildColumnReady = true;
    fake.policyTableReady = true;
    fake.policyForeignKeys = [];
    const connection = fake as unknown as Connection;

    await expect(assertProjectReleasePolicyMigrationComplete(connection)).rejects.toThrow(
      'candidateBuildId 外键必须指向 build_releases(id) 且 ON DELETE SET NULL',
    );
    await expect(runProjectReleasePolicyMigration(connection, true, () => undefined)).rejects.toThrow(
      'candidateBuildId 外键必须指向 build_releases(id) 且 ON DELETE SET NULL',
    );
    expect(fake.ddl).toEqual([]);
  });
});
