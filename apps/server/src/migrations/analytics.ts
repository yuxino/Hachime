export const ANALYTICS_TABLE = 'page_view_aggregates';
export const ANALYTICS_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS \`page_view_aggregates\` (
  \`day\` date NOT NULL,
  \`project\` varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`dimension\` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`valueHash\` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`value\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  \`pageViews\` bigint unsigned NOT NULL DEFAULT 0,
  PRIMARY KEY (\`project\`, \`day\`, \`dimension\`, \`valueHash\`),
  KEY \`IDX_analytics_retention\` (\`day\`)
) ENGINE=InnoDB`;

type Queryable = { query(sql: string, parameters?: unknown[]): Promise<unknown> };

export async function assertAnalyticsSchema(database: Queryable): Promise<void> {
  // mysql2 returns [rows, fields], whereas TypeORM returns rows directly.
  const unwrap = (result: unknown): any[] => Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : [];
  const columns = unwrap(await database.query('SHOW FULL COLUMNS FROM `page_view_aggregates`'));
  const requiredTypes: Record<string, RegExp> = {
    day: /^date$/, project: /^varchar\(128\)$/, dimension: /^varchar\(16\)$/,
    valueHash: /^char\(64\)$/, value: /^varchar\(255\)$/, pageViews: /^bigint(?:\(\d+\))? unsigned$/,
  };
  const collations: Record<string, string> = { project: 'ascii_bin', dimension: 'ascii_bin', valueHash: 'ascii_bin', value: 'utf8mb4_bin' };
  for (const [field, type] of Object.entries(requiredTypes)) {
    const column = columns.find((item) => item.Field === field);
    if (!column || !type.test(String(column.Type).toLowerCase()) || column.Null !== 'NO') {
      throw new Error(`Analytics schema has an incompatible ${field} column; run the explicit migration`);
    }
    if (collations[field] && column.Collation !== collations[field]) {
      throw new Error(`Analytics schema requires ${collations[field]} for ${field}`);
    }
  }
  const rows = unwrap(await database.query('SHOW INDEX FROM `page_view_aggregates`'));
  if (!Array.isArray(rows)) throw new Error('Analytics schema indexes are unavailable');
  const primary = rows.filter((row) => row.Key_name === 'PRIMARY').sort((a, b) => Number(a.Seq_in_index) - Number(b.Seq_in_index));
  if (primary.map((row) => row.Column_name).join(',') !== 'project,day,dimension,valueHash' || primary.some((row) => Number(row.Non_unique) !== 0 || row.Sub_part != null)) {
    throw new Error('Analytics schema requires the aggregate primary key; run the explicit migration');
  }
  if (!rows.some((row) => row.Column_name === 'day' && Number(row.Seq_in_index) === 1)) {
    throw new Error('Analytics schema requires a day index for retention');
  }
  const tables = unwrap(await database.query('SELECT `ENGINE` FROM `information_schema`.`TABLES` WHERE `TABLE_SCHEMA` = DATABASE() AND `TABLE_NAME` = ?', [ANALYTICS_TABLE]));
  if (String(tables[0]?.ENGINE).toLowerCase() !== 'innodb') {
    throw new Error('Analytics schema requires InnoDB for transactional aggregation');
  }
}

export async function migrateAnalytics(database: Queryable): Promise<void> {
  await database.query(ANALYTICS_SCHEMA_SQL);
  await assertAnalyticsSchema(database);
}
