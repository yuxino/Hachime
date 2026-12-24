import 'reflect-metadata';
import { ProjectEnvironment } from '../entities/project-environment.entity';
import { PreviewGrant } from '../entities/preview-grant.entity';
import { assertPreviewIdSchema, assertPreviewIdsPopulated, migrateSqlitePreviewId } from '../migrations/preview-id';
import { assertProjectEnvironmentSchema } from '../migrations/project-environment';
import { assertGateBrandSchema } from '../migrations/gate-brand';
import { assertGrantSchema } from '../migrations/preview-grant';
import fs from 'node:fs';
import path from 'node:path';
import { DataSource } from 'typeorm';
import { BuildRelease } from '../entities/build-release.entity';
import { DomainBinding } from '../entities/domain-binding.entity';
import { ProjectRuntimeConfig } from '../entities/project-runtime-config.entity';
import { ProjectReleasePolicy } from '../entities/project-release-policy.entity';
import { ProjectScriptConfig } from '../entities/project-script-config.entity';
import { ScriptLibrary } from '../entities/script-library.entity';
import {
  assertReleaseRequestKeySchema,
  planReleaseRequestKeyMigration,
} from '../migrations/release-request-key';
import {
  assertProjectReleasePolicySchema,
  PROJECT_RELEASE_POLICY_FOREIGN_KEYS_QUERY,
  PROJECT_RELEASE_POLICY_TABLE,
} from '../migrations/project-release-policy';
import { getEnvironment, type AppEnvironment } from './env';
import { assertAnalyticsSchema } from '../migrations/analytics';
import { assertAnalyticsDashboardSchema } from '../migrations/analytics-dashboard';
import { assertAnalyticsVisitorsSchema } from '../migrations/analytics-visitors';
import { assertAnalyticsBehaviorSchema } from '../migrations/analytics-behavior';

const ENTITIES = [
  ProjectEnvironment, PreviewGrant,
  BuildRelease,
  DomainBinding,
  ProjectRuntimeConfig,
  ProjectReleasePolicy,
  ProjectScriptConfig,
  ScriptLibrary,
];

export function createDataSource(environment: AppEnvironment = getEnvironment()): DataSource {
  if (environment.database.type === 'sqlite') {
    const dbPath = environment.database.sqlitePath;
    if (dbPath !== ':memory:') {
      fs.mkdirSync(path.dirname(dbPath), { recursive: true });
    }
    return new DataSource({
      type: 'better-sqlite3',
      database: dbPath,
      synchronize: false,
      logging: false,
      entities: ENTITIES,
      migrations: [],
      subscribers: [],
    });
  }

  return new DataSource({
    type: 'mysql',
    host: environment.database.host,
    port: environment.database.port,
    username: environment.database.username,
    password: environment.database.password,
    database: environment.database.name,
    charset: 'utf8mb4',
    synchronize: environment.database.synchronize,
    logging: false,
    connectTimeout: Number(process.env.DB_CONNECT_TIMEOUT_MS || 10000),
    extra: {
      connectionLimit: Number(process.env.DB_POOL_SIZE || 10),
      maxIdle: Number(process.env.DB_POOL_MAX_IDLE || 5),
      idleTimeout: Number(process.env.DB_POOL_IDLE_TIMEOUT_MS || 60000),
      enableKeepAlive: true,
      keepAliveInitialDelay: 0,
    },
    entities: ENTITIES,
    migrations: [],
    subscribers: [],
  });
}

export let AppDataSource: DataSource = createDataSource(getEnvironment());

let initializationPromise: Promise<DataSource> | null = null;
let reservationSchemaValidated = false;

export function isSqliteDataSource(dataSource: DataSource = AppDataSource): boolean {
  const type = dataSource?.options?.type;
  return type === 'better-sqlite3' || type === 'sqlite';
}

