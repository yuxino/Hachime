/**
 * Additive Telemetry v2 tables: keeps existing `analytics_buckets` and `analytics_events`
 * untouched so high-cardinality acquisition, Web Vitals, engagement, and JS error data
 * never exhaust the existing 2,000-bucket/day budget or break legacy contracts.
 */

export const ANALYTICS_EVENT_ENRICHMENT_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS \`analytics_event_enrichment\` (
  \`project\` varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`eventHash\` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`day\` date NOT NULL,
  \`releaseVersion\` int unsigned NOT NULL DEFAULT 0,
  \`rolloutVariant\` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
  \`appContainer\` varchar(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'none',
  \`referrerUrl\` varchar(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  \`utmSource\` varchar(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  \`utmMedium\` varchar(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  \`utmCampaign\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  \`utmContent\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  \`utmTerm\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  \`viewportBucket\` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'unknown',
  \`colorScheme\` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'unknown',
  \`activeDurationMs\` int unsigned NOT NULL DEFAULT 0,
  \`maxScrollDepth\` tinyint unsigned NOT NULL DEFAULT 0,
  \`eventProps\` text CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NULL,
  PRIMARY KEY (\`project\`, \`eventHash\`),
  KEY \`IDX_analytics_enrichment_retention\` (\`day\`),
  KEY \`IDX_analytics_enrichment_release\` (\`project\`, \`day\`, \`releaseVersion\`, \`rolloutVariant\`)
) ENGINE=InnoDB`;

export const ANALYTICS_ACQUISITION_DAILY_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS \`analytics_acquisition_daily\` (
  \`project\` varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`day\` date NOT NULL,
  \`acqHash\` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`utmSource\` varchar(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  \`utmMedium\` varchar(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  \`utmCampaign\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  \`utmContent\` varchar(100) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  \`appContainer\` varchar(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'none',
  \`referrerHost\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  \`referrerUrl\` varchar(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  \`releaseVersion\` int unsigned NOT NULL DEFAULT 0,
  \`rolloutVariant\` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
  \`pageViews\` bigint unsigned NOT NULL DEFAULT 0,
  \`entries\` bigint unsigned NOT NULL DEFAULT 0,
  \`isOverflow\` tinyint unsigned NOT NULL DEFAULT 0,
  PRIMARY KEY (\`project\`, \`day\`, \`acqHash\`),
  KEY \`IDX_analytics_acq_retention\` (\`day\`)
) ENGINE=InnoDB`;

export const ANALYTICS_QUALITY_DAILY_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS \`analytics_quality_daily\` (
  \`project\` varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`day\` date NOT NULL,
  \`qualityHash\` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`releaseVersion\` int unsigned NOT NULL DEFAULT 0,
  \`rolloutVariant\` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
  \`path\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '/',
  \`device\` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'unknown',
  \`viewportBucket\` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'unknown',
  \`colorScheme\` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'unknown',
  \`pageViews\` bigint unsigned NOT NULL DEFAULT 0,
  \`engagementCount\` bigint unsigned NOT NULL DEFAULT 0,
  \`activeDurationMsSum\` bigint unsigned NOT NULL DEFAULT 0,
  \`scrollDepthSum\` bigint unsigned NOT NULL DEFAULT 0,
  \`scroll50Count\` bigint unsigned NOT NULL DEFAULT 0,
  \`scroll90Count\` bigint unsigned NOT NULL DEFAULT 0,
  \`bounceCount\` bigint unsigned NOT NULL DEFAULT 0,
  \`ttfbCount\` bigint unsigned NOT NULL DEFAULT 0,
  \`ttfbSum\` bigint unsigned NOT NULL DEFAULT 0,
  \`ttfbGood\` bigint unsigned NOT NULL DEFAULT 0,
  \`fcpCount\` bigint unsigned NOT NULL DEFAULT 0,
  \`fcpSum\` bigint unsigned NOT NULL DEFAULT 0,
  \`fcpGood\` bigint unsigned NOT NULL DEFAULT 0,
  \`lcpCount\` bigint unsigned NOT NULL DEFAULT 0,
  \`lcpSum\` bigint unsigned NOT NULL DEFAULT 0,
  \`lcpGood\` bigint unsigned NOT NULL DEFAULT 0,
  \`clsCount\` bigint unsigned NOT NULL DEFAULT 0,
  \`clsSumScaled\` bigint unsigned NOT NULL DEFAULT 0,
  \`clsGood\` bigint unsigned NOT NULL DEFAULT 0,
  \`inpCount\` bigint unsigned NOT NULL DEFAULT 0,
  \`inpSum\` bigint unsigned NOT NULL DEFAULT 0,
  \`inpGood\` bigint unsigned NOT NULL DEFAULT 0,
  \`vitalsSamples\` text CHARACTER SET ascii COLLATE ascii_bin NULL,
  PRIMARY KEY (\`project\`, \`day\`, \`qualityHash\`),
  KEY \`IDX_analytics_quality_retention\` (\`day\`),
  KEY \`IDX_analytics_quality_release\` (\`project\`, \`day\`, \`releaseVersion\`, \`rolloutVariant\`)
) ENGINE=InnoDB`;

