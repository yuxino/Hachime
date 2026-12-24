import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import fs from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';

export type StorageDriverKind =
  | 'local'
  | 'aliyun-oss'
  | 'tencent-cos'
  | 'cloudflare-r2'
  | 's3';

export type DatabaseDriverKind = 'mysql' | 'sqlite';

export type PersistedStorageConfig = {
  driver: StorageDriverKind;
  region?: string;
  bucket?: string;
  accessKeyId?: string;
  accessKeySecret?: string;
  endpoint?: string | null;
  publicBaseUrl?: string;
  localRootDir?: string;
};

export type PersistedInstanceConfig = {
  version: 1;
  initializedAt: string;
  adminToken: string;
  releaseToken: string;
  adminOrigin?: string;
  releaseRootDomain?: string | null;
  database?: {
    type: DatabaseDriverKind;
    sqlitePath?: string;
    host?: string;
    port?: number;
    username?: string;
    password?: string;
    name?: string;
  };
  storage: PersistedStorageConfig;
  authGate?: {
    enabled: boolean;
    password?: string;
    cookieSecret?: string;
  };
};

export type StorageProviderPreset = {
  driver: StorageDriverKind;
  label: string;
  summary: string;
  requiresCredentials: boolean;
  defaultRegionPlaceholder: string;
  defaultEndpointTemplate: string;
};

export const STORAGE_PROVIDER_PRESETS: StorageProviderPreset[] = [
  {
    driver: 'local',
    label: '本地磁盘（零配置）',
    summary: '直接将发布产物保存在服务器数据目录，无需任何云对象存储账号',
    requiresCredentials: false,
    defaultRegionPlaceholder: 'local',
    defaultEndpointTemplate: '',
  },
  {
    driver: 'aliyun-oss',
    label: '阿里云 OSS',
    summary: '国内备案与 CDN 生态最完善，支持预签名直传与一键清理',
    requiresCredentials: true,
    defaultRegionPlaceholder: 'oss-cn-shenzhen',
    defaultEndpointTemplate: 'https://{region}.aliyuncs.com',
  },
  {
    driver: 'tencent-cos',
    label: '腾讯云 COS',
    summary: '通过 S3 兼容协议直传腾讯云对象存储，可配合 EdgeOne / CDN 使用',
    requiresCredentials: true,
    defaultRegionPlaceholder: 'ap-guangzhou',
    defaultEndpointTemplate: 'https://cos.{region}.myqcloud.com',
  },
  {
    driver: 'cloudflare-r2',
    label: 'Cloudflare R2',
    summary: '零出口流量费的全球对象存储，适合出海与多地区访问',
    requiresCredentials: true,
    defaultRegionPlaceholder: 'auto',
    defaultEndpointTemplate: 'https://<account-id>.r2.cloudflarestorage.com',
  },
  {
    driver: 's3',
    label: '自定义 S3（MinIO / AWS / B2）',
    summary: '任意标准 S3 协议对象存储，完全自托管无厂商绑定',
    requiresCredentials: true,
    defaultRegionPlaceholder: 'us-east-1',
    defaultEndpointTemplate: 'https://s3.example.com',
  },
];

export function getDataDir(source: NodeJS.ProcessEnv = process.env): string {
  const configured = source.MOFU_DATA_DIR?.trim() || source.HACHIME_DATA_DIR?.trim();
  if (configured) {
    return resolve(configured);
  }
  const nextDir = join(homedir(), 'hachime-data');
  const legacyDir = join(homedir(), 'mofu-data');
  if (!fs.existsSync(nextDir) && fs.existsSync(legacyDir)) {
    return legacyDir;
  }
  return nextDir;
}

export function resolveSqlitePath(dataDir: string): string {
  const nextPath = join(dataDir, 'hachime.sqlite');
  const legacyPath = join(dataDir, 'mofu.sqlite');
  if (!fs.existsSync(nextPath) && fs.existsSync(legacyPath)) {
    return legacyPath;
  }
  return nextPath;
}

export function getInstanceConfigPath(source: NodeJS.ProcessEnv = process.env): string {
  const configured = source.MOFU_INSTANCE_CONFIG_PATH?.trim() || source.HACHIME_INSTANCE_CONFIG_PATH?.trim();
  if (configured) {
    return resolve(configured);
  }
  return join(getDataDir(source), 'instance-config.json');
}

export function readPersistedInstanceConfig(
  source: NodeJS.ProcessEnv = process.env,
): PersistedInstanceConfig | null {
  const configPath = getInstanceConfigPath(source);
  try {
    const raw = fs.readFileSync(configPath, 'utf8');
    const parsed = JSON.parse(raw) as PersistedInstanceConfig;
    if (!parsed || typeof parsed !== 'object' || parsed.version !== 1) {
      throw new Error('实例配置版本不受支持');
    }
    return parsed;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null;
    throw new Error('无法读取实例配置，请检查权限、格式和版本，或从备份恢复。');
  }
}

