import type { Connection, RowDataPacket } from 'mysql2/promise';

export const PROJECT_RELEASE_POLICY_TABLE = 'project_release_policies';
export const PROJECT_RELEASE_POLICY_PROJECT_INDEX = 'UQ_project_release_policies_project';
export const PROJECT_RELEASE_POLICY_CANDIDATE_INDEX =
  'IDX_project_release_policies_candidate_build_id';
export const PROJECT_RELEASE_POLICY_CANDIDATE_FOREIGN_KEY =
  'FK_project_release_policies_candidate_build_id';
export const PROJECT_RELEASE_POLICY_FOREIGN_KEYS_QUERY = `
  SELECT
    kcu.CONSTRAINT_NAME AS Constraint_name,
    kcu.COLUMN_NAME AS Column_name,
    kcu.REFERENCED_TABLE_NAME AS Referenced_table_name,
    kcu.REFERENCED_COLUMN_NAME AS Referenced_column_name,
    (kcu.REFERENCED_TABLE_SCHEMA = DATABASE()) AS Referenced_current_schema,
    kcu.ORDINAL_POSITION AS Ordinal_position,
    rc.DELETE_RULE AS Delete_rule
  FROM information_schema.KEY_COLUMN_USAGE AS kcu
  INNER JOIN information_schema.REFERENTIAL_CONSTRAINTS AS rc
    ON rc.CONSTRAINT_SCHEMA = kcu.CONSTRAINT_SCHEMA
    AND rc.TABLE_NAME = kcu.TABLE_NAME
    AND rc.CONSTRAINT_NAME = kcu.CONSTRAINT_NAME
  WHERE kcu.CONSTRAINT_SCHEMA = DATABASE()
    AND kcu.TABLE_NAME = '${PROJECT_RELEASE_POLICY_TABLE}'
    AND kcu.REFERENCED_TABLE_NAME IS NOT NULL
  ORDER BY kcu.CONSTRAINT_NAME, kcu.ORDINAL_POSITION
`;

type ColumnRow = RowDataPacket & {
  Field: string;
  Type: string;
  Null: 'YES' | 'NO';
  Default: unknown;
  Extra: string;
};

type IndexRow = RowDataPacket & {
  Key_name: string;
  Non_unique: number;
  Seq_in_index: number;
  Column_name: string;
};

type ForeignKeyRow = RowDataPacket & {
  Constraint_name: string;
  Column_name: string;
  Referenced_table_name: string;
  Referenced_column_name: string;
  Referenced_current_schema: number;
  Ordinal_position: number;
  Delete_rule: string;
};

type ForeignKeyDefinition = Pick<
  ForeignKeyRow,
  | 'Constraint_name'
  | 'Column_name'
  | 'Referenced_table_name'
  | 'Referenced_column_name'
  | 'Referenced_current_schema'
  | 'Ordinal_position'
  | 'Delete_rule'
>;

export type ProjectReleasePolicyMigrationPlan = {
  activationModeSnapshotReady: boolean;
  policyTableReady: boolean;
  changes: Array<
    'add-activation-mode-snapshot' |
    'create-project-release-policies'
  >;
};

function normalizeType(value: unknown): string {
  return String(value || '').trim().toLowerCase();
}

function normalizeDefault(value: unknown): string | null {
  if (value === null || value === undefined) {
    return null;
  }
  return String(value).trim().toLowerCase();
}

function findColumn(columns: Array<Pick<ColumnRow, 'Field'>>, name: string) {
  return columns.find((column) => column.Field === name);
}

function hasCompatibleActivationModeSnapshot(
  columns: Array<Pick<ColumnRow, 'Field' | 'Type' | 'Null' | 'Default'>>,
): boolean {
  const column = findColumn(columns, 'activationModeSnapshot') as
    | Pick<ColumnRow, 'Field' | 'Type' | 'Null' | 'Default'>
    | undefined;
  return Boolean(
    column &&
    normalizeType(column.Type) === 'varchar(20)' &&
    column.Null === 'NO' &&
    normalizeDefault(column.Default) === 'immediate',
  );
}