export const ANALYTICS_ERROR_GROUPS_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS \`analytics_error_groups\` (
  \`project\` varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`day\` date NOT NULL,
  \`releaseVersion\` int unsigned NOT NULL DEFAULT 0,
  \`rolloutVariant\` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
  \`fingerprint\` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`errorName\` varchar(64) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT 'Error',
  \`errorMessage\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  \`sourcePath\` varchar(256) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  \`line\` int unsigned NOT NULL DEFAULT 0,
  \`col\` int unsigned NOT NULL DEFAULT 0,
  \`samplePath\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '/',
  \`occurrences\` bigint unsigned NOT NULL DEFAULT 0,
  \`affectedSessions\` bigint unsigned NOT NULL DEFAULT 0,
  \`firstSeenAt\` bigint unsigned NOT NULL,
  \`lastSeenAt\` bigint unsigned NOT NULL,
  PRIMARY KEY (\`project\`, \`day\`, \`releaseVersion\`, \`rolloutVariant\`, \`fingerprint\`),
  KEY \`IDX_analytics_error_retention\` (\`day\`)
) ENGINE=InnoDB`;

export const RUNTIME_CONFIG_ANALYTICS_COLUMN_ALTER =
  'ALTER TABLE `project_runtime_configs` ADD COLUMN `analyticsConfig` text NULL';

export const TELEMETRY_TABLE_DEFINITIONS = [
  ['analytics_event_enrichment', ANALYTICS_EVENT_ENRICHMENT_SCHEMA_SQL, 'project,eventHash', ['day', 'project,day,releaseVersion,rolloutVariant']],
  ['analytics_acquisition_daily', ANALYTICS_ACQUISITION_DAILY_SCHEMA_SQL, 'project,day,acqHash', ['day']],
  ['analytics_quality_daily', ANALYTICS_QUALITY_DAILY_SCHEMA_SQL, 'project,day,qualityHash', ['day', 'project,day,releaseVersion,rolloutVariant']],
  ['analytics_error_groups', ANALYTICS_ERROR_GROUPS_SCHEMA_SQL, 'project,day,releaseVersion,rolloutVariant,fingerprint', ['day']],
] as const;

type Queryable = { query(sql: string, parameters?: unknown[]): Promise<unknown> };
const unwrap = (result: unknown): any[] =>
  Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : [];

