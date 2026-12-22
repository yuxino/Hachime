import mysql from 'mysql2/promise';
import { ANALYTICS_SCHEMA_SQL, assertAnalyticsSchema, migrateAnalytics } from '../migrations/analytics';
import { ANALYTICS_BUCKET_SCHEMA_SQL, ANALYTICS_BUCKET_ENRICHMENT_ALTERS, assertAnalyticsDashboardSchema, migrateAnalyticsDashboard } from '../migrations/analytics-dashboard';
import { ANALYTICS_VISITOR_SCHEMA_SQL, ANALYTICS_IDENTIFIED_PAGE_VIEWS_ALTER, assertAnalyticsVisitorsSchema, migrateAnalyticsVisitors } from '../migrations/analytics-visitors';
import { ANALYTICS_EVENT_SCHEMA_SQL, ANALYTICS_EVENT_BUDGET_SCHEMA_SQL, ANALYTICS_EVENT_TARGET_ALTER, ANALYTICS_EVENT_TARGET_EXPAND, ANALYTICS_EVENT_IDENTITY_ALTERS, ANALYTICS_EVENT_GEO_ALTERS, ANALYTICS_EVENT_IP_PROVENANCE_ALTERS, ANALYTICS_EVENT_SOURCE_ALTERS, ANALYTICS_EVENT_IDENTITY_INDEX, assertAnalyticsBehaviorSchema, migrateAnalyticsBehavior } from '../migrations/analytics-behavior';
import { ANALYTICS_ACQUISITION_DAILY_SCHEMA_SQL, ANALYTICS_ERROR_GROUPS_SCHEMA_SQL, ANALYTICS_EVENT_ENRICHMENT_SCHEMA_SQL, ANALYTICS_QUALITY_DAILY_SCHEMA_SQL, assertAnalyticsTelemetrySchema, migrateAnalyticsTelemetry } from '../migrations/analytics-telemetry';

type MigrationStage = 'configuration' | 'connection' | 'legacy counters' | 'combined buckets' | 'visitor identities' | 'behavior events' | 'telemetry v2';
let stage: MigrationStage = 'configuration';
const diagnosticCodes = new Set(['ER_TABLEACCESS_DENIED_ERROR', 'ER_DBACCESS_DENIED_ERROR', 'ER_ACCESS_DENIED_ERROR', 'ER_BAD_FIELD_ERROR', 'ER_NO_SUCH_TABLE', 'ER_DUP_FIELDNAME', 'ER_PARSE_ERROR', 'ER_BAD_DB_ERROR', 'ECONNREFUSED', 'ETIMEDOUT', 'ENOTFOUND', 'ECONNRESET', 'PROTOCOL_CONNECTION_LOST']);

export function migrationFailureDiagnostic(error: unknown, failedStage: MigrationStage): string {
  const code = error && typeof error === 'object' && 'code' in error ? error.code : undefined;
  // Database messages and SQL can contain connection details. Only publish known symbolic codes.
  const diagnostic = typeof code === 'string' && diagnosticCodes.has(code) ? code : 'SCHEMA_CHECK_FAILED';
  return `Analytics migration failed during ${failedStage} (${diagnostic}). Check database connectivity and schema permissions.`;
}

async function main(): Promise<void> {
  const apply = process.argv.includes('--apply');
  const check = process.argv.includes('--check');
  if (apply && check) throw new Error('--apply and --check cannot be combined');
  if (!apply && !check) {
    console.log(ANALYTICS_SCHEMA_SQL);
    console.log(ANALYTICS_BUCKET_SCHEMA_SQL);
    console.log(ANALYTICS_VISITOR_SCHEMA_SQL);
    console.log(ANALYTICS_EVENT_SCHEMA_SQL);
    console.log(ANALYTICS_EVENT_BUDGET_SCHEMA_SQL);
    console.log('-- For existing analytics_buckets only: --apply adds each missing column conditionally.');
    for (const sql of Object.values(ANALYTICS_BUCKET_ENRICHMENT_ALTERS)) console.log(sql);
    console.log(ANALYTICS_IDENTIFIED_PAGE_VIEWS_ALTER);
    console.log('-- For existing analytics_events only: --apply adds target when absent.');
    console.log(ANALYTICS_EVENT_TARGET_ALTER);
    Object.values({ ...ANALYTICS_EVENT_IDENTITY_ALTERS, ...ANALYTICS_EVENT_GEO_ALTERS }).forEach(sql => console.log(sql));
    Object.values({ ...ANALYTICS_EVENT_IP_PROVENANCE_ALTERS, ...ANALYTICS_EVENT_SOURCE_ALTERS }).forEach(sql => console.log(sql));
    console.log(ANALYTICS_EVENT_TARGET_EXPAND);
    console.log(ANALYTICS_EVENT_IDENTITY_INDEX);
    console.log(ANALYTICS_EVENT_ENRICHMENT_SCHEMA_SQL);
    console.log(ANALYTICS_ACQUISITION_DAILY_SCHEMA_SQL);
    console.log(ANALYTICS_QUALITY_DAILY_SCHEMA_SQL);
    console.log(ANALYTICS_ERROR_GROUPS_SCHEMA_SQL);
    console.log('Dry run: use --apply to create or additively upgrade the analytics tables, or --check to verify them.');
    return;
  }
  for (const name of ['DB_HOST', 'DB_USER', 'DB_PASSWORD', 'DB_NAME']) {
    if (!process.env[name]?.trim()) throw new Error(`Missing required environment variable: ${name}`);
  }
  const port = Number(process.env.DB_PORT || 3306);
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new Error('Invalid DB_PORT');
  stage = 'connection';
  const connection = await mysql.createConnection({
    host: process.env.DB_HOST, port, user: process.env.DB_USER,
    password: process.env.DB_PASSWORD, database: process.env.DB_NAME,
    charset: 'utf8mb4', connectTimeout: 10000,
  });
  try {
    if (apply) {
      stage = 'legacy counters';
      await migrateAnalytics(connection);
      stage = 'combined buckets';
      await migrateAnalyticsDashboard(connection);
      stage = 'visitor identities';
      await migrateAnalyticsVisitors(connection);
      stage = 'behavior events';
      await migrateAnalyticsBehavior(connection);
      stage = 'telemetry v2';
      await migrateAnalyticsTelemetry(connection);
    } else {
      stage = 'legacy counters';
      await assertAnalyticsSchema(connection);
      stage = 'combined buckets';
      await assertAnalyticsDashboardSchema(connection);
      stage = 'visitor identities';
      await assertAnalyticsVisitorsSchema(connection);
      stage = 'behavior events';
      await assertAnalyticsBehaviorSchema(connection);
      stage = 'telemetry v2';
      await assertAnalyticsTelemetrySchema(connection);
    }
    console.log('Analytics schema ready.');
  } finally { await connection.end(); }
}

if (require.main === module) {
  main().catch((error: unknown) => {
    console.error(migrationFailureDiagnostic(error, stage));
    process.exitCode = 1;
  });
}
