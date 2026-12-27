import 'reflect-metadata';
import { artifactManifest } from './routes/manifest';
import { loadOidc } from './services/oidc-provider';
import { isIP } from 'node:net';
import { createOidcGateway } from './routes/oidc';
import { gateBrandRouter } from './routes/gate-brand';
import { trustedProxies } from './config/trusted-proxies';
import { createPreviewRouter, previewBoundary } from './routes/preview-access';
import { releaseService } from './services/release.service';
import { isEnvironment } from './services/project-environment.service';
import { authGateService } from './services/auth-gate.service';
import { projectRuntimeConfigService } from './services/project-runtime-config.service';
import { createProjectEnvironmentRouter } from './routes/project-environment';
import fs from 'node:fs';
import path from 'node:path';
import express, { Request, Response, NextFunction } from 'express';
import { AppDataSource, ensureDataSourceInitialized } from './config/database';
import { getEnvironment } from './config/env';
import { getOrCreateRuntimeSetupToken } from './config/instance-config';
import { getReleaseRootDomain } from './config/release';
import { extractHostname } from './utils/project';
import { assetContentTypeFallback } from './utils/asset-content-type';
import { ArtifactMismatchError } from './services/release-integrity';
import { ReleaseStateConflictError } from './config/release-state';
import { DispatchCorrelationError } from './utils/github-workflow';
import { createControlPlaneAuth } from './middleware/control-plane-auth';
import { createCorsMiddleware } from './middleware/cors';
import { domainBindingService } from './services/domain-binding.service';
import { createReadinessHandler, livenessHandler } from './middleware/health';
import routes from './routes';
import { createGithubReleaseRouter } from './routes/github-release';
import { createSetupRouter } from './routes/setup';
import { ciTaskService } from './services/ci-task.service';
import { resolveLocalObjectPath } from './services/storage-driver.service';
import { errorResponse } from './utils/response';
import { ProjectReleasePolicyError } from './services/project-release-policy.service';
import { ProjectReleaseLockBusyError } from './utils/project-release-lock';

export const app = express();
// Accept forwarded client IPs and HTTPS only from the configured proxy peers.
app.set('trust proxy', trustedProxies(process.env.HACHIME_TRUSTED_PROXY_IPS));

const provider = loadOidc();
const oidcGateway = provider ? createOidcGateway(provider) : null;
if (oidcGateway) app.use(oidcGateway.callbacks);

app.use(
  createCorsMiddleware({
    get adminOrigin() {
      return getEnvironment().adminOrigin;
    },
    get rootDomain() {
      return getReleaseRootDomain();
    },
    get development() {
      return getEnvironment().nodeEnv !== 'production';
    },
    isBoundHost: async (hostname) => {
      if (getEnvironment().setupRequired) return false;
      return Boolean(await domainBindingService.resolveProjectByHost(hostname));
    },
  }),
);

const readinessHandler = createReadinessHandler(async () => {
  if (getEnvironment().setupRequired) return 'setup_required';
  await ensureDataSourceInitialized();
  await AppDataSource.query('SELECT 1');
});

app.get(['/livez', '/api/v1/livez'], livenessHandler);
app.get(['/readyz', '/api/v1/readyz', '/health', '/api/v1/health'], readinessHandler);

