export const ANALYTICS_VISITOR_TABLE = 'analytics_visitors';
export const ANALYTICS_VISITOR_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS \`analytics_visitors\` (
  \`project\` varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`day\` date NOT NULL,
  \`bucketHash\` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`visitorHash\` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (\`project\`, \`day\`, \`bucketHash\`, \`visitorHash\`),
  KEY \`IDX_analytics_visitor_day\` (\`day\`, \`project\`)
) ENGINE=InnoDB`;

export const ANALYTICS_IDENTIFIED_PAGE_VIEWS_ALTER = 'ALTER TABLE `analytics_buckets` ADD COLUMN `identifiedPageViews` bigint unsigned NOT NULL DEFAULT 0';

type Queryable = { query(sql: string, parameters?: unknown[]): Promise<unknown> };
const unwrap = (result: unknown): any[] => Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : [];

export async function assertAnalyticsVisitorsSchema(database: Queryable): Promise<void> {
  const bucketColumns = unwrap(await database.query('SHOW FULL COLUMNS FROM `analytics_buckets`'));
  const identified = bucketColumns.find((column) => column.Field === 'identifiedPageViews');
  if (!identified || !/^bigint(?:\(\d+\))? unsigned$/.test(String(identified.Type).toLowerCase()) || identified.Null !== 'NO' || String(identified.Default) !== '0') {
    throw new Error('Analytics visitor schema requires identifiedPageViews with a zero default');
  }
  const columns = unwrap(await database.query('SHOW FULL COLUMNS FROM `analytics_visitors`'));
  const types: Record<string, RegExp> = { project: /^varchar\(128\)$/, day: /^date$/, bucketHash: /^char\(64\)$/, visitorHash: /^char\(64\)$/ };
  for (const [name, type] of Object.entries(types)) {
    const column = columns.find((row) => row.Field === name);
    if (!column || !type.test(String(column.Type).toLowerCase()) || column.Null !== 'NO') throw new Error(`Analytics visitor schema requires compatible ${name}`);
    if (name !== 'day' && column.Collation !== 'ascii_bin') throw new Error(`Analytics visitor schema requires binary ${name}`);
  }
  const indexes = unwrap(await database.query('SHOW INDEX FROM `analytics_visitors`'));
  const primary = indexes.filter((row) => row.Key_name === 'PRIMARY').sort((a, b) => Number(a.Seq_in_index) - Number(b.Seq_in_index));
  if (primary.map((row) => row.Column_name).join(',') !== 'project,day,bucketHash,visitorHash' || primary.some((row) => Number(row.Non_unique) !== 0 || row.Sub_part != null)) throw new Error('Analytics visitor schema requires the complete primary key');
  if (!indexes.some((row) => row.Column_name === 'day' && Number(row.Seq_in_index) === 1)) throw new Error('Analytics visitor schema requires a day index');
  const tables = unwrap(await database.query('SELECT `ENGINE` FROM `information_schema`.`TABLES` WHERE `TABLE_SCHEMA` = DATABASE() AND `TABLE_NAME` = ?', [ANALYTICS_VISITOR_TABLE]));
  if (String(tables[0]?.ENGINE).toLowerCase() !== 'innodb') throw new Error('Analytics visitor schema requires InnoDB');
}

export async function migrateAnalyticsVisitors(database: Queryable): Promise<void> {
  await database.query(ANALYTICS_VISITOR_SCHEMA_SQL);
  const columns = unwrap(await database.query('SHOW FULL COLUMNS FROM `analytics_buckets`'));
  // Historical PV stay unidentifiable: never backfill them as visitors.
  if (!columns.some((column) => column.Field === 'identifiedPageViews')) await database.query(ANALYTICS_IDENTIFIED_PAGE_VIEWS_ALTER);
  await assertAnalyticsVisitorsSchema(database);
}
