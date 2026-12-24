import type { Connection, RowDataPacket } from 'mysql2/promise';
import type { DataSource } from 'typeorm';

export const CREATE_PROJECT_ENVIRONMENTS = `CREATE TABLE \`project_environments\` (
  \`project\` varchar(100) NOT NULL,
  \`parentProject\` varchar(100) NOT NULL,
  \`label\` varchar(63) NOT NULL,
  \`environmentKey\` varchar(32) NOT NULL,
  \`runtimeId\` int NOT NULL,
  PRIMARY KEY (\`project\`),
  UNIQUE INDEX \`UQ_project_environments_label\` (\`parentProject\`, \`label\`),
  UNIQUE INDEX \`UQ_project_environments_key\` (\`environmentKey\`),
  UNIQUE INDEX \`UQ_project_environments_runtime\` (\`runtimeId\`),
  CONSTRAINT \`FK_project_environments_runtime\`
    FOREIGN KEY (\`runtimeId\`) REFERENCES \`project_runtime_configs\` (\`id\`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

type Query = (sql: string) => Promise<Record<string, unknown>[]>;

async function validateSchema(query: Query): Promise<void> {
  const columns = await query('SHOW COLUMNS FROM `project_environments`');
  const expected = { project: 'varchar(100)', parentProject: 'varchar(100)', label: 'varchar(63)', environmentKey: 'varchar(32)', runtimeId: 'int' };
  for (const [field, type] of Object.entries(expected)) {
    const column = columns.find(item => item.Field === field);
    if (!column || String(column.Type).replace(/^int\(11\)$/, 'int') !== type || column.Null !== 'NO') {
      throw new Error(`Invalid project_environments column: ${field}`);
    }
  }

  const indexes = await query(`SELECT GROUP_CONCAT(COLUMN_NAME ORDER BY SEQ_IN_INDEX) AS fields
    FROM information_schema.STATISTICS
    WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'project_environments' AND NON_UNIQUE = 0
    GROUP BY INDEX_NAME HAVING COUNT(SUB_PART) = 0`);
  for (const fields of ['project', 'parentProject,label', 'environmentKey', 'runtimeId']) {
    if (!indexes.some(index => index.fields === fields)) {
      throw new Error(`Missing project_environments unique index on ${fields}`);
    }
  }

  const runtime = await query(`SELECT 1 FROM information_schema.KEY_COLUMN_USAGE k
    JOIN information_schema.REFERENTIAL_CONSTRAINTS r
      ON r.CONSTRAINT_SCHEMA = k.CONSTRAINT_SCHEMA AND r.TABLE_NAME = k.TABLE_NAME AND r.CONSTRAINT_NAME = k.CONSTRAINT_NAME
    WHERE k.CONSTRAINT_SCHEMA = DATABASE() AND k.TABLE_NAME = 'project_environments'
      AND k.COLUMN_NAME = 'runtimeId' AND k.REFERENCED_TABLE_SCHEMA = DATABASE()
      AND k.REFERENCED_TABLE_NAME = 'project_runtime_configs' AND k.REFERENCED_COLUMN_NAME = 'id'
      AND r.DELETE_RULE = 'CASCADE'`);
  if (!runtime.length) throw new Error('Missing project_environments runtime foreign key with ON DELETE CASCADE');

  const invalid = await query(`SELECT 1 FROM project_environments e
    LEFT JOIN project_runtime_configs r ON e.runtimeId = r.id
    WHERE r.id IS NULL OR r.project <> e.project OR e.project <> CONCAT(e.parentProject, '-', e.label)
      OR e.environmentKey NOT REGEXP '^[a-f0-9]{32}$' LIMIT 1`);
  if (invalid.length) throw new Error('Inconsistent project_environments ownership or key');
}

export async function assertProjectEnvironmentSchema(dataSource: Pick<DataSource, 'query'>): Promise<void> {
  await validateSchema(sql => dataSource.query(sql));
}

export async function runProjectEnvironmentMigration(connection: Connection, mode: 'plan' | 'check' | 'apply') {
  const query: Query = async sql => (await connection.query<RowDataPacket[]>(sql))[0];
  const existing = await query("SELECT 1 FROM information_schema.TABLES WHERE TABLE_SCHEMA = DATABASE() AND TABLE_NAME = 'project_environments'");
  if (!existing.length) {
    if (mode === 'plan') return 'Create project_environments. No existing project will be linked.';
    if (mode === 'check') throw new Error('Missing project_environments. Run migrate-project-environment --apply.');
    await connection.query(CREATE_PROJECT_ENVIRONMENTS);
  }
  await validateSchema(query);
  return 'Project environment schema verified.';
}