async function validateRequiredSchema(dataSource: DataSource, environment = getEnvironment()): Promise<void> {
  if (isSqliteDataSource(dataSource)) {
    for (const metadata of dataSource.entityMetadatas) {
      for (const column of metadata.columns) {
        column.charset = undefined;
        column.collation = undefined;
      }
    }
    await migrateSqlitePreviewId(dataSource);
    await dataSource.synchronize();
    await dataSource.query('PRAGMA journal_mode = WAL');
    await dataSource.query('PRAGMA foreign_keys = ON');
    await dataSource.query('PRAGMA busy_timeout = 5000');
    return;
  }

  if (environment.analyticsEnabled) {
    await assertAnalyticsSchema(dataSource);
    await assertAnalyticsDashboardSchema(dataSource);
    await assertAnalyticsVisitorsSchema(dataSource);
    await assertAnalyticsBehaviorSchema(dataSource);
  }
  const [columns, indexes, policyTables] = await Promise.all([
    dataSource.query('SHOW FULL COLUMNS FROM `build_releases`'),
    dataSource.query('SHOW INDEX FROM `build_releases`'),
    dataSource.query('SHOW TABLES LIKE ?', [PROJECT_RELEASE_POLICY_TABLE]),
  ]);
  assertReleaseRequestKeySchema(columns, indexes);
  assertPreviewIdSchema(columns, indexes);
  await assertPreviewIdsPopulated(dataSource);
  await assertProjectEnvironmentSchema(dataSource);
  await assertGrantSchema(dataSource);
  await assertGateBrandSchema(dataSource);
  if (!Array.isArray(policyTables) || policyTables.length === 0) {
    throw new Error(`数据库迁移未完成：缺少 ${PROJECT_RELEASE_POLICY_TABLE} 表`);
  }

  const [policyColumns, policyIndexes, policyForeignKeys] = await Promise.all([
    dataSource.query(`SHOW FULL COLUMNS FROM \`${PROJECT_RELEASE_POLICY_TABLE}\``),
    dataSource.query(`SHOW INDEX FROM \`${PROJECT_RELEASE_POLICY_TABLE}\``),
    dataSource.query(PROJECT_RELEASE_POLICY_FOREIGN_KEYS_QUERY),
  ]);
  assertProjectReleasePolicySchema(
    columns,
    policyColumns,
    policyIndexes,
    policyForeignKeys,
  );

  const releases = await dataSource.query(
    'SELECT `id`, `project`, `requestKey`, `buildInfo` FROM `build_releases` ORDER BY `id` ASC',
  );
  const migrationPlan = planReleaseRequestKeyMigration(releases);
  if (migrationPlan.updates.length > 0) {
    throw new Error('数据库迁移未完成：仍有 legacy requestKey 等待回填');
  }
}

// Keep the running instance in setup mode until both the database and config are ready.
export async function initializeSetupDatabase(environment: AppEnvironment, commit: () => void) {
  const candidate = createDataSource(environment);
  try {
    await candidate.initialize();
    await validateRequiredSchema(candidate, environment);
    commit();
  } catch (error) {
    if (candidate.isInitialized) await candidate.destroy().catch(() => undefined);
    throw error;
  }

  const previous = AppDataSource;
  AppDataSource = candidate;
  initializationPromise = null;
  reservationSchemaValidated = true;
  if (previous.isInitialized) await previous.destroy().catch(() => undefined);
}

export function ensureDataSourceInitialized(): Promise<DataSource> {
  if (AppDataSource.isInitialized && reservationSchemaValidated) {
    return Promise.resolve(AppDataSource);
  }

  if (!initializationPromise) {
    initializationPromise = (async () => {
      const dataSource = AppDataSource.isInitialized
        ? AppDataSource
        : await AppDataSource.initialize();

      try {
        await validateRequiredSchema(dataSource);
        reservationSchemaValidated = true;
        return dataSource;
      } catch (error) {
        if (dataSource.isInitialized) {
          try {
            await dataSource.destroy();
          } catch {
            // Preserve the actionable schema error.
          }
        }
        throw error;
      }
    })().catch((error) => {
      reservationSchemaValidated = false;
      initializationPromise = null;
      throw error;
    });
  }

  return initializationPromise;
}
