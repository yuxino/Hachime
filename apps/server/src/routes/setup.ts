import { getGithubOwner, isGithubIntegrationEnabled } from '../config/github';
import { Router } from 'express';
import { initializeSetupDatabase } from '../config/database';
import { activateSetupEnvironment, getEnvironment, prepareSetupEnvironment } from '../config/env';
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
  let initializing = false;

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
          analyticsEnabled: env.analyticsEnabled,
          authGateEnabled: env.authGate.enabled,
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

    if (initializing) {
      res.status(409).json(errorResponse('另一个请求正在初始化实例，请稍后刷新。', 409));
      return;
    }

    const providedSetupToken =
      (typeof req.headers['x-setup-token'] === 'string' ? req.headers['x-setup-token'] : undefined) ||
      trimOptional(req.body?.setupToken);

    if (!verifySetupToken(providedSetupToken)) {
      res.status(401).json(errorResponse('Setup Token 无效，请从服务启动日志中复制', 401));
      return;
    }

    initializing = true;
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

      if (!/^[\x21-\x7e]+$/.test(adminToken) || !/^[\x21-\x7e]+$/.test(releaseToken)) {
        res.status(400).json(errorResponse('密钥只能包含可打印的 ASCII 字符，不能含空格。', 400));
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

      if (releaseRootDomain && (releaseRootDomain.length > 253 ||
        releaseRootDomain.split('.').some(label => !/^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(label)))) {
        res.status(400).json(errorResponse('请填写根域名，例如 example.com，不要包含协议、端口或通配符。', 400));
        return;
      }
      if (driver !== 'local') {
        const missing = ['region', 'bucket', 'accessKeyId', 'accessKeySecret', 'publicBaseUrl'].filter(
          (k) => !trimOptional(rawStorage[k]),
        );
        if (driver === 'cloudflare-r2' && !trimOptional(rawStorage.endpoint)) missing.push('endpoint');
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

      const port = Number(rawDb.port ?? 3306);
      if (dbType === 'mysql' && (!Number.isInteger(port) || port < 1 || port > 65535)) {
        res.status(400).json(errorResponse('MySQL 端口必须是 1 到 65535 之间的整数。', 400));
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
                port,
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

      const nextEnv = prepareSetupEnvironment(persisted);
      await initializeSetupDatabase(nextEnv, () => {
        writePersistedInstanceConfig(persisted);
        activateSetupEnvironment(nextEnv);
      });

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
      const message = error instanceof Error ? error.message : '';
      const hint = /^(缺少必需环境变量|数据库迁移未完成|MOFU_|RELEASE_PUBLIC_BASE_URL|DB_|OSS_|AUTH_GATE_)/.test(message)
        ? message
        : '无法完成初始化，请检查数据库连接、表结构和数据目录写入权限。';
      res.status(400).json(errorResponse(hint, 400));
    } finally {
      initializing = false;
    }
  });

  return router;
}
