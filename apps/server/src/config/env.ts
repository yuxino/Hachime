import { isAbsolute, join, parse, resolve } from 'node:path';
import {
  buildEnvOverlayFromPersistedConfig,
  getDataDir,
  readPersistedInstanceConfig,
  resolveSqlitePath,
  type DatabaseDriverKind,
  type StorageDriverKind,
  type PersistedInstanceConfig,
} from './instance-config';

const MIN_ADMIN_TOKEN_LENGTH = 10;
const MIN_RELEASE_TOKEN_LENGTH = 32;
const MIN_COOKIE_SECRET_LENGTH = 32;

const VALID_STORAGE_DRIVERS: StorageDriverKind[] = [
  'local',
  'aliyun-oss',
  'tencent-cos',
  'cloudflare-r2',
  's3',
];

export type AppEnvironment = {
  nodeEnv: 'development' | 'test' | 'production';
  port: number;
  setupRequired: boolean;
  adminAuthEnabled: boolean;
  analyticsEnabled: boolean;
  analyticsGeoProvider: 'ipinfo' | 'ipwhois' | null;
  ipinfoToken: string | null;
  analyticsGeoDailyLimit: number;
  adminToken: string;
  releaseToken: string;
  adminOrigin: string;
  ciTaskStorePath: string;
  scriptCategoryStorePath: string;
  database: {
    type: DatabaseDriverKind;
    sqlitePath: string;
    host: string;
    port: number;
    username: string;
    password: string;
    name: string;
    synchronize: boolean;
  };
  storage: {
    driver: StorageDriverKind;
    localRootDir: string;
    region: string;
    bucket: string;
    accessKeyId: string;
    accessKeySecret: string;
    endpoint: string | null;
    publicBaseUrl: string;
  };
  releaseRootDomain: string | null;
  authGate: {
    enabled: boolean;
    password: string;
    cookieSecret: string;
  };
};

function required(source: NodeJS.ProcessEnv, name: string): string {
  const value = source[name]?.trim();
  if (!value) {
    throw new Error(`缺少必需环境变量: ${name}`);
  }
  return value;
}

function optional(source: NodeJS.ProcessEnv, name: string): string | null {
  const value = source[name]?.trim();
  return value || null;
}

function positiveInteger(value: string | undefined, fallback: number, name: string): number {
  if (!value?.trim()) {
    return fallback;
  }

  if (!/^\d+$/.test(value.trim())) {
    throw new Error(`${name} 必须是正整数`);
  }

  const parsed = Number(value);
  if (!Number.isSafeInteger(parsed) || parsed <= 0) {
    throw new Error(`${name} 必须是正整数`);
  }
  return parsed;
}

function booleanValue(value: string | undefined, fallback: boolean): boolean {
  if (!value?.trim()) {
    return fallback;
  }

  if (value === 'true' || value === '1') return true;
  if (value === 'false' || value === '0') return false;
  throw new Error(`布尔环境变量只能是 true/false/1/0，收到: ${value}`);
}

function controlToken(source: NodeJS.ProcessEnv, name: string, minLength: number): string {
  const value = required(source, name);
  if (value.length < minLength) {
    throw new Error(`${name} 至少 ${minLength} 个字符`);
  }
  return value;
}

