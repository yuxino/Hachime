/** Additive, bounded event storage. Existing PV/UV tables are never rebuilt. */
export const ANALYTICS_EVENT_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS \`analytics_events\` (
  \`project\` varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`eventHash\` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`sessionHash\` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`sequence\` int unsigned NOT NULL,
  \`day\` date NOT NULL,
  \`occurredAt\` bigint unsigned NOT NULL,
  \`type\` varchar(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`eventName\` varchar(80) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  \`target\` varchar(2048) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  \`visitorHash\` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
  \`identityHash\` char(64) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
  \`identityScope\` varchar(8) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
  \`clientIp\` varchar(45) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
  \`clientIpSource\` varchar(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'legacy-unverified',
  \`connectionIp\` varchar(45) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
  \`pageUrl\` varchar(2048) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '',
  \`path\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  \`referrer\` varchar(255) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  \`sourceParam\` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
  \`sourceValue\` varchar(100) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
  \`sourceEvidence\` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT '',
  \`country\` varchar(16) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`region\` varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  \`city\` varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  \`operator\` varchar(128) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL,
  \`geoSource\` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'unknown',
  \`geoQueriedAt\` bigint unsigned NULL DEFAULT NULL,
  \`device\` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`browser\` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`os\` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`language\` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  PRIMARY KEY (\`project\`, \`eventHash\`),
  UNIQUE KEY \`IDX_analytics_event_sequence\` (\`project\`, \`sessionHash\`, \`sequence\`),
  KEY \`IDX_analytics_event_range\` (\`project\`, \`day\`, \`occurredAt\`),
  KEY \`IDX_analytics_event_identity\` (\`identityHash\`, \`identityScope\`, \`occurredAt\`),
  KEY \`IDX_analytics_event_retention\` (\`day\`)
) ENGINE=InnoDB`;

export const ANALYTICS_EVENT_TARGET_ALTER = "ALTER TABLE `analytics_events` ADD COLUMN `target` varchar(512) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT '' AFTER `eventName`";

export const ANALYTICS_EVENT_IDENTITY_ALTERS: Record<string, string> = Object.fromEntries([
  ['visitorHash', 'char(64)', 'ascii', 'ascii_bin'], ['identityHash', 'char(64)', 'ascii', 'ascii_bin'],
  ['identityScope', 'varchar(8)', 'ascii', 'ascii_bin'], ['clientIp', 'varchar(45)', 'ascii', 'ascii_bin'],
  ['pageUrl', 'varchar(2048)', 'utf8mb4', 'utf8mb4_bin'],
].map(([name, type, charset, collation]) => [name, `ALTER TABLE \`analytics_events\` ADD COLUMN \`${name}\` ${type} CHARACTER SET ${charset} COLLATE ${collation} NOT NULL DEFAULT ''`]));
export const ANALYTICS_EVENT_IP_PROVENANCE_ALTERS: Record<string, string> = {
  clientIpSource: "ALTER TABLE `analytics_events` ADD COLUMN `clientIpSource` varchar(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'legacy-unverified'",
  connectionIp: "ALTER TABLE `analytics_events` ADD COLUMN `connectionIp` varchar(45) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT ''",
};
export const ANALYTICS_EVENT_SOURCE_ALTERS: Record<string, string> = Object.fromEntries([
  ['sourceParam', 16], ['sourceValue', 100], ['sourceEvidence', 16],
].map(([name, length]) => [name, `ALTER TABLE \`analytics_events\` ADD COLUMN \`${name}\` varchar(${length}) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT ''`]));
export const ANALYTICS_EVENT_GEO_ALTERS: Record<string, string> = {
  geoSource: "ALTER TABLE `analytics_events` ADD COLUMN `geoSource` varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'unknown'",
  geoQueriedAt: 'ALTER TABLE `analytics_events` ADD COLUMN `geoQueriedAt` bigint unsigned NULL DEFAULT NULL',
};
export const ANALYTICS_EVENT_TARGET_EXPAND = "ALTER TABLE `analytics_events` MODIFY COLUMN `target` varchar(2048) CHARACTER SET utf8mb4 COLLATE utf8mb4_bin NOT NULL DEFAULT ''";
export const ANALYTICS_EVENT_IDENTITY_INDEX = 'ALTER TABLE `analytics_events` ADD KEY `IDX_analytics_event_identity` (`identityHash`,`identityScope`,`occurredAt`)';

export const ANALYTICS_EVENT_BUDGET_SCHEMA_SQL = `CREATE TABLE IF NOT EXISTS \`analytics_event_budgets\` (
  \`project\` varchar(128) CHARACTER SET ascii COLLATE ascii_bin NOT NULL,
  \`day\` date NOT NULL,
  \`storedEvents\` int unsigned NOT NULL DEFAULT 0,
  \`limited\` tinyint unsigned NOT NULL DEFAULT 0,
  \`firstEventAt\` bigint unsigned NOT NULL,
  PRIMARY KEY (\`project\`, \`day\`),
  KEY \`IDX_analytics_event_budget_retention\` (\`day\`)
) ENGINE=InnoDB`;

type Queryable = { query(sql: string, parameters?: unknown[]): Promise<unknown> };
const unwrap = (result: unknown): any[] => Array.isArray(result) && Array.isArray(result[0]) ? result[0] : Array.isArray(result) ? result : [];

