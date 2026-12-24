import type { Connection, RowDataPacket } from 'mysql2/promise';
import type { DataSource } from 'typeorm';

const inspect = "SHOW COLUMNS FROM project_runtime_configs LIKE 'gateBrand'";
const change = 'ALTER TABLE project_runtime_configs ADD COLUMN gateBrand TEXT NULL';

function check(rows: Record<string, unknown>[]) {
  if (rows.length !== 1 || rows[0].Type !== 'text' || rows[0].Null !== 'YES') {
    throw new Error('Invalid project_runtime_configs.gateBrand. Check migrate:gate-brand before startup.');
  }
}

export async function assertGateBrandSchema(db: Pick<DataSource, 'query'>) {
  check(await db.query(inspect));
}

export async function runGateBrandMigration(db: Connection, mode: 'plan' | 'check' | 'apply') {
  const query = async () => (await db.query<RowDataPacket[]>(inspect))[0];
  let rows = await query();
  if (!rows.length) {
    if (mode === 'plan') return change;
    if (mode === 'apply') {
      await db.query(change);
      rows = await query();
    }
  }
  check(rows);
  return 'Gate branding schema ready';
}