function hasCompatibleColumn(
  columns: Array<Pick<ColumnRow, 'Field' | 'Type' | 'Null' | 'Default' | 'Extra'>>,
  expected: {
    name: string;
    types: string[];
    nullable: boolean;
    defaultValue?: string | null;
    extraIncludes?: string;
  },
): boolean {
  const column = findColumn(columns, expected.name) as
    | Pick<ColumnRow, 'Field' | 'Type' | 'Null' | 'Default' | 'Extra'>
    | undefined;
  if (!column) {
    return false;
  }

  if (!expected.types.includes(normalizeType(column.Type))) {
    return false;
  }
  if ((column.Null === 'YES') !== expected.nullable) {
    return false;
  }
  if (
    expected.defaultValue !== undefined &&
    normalizeDefault(column.Default) !== expected.defaultValue
  ) {
    return false;
  }
  if (
    expected.extraIncludes &&
    !normalizeType(column.Extra).includes(expected.extraIncludes)
  ) {
    return false;
  }
  return true;
}

function findSingleColumnIndex(
  indexes: Array<Pick<IndexRow, 'Key_name' | 'Non_unique' | 'Seq_in_index' | 'Column_name'>>,
  columnName: string,
  unique: boolean,
): boolean {
  const groups = new Map<string, typeof indexes>();
  for (const index of indexes) {
    const entries = groups.get(index.Key_name) || [];
    entries.push(index);
    groups.set(index.Key_name, entries);
  }

  return Array.from(groups.values()).some((entries) => {
    const ordered = [...entries].sort((left, right) => left.Seq_in_index - right.Seq_in_index);
    return (
      ordered.length === 1 &&
      ordered[0].Column_name === columnName &&
      (Number(ordered[0].Non_unique) === 0) === unique
    );
  });
}

function hasIdPrimaryKey(
  indexes: Array<Pick<IndexRow, 'Key_name' | 'Non_unique' | 'Seq_in_index' | 'Column_name'>>,
): boolean {
  const primaryKey = indexes
    .filter((index) => normalizeType(index.Key_name) === 'primary')
    .sort((left, right) => left.Seq_in_index - right.Seq_in_index);
  return primaryKey.length === 1
    && primaryKey[0].Column_name === 'id'
    && Number(primaryKey[0].Non_unique) === 0;
}

function hasCandidateBuildForeignKey(
  foreignKeys: ForeignKeyDefinition[],
): boolean {
  const constraintGroups = new Map<string, typeof foreignKeys>();
  for (const foreignKey of foreignKeys) {
    const entries = constraintGroups.get(foreignKey.Constraint_name) || [];
    entries.push(foreignKey);
    constraintGroups.set(foreignKey.Constraint_name, entries);
  }

  const candidateConstraints = Array.from(constraintGroups.values()).filter((entries) => (
    entries.some((entry) => entry.Column_name === 'candidateBuildId')
  ));
  if (candidateConstraints.length !== 1) {
    return false;
  }

  const ordered = [...candidateConstraints[0]]
    .sort((left, right) => left.Ordinal_position - right.Ordinal_position);
  return ordered.length === 1
    && ordered[0].Column_name === 'candidateBuildId'
    && normalizeType(ordered[0].Referenced_table_name) === 'build_releases'
    && ordered[0].Referenced_column_name === 'id'
    && Number(ordered[0].Referenced_current_schema) === 1
    && normalizeType(ordered[0].Delete_rule) === 'set null';
}