export async function assertAnalyticsBehaviorSchema(database: Queryable): Promise<void> {
  for (const [table, schema, primary, extraIndexes] of [
    ['analytics_events', ANALYTICS_EVENT_SCHEMA_SQL, 'project,eventHash', ['project,sessionHash,sequence', 'project,day,occurredAt', 'day', 'identityHash,identityScope,occurredAt']],
    ['analytics_event_budgets', ANALYTICS_EVENT_BUDGET_SCHEMA_SQL, 'project,day', ['day']],
  ] as const) {
    const columns = unwrap(await database.query(`SHOW FULL COLUMNS FROM \`${table}\``));
    for (const match of schema.matchAll(/^  `([^`]+)` (date|(?:var)?char\(\d+\)|(?:bigint|int|tinyint) unsigned)(?: CHARACTER SET \w+ COLLATE (\w+))? NOT NULL/gm)) {
      const column = columns.find(row => row.Field === match[1]);
      const type = String(column?.Type).toLowerCase().replace(/(bigint|int|tinyint)\(\d+\)/, '$1');
      if (!column || type !== match[2] || column.Null !== 'NO' || (match[3] && column.Collation !== match[3])) throw new Error(`Analytics behavior schema requires compatible ${table}.${match[1]}`);
    }
    if (table === 'analytics_events' && columns.find(row => row.Field === 'target')?.Default !== '') throw new Error('Analytics behavior schema requires an empty target default for legacy events');
    if (table === 'analytics_events') for (const field of ['visitorHash', 'identityHash', 'identityScope', 'clientIp', 'connectionIp', 'pageUrl', 'sourceParam', 'sourceValue', 'sourceEvidence']) {
      if (columns.find(row => row.Field === field)?.Default !== '') throw new Error(`Analytics behavior schema requires empty ${field} default for legacy events`);
    }
    if (table === 'analytics_events') {
      if (columns.find(row => row.Field === 'clientIpSource')?.Default !== 'legacy-unverified') throw new Error('Analytics behavior schema requires legacy-unverified clientIpSource default');
      if (columns.find(row => row.Field === 'geoSource')?.Default !== 'unknown') throw new Error('Analytics behavior schema requires unknown geoSource default');
      const queriedAt = columns.find(row => row.Field === 'geoQueriedAt');
      if (!queriedAt || String(queriedAt.Type).replace(/bigint\(\d+\)/, 'bigint') !== 'bigint unsigned' || queriedAt.Null !== 'YES' || queriedAt.Default != null) throw new Error('Analytics behavior schema requires nullable geoQueriedAt milliseconds');
    }
    const indexes = unwrap(await database.query(`SHOW INDEX FROM \`${table}\``));
    const indexNames = [...new Set(indexes.map(row => row.Key_name))];
    const signatures = new Map(indexNames.map(name => [name, indexes.filter(row => row.Key_name === name).sort((a, b) => Number(a.Seq_in_index) - Number(b.Seq_in_index))]));
    const signature = (rows: any[] = []) => rows.some(row => row.Sub_part != null) ? '' : rows.map(row => row.Column_name).join(',');
    if (signature(signatures.get('PRIMARY')) !== primary || signatures.get('PRIMARY')?.some(row => Number(row.Non_unique) !== 0)) throw new Error(`Analytics behavior schema requires ${table} primary key`);
    for (const expected of extraIndexes) {
      if (![...signatures.values()].some(rows => signature(rows) === expected && (expected !== 'project,sessionHash,sequence' || rows.every(row => Number(row.Non_unique) === 0)))) throw new Error(`Analytics behavior schema requires ${table} index ${expected}`);
    }
    const engines = unwrap(await database.query('SELECT `ENGINE` FROM `information_schema`.`TABLES` WHERE `TABLE_SCHEMA` = DATABASE() AND `TABLE_NAME` = ?', [table]));
    if (String(engines[0]?.ENGINE).toLowerCase() !== 'innodb') throw new Error('Analytics behavior schema requires InnoDB');
  }
}

export async function migrateAnalyticsBehavior(database: Queryable): Promise<void> {
  await database.query(ANALYTICS_EVENT_SCHEMA_SQL);
  await database.query(ANALYTICS_EVENT_BUDGET_SCHEMA_SQL);
  const columns = unwrap(await database.query('SHOW FULL COLUMNS FROM `analytics_events`'));
  if (!columns.some(column => column.Field === 'target')) await database.query(ANALYTICS_EVENT_TARGET_ALTER);
  for (const [field, sql] of Object.entries({ ...ANALYTICS_EVENT_IDENTITY_ALTERS, ...ANALYTICS_EVENT_GEO_ALTERS, ...ANALYTICS_EVENT_IP_PROVENANCE_ALTERS, ...ANALYTICS_EVENT_SOURCE_ALTERS })) if (!columns.some(column => column.Field === field)) await database.query(sql);
  if (columns.find(column => column.Field === 'target')?.Type !== 'varchar(2048)') await database.query(ANALYTICS_EVENT_TARGET_EXPAND);
  const indexes = unwrap(await database.query('SHOW INDEX FROM `analytics_events`'));
  if (!indexes.some(index => index.Key_name === 'IDX_analytics_event_identity')) await database.query(ANALYTICS_EVENT_IDENTITY_INDEX);
  await assertAnalyticsBehaviorSchema(database);
}