// Serve local-disk release artifacts when STORAGE_DRIVER=local
app.get('/__local-releases/*', async (req, res) => {
  const env = getEnvironment();
  if (env.storage.driver !== 'local') {
    res.sendStatus(404);
    return;
  }
  try {
    const rawRelative = req.path.slice('/__local-releases/'.length);
    const decoded = decodeURIComponent(rawRelative);
    const targetPath = resolveLocalObjectPath(env.storage.localRootDir, decoded);
    if (!fs.existsSync(targetPath) || !fs.statSync(targetPath).isFile()) {
      res.sendStatus(404);
      return;
    }
    const canonical = path.relative(env.storage.localRootDir, targetPath).split(path.sep).join('/');
    const match = canonical.match(/^fe-build\/([a-z0-9][a-z0-9-]{0,62})\/([1-9]\d*)\//);
    if (!match) {
      res.sendStatus(404);
      return;
    }
    const project = match[1];
    const target = await releaseService.findVersionTarget(project, Number(match[2]));
    if (
      provider?.rules.has(project) ||
      !target ||
      (!target.isCurrent && !target.legacyPreview) ||
      (await isEnvironment(project))
    ) {
      res.sendStatus(404);
      return;
    }
    const settings = await projectRuntimeConfigService.getResolvedConfig(project);
    if (settings.accessPolicy === 'offline' || authGateService.shouldProtectProject(project, settings)) {
      res.sendStatus(404);
      return;
    }
    const isEntry = targetPath.endsWith('index.html') || targetPath.endsWith('.json');
    res.setHeader('Cache-Control', isEntry ? 'no-store' : 'private, no-cache');
    // A raw artifact may share an origin with the console. Only the gateway
    // should run a site's scripts in a document.
    res.setHeader('Content-Security-Policy', "sandbox; default-src 'none'");
    res.setHeader('X-Content-Type-Options', 'nosniff');
    const fallback = assetContentTypeFallback(targetPath);
    if (fallback) res.setHeader('Content-Type', fallback);
    res.sendFile(targetPath);
  } catch {
    res.sendStatus(400);
  }
});

app.use(
  createControlPlaneAuth(() => {
    const env = getEnvironment();
    return {
      adminAuthEnabled: env.adminAuthEnabled,
      adminToken: env.adminToken,
      releaseToken: env.releaseToken,
    };
  }),
);

// A signed file is always bytes, even when its media type is application/json.
app.put(
  '/api/v1/releases/builds/:id/local-upload',
  express.raw({
    type: () => true,
    limit: '50mb',
  }),
);
app.use(express.json());
app.use(express.urlencoded({ extended: true }));

// Setup wizard API (locked permanently once initialized)
app.use('/api/v1/setup', createSetupRouter());

// GitHub identities are independently verified inside this exact API-only route.
app.use('/api/v1/integrations/github-release', createGithubReleaseRouter());

// API 路由
app.use(
  '/api/v1',
  createPreviewRouter((project, origin, debug) => {
    const rule = provider?.rules.get(project);
    return !rule || (!debug && rule.origins.includes(origin));
  }),
);
app.use('/api/v1', createProjectEnvironmentRouter());
app.use('/api/v1', gateBrandRouter(provider));
app.get('/api/v1/releases/projects/:project/builds/version/:version/manifest', artifactManifest);
app.use(previewBoundary);
if (oidcGateway) app.use(oidcGateway.guard);
app.use('/api/v1', routes);

// Bundled Admin Console SPA (used in single-container self-hosted Docker deployments)
function isConsoleHostRequest(req: Request): boolean {
  const env = getEnvironment();
  if (env.setupRequired) return true;
  const hostname = extractHostname(req.get('host'));
  try {
    const adminHostname = new URL(env.adminOrigin).hostname.toLowerCase();
    if (hostname === adminHostname) return true;
  } catch {
    // ignore malformed origin
  }
  const rootDomain = getReleaseRootDomain();
  if (
    hostname === rootDomain ||
    hostname === 'localhost' ||
    hostname === '127.0.0.1' ||
    hostname === '[::1]' ||
    /^\d+\.\d+\.\d+\.\d+$/.test(hostname)
  ) {
    return true;
  }
  return false;
}

function resolveConsoleDistDir(): string | null {
  const configured =
    process.env.MOFU_CONSOLE_DIST_DIR?.trim() || process.env.HACHIME_CONSOLE_DIST_DIR?.trim();
  const candidates = configured
    ? [path.resolve(configured)]
    : [
        path.resolve(__dirname, '../../console/dist'),
        path.resolve(__dirname, '../console-dist'),
        path.resolve(process.cwd(), '../console/dist'),
        path.resolve(process.cwd(), 'console-dist'),
        path.resolve(process.cwd(), 'apps/console/dist'),
      ];

  for (const candidate of candidates) {
    if (fs.existsSync(path.join(candidate, 'index.html'))) {
      return candidate;
    }
  }

  return configured ? path.resolve(configured) : null;
}

const consoleDistDir = resolveConsoleDistDir();

if (consoleDistDir && fs.existsSync(path.join(consoleDistDir, 'index.html'))) {
  const consoleStatic = express.static(consoleDistDir, { index: false });
  app.use((req, res, next) => {
    if (req.path.startsWith('/api/') || !isConsoleHostRequest(req)) {
      next();
      return;
    }
    consoleStatic(req, res, (err) => {
      if (err) {
        next(err);
        return;
      }
      if ((req.method === 'GET' || req.method === 'HEAD') && !path.extname(req.path)) {
        res.setHeader('Cache-Control', 'no-store');
        res.sendFile(path.join(consoleDistDir, 'index.html'));
        return;
      }
      next();
    });
  });
}

// 兼容直接把站点根路径代理到 mofu-api 的部署方式。
// 这样 /foo 这类 history 路由也会复用 routes 里的 SPA / 资源兜底逻辑，
// 不会落到下面的 JSON 404。
app.use('/', routes);

// 全局错误处理中间件
app.use((err: Error, _req: Request, res: Response, _next: NextFunction) => {
  const bodyError = (err as Error & { type?: string }).type;
  if (bodyError === 'entity.too.large' || bodyError === 'entity.parse.failed') {
    const large = bodyError === 'entity.too.large';
    const status = large ? 413 : 400;
    res
      .status(status)
      .json(
        errorResponse(
          large ? '提交内容过大，请缩减内容后重试。' : '请求格式有误，请检查 JSON 格式。',
          status,
        ),
      );
    return;
  }
  if (err instanceof ReleaseStateConflictError) {
    const data = err instanceof ArtifactMismatchError ? { reason: 'artifact_mismatch' } : null;
    res.status(err.statusCode).json(errorResponse(err.message, err.statusCode, data));
    return;
  }
  if (err instanceof DispatchCorrelationError) {
    res.status(err.statusCode).json(errorResponse(err.message, err.statusCode, err.details));
    return;
  }
  if (err instanceof ProjectReleaseLockBusyError) {
    res.status(err.statusCode).json(errorResponse(err.message, err.statusCode));
    return;
  }
  if (err instanceof ProjectReleasePolicyError) {
    res.status(err.statusCode).json(errorResponse(err.message, err.statusCode));
    return;
  }
  // Unknown errors may contain credentials in driver messages or URLs. Keep those details
  // out of both the response and routinely collected logs.
  console.error('未处理的服务器错误:', { name: err.name });
  res.status(500).json(errorResponse('服务器内部错误'));
});

// 404 处理
app.use((_req: Request, res: Response) => {
  res.status(404).json({
    code: 404,
    message: '接口不存在',
    data: null,
  });
});

async function startServer() {
  const env = getEnvironment();
  const host = process.env.HACHIME_BIND_HOST?.trim() || undefined;
  if (host && !isIP(host)) {
    throw new Error('HACHIME_BIND_HOST 必须是 IPv4 或 IPv6 地址');
  }
  const displayHost = host ? (isIP(host) === 6 ? '[' + host + ']' : host) : 'localhost';
  if (env.setupRequired) {
    const setupToken = getOrCreateRuntimeSetupToken();
    console.log('=====================================================');
    console.log('Hachime 实例尚未初始化，已进入首次启动引导模式');
    console.log(`请在浏览器打开 http://${displayHost}:${env.port} 完成初始化`);
    console.log(`一次性 Setup Token: ${setupToken}`);
    console.log('=====================================================');
  } else {
    await Promise.all([ensureDataSourceInitialized(), ciTaskService.initialize()]);
    console.log(`服务依赖初始化成功 (db=${env.database.type}, storage=${env.storage.driver})`);
  }

  return app.listen({ port: env.port, host }, () => {
    console.log(`hachime is running on port ${env.port}`);
    console.log(`API Base URL: http://${displayHost}:${env.port}/api/v1`);
  });
}

if (require.main === module) {
  startServer().catch((error) => {
    console.error('服务依赖初始化失败，服务未启动:', {
      name: error instanceof Error ? error.name : 'Error',
    });
    process.exitCode = 1;
  });
}