function assertPolicyTableSchema(
  columns: Array<Pick<ColumnRow, 'Field' | 'Type' | 'Null' | 'Default' | 'Extra'>>,
  indexes: Array<Pick<IndexRow, 'Key_name' | 'Non_unique' | 'Seq_in_index' | 'Column_name'>>,
  foreignKeys: ForeignKeyDefinition[],
): void {
  const requiredColumns = [
    {
      name: 'id',
      types: ['int'],
      nullable: false,
      extraIncludes: 'auto_increment',
    },
    { name: 'project', types: ['varchar(100)'], nullable: false },
    {
      name: 'buildMode',
      types: ['varchar(20)'],
      nullable: false,
      defaultValue: 'immediate',
    },
    { name: 'candidateBuildId', types: ['int'], nullable: true },
    {
      name: 'enabled',
      types: ['tinyint', 'tinyint(1)'],
      nullable: false,
      defaultValue: '0',
    },
    {
      name: 'revision',
      types: ['int unsigned'],
      nullable: false,
      defaultValue: '0',
    },
    { name: 'rules', types: ['json'], nullable: false },
    {
      name: 'createdAt',
      types: ['datetime', 'datetime(6)'],
      nullable: false,
      defaultValue: 'current_timestamp(6)',
    },
    {
      name: 'updatedAt',
      types: ['datetime', 'datetime(6)'],
      nullable: false,
      defaultValue: 'current_timestamp(6)',
      extraIncludes: 'on update current_timestamp(6)',
    },
  ];

  for (const required of requiredColumns) {
    if (!hasCompatibleColumn(columns, required)) {
      throw new Error(
        `数据库迁移未完成：${PROJECT_RELEASE_POLICY_TABLE}.${required.name} 定义不兼容`,
      );
    }
  }

  if (!hasIdPrimaryKey(indexes)) {
    throw new Error(
      `数据库迁移未完成：${PROJECT_RELEASE_POLICY_TABLE} 缺少 id 主键`,
    );
  }
  if (!findSingleColumnIndex(indexes, 'project', true)) {
    throw new Error(
      `数据库迁移未完成：${PROJECT_RELEASE_POLICY_TABLE} 缺少 project 唯一索引`,
    );
  }
  if (!findSingleColumnIndex(indexes, 'candidateBuildId', false)) {
    throw new Error(
      `数据库迁移未完成：${PROJECT_RELEASE_POLICY_TABLE} 缺少 candidateBuildId 索引`,
    );
  }
  if (!hasCandidateBuildForeignKey(foreignKeys)) {
    throw new Error(
      `数据库迁移未完成：${PROJECT_RELEASE_POLICY_TABLE}.candidateBuildId 外键必须指向 build_releases(id) 且 ON DELETE SET NULL`,
    );
  }
}

export function assertProjectReleasePolicySchema(
  buildColumns: Array<Pick<ColumnRow, 'Field' | 'Type' | 'Null' | 'Default'>>,
  policyColumns: Array<Pick<ColumnRow, 'Field' | 'Type' | 'Null' | 'Default' | 'Extra'>>,
  policyIndexes: Array<Pick<IndexRow, 'Key_name' | 'Non_unique' | 'Seq_in_index' | 'Column_name'>>,
  policyForeignKeys: ForeignKeyDefinition[],
): void {
  if (!hasCompatibleActivationModeSnapshot(buildColumns)) {
    throw new Error(
      '数据库迁移未完成：build_releases.activationModeSnapshot 必须是非空 VARCHAR(20) 且默认 immediate',
    );
  }
  assertPolicyTableSchema(policyColumns, policyIndexes, policyForeignKeys);
}

async function getBuildColumns(connection: Connection): Promise<ColumnRow[]> {
  const [rows] = await connection.query<ColumnRow[]>(
    'SHOW FULL COLUMNS FROM `build_releases`',
  );
  return rows;
}

async function policyTableExists(connection: Connection): Promise<boolean> {
  const [rows] = await connection.query<RowDataPacket[]>(
    'SHOW TABLES LIKE ?',
    [PROJECT_RELEASE_POLICY_TABLE],
  );
  return rows.length > 0;
}

async function getPolicyColumns(connection: Connection): Promise<ColumnRow[]> {
  const [rows] = await connection.query<ColumnRow[]>(
    `SHOW FULL COLUMNS FROM \`${PROJECT_RELEASE_POLICY_TABLE}\``,
  );
  return rows;
}

async function getPolicyIndexes(connection: Connection): Promise<IndexRow[]> {
  const [rows] = await connection.query<IndexRow[]>(
    `SHOW INDEX FROM \`${PROJECT_RELEASE_POLICY_TABLE}\``,
  );
  return rows;
}

async function getPolicyForeignKeys(connection: Connection): Promise<ForeignKeyRow[]> {
  const [rows] = await connection.query<ForeignKeyRow[]>(
    PROJECT_RELEASE_POLICY_FOREIGN_KEYS_QUERY,
  );
  return rows;
}