function absoluteHttpUrl(source: NodeJS.ProcessEnv, name: string): string {
  const value = required(source, name).replace(/\/+$/, '');
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${name} 必须是有效的绝对 URL`);
  }

  if (!['http:', 'https:'].includes(url.protocol)) {
    throw new Error(`${name} 只支持 http/https URL`);
  }
  return value;
}

function absoluteHttpOrigin(source: NodeJS.ProcessEnv, name: string): string {
  const value = absoluteHttpUrl(source, name);
  const url = new URL(value);
  if (url.pathname !== '/' || url.search || url.hash || url.username || url.password) {
    throw new Error(`${name} 必须只包含 origin，不能带路径、参数或凭证`);
  }
  return url.origin;
}

function absoluteHttpBaseUrl(source: NodeJS.ProcessEnv, name: string): string {
  const value = absoluteHttpUrl(source, name);
  const url = new URL(value);
  if (url.search || url.hash || url.username || url.password) {
    throw new Error(`${name} 不能带参数、片段或凭证`);
  }
  return url.toString().replace(/\/+$/, '');
}

// MOFU_* aliases take precedence over the legacy unprefixed names.
const MOFU_ENV_ALIASES: Record<string, string> = {
  MOFU_DB_TYPE: 'DB_TYPE',
  MOFU_STORAGE_DRIVER: 'STORAGE_DRIVER',
  MOFU_ROOT_DOMAIN: 'RELEASE_ROOT_DOMAIN',
  MOFU_SQLITE_PATH: 'SQLITE_PATH',
  MOFU_LOCAL_STORAGE_DIR: 'LOCAL_STORAGE_DIR',
};

function applyHachimeEnvAliases(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  let copy: NodeJS.ProcessEnv | null = null;
  for (const [key, value] of Object.entries(source)) {
    if (!key.startsWith('HACHIME_') || value === undefined || value.trim() === '') {
      continue;
    }
    const legacy = `MOFU_${key.slice('HACHIME_'.length)}`;
    if (source[legacy]?.trim()) {
      continue;
    }
    copy ??= { ...source };
    copy[legacy] = value;
  }
  return copy ?? source;
}

function applyMofuEnvAliases(source: NodeJS.ProcessEnv): NodeJS.ProcessEnv {
  let copy: NodeJS.ProcessEnv | null = null;
  for (const [alias, target] of Object.entries(MOFU_ENV_ALIASES)) {
    const value = source[alias];
    if (value !== undefined && value.trim() !== '') {
      copy ??= { ...source };
      copy[target] = value;
    }
  }
  return copy ?? source;
}

function nodeEnvironment(value?: string): AppEnvironment['nodeEnv'] {
  const normalized = value?.trim() || 'development';
  if (!['development', 'test', 'production'].includes(normalized)) {
    throw new Error(`NODE_ENV 必须是 development、test 或 production，收到: ${normalized}`);
  }
  return normalized as AppEnvironment['nodeEnv'];
}

function dataFilePath(source: NodeJS.ProcessEnv, name: string, fallbackName: string): string {
  const configured = optional(source, name);
  if (!configured) return join(getDataDir(source), fallbackName);
  if (!isAbsolute(configured) || configured.includes('\u0000')) {
    throw new Error(`${name} 必须是绝对文件路径`);
  }
  const normalized = resolve(configured);
  if (normalized === parse(normalized).root) {
    throw new Error(`${name} 不能指向文件系统根目录`);
  }
  return normalized;
}

function parseDatabaseType(value?: string): DatabaseDriverKind {
  const normalized = value?.trim().toLowerCase() || 'mysql';
  if (normalized === 'mysql' || normalized === 'sqlite') {
    return normalized;
  }
  throw new Error(`DB_TYPE 只支持 mysql 或 sqlite，收到: ${value}`);
}

function parseStorageDriver(value?: string): StorageDriverKind {
  const normalized = value?.trim().toLowerCase() || 'aliyun-oss';
  if (VALID_STORAGE_DRIVERS.includes(normalized as StorageDriverKind)) {
    return normalized as StorageDriverKind;
  }
  throw new Error(`STORAGE_DRIVER 不支持: ${value}`);
}

export function loadEnvironment(source: NodeJS.ProcessEnv = process.env): AppEnvironment {
  const nodeEnv = nodeEnvironment(source.NODE_ENV);
  const rawGeoProvider = optional(source, 'ANALYTICS_GEO_PROVIDER');
  if (rawGeoProvider && !['ipinfo', 'ipwhois'].includes(rawGeoProvider)) throw new Error('ANALYTICS_GEO_PROVIDER 只支持 ipinfo 或 ipwhois');
  const analyticsGeoProvider = rawGeoProvider as AppEnvironment['analyticsGeoProvider'];
  const ipinfoToken = optional(source, 'IPINFO_TOKEN');
  if (ipinfoToken && !/^[A-Za-z0-9_-]{8,256}$/.test(ipinfoToken)) throw new Error('IPINFO_TOKEN 格式无效');
  if (analyticsGeoProvider === 'ipinfo' && !ipinfoToken) throw new Error('IPinfo Core API 需要 IPINFO_TOKEN');
  const analyticsGeoDailyLimit = positiveInteger(source.ANALYTICS_GEO_DAILY_LIMIT, 800, 'ANALYTICS_GEO_DAILY_LIMIT');
  if (analyticsGeoDailyLimit > 100000) throw new Error('ANALYTICS_GEO_DAILY_LIMIT 不能超过 100000');
  const adminAuthEnabled = booleanValue(source.MOFU_ADMIN_AUTH_ENABLED, true);
  if (nodeEnv === 'production' && !adminAuthEnabled) {
    throw new Error('生产环境必须启用 MOFU_ADMIN_AUTH_ENABLED');
  }
  const adminToken = controlToken(source, 'MOFU_ADMIN_TOKEN', MIN_ADMIN_TOKEN_LENGTH);
  const releaseToken = controlToken(source, 'MOFU_RELEASE_TOKEN', MIN_RELEASE_TOKEN_LENGTH);
  if (adminToken === releaseToken) {
    throw new Error('MOFU_ADMIN_TOKEN 与 MOFU_RELEASE_TOKEN 不能相同');
  }

  const authGateEnabled = booleanValue(source.AUTH_GATE_ENABLED, true);
  const authGatePassword = authGateEnabled ? required(source, 'AUTH_GATE_PASSWORD') : '';
  const cookieSecret = authGateEnabled ? required(source, 'AUTH_GATE_COOKIE_SECRET') : '';
  if (authGateEnabled && cookieSecret.length < MIN_COOKIE_SECRET_LENGTH) {
    throw new Error('AUTH_GATE_COOKIE_SECRET 至少 32 个字符');
  }

  const dbType = parseDatabaseType(source.DB_TYPE);
  const storageDriver = parseStorageDriver(source.STORAGE_DRIVER);
  const dataDir = getDataDir(source);
  const sqlitePath = optional(source, 'SQLITE_PATH') || resolveSqlitePath(dataDir);
  const localRootDir = optional(source, 'LOCAL_STORAGE_DIR') || join(dataDir, 'releases');
  const adminOrigin = absoluteHttpOrigin(source, 'MOFU_ADMIN_ORIGIN');

  const database =
    dbType === 'sqlite'
      ? {
          type: 'sqlite' as const,
          sqlitePath,
          host: optional(source, 'DB_HOST') || '127.0.0.1',
          port: positiveInteger(source.DB_PORT, 3306, 'DB_PORT'),
          username: optional(source, 'DB_USER') || '',
          password: optional(source, 'DB_PASSWORD') || '',
          name: optional(source, 'DB_NAME') || 'hachime',
          synchronize: true,
        }
      : {
          type: 'mysql' as const,
          sqlitePath,
          host: required(source, 'DB_HOST'),
          port: positiveInteger(source.DB_PORT, 3306, 'DB_PORT'),
          username: required(source, 'DB_USER'),
          password: required(source, 'DB_PASSWORD'),
          name: required(source, 'DB_NAME'),
          synchronize: nodeEnv !== 'production' && booleanValue(source.DB_SYNCHRONIZE, false),
        };

  const storage =
    storageDriver === 'local'
      ? {
          driver: 'local' as const,
          localRootDir,
          region: optional(source, 'OSS_REGION') || 'local',
          bucket: optional(source, 'OSS_BUCKET') || 'local',
          accessKeyId: optional(source, 'OSS_ACCESS_KEY_ID') || '',
          accessKeySecret: optional(source, 'OSS_ACCESS_KEY_SECRET') || '',
          endpoint: optional(source, 'OSS_ENDPOINT'),
          publicBaseUrl: optional(source, 'RELEASE_PUBLIC_BASE_URL')
            ? absoluteHttpBaseUrl(source, 'RELEASE_PUBLIC_BASE_URL')
            : `${adminOrigin}/__local-releases`,
        }
      : {
          driver: storageDriver,
          localRootDir,
          region: required(source, 'OSS_REGION'),
          bucket: required(source, 'OSS_BUCKET'),
          accessKeyId: required(source, 'OSS_ACCESS_KEY_ID'),
          accessKeySecret: required(source, 'OSS_ACCESS_KEY_SECRET'),
          endpoint: optional(source, 'OSS_ENDPOINT'),
          publicBaseUrl: absoluteHttpBaseUrl(source, 'RELEASE_PUBLIC_BASE_URL'),
        };

  return {
    nodeEnv,
    port: positiveInteger(source.PORT, 2003, 'PORT'),
    setupRequired: false,
    adminAuthEnabled,
    analyticsEnabled: dbType === 'sqlite' ? false : booleanValue(source.ANALYTICS_ENABLED, false),
    analyticsGeoProvider,
    ipinfoToken,
    analyticsGeoDailyLimit,
    adminToken,
    releaseToken,
    adminOrigin,
    ciTaskStorePath: dataFilePath(source, 'CI_TASK_STORE_PATH', 'ci-tasks.json'),
    scriptCategoryStorePath: dataFilePath(source, 'SCRIPT_CATEGORY_STORE_PATH', 'script-categories.json'),
    database,
    storage,
    releaseRootDomain: optional(source, 'RELEASE_ROOT_DOMAIN')?.toLowerCase() || null,
    authGate: {
      enabled: authGateEnabled,
      password: authGatePassword,
      cookieSecret,
    },
  };
}

function buildSetupPlaceholderEnvironment(source: NodeJS.ProcessEnv): AppEnvironment {
  const port = positiveInteger(source.PORT, 2003, 'PORT');
  const dataDir = getDataDir(source);
  const adminOrigin = optional(source, 'MOFU_ADMIN_ORIGIN') || `http://localhost:${port}`;
  return {
    nodeEnv: nodeEnvironment(source.NODE_ENV),
    port,
    setupRequired: true,
    adminAuthEnabled: true,
    analyticsEnabled: false,
    analyticsGeoProvider: null,
    ipinfoToken: null,
    analyticsGeoDailyLimit: 800,
    adminToken: '',
    releaseToken: '',
    adminOrigin,
    ciTaskStorePath: join(dataDir, 'ci-tasks.json'),
    scriptCategoryStorePath: join(dataDir, 'script-categories.json'),
    database: {
      type: 'sqlite',
      sqlitePath: resolveSqlitePath(dataDir),
      host: '127.0.0.1',
      port: 3306,
      username: '',
      password: '',
      name: 'hachime',
      synchronize: true,
    },
    storage: {
      driver: 'local',
      localRootDir: join(dataDir, 'releases'),
      region: 'local',
      bucket: 'local',
      accessKeyId: '',
      accessKeySecret: '',
      endpoint: null,
      publicBaseUrl: `${adminOrigin.replace(/\/+$/, '')}/__local-releases`,
    },
    releaseRootDomain: optional(source, 'RELEASE_ROOT_DOMAIN')?.toLowerCase() || null,
    authGate: {
      enabled: false,
      password: '',
      cookieSecret: '',
    },
  };
}

