import type { DataSource } from 'typeorm';
import type { Connection } from 'mysql2/promise';

export const grantTable = `CREATE TABLE IF NOT EXISTS preview_grants (
  ticketDigest varchar(64) NOT NULL PRIMARY KEY,
  audience varchar(64) NOT NULL,
  singleUse tinyint(1) NOT NULL,
  used tinyint(1) NOT NULL DEFAULT 0,
  redeemUntil bigint NOT NULL,
  expiresAt bigint NOT NULL,
  INDEX IDX_grant_audience (audience),
  INDEX IDX_grant_expiry (expiresAt)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4`;

function check(rows: unknown) {
  const columns = {
    ticketDigest: 'varchar(64)',
    audience: 'varchar(64)',
    singleUse: 'tinyint(1)',
    used: 'tinyint(1)',
    redeemUntil: 'bigint',
    expiresAt: 'bigint',
  };
  for (const [key, type] of Object.entries(columns)) {
    const row = Array.isArray(rows) && rows.find((r) => r.Field === key);
    if (!row || row.Null !== 'NO' || row.Type !== type || (key === 'ticketDigest' && row.Key !== 'PRI')) {
      throw new Error('Invalid preview_grants schema. Run migrate:preview-grant before startup.');
    }
  }
}

export async function assertGrantSchema(db: Pick<DataSource, 'query'>) {
  check(await db.query('SHOW COLUMNS FROM preview_grants'));
}

export async function runPreviewGrantMigration(db: Connection, mode: 'plan' | 'check' | 'apply') {
  if (mode === 'apply') await db.query(grantTable);
  const [tables] = await db.query(
    "SELECT 1 FROM information_schema.tables WHERE table_schema=DATABASE() AND table_name='preview_grants'",
  );
  if (mode === 'plan' && Array.isArray(tables) && !tables.length) return grantTable;
  check((await db.query('SHOW COLUMNS FROM preview_grants'))[0]);
  return 'Preview grant schema ready';
}