export async function assertAnalyticsTelemetrySchema(database: Queryable): Promise<void> {
  for (const [table, schema, primary, extraIndexes] of TELEMETRY_TABLE_DEFINITIONS) {
    const columns = unwrap(await database.query(`SHOW FULL COLUMNS FROM \`${table}\``));
    for (const match of schema.matchAll(/^  `([^`]+)` (date|(?:var)?char\(\d+\)|(?:bigint|int|tinyint) unsigned)(?: CHARACTER SET \w+ COLLATE (\w+))? NOT NULL/gm)) {
      const column = columns.find((row) => row.Field === match[1]);
      const type = String(column?.Type).toLowerCase().replace(/(bigint|int|tinyint)\(\d+\)/, '$1');
      if (!column || type !== match[2] || column.Null !== 'NO' || (match[3] && column.Collation !== match[3])) {
        throw new Error(`Analytics telemetry schema requires compatible ${table}.${match[1]}`);
      }
    }
    const indexes = unwrap(await database.query(`SHOW INDEX FROM \`${table}\``));
    const indexNames = [...new Set(indexes.map((row) => row.Key_name))];
    const signatures = new Map(
      indexNames.map((name) => [
        name,
        indexes.filter((row) => row.Key_name === name).sort((a, b) => Number(a.Seq_in_index) - Number(b.Seq_in_index)),
      ]),
    );
    const signature = (rows: any[] = []) => (rows.some((row) => row.Sub_part != null) ? '' : rows.map((row) => row.Column_name).join(','));
    if (signature(signatures.get('PRIMARY')) !== primary || signatures.get('PRIMARY')?.some((row) => Number(row.Non_unique) !== 0)) {
      throw new Error(`Analytics telemetry schema requires ${table} primary key`);
    }
    for (const expected of extraIndexes) {
      if (![...signatures.values()].some((rows) => signature(rows) === expected)) {
        throw new Error(`Analytics telemetry schema requires ${table} index ${expected}`);
      }
    }
    const engines = unwrap(
      await database.query('SELECT `ENGINE` FROM `information_schema`.`TABLES` WHERE `TABLE_SCHEMA` = DATABASE() AND `TABLE_NAME` = ?', [table]),
    );
    if (String(engines[0]?.ENGINE).toLowerCase() !== 'innodb') {
      throw new Error(`Analytics telemetry schema requires InnoDB for ${table}`);
    }
  }
  const runtimeTables = unwrap(
    await database.query('SELECT `TABLE_NAME` FROM `information_schema`.`TABLES` WHERE `TABLE_SCHEMA` = DATABASE() AND `TABLE_NAME` = ?', ['project_runtime_configs']),
  );
  if (runtimeTables.length > 0 && runtimeTables[0]?.TABLE_NAME === 'project_runtime_configs') {
    const runtimeColumns = unwrap(await database.query('SHOW FULL COLUMNS FROM `project_runtime_configs`'));
    if (!runtimeColumns.some((row) => row.Field === 'analyticsConfig')) {
      throw new Error('Analytics telemetry schema requires project_runtime_configs.analyticsConfig');
    }
  }
}

export async function migrateAnalyticsTelemetry(database: Queryable): Promise<void> {
  for (const [, sql] of TELEMETRY_TABLE_DEFINITIONS) {
    await database.query(sql);
  }
  const runtimeTables = unwrap(
    await database.query('SELECT `TABLE_NAME` FROM `information_schema`.`TABLES` WHERE `TABLE_SCHEMA` = DATABASE() AND `TABLE_NAME` = ?', ['project_runtime_configs']),
  );
  if (runtimeTables.length > 0 && runtimeTables[0]?.TABLE_NAME === 'project_runtime_configs') {
    const runtimeColumns = unwrap(await database.query('SHOW FULL COLUMNS FROM `project_runtime_configs`'));
    if (!runtimeColumns.some((row) => row.Field === 'analyticsConfig')) {
      await database.query(RUNTIME_CONFIG_ANALYTICS_COLUMN_ALTER);
    }
  }
  await assertAnalyticsTelemetrySchema(database);
}