let cachedEnvironment: AppEnvironment | null = null;

export function prepareSetupEnvironment(config: PersistedInstanceConfig): AppEnvironment {
  const source = applyMofuEnvAliases(applyHachimeEnvAliases(process.env));
  return loadEnvironment(buildEnvOverlayFromPersistedConfig(config, source));
}

export function activateSetupEnvironment(environment: AppEnvironment): void {
  cachedEnvironment = environment;
}

export function reloadEnvironment(rawSource: NodeJS.ProcessEnv = process.env): AppEnvironment {
  const source = applyMofuEnvAliases(applyHachimeEnvAliases(rawSource));
  const persisted = readPersistedInstanceConfig(source);
  const effectiveSource = persisted
    ? buildEnvOverlayFromPersistedConfig(persisted, source)
    : source;

  const setupEnabled = booleanValue(effectiveSource.MOFU_SETUP_ENABLED, true);
  const hasExplicitAuth = Boolean(
    effectiveSource.MOFU_ADMIN_TOKEN?.trim() && effectiveSource.MOFU_RELEASE_TOKEN?.trim(),
  );

  if (setupEnabled && !persisted && !hasExplicitAuth) {
    cachedEnvironment = buildSetupPlaceholderEnvironment(effectiveSource);
    return cachedEnvironment;
  }

  cachedEnvironment = loadEnvironment(effectiveSource);
  return cachedEnvironment;
}

export function resetEnvironmentCache(): void {
  cachedEnvironment = null;
}

export function getEnvironment(): AppEnvironment {
  if (!cachedEnvironment) {
    return reloadEnvironment(process.env);
  }
  return cachedEnvironment;
}