export function writePersistedInstanceConfig(
  config: PersistedInstanceConfig,
  source: NodeJS.ProcessEnv = process.env,
): string {
  const configPath = getInstanceConfigPath(source);
  const dir = resolve(configPath, '..');
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
  // Publish a complete file without ever replacing another instance's configuration.
  const staging = configPath + '.' + randomBytes(8).toString('hex') + '.tmp';
  try {
    fs.writeFileSync(staging, JSON.stringify(config, null, 2) + '\n', {
      flag: 'wx', mode: 0o600, flush: true,
    });
    fs.linkSync(staging, configPath);
  } finally {
    fs.rmSync(staging, { force: true });
  }
  return configPath;
}

export function buildEnvOverlayFromPersistedConfig(
  config: PersistedInstanceConfig,
  baseEnv: NodeJS.ProcessEnv = process.env,
): NodeJS.ProcessEnv {
  const port = baseEnv.PORT?.trim() || '2003';
  const defaultOrigin = config.adminOrigin?.trim() || `http://localhost:${port}`;
  const dataDir = getDataDir(baseEnv);
  const storage = config.storage;
  const driver: StorageDriverKind = storage.driver || 'local';
  const localRootDir = storage.localRootDir?.trim() || join(dataDir, 'releases');
  const publicBaseUrl =
    storage.publicBaseUrl?.trim() ||
    (driver === 'local' ? `${defaultOrigin.replace(/\/+$/, '')}/__local-releases` : '');

  const dbType: DatabaseDriverKind = config.database?.type || 'sqlite';
  const sqlitePath = config.database?.sqlitePath?.trim() || resolveSqlitePath(dataDir);

  const overlay: NodeJS.ProcessEnv = {
    ...baseEnv,
    MOFU_ADMIN_TOKEN: baseEnv.MOFU_ADMIN_TOKEN || config.adminToken,
    MOFU_RELEASE_TOKEN: baseEnv.MOFU_RELEASE_TOKEN || config.releaseToken,
    MOFU_ADMIN_ORIGIN: baseEnv.MOFU_ADMIN_ORIGIN || defaultOrigin,
    DB_TYPE: baseEnv.DB_TYPE || dbType,
    SQLITE_PATH: baseEnv.SQLITE_PATH || sqlitePath,
    STORAGE_DRIVER: baseEnv.STORAGE_DRIVER || driver,
    LOCAL_STORAGE_DIR: baseEnv.LOCAL_STORAGE_DIR || localRootDir,
    RELEASE_PUBLIC_BASE_URL: baseEnv.RELEASE_PUBLIC_BASE_URL || publicBaseUrl,
    AUTH_GATE_ENABLED:
      baseEnv.AUTH_GATE_ENABLED ?? (config.authGate?.enabled ? 'true' : 'false'),
  };

  if (config.releaseRootDomain && !baseEnv.RELEASE_ROOT_DOMAIN) {
    overlay.RELEASE_ROOT_DOMAIN = config.releaseRootDomain;
  }

  if (dbType === 'mysql' && config.database) {
    overlay.DB_HOST = baseEnv.DB_HOST || config.database.host;
    overlay.DB_PORT = baseEnv.DB_PORT || String(config.database.port || 3306);
    overlay.DB_USER = baseEnv.DB_USER || config.database.username;
    overlay.DB_PASSWORD = baseEnv.DB_PASSWORD || config.database.password;
    overlay.DB_NAME = baseEnv.DB_NAME || config.database.name;
  }

  if (driver !== 'local') {
    overlay.OSS_REGION = baseEnv.OSS_REGION || storage.region || 'auto';
    overlay.OSS_BUCKET = baseEnv.OSS_BUCKET || storage.bucket || '';
    overlay.OSS_ACCESS_KEY_ID = baseEnv.OSS_ACCESS_KEY_ID || storage.accessKeyId || '';
    overlay.OSS_ACCESS_KEY_SECRET = baseEnv.OSS_ACCESS_KEY_SECRET || storage.accessKeySecret || '';
    if (storage.endpoint && !baseEnv.OSS_ENDPOINT) {
      overlay.OSS_ENDPOINT = storage.endpoint;
    }
  }

  if (config.authGate?.enabled) {
    overlay.AUTH_GATE_PASSWORD = baseEnv.AUTH_GATE_PASSWORD || config.authGate.password;
    overlay.AUTH_GATE_COOKIE_SECRET =
      baseEnv.AUTH_GATE_COOKIE_SECRET || config.authGate.cookieSecret;
  }

  return overlay;
}

let runtimeSetupToken: string | null = null;

export function getOrCreateRuntimeSetupToken(source: NodeJS.ProcessEnv = process.env): string {
  const configured = source.MOFU_SETUP_TOKEN?.trim() || source.HACHIME_SETUP_TOKEN?.trim();
  if (configured) {
    return configured;
  }
  if (!runtimeSetupToken) {
    runtimeSetupToken = randomBytes(18).toString('base64url');
  }
  return runtimeSetupToken;
}

export function verifySetupToken(
  provided: string | undefined,
  source: NodeJS.ProcessEnv = process.env,
): boolean {
  const token = provided?.trim();
  if (!token) return false;
  const expected = getOrCreateRuntimeSetupToken(source);
  const a = createHash('sha256').update(token).digest();
  const b = createHash('sha256').update(expected).digest();
  return timingSafeEqual(a, b);
}

export function generateSecureToken(bytes = 24): string {
  return randomBytes(bytes).toString('base64url');
}
