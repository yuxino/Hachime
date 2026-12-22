export const ANALYTICS_BUCKET_TABLE = 'analytics_buckets';
export const ANALYTICS_BUCKET_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS \`analytics_buckets\` (
  \`day\` date NOT NULL,
  \`hour\` tinyint unsigned NOT NULL,
  \`project\` varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`bucketHash\` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`path\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  \`referrer\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  \`country\` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`region\` varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  \`city\` varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT 'unknown',
  \`operator\` varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT 'unknown',
  \`device\` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`browser\` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`os\` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`language\` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`isOverflow\` tinyint unsigned NOT NULL DEFAULT 0,
  \`pageViews\` bigint unsigned NOT NULL DEFAULT 0,
  PRIMARY KEY (\`project\`, \`day\`, \`bucketHash\`),
  KEY \`IDX_analytics_bucket_day\` (\`day\`, \`project\`)
) ENGINE=InnoDB`;

type Queryable = { query(sql: string, parameters?: unknown[]): Promise<unknown> };
export const ANALYTICS_BUCKET_ENRICHMENT_ALTERS = {
  city: "ALTER TABLE `analytics_buckets` ADD COLUMN `city` varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT 'unknown' AFTER `region`",
  operator: "ALTER TABLE `analytics_buckets` ADD COLUMN `operator` varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT 'unknown' AFTER `city`",
};
export async function assertAnalyticsDashboardSchema(database: Queryable): Promise<void> {
  const unwrap = (result: unknown): any[] => Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : [];
  const columns = unwrap(await database.query('SHOW FULL COLUMNS FROM `analytics_buckets`'));
  const types: Record<string, RegExp> = { day: /^date$/, hour: /^tinyint(?:\(\d+\))? unsigned$/, project: /^varchar\(128\)$/, bucketHash: /^char\(64\)$/, path: /^varchar\(255\)$/, referrer: /^varchar\(255\)$/, country: /^varchar\(16\)$/, region: /^varchar\(128\)$/, city: /^varchar\(128\)$/, operator: /^varchar\(128\)$/, device: /^varchar\(32\)$/, browser: /^varchar\(32\)$/, os: /^varchar\(32\)$/, language: /^varchar\(32\)$/, isOverflow: /^tinyint(?:\(\d+\))? unsigned$/, pageViews: /^bigint(?:\(\d+\))? unsigned$/ };
  for (const [name, type] of Object.entries(types)) {
    const column = columns.find((row) => row.Field === name);
    if (!column || !type.test(String(column.Type)) || column.Null !== 'NO') throw new Error(`Analytics dashboard schema requires compatible ${name}`);
    if (['path', 'referrer', 'region', 'city', 'operator'].includes(name) && column.Collation !== 'utf8mb4_bin') throw new Error(`Analytics dashboard schema requires binary ${name}`);
    if (['project', 'bucketHash', 'country', 'device', 'browser', 'os', 'language'].includes(name) && column.Collation !== 'ascii_bin') throw new Error(`Analytics dashboard schema requires binary ${name}`);
  }
  const indexes = unwrap(await database.query('SHOW INDEX FROM `analytics_buckets`'));
  const primary = indexes.filter((row) => row.Key_name === 'PRIMARY').sort((a, b) => Number(a.Seq_in_index) - Number(b.Seq_in_index));
  if (primary.map((row) => row.Column_name).join(',') !== 'project,day,bucketHash' || primary.some((row) => Number(row.Non_unique) !== 0 || row.Sub_part != null)) throw new Error('Analytics dashboard schema requires the complete primary key');
  if (!indexes.some((row) => row.Column_name === 'day' && Number(row.Seq_in_index) === 1)) throw new Error('Analytics dashboard schema requires a day index');
  const tables = unwrap(await database.query('SELECT `ENGINE` FROM `information_schema`.`TABLES` WHERE `TABLE_SCHEMA` = DATABASE() AND `TABLE_NAME` = ?', [ANALYTICS_BUCKET_TABLE]));
  if (String(tables[0]?.ENGINE).toLowerCase() !== 'innodb') throw new Error('Analytics dashboard schema requires InnoDB');
}
export async function migrateAnalyticsDashboard(database: Queryable): Promise<void> {
  await database.query(ANALYTICS_BUCKET_SCHEMA_SQL);
  const result = await database.query('SHOW FULL COLUMNS FROM `analytics_buckets`');
  const columns: any[] = Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : [];
  for (const [name, sql] of Object.entries(ANALYTICS_BUCKET_ENRICHMENT_ALTERS)) {
    // Explicit additive upgrade: old counters remain intact and unknown details stay unknown.
    if (!columns.some((column) => column.Field === name)) await database.query(sql);
  }
  await assertAnalyticsDashboardSchema(database);
}