export async function assertProjectReleasePolicyMigrationComplete(
  connection: Connection,
): Promise<void> {
  const buildColumns = await getBuildColumns(connection);
  if (!hasCompatibleActivationModeSnapshot(buildColumns)) {
    throw new Error(
      '数据库迁移未完成：build_releases.activationModeSnapshot 必须是非空 VARCHAR(20) 且默认 immediate',
    );
  }
  if (!await policyTableExists(connection)) {
    throw new Error(`数据库迁移未完成：缺少 ${PROJECT_RELEASE_POLICY_TABLE} 表`);
  }

  const [policyColumns, policyIndexes, policyForeignKeys] = await Promise.all([
    getPolicyColumns(connection),
    getPolicyIndexes(connection),
    getPolicyForeignKeys(connection),
  ]);
  assertProjectReleasePolicySchema(
    buildColumns,
    policyColumns,
    policyIndexes,
    policyForeignKeys,
  );
}

export async function runProjectReleasePolicyMigration(
  connection: Connection,
  apply: boolean,
  log: (message: string) => void = console.log,
): Promise<ProjectReleasePolicyMigrationPlan> {
  const buildColumns = await getBuildColumns(connection);
  const activationColumn = findColumn(buildColumns, 'activationModeSnapshot');
  if (activationColumn && !hasCompatibleActivationModeSnapshot(buildColumns)) {
    throw new Error(
      'build_releases.activationModeSnapshot 已存在但定义不兼容，请先人工检查',
    );
  }

  const activationModeSnapshotReady = Boolean(activationColumn);
  const tableExists = await policyTableExists(connection);
  let policyTableReady = false;
  if (tableExists) {
    const [policyColumns, policyIndexes, policyForeignKeys] = await Promise.all([
      getPolicyColumns(connection),
      getPolicyIndexes(connection),
      getPolicyForeignKeys(connection),
    ]);
    assertPolicyTableSchema(policyColumns, policyIndexes, policyForeignKeys);
    policyTableReady = true;
  }

  const changes: ProjectReleasePolicyMigrationPlan['changes'] = [];
  if (!activationModeSnapshotReady) {
    changes.push('add-activation-mode-snapshot');
  }
  if (!policyTableReady) {
    changes.push('create-project-release-policies');
  }

  log(`Mode: ${apply ? 'apply' : 'dry-run'}`);
  log(`Build activation-mode snapshot ready: ${activationModeSnapshotReady ? 'yes' : 'no'}`);
  log(`Project release-policy table ready: ${policyTableReady ? 'yes' : 'no'}`);

  if (!apply) {
    return { activationModeSnapshotReady, policyTableReady, changes };
  }

  if (!activationModeSnapshotReady) {
    log('Adding build_releases.activationModeSnapshot');
    await connection.query(
      "ALTER TABLE `build_releases` ADD COLUMN `activationModeSnapshot` VARCHAR(20) NOT NULL DEFAULT 'immediate' AFTER `status`",
    );
  }

  if (!policyTableReady) {
    log(`Creating ${PROJECT_RELEASE_POLICY_TABLE}`);
    await connection.query(
      `CREATE TABLE \`${PROJECT_RELEASE_POLICY_TABLE}\` (
        \`id\` INT NOT NULL AUTO_INCREMENT,
        \`project\` VARCHAR(100) NOT NULL,
        \`buildMode\` VARCHAR(20) NOT NULL DEFAULT 'immediate',
        \`candidateBuildId\` INT NULL,
        \`enabled\` TINYINT(1) NOT NULL DEFAULT 0,
        \`revision\` INT UNSIGNED NOT NULL DEFAULT 0,
        \`rules\` JSON NOT NULL,
        \`createdAt\` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6),
        \`updatedAt\` DATETIME(6) NOT NULL DEFAULT CURRENT_TIMESTAMP(6) ON UPDATE CURRENT_TIMESTAMP(6),
        PRIMARY KEY (\`id\`),
        UNIQUE INDEX \`${PROJECT_RELEASE_POLICY_PROJECT_INDEX}\` (\`project\`),
        INDEX \`${PROJECT_RELEASE_POLICY_CANDIDATE_INDEX}\` (\`candidateBuildId\`),
        CONSTRAINT \`${PROJECT_RELEASE_POLICY_CANDIDATE_FOREIGN_KEY}\`
          FOREIGN KEY (\`candidateBuildId\`) REFERENCES \`build_releases\` (\`id\`)
          ON DELETE SET NULL
      ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`,
    );
  }

  await assertProjectReleasePolicyMigrationComplete(connection);
  log('Project release-policy migration completed.');
  return {
    activationModeSnapshotReady: true,
    policyTableReady: true,
    changes,
  };
}
