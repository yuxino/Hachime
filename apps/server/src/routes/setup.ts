import { getGithubOwner, isGithubIntegrationEnabled } from '../config/github';
import { Router } from 'express';
import { reinitializeDataSource } from '../config/database';
import { getEnvironment, reloadEnvironment } from '../config/env';
import {
  generateSecureToken,
  STORAGE_PROVIDER_PRESETS,
  verifySetupToken,
  writePersistedInstanceConfig,
  type DatabaseDriverKind,
  type PersistedInstanceConfig,
  type StorageDriverKind,
} from '../config/instance-config';
import { errorResponse, successResponse } from '../utils/response';

const VALID_STORAGE_DRIVERS: StorageDriverKind[] = [
  'local',
  'aliyun-oss',
  'tencent-cos',
  'cloudflare-r2',
  's3',
];

function trimOptional(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const trimmed = value.trim();
  return trimmed || undefined;
}

export function createSetupRouter(): Router {
  const router = Router();

  router.get('/status', (_req, res) => {
    const env = getEnvironment();
    res.setHeader('Cache-Control', 'no-store');
    res.json(
      successResponse(
        {
          initialized: !env.setupRequired,
          setupRequired: env.setupRequired,
          databaseType: env.database.type,
          storageDriver: env.storage.driver,
          releaseRootDomain: env.releaseRootDomain,
          githubOwner: getGithubOwner(),
          githubIntegrationEnabled: isGithubIntegrationEnabled(),
          providers: STORAGE_PROVIDER_PRESETS,
        },
        env.setupRequired ? '等待首次引导初始化' : '实例已完成初始化',
      ),
    );
  });

  router.post('/complete', async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    const currentEnv = getEnvironment();
    if (!currentEnv.setupRequired) {
      res.status(409).json(errorResponse('实例已完成初始化，不能重复引导', 409));
      return;
    }

    const providedSetupToken =
      (typeof req.headers['x-setup-token'] === 'string' ? req.headers['x-setup-token'] : undefined) ||
      trimOptional(req.body?.setupToken);

    if (!verifySetupToken(providedSetupToken)) {
      res.status(401).json(errorResponse('Setup Token 无效，请从服务启动日志中复制', 401));
      return;
    }

    try {
      const body = (req.body || {}) as Record<string, unknown>;
      const adminToken = trimOptional(body.adminToken) || generateSecureToken(24);
      const releaseToken = trimOptional(body.releaseToken) || generateSecureToken(32);
      if (adminToken.length < 10) {
        res.status(400).json(errorResponse('管理员令牌至少 10 个字符', 400));
        return;
      }
      if (releaseToken.length < 32) {
        res.status(400).json(errorResponse('发布令牌至少 32 个字符', 400));
        return;
      }
      if (adminToken === releaseToken) {
        res.status(400).json(errorResponse('管理员令牌与发布令牌不能相同', 400));
        return;
      }

      const rawStorage = (body.storage && typeof body.storage === 'object'
        ? body.storage
        : {}) as Record<string, unknown>;
      const driver = (trimOptional(rawStorage.driver) || 'local') as StorageDriverKind;
      if (!VALID_STORAGE_DRIVERS.includes(driver)) {
        res.status(400).json(errorResponse(`不支持的存储驱动: ${driver}`, 400));
        return;
      }

      const requestProtocol = req.protocol || 'http';
      const requestHost = req.get('host') || `localhost:${currentEnv.port}`;
      const inferredOrigin = `${requestProtocol}://${requestHost}`;
      const adminOrigin = trimOptional(body.adminOrigin) || inferredOrigin;
      const releaseRootDomain = trimOptional(body.releaseRootDomain)?.toLowerCase() || null;

      if (driver !== 'local') {
        const missing = ['region', 'bucket', 'accessKeyId', 'accessKeySecret', 'publicBaseUrl'].filter(
          (k) => !trimOptional(rawStorage[k]),
        );
        if (missing.length > 0) {
          res.status(400).json(errorResponse(`对象存储缺少必填项: ${missing.join(', ')}`, 400));
          return;
        }
      }

      const rawDb = (body.database && typeof body.database === 'object'
        ? body.database
        : {}) as Record<string, unknown>;
      const dbType = (trimOptional(rawDb.type) || 'sqlite') as DatabaseDriverKind;
      if (dbType !== 'sqlite' && dbType !== 'mysql') {
        res.status(400).json(errorResponse(`不支持的数据库类型: ${dbType}`, 400));
        return;
      }

      const authGatePassword = trimOptional(body.authGatePassword);
      const persisted: PersistedInstanceConfig = {
        version: 1,
        initializedAt: new Date().toISOString(),
        adminToken,
        releaseToken,
        adminOrigin,
        releaseRootDomain,
        database:
          dbType === 'mysql'
            ? {
                type: 'mysql',
                host: trimOptional(rawDb.host) || '127.0.0.1',
                port: Number(rawDb.port || 3306),
                username: trimOptional(rawDb.username) || '',
                password: trimOptional(rawDb.password) || '',
                name: trimOptional(rawDb.name) || 'hachime',
              }
            : {
                type: 'sqlite',
              },
        storage:
          driver === 'local'
            ? {
                driver: 'local',
                publicBaseUrl: trimOptional(rawStorage.publicBaseUrl) || `${adminOrigin.replace(/\/+$/, '')}/__local-releases`,
              }
            : {
                driver,
                region: trimOptional(rawStorage.region),
                bucket: trimOptional(rawStorage.bucket),
                accessKeyId: trimOptional(rawStorage.accessKeyId),
                accessKeySecret: trimOptional(rawStorage.accessKeySecret),
                endpoint: trimOptional(rawStorage.endpoint) || null,
                publicBaseUrl: trimOptional(rawStorage.publicBaseUrl),
              },
        authGate: authGatePassword
          ? {
              enabled: true,
              password: authGatePassword,
              cookieSecret: generateSecureToken(32),
            }
          : {
              enabled: false,
            },
      };

      writePersistedInstanceConfig(persisted);
      const nextEnv = reloadEnvironment();
      await reinitializeDataSource();

      res.json(
        successResponse(
          {
            initialized: true,
            adminToken: nextEnv.adminToken,
            releaseToken: nextEnv.releaseToken,
            adminOrigin: nextEnv.adminOrigin,
            releaseRootDomain: nextEnv.releaseRootDomain,
            databaseType: nextEnv.database.type,
            storageDriver: nextEnv.storage.driver,
            publicBaseUrl: nextEnv.storage.publicBaseUrl,
          },
          'Hachime 实例初始化成功',
        ),
      );
    } catch (error) {
      res
        .status(400)
        .json(errorResponse(error instanceof Error ? error.message : '初始化失败', 400));
    }
  });

  return router;
}
