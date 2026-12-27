import { getGithubOwner } from '../config/github';
import { isEnvironment } from '../services/project-environment.service';
import { randomBytes } from 'node:crypto';
import { DEFAULT_GATE_BRAND, gateCsp, renderBrandedGate } from '../services/gate-brand';
import { getGateBrand } from '../services/gate-brand-settings';
import { Request, type RequestHandler, Response, Router } from 'express';
import axios from 'axios';
import { isAssetLikePath, isProjectAccessPolicy, shouldServeSpaEntry } from '../config/project-runtime';
import { buildDomainUrl, getReleaseRootDomain } from '../config/release';
import { domainBindingService } from '../services/domain-binding.service';
import { authGateService } from '../services/auth-gate.service';
import { bootstrapDispatchService } from '../services/bootstrap-dispatch.service';
import { projectRuntimeConfigService } from '../services/project-runtime-config.service';
import { projectReleasePolicyService } from '../services/project-release-policy.service';
import { ArtifactMismatchError } from '../services/release-integrity';
import { buildDomainPayload, isBuildHistorySearch, releaseService } from '../services/release.service';
import {
  normalizeUploadRelativePath,
  UploadUrlValidationError,
} from '../services/oss-upload.service';
import {
  storageDriverService,
  verifyLocalUploadToken,
} from '../services/storage-driver.service';
import { ciTaskService } from '../services/ci-task.service';
import {
  rolloutRequestService,
  type RolloutCookieAction,
  type RolloutRequestSelection,
  type RolloutRuntimeConfig,
} from '../services/rollout-request.service';
import { debugTarget } from '../services/preview-grant.service';
import { mobileConsoleScript } from '../services/mobile-console';
import { scriptConfigService } from '../services/script-config.service';
import { scriptLibraryService } from '../services/script-library.service';
import { extractHostname, isPreviewId, resolveProjectFromHost } from '../utils/project';
import { errorResponse, successResponse } from '../utils/response';
import { injectMetaIntoHtml, injectScriptsIntoHtml } from '../utils/html-injector';
import {
  getProjectAssetCacheHeaders,
  getProjectHtmlCacheHeaders,
} from '../utils/html-cache';
import { fetchManagedRelease } from '../utils/managed-release-http';
import { assetContentTypeFallback } from '../utils/asset-content-type';
import { singleByteRange, validPartialRange } from '../utils/webm-range';
import { authVerifyRateLimiter } from '../middleware/auth-verify-rate-limit';
import { createAnalyticsRouter } from '../analytics/routes';
import { injectAnalyticsTracker, type AnalyticsTrackerOptions } from '../analytics/tracker';
import { analyticsService } from '../analytics/service';
import { analyticsPublicPages } from '../analytics/public-pages';
import { getEnvironment } from '../config/env';
import {
  ROLLOUT_COOKIE_NAME,
  ROLLOUT_COOKIE_OPTIONS,
  parseRolloutRequestCookies,
} from '../utils/rollout-cookie';

const router = Router();
const NOT_FOUND_PROJECT = '404';
const PRIVATE_ASSET_HEADERS = new Set([
  'content-type', 'content-language', 'content-disposition', 'content-range', 'accept-ranges', 'last-modified', 'vary',
]);

const debugScriptPath = '/__hachime/debug/console.js';
// Mounted after the preview boundary and the OIDC guard. These resources
// never live in a build directory, a shared script, or the console bundle.
router.use('/__hachime/debug', (req, res) => {
  const site = req.get('Sec-Fetch-Site');
  if (res.locals.previewDebug?.expiresAt > Date.now() && (!site || site === 'same-origin')) {
    if (req.method === 'HEAD' && req.originalUrl === '/__hachime/debug/session') {
      res.status(204).end();
      return;
    }
    if (req.method === 'GET' && req.originalUrl === debugScriptPath) {
      res.type('application/javascript').send(mobileConsoleScript());
      return;
    }
  }
  res.set('Cache-Control', 'no-store').sendStatus(404);
});

// A preview can still contain a tracker baked into the uploaded SPA. Ignore
// those events too, before any telemetry processing or database writes.
router.post('/analytics/collect', (_req, res, next) => {
  if (res.locals.isPreview) {
    res.set('Cache-Control', 'private, no-store').status(204).end();
    return;
  }
  next();
});

router.use('/analytics', createAnalyticsRouter({
  resolveProject: async (req) => {
    const site = await resolveProject(req);
    if (!site) return null;
    const { project, version } = site;
    if (project === NOT_FOUND_PROJECT || project === (authGateService.getAuthProject?.() || 'auth')) return null;
    const runtime = await getRuntimeConfig(project, version);
    return runtime ? project : null;
  },
  canAccessProject: async (req, project) => {
    const settings = await projectRuntimeConfigService.getResolvedConfig(project);
    if (settings.accessPolicy === 'offline') return false;
    return !authGateService.shouldProtectProject(project, settings) || authGateService.hasAuthCookie(req.headers.cookie);
  },
}));

function injectProjectAnalytics(html: string, project: string, options?: AnalyticsTrackerOptions): string {
  if (options?.rolloutVariant === 'preview' || !getEnvironment().analyticsEnabled || project === NOT_FOUND_PROJECT || project === (authGateService.getAuthProject?.() || 'auth')) return html;
  return injectAnalyticsTracker(html, Object.keys(analyticsPublicPages(project)), getReleaseRootDomain(), options);
}

function prefersHtml(req: { headers: Record<string, unknown> }) {
  const accept = String(req.headers.accept || '');
  return accept.includes('text/html');
}

function escapeHtml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function renderOfflineHtml(res: Response, project: string, displayName?: string | null) {
  const label = escapeHtml(displayName?.trim() || project);
  res.setHeader('Cache-Control', 'no-store');
  res.status(503).type('html').send(`<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width,initial-scale=1" />
  <meta name="robots" content="noindex,nofollow" />
  <title>${label} · 站点已下线</title>
  <style>
    :root { color-scheme: light dark; }
    body { margin: 0; min-height: 100vh; display: grid; place-items: center; padding: 24px; font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif; background: #f8f8f6; color: #141413; }
    @media (prefers-color-scheme: dark) { body { background: #121211; color: #f5f5f2; } .card { background: #181817; border-color: rgba(255,255,255,.1); } .muted { color: #a0a09a; } }
    .card { max-width: 400px; width: 100%; border: 1px solid rgba(20,20,19,.1); border-radius: 16px; background: #fff; padding: 28px 24px; box-sizing: border-box; }
    h1 { margin: 0 0 8px; font-size: 18px; font-weight: 600; letter-spacing: -.02em; }
    .muted { margin: 0; font-size: 13px; line-height: 1.6; color: #666661; }
  </style>
</head>
<body>
  <main class="card">
    <h1>${label} 已下线</h1>
    <p class="muted">该站点当前已暂停对外访问。如需恢复，请在控制台重新开启访问。</p>
  </main>
</body>
</html>`);
}

function isDocumentNavigationRequest(req: Request) {
  const secFetchDest = String(req.headers['sec-fetch-dest'] || '').toLowerCase();
  const secFetchMode = String(req.headers['sec-fetch-mode'] || '').toLowerCase();
  // Accept alone cannot distinguish a top-level navigation from an XHR/fetch for an HTML
  // fragment. When Fetch Metadata is absent or incomplete, fail closed instead of allowing a
  // candidate request to fall back to stable HTML and mix versions.
  return secFetchDest === 'document'
    && secFetchMode === 'navigate'
    && prefersHtml(req);
}

function shouldFallbackAssetMissToSpa(
  req: Request,
  runtimeSettings: Awaited<ReturnType<typeof projectRuntimeConfigService.getResolvedConfig>>,
  error: unknown,
) {
  if (runtimeSettings.routingMode !== 'history') {
    return false;
  }

  if (!isDocumentNavigationRequest(req)) {
    return false;
  }

  if (isAssetLikePath(req.path, runtimeSettings)) {
    return false;
  }

  if (!axios.isAxiosError(error)) {
    return false;
  }

  return error.response?.status === 404;
}

function isFingerprintPath(pathname: string): boolean {
  const name = pathname.slice(pathname.lastIndexOf('/') + 1);
  // Recognize hex digests and Vite/Rollup's mixed-case filename suffixes.
  const digest = /[.-]([A-Za-z0-9_-]{8,64})\.[A-Za-z0-9]+(?:\.map)?$/.exec(name)?.[1];
  return Boolean(digest && (/^[a-f0-9]+$/i.test(digest)
    || (/[a-z]/.test(digest) && /[A-Z]/.test(digest) && /\d/.test(digest))));
}

function isHtmlDocumentPath(pathname: string): boolean {
  return /\.(?:html?|xhtml)$/i.test(pathname);
}

function isCrawlerDocumentPath(pathname: string): boolean {
  return /\.xml$/i.test(pathname) || /\/(?:robots|llms(?:-full)?)\.txt$/i.test(pathname);
}

function willServeProjectHtml(
  pathname: string,
  runtimeSettings: ResolvedRuntimeSettings,
): boolean {
  if (shouldServeSpaEntry(pathname, runtimeSettings)) return true;
  if (runtimeSettings.routingMode === 'history' && isHtmlDocumentPath(pathname)) return true;
  if (runtimeSettings.routingMode !== 'static') return false;
  if (pathname.replace(/^\/+/, '').endsWith('.html')) return true;
  return !isAssetLikePath(pathname, runtimeSettings);
}

async function resolveProject(req: Request): Promise<{ project: string; version?: number } | null> {
  // The gateway resolves custom domains and previews once, before authorization.
  // A null target marks a console origin. Never resolve that host as a project.
  const target = req.res?.locals.gatewayTarget;
  if (target !== undefined) return target;
  const host = req.headers.host;
  const rootDomain = getReleaseRootDomain();
  const configuredReleaseHost = rootDomain
    ? resolveProjectFromHost(host, rootDomain)
    : null;
  if (configuredReleaseHost?.version !== undefined) {
    return configuredReleaseHost;
  }

  const bindingResult = await domainBindingService.resolveProjectByHost(host);
  if (bindingResult) {
    return bindingResult;
  }

  return configuredReleaseHost;
}

async function getRuntimeConfig(project: string, version?: number) {
  const releaseConfig =
    version !== undefined
      ? await releaseService.getRuntimeConfigByVersion(project, version)
      : await releaseService.getRuntimeConfig(project);

  if (!releaseConfig) {
    return null;
  }

  const runtimeSettings = await projectRuntimeConfigService.getResolvedConfig(project);

  return addRuntimeSettings(releaseConfig, runtimeSettings);
}

type ResolvedRuntimeConfig = RolloutRuntimeConfig & Pick<ResolvedRuntimeSettings, 'routingMode' | 'indexFile' | 'assetPrefixes'>;
type ResolvedRuntimeSettings = Awaited<
  ReturnType<typeof projectRuntimeConfigService.getResolvedConfig>
>;
type ResolvedRolloutSelection = Omit<
  RolloutRequestSelection,
  'runtimeConfig' | 'stableRuntimeConfig'
> & {
  runtimeConfig: ResolvedRuntimeConfig | null;
  stableRuntimeConfig: ResolvedRuntimeConfig | null;
};

function normalizeRequestValues(
  source: Record<string, unknown>,
): Record<string, string | string[]> {
  const result: Record<string, string | string[]> = Object.create(null) as Record<
    string,
    string | string[]
  >;
  for (const [key, value] of Object.entries(source).slice(0, 256)) {
    if (!key || key.length > 256) continue;
    if (typeof value === 'string' && value.length <= 2_048) {
      result[key] = value;
      continue;
    }
    if (Array.isArray(value)) {
      const values = value
        .filter((entry): entry is string => typeof entry === 'string')
        .filter((entry) => entry.length <= 2_048)
        .slice(0, 32);
      if (values.length > 0) result[key] = values;
    }
  }
  return result;
}

function addRuntimeSettings(
  runtimeConfig: RolloutRuntimeConfig | null,
  runtimeSettings: ResolvedRuntimeSettings,
): ResolvedRuntimeConfig | null {
  if (!runtimeConfig) return null;
  const { indexFile } = runtimeSettings;
  const indexUrl = runtimeConfig.publicUrl && indexFile && indexFile !== 'index.html'
    ? releaseObjectUrl(runtimeConfig.publicUrl, normalizeUploadRelativePath(indexFile).split('/').map(encodeURIComponent).join('/'))
    : runtimeConfig.indexUrl;
  return {
    ...runtimeConfig,
    indexUrl,
    routingMode: runtimeSettings.routingMode,
    indexFile: runtimeSettings.indexFile,
    assetPrefixes: runtimeSettings.assetPrefixes,
  };
}

async function selectRuntimeConfig(
  req: Request,
  project: string,
  version: number | undefined,
  responseKind: 'html' | 'asset' | 'runtime',
  runtimeSettings?: ResolvedRuntimeSettings,
): Promise<ResolvedRolloutSelection> {
  const cookies = parseRolloutRequestCookies(req.headers.cookie);
  const selection = await rolloutRequestService.select({
    project,
    version,
    method: req.method,
    path: req.path,
    hostname: extractHostname(req.headers.host),
    ip: req.ip || '',
    userAgent: req.get('user-agent'),
    secChUaMobile: req.get('sec-ch-ua-mobile'),
    query: normalizeRequestValues(req.query as Record<string, unknown>),
    cookies,
    headers: normalizeRequestValues(req.headers as Record<string, unknown>),
    isDocumentNavigation: isDocumentNavigationRequest(req),
    responseKind,
  });
  const settings = runtimeSettings
    ?? await projectRuntimeConfigService.getResolvedConfig(project);

  return {
    ...selection,
    runtimeConfig: addRuntimeSettings(selection.runtimeConfig, settings),
    stableRuntimeConfig: addRuntimeSettings(selection.stableRuntimeConfig, settings),
  };
}

function applyRolloutCookie(res: Response, action: RolloutCookieAction | null): void {
  if (action?.type === 'set') {
    res.cookie(ROLLOUT_COOKIE_NAME, action.value, ROLLOUT_COOKIE_OPTIONS);
  } else if (action?.type === 'clear') {
    res.clearCookie(ROLLOUT_COOKIE_NAME, ROLLOUT_COOKIE_OPTIONS);
  }
}

function rolloutFallbackCookieAction(
  selection: ResolvedRolloutSelection,
): RolloutCookieAction | null {
  if (selection.action !== 'candidate') return selection.cookieAction;
  return selection.stableFallbackCookieAction ?? { type: 'clear' };
}

function applyRolloutCacheHeaders(
  res: Response,
  cacheIsolation: boolean,
  responseType: 'asset' | 'runtime',
): void {
  if (responseType === 'runtime' && !cacheIsolation) return;
  const headers = responseType === 'asset'
    ? getProjectAssetCacheHeaders(cacheIsolation)
    : getProjectAssetCacheHeaders(true);
  Object.entries(headers).forEach(([name, value]) => res.setHeader(name, value));
  if (cacheIsolation) res.vary('Cookie');
}

function applyErrorCacheHeaders(res: Response, varyCookie: boolean): void {
  const headers = getProjectAssetCacheHeaders(true);
  Object.entries(headers).forEach(([name, value]) => res.setHeader(name, value));
  if (varyCookie) res.vary('Cookie');
}

function releaseObjectUrl(base: string, relativePath: string) {
  // A URL parser and the local storage driver both normalize paths. Check the
  // decoded object key against the upload rules before either can change it.
  normalizeUploadRelativePath(decodeURIComponent(relativePath));
  return base + relativePath;
}

type PageOptions = AnalyticsTrackerOptions & { debug?: { locator: string; expiresAt: number } };

async function renderReleaseHtml(
  html: string, project: string, runtime: ResolvedRuntimeConfig, options?: PageOptions,
) {
  const preview = options?.rolloutVariant === 'preview';
  if (options?.debug) {
    // Revalidate after storage I/O. A replacement, activation or revocation
    // while fetching the page must not deliver an instrumented response.
    if (!preview || !runtime.previewId || runtime.isCurrent || runtime.activatedAt) return null;
    const target = await debugTarget(runtime.previewId, options.debug.locator);
    if (!target || target.version !== runtime.version || target.project !== project) return null;
    const remaining = target.expiresAt - Date.now();
    if (remaining <= 0) return null;
    html = injectScriptsIntoHtml(html, [{
      position: 'head-start',
      content: `<script src="${debugScriptPath}" data-version="${runtime.version}" data-expires="${target.expiresAt}" data-remaining="${remaining}"></script>`,
    }]);
  } else {
    try {
      html = injectScriptsIntoHtml(html, await scriptConfigService.getEnabledProjectScripts(project));
    } catch (error) {
      console.error('脚本注入失败，返回原始HTML', { name: error instanceof Error ? error.name : 'Error' });
    }
  }
  return injectProjectAnalytics(
    injectMetaIntoHtml(html, { ...buildRuntimeMetaPayload(project, runtime, preview), rolloutVariant: options?.rolloutVariant }),
    project,
    { releaseVersion: runtime.version, ...options },
  );
}

async function fetchProjectHtml(
  project: string,
  runtimeConfig: Awaited<ReturnType<typeof getRuntimeConfig>>,
  trackerOptions?: PageOptions,
) {
  if (!runtimeConfig?.indexUrl) {
    return null;
  }

  const htmlUrl = runtimeConfig.indexUrl.endsWith('/')
    ? releaseObjectUrl(runtimeConfig.indexUrl, runtimeConfig.indexFile)
    : runtimeConfig.indexUrl;

  const response = await fetchManagedRelease(htmlUrl, {
    timeout: 10000,
    responseType: 'text',
  });

  return renderReleaseHtml(response.data, project, runtimeConfig, trackerOptions);
}

async function fetchReleaseHtml(
  project: string,
  runtimeConfig: Awaited<ReturnType<typeof getRuntimeConfig>>,
  candidatePaths: string[],
  trackerOptions?: PageOptions,
) {
  if (!runtimeConfig?.publicUrl) {
    return null;
  }

  let lastError: unknown = null;

  for (const candidatePath of candidatePaths) {
    const assetUrl = releaseObjectUrl(runtimeConfig.publicUrl, candidatePath);

    try {
      const response = await fetchManagedRelease(assetUrl, {
        timeout: 10000,
        responseType: 'text',
      });

      return renderReleaseHtml(response.data, project, runtimeConfig, trackerOptions);
    } catch (error) {
      if (axios.isAxiosError(error) && error.response?.status === 404) {
        lastError = error;
        continue;
      }

      throw error;
    }
  }

  throw lastError || new Error('HTML 资源不存在');
}

type RolloutHtmlResult = {
  htmlContent: string | null;
  runtimeConfig: ResolvedRuntimeConfig | null;
  cookieAction: RolloutCookieAction | null;
};

async function fetchHtmlWithStableFallback(
  selection: ResolvedRolloutSelection,
  allowCandidateStableFallback: boolean,
  fetchHtml: (runtimeConfig: ResolvedRuntimeConfig, variant: 'stable' | 'candidate') => Promise<string | null>,
): Promise<RolloutHtmlResult> {
  const selected = selection.runtimeConfig;
  if (!selected) {
    return { htmlContent: null, runtimeConfig: null, cookieAction: null };
  }

  const initialVariant: 'stable' | 'candidate' = selection.action === 'candidate' ? 'candidate' : 'stable';
  try {
    const htmlContent = await fetchHtml(selected, initialVariant);
    if (htmlContent !== null || selection.action !== 'candidate') {
      return { htmlContent, runtimeConfig: selected, cookieAction: selection.cookieAction };
    }
    if (!allowCandidateStableFallback) {
      throw new Error('候选 HTML 不可用');
    }
  } catch (error) {
    if (selection.action !== 'candidate' || !allowCandidateStableFallback) throw error;
  }

  const stable = selection.stableRuntimeConfig;
  if (!stable || stable.id === selected.id) {
    return { htmlContent: null, runtimeConfig: stable, cookieAction: null };
  }
  const htmlContent = await fetchHtml(stable, 'stable');
  return {
    htmlContent,
    runtimeConfig: stable,
    cookieAction: rolloutFallbackCookieAction(selection),
  };
}

function candidateHtmlMustFailClosed(
  selection: ResolvedRolloutSelection,
  isDocumentNavigation: boolean,
): boolean {
  return selection.action === 'candidate' && !isDocumentNavigation;
}

function sendRolloutFetchError(
  res: Response,
  cacheIsolation: boolean,
  error?: unknown,
): void {
  applyErrorCacheHeaders(res, cacheIsolation);
  if (axios.isAxiosError(error) && error.response?.status) {
    res.sendStatus(error.response.status);
    return;
  }
  res.sendStatus(404);
}

function buildStaticAssetCandidates(
  pathname: string,
  runtimeConfig: Awaited<ReturnType<typeof getRuntimeConfig>>,
) {
  const normalizedPath = pathname.replace(/^\/+/, '').replace(/\/+$/, '');
  const indexFile = runtimeConfig?.indexFile || 'index.html';
  const candidates = new Set<string>();

  if (!normalizedPath) {
    candidates.add(indexFile);
    return [...candidates];
  }

  candidates.add(`${normalizedPath}/${indexFile}`);

  if (indexFile.endsWith('.html') && !normalizedPath.endsWith('.html')) {
    candidates.add(`${normalizedPath}.html`);
  }

  return [...candidates];
}

async function fetchReleaseAssetStream(
  runtimeConfig: Awaited<ReturnType<typeof getRuntimeConfig>>,
  candidatePaths: string[],
  req: Request,
) {
  if (!runtimeConfig?.publicUrl) {
    throw new Error('当前项目缺少 publicUrl');
  }

  let lastError: unknown = null;

  for (const candidatePath of candidatePaths) {
    const assetUrl = releaseObjectUrl(runtimeConfig.publicUrl, candidatePath);
    const webm = /\.web[ma]$/i.test(decodeURIComponent(candidatePath));
    const range = webm && req.method === 'GET' && !req.get('If-Range')
      ? singleByteRange(req.get('Range')) : undefined;

    try {
      const response = await fetchManagedRelease(assetUrl, {
        timeout: 5000,
        responseType: 'stream',
        // Byte positions and lengths must describe the same representation.
        // Never forward cookies or other request headers to object storage.
        ...(webm && {
          method: req.method,
          headers: { 'Accept-Encoding': 'identity', ...(range && { Range: range }) },
          decompress: false,
        }),
      });

      const encoding = response.headers['content-encoding'];
      if (webm && encoding && encoding !== 'identity') {
        // A precompressed object can't be sliced at decoded byte offsets.
        // Fall back to the original, automatically decompressed stream.
        response.data.destroy();
        const full = await fetchManagedRelease(assetUrl, { timeout: 5000, responseType: 'stream', method: req.method });
        delete full.headers['content-length'];
        delete full.headers['accept-ranges'];
        return { response: full, assetPath: candidatePath, webm, range: undefined };
      }
      return { response, assetPath: candidatePath, webm, range };
    } catch (error) {
      if (range && axios.isAxiosError(error) && error.response?.status === 416) {
        return { response: error.response, assetPath: candidatePath, webm, range };
      }
      if (axios.isAxiosError(error) && error.response?.status === 404) {
        lastError = error;
        continue;
      }

      throw error;
    }
  }

  throw lastError || new Error('资源不存在');
}

// Only public templates can be rendered on another project's origin. Both
// internal lookups bypass the normal per-host gateway middleware.
async function sharedTemplate(res: Response, project: string) {
  if (res.locals.previewDebug || res.locals.requiresOidc?.(project)) return null;
  const settings = await projectRuntimeConfigService.getResolvedConfig(project);
  if (settings.accessPolicy !== 'public') return null;
  const release = await releaseService.getRuntimeConfig(project);
  return addRuntimeSettings(release, settings);
}

async function renderFallbackHtml(res: Response, isolateRollout = false): Promise<void> {
  if (isolateRollout) {
    const cacheHeaders = getProjectHtmlCacheHeaders(false, true);
    Object.entries(cacheHeaders).forEach(([name, value]) => res.setHeader(name, value));
    res.vary('Cookie');
  }
  try {
    const runtimeConfig = await sharedTemplate(res, NOT_FOUND_PROJECT);
    const htmlUrl = runtimeConfig?.indexUrl?.endsWith('/')
      ? `${runtimeConfig.indexUrl}index.html`
      : runtimeConfig?.indexUrl;

    if (!htmlUrl) {
      applyErrorCacheHeaders(res, isolateRollout);
      res.status(404).send('404 Not Found');
      return;
    }

    const response = await fetchManagedRelease(htmlUrl, {
      timeout: 10000,
      responseType: 'text',
    });

    applyRuntimeHeaders(res, buildRuntimeMetaPayload(NOT_FOUND_PROJECT, runtimeConfig, res.locals.isPreview));
    const html = injectMetaIntoHtml(response.data, buildRuntimeMetaPayload(NOT_FOUND_PROJECT, runtimeConfig, res.locals.isPreview));
    res.status(404);
    applyErrorCacheHeaders(res, isolateRollout);
    res.setHeader('Content-Type', 'text/html; charset=utf-8');
    res.send(html);
  } catch {
    applyErrorCacheHeaders(res, isolateRollout);
    res.status(404).send('404 Not Found');
  }
}

function buildRuntimeMetaPayload(
  project: string,
  runtimeConfig:
    | {
        version?: number | null;
        status?: string | null;
        routingMode?: string | null;
        liveDomain?: string | null;
        versionDomain?: string | null;
        publicUrl?: string | null;
        ossPrefix?: string | null;
        buildInfo?: Record<string, unknown> | null;
      }
    | null,
  preview = false,
) {
  return {
    project,
    version: runtimeConfig?.version ?? '',
    status: runtimeConfig?.status ?? '',
    isCurrent: runtimeConfig?.status === 'active',
    routingMode: runtimeConfig?.routingMode ?? '',
    liveDomain: runtimeConfig?.liveDomain ?? '',
    versionDomain: runtimeConfig?.versionDomain ?? '',
    publicUrl: preview ? '' : runtimeConfig?.publicUrl ?? '',
    ossPrefix: preview ? '' : runtimeConfig?.ossPrefix ?? '',
    buildCommit: preview ? '' :
      typeof runtimeConfig?.buildInfo?.gitCommit === 'string'
        ? runtimeConfig.buildInfo.gitCommit
        : typeof runtimeConfig?.buildInfo?.commit === 'string'
          ? runtimeConfig.buildInfo.commit
          : '',
    buildBranch: preview ? '' :
      typeof runtimeConfig?.buildInfo?.gitBranch === 'string'
        ? runtimeConfig.buildInfo.gitBranch
        : typeof runtimeConfig?.buildInfo?.branch === 'string'
          ? runtimeConfig.buildInfo.branch
          : '',
  };
}

function applyRuntimeHeaders(res: Response, payload: ReturnType<typeof buildRuntimeMetaPayload>) {
  const headerMap: Record<string, string | number | boolean | null | undefined> = {
    'X-Release-Project': payload.project,
    'X-Release-Version': payload.version,
    'X-Release-Status': payload.status,
    'X-Release-Current': payload.isCurrent,
    'X-Release-Routing-Mode': payload.routingMode,
    'X-Release-Live-Domain': payload.liveDomain,
    'X-Release-Version-Domain': payload.versionDomain,
    'X-Release-Public-Url': payload.publicUrl,
    'X-Release-Oss-Prefix': payload.ossPrefix,
    'X-Release-Build-Commit': payload.buildCommit,
    'X-Release-Build-Branch': payload.buildBranch,
  };

  Object.entries(headerMap).forEach(([key, value]) => {
    if (value === null || value === undefined || value === '') {
      return;
    }

    res.setHeader(key, String(value));
  });
}

function applyProjectHtmlCacheHeaders(
  res: Response,
  project: string,
  runtimeSettings: Awaited<ReturnType<typeof projectRuntimeConfigService.getResolvedConfig>>,
  isolateRollout = false,
) {
  const isProtected = authGateService.shouldProtectProject(project, runtimeSettings);
  const headers = getProjectHtmlCacheHeaders(isProtected, isolateRollout);
  Object.entries(headers).forEach(([name, value]) => res.setHeader(name, value));

  if (isProtected || isolateRollout) {
    res.vary('Cookie');
  }
}

function getProtocolHint(req: Request) {
  // req.protocol consults forwarding headers only when Express has accepted the socket as a
  // trusted proxy. Reading X-Forwarded-Proto directly would let direct clients forge redirects.
  return req.protocol === 'https' ? 'https' : 'http';
}

// The shared passcode cookie may be valid on sibling sites. It must not
// turn a visitor into a cross-origin reader for other hosted applications.
function rejectCrossOriginRead(req: Request, res: Response, protectedSite: boolean) {
  if (!protectedSite) return false;
  res.removeHeader('Access-Control-Allow-Origin');
  res.removeHeader('Access-Control-Allow-Credentials');
  res.set('Cross-Origin-Resource-Policy', 'same-origin');
  const origin = req.get('Origin');
  if (!origin || origin === req.protocol + '://' + req.headers.host) return false;
  res.set('Cache-Control', 'private, no-store').sendStatus(403);
  return true;
}

function maybeRedirectToAuth(
  req: Request,
  project: string,
  runtimeSettings: Awaited<ReturnType<typeof projectRuntimeConfigService.getResolvedConfig>>,
  willServeHtml = prefersHtml(req),
) {
  if (!willServeHtml) {
    return false;
  }

  if (!authGateService.shouldProtectProject(project, runtimeSettings)) {
    return false;
  }

  if (authGateService.hasAuthCookie(req.headers.cookie)) {
    return false;
  }

  return true;
}

function buildAbsoluteRequestUrl(req: Request) {
  const host = String(req.headers.host || '').trim();
  const protocol = getProtocolHint(req);
  return `${protocol}://${host}${req.originalUrl || req.url || '/'}`;
}

function buildAuthGateMetaPayload(req: Request) {
  return {
    authGate: true,
    authRedirect: buildAbsoluteRequestUrl(req),
  };
}

async function renderAuthGateHtml(
  req: Request,
  res: Response,
  project: string,
): Promise<void> {
  res.set({
    'Cache-Control': 'private, no-store, max-age=0',
    'Pragma': 'no-cache',
    'X-Robots-Tag': 'noindex, nofollow, noarchive',
    'Referrer-Policy': 'no-referrer',
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
  });
  res.vary('Cookie');
  if (authGateService.hasInvalidAuthCookie(req.headers.cookie)) {
    res.clearCookie(
      authGateService.getCookieName(),
      authGateService.getCookieClearOptions(req.headers.host),
    );
  }

  // Only an explicit absence of branding selects the legacy auth application.
  // A settings read failure must never fall through to another site's scripts.
  const brand = await getGateBrand(project).catch(() => DEFAULT_GATE_BRAND);
  if (brand === null) {
    try {
      const authProject = authGateService.getAuthProject?.() || 'auth';
      const runtime = await sharedTemplate(res, authProject);
      const html = runtime && await fetchProjectHtml(authProject, runtime);
      if (html) {
        res.status(401).type('html').send(injectMetaIntoHtml(html, buildAuthGateMetaPayload(req)));
        return;
      }
    } catch {
      // A broken custom login page still requires a valid server-side session.
    }
  }

  const nonce = randomBytes(18).toString('base64url');
  res.set('Content-Security-Policy', gateCsp(nonce));
  res.status(401).type('html').send(renderBrandedGate(brand ?? DEFAULT_GATE_BRAND, nonce));
}

function rejectProjectRequest(req: Request, res: Response): void {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.vary('Cookie');
  if (authGateService.hasInvalidAuthCookie(req.headers.cookie)) {
    res.clearCookie(authGateService.getCookieName(), authGateService.getCookieClearOptions(req.headers.host));
  }
  res.status(401).json({ code: 401, message: '登录已失效或尚未登录', data: null });
}

// A server-side verifier for hosted backends / reverse-proxy auth_request.
// Only validates the shared passcode session: it never grants admin/release privileges.
router.get('/auth/session', (req, res) => {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.vary('Cookie');
  if (!authGateService.isEnabled()) {
    res.status(403).json({ code: 403, message: '鉴权功能当前未开启', data: null });
    return;
  }
  if (!authGateService.hasAuthCookie(req.headers.cookie)) {
    rejectProjectRequest(req, res);
    return;
  }
  res.json(successResponse({ authenticated: true }, '项目会话有效'));
});

router.post('/auth/verify', authVerifyRateLimiter, async (req, res, next) => {
  res.setHeader('Cache-Control', 'private, no-store, max-age=0');
  res.vary('Cookie');
  try {
    if (!authGateService.isEnabled()) {
      res.status(403).json({ code: 403, message: '鉴权功能当前未开启', data: null });
      return;
    }

    if (!authGateService.verifyPassword(req.body?.password)) {
      if (authGateService.hasInvalidAuthCookie(req.headers.cookie)) {
        res.clearCookie(
          authGateService.getCookieName(),
          authGateService.getCookieClearOptions(req.headers.host),
        );
      }

      res.status(401).json({ code: 401, message: '口令不正确', data: null });
      return;
    }

    const redirect = authGateService.buildRedirectTarget(req.body?.redirect, req.headers.host);
    res.cookie(
      authGateService.getCookieName(),
      authGateService.getCookieValue(),
      authGateService.getCookieOptions(req.headers.host),
    );

    const legacyHostCookie = authGateService.getLegacyHostCookieClearOptions(req.headers.host);
    if (legacyHostCookie) {
      res.clearCookie(authGateService.getCookieName(), legacyHostCookie);
    }

    res.json(successResponse(authGateService.buildSuccessPayload(redirect), '鉴权成功'));
  } catch (error) {
    next(error);
  }
});

router.get('/admin/session', (_req, res) => {
  const authRequired = res.locals.adminAuthRequired !== false;
  res.setHeader('Cache-Control', 'no-store');
  res.json(successResponse(
    { authenticated: true, authRequired },
    authRequired ? '管理员鉴权有效' : '管理员鉴权已关闭',
  ));
});

router.get('/ci/tasks', async (req, res, next) => {
  try {
    const projectValue = req.query.project;
    const kindValue = req.query.kind;
    const versionValue = req.query.version;
    const limitValue = req.query.limit;
    if (
      (projectValue !== undefined && typeof projectValue !== 'string') ||
      (kindValue !== undefined && typeof kindValue !== 'string') ||
      (versionValue !== undefined && typeof versionValue !== 'string') ||
      (limitValue !== undefined && typeof limitValue !== 'string')
    ) {
      res.status(400).json({ code: 400, message: 'CI 活动查询参数不合法', data: null });
      return;
    }

    const project = projectValue?.trim().toLowerCase();
    if (project !== undefined && !/^[a-z0-9-]{1,100}$/.test(project)) {
      res.status(400).json({ code: 400, message: '项目名不合法', data: null });
      return;
    }
    const kind = kindValue?.trim().toLowerCase();
    if (kind !== undefined && kind !== 'bootstrap' && kind !== 'release') {
      res.status(400).json({ code: 400, message: 'kind 必须是 bootstrap 或 release', data: null });
      return;
    }
    const version = versionValue === undefined ? undefined : Number(versionValue);
    if (version !== undefined && (!Number.isSafeInteger(version) || version <= 0)) {
      res.status(400).json({ code: 400, message: 'version 必须是正整数', data: null });
      return;
    }
    if (version !== undefined && project === undefined) {
      res.status(400).json({ code: 400, message: '按版本读取 CI 活动时必须提供 project', data: null });
      return;
    }
    if (version !== undefined && kind === 'bootstrap') {
      res.status(400).json({ code: 400, message: '项目创建任务没有发布版本', data: null });
      return;
    }
    const limit = limitValue === undefined ? undefined : Number(limitValue);
    if (limit !== undefined && (!Number.isSafeInteger(limit) || limit < 1 || limit > 100)) {
      res.status(400).json({ code: 400, message: 'limit 必须是 1 到 100 的整数', data: null });
      return;
    }

    const tasks = await ciTaskService.listTasks({
      project,
      kind: kind as 'bootstrap' | 'release' | undefined,
      version,
      limit,
    });
    res.json(successResponse(tasks, '获取 CI 任务成功'));
  } catch (error) {
    next(error);
  }
});

router.post('/ci/live-logs', async (req, res, next) => {
  try {
    const logs = await ciTaskService.ingestLiveJobLog({
      repository: req.body.repository,
      workflowRunId: req.body.workflowRunId,
      streamId: req.body.streamId,
      sequence: req.body.sequence,
      content: req.body.content,
      truncated: req.body.truncated,
    });
    if (!logs) {
      res.status(404).json({ code: 404, message: 'CI 任务尚未登记', data: null });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(successResponse(logs, '实时 CI 日志已同步'));
  } catch (error) {
    next(error);
  }
});

router.get('/ci/tasks/:id', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ code: 400, message: 'CI 任务 ID 必须是正整数', data: null });
      return;
    }

    const task = await ciTaskService.getTask(id);
    if (!task) {
      res.status(404).json({ code: 404, message: 'CI 任务不存在', data: null });
      return;
    }
    res.json(successResponse(task, '获取 CI 任务详情成功'));
  } catch (error) {
    next(error);
  }
});

router.get('/ci/tasks/:id/jobs/:jobId/logs', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ code: 400, message: 'CI 任务 ID 必须是正整数', data: null });
      return;
    }
    if (!/^\d{1,32}$/.test(req.params.jobId) || BigInt(req.params.jobId) <= 0n) {
      res.status(400).json({ code: 400, message: 'GitHub Job ID 不合法', data: null });
      return;
    }

    const logs = await ciTaskService.getJobLogs(id, req.params.jobId);
    if (!logs) {
      res.status(404).json({ code: 404, message: 'CI Job 不存在', data: null });
      return;
    }
    res.setHeader('Cache-Control', 'no-store');
    res.json(successResponse(logs, logs.available ? '获取 CI Job 日志成功' : 'CI Job 日志尚未生成'));
  } catch (error) {
    next(error);
  }
});

// A separate endpoint makes old gateways fail before accepting a preview
// reservation. An unknown property on the normal endpoint could go live.
router.post('/releases/builds/reserve', reserveBuild(false));
router.post('/releases/builds/reserve-preview', reserveBuild(true));

function reserveBuild(previewOnly: boolean): RequestHandler {
  return async (req, res, next) => {
    try {
      const expectedPreviewId = req.body?.expectedPreviewId;
      if (expectedPreviewId !== undefined && (!previewOnly || !isPreviewId(expectedPreviewId))) {
        res.status(400).json(errorResponse('请提供原预览标识。', 400));
        return;
      }
      const release = await releaseService.reserveBuild({
        project: req.body.project,
        requestKey: req.body.requestKey,
        buildInfo: req.body.buildInfo,
        previewOnly,
        expectedPreviewId,
      });
      res.json(successResponse(release, '预留构建版本成功'));
    } catch (error) {
      next(error);
    }
  };
}

router.post('/releases/builds/:id/upload-urls', async (req, res, next) => {
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id <= 0) {
      res.status(400).json({ code: 400, message: '构建 ID 必须是正整数', data: null });
      return;
    }

    const release = await releaseService.getBuildById(id);
    if (!release) {
      res.status(404).json({ code: 404, message: `未找到构建记录: ${id}`, data: null });
      return;
    }
    if (release.status !== 'pending') {
      res.status(409).json({
        code: 409,
        message: `构建状态为 ${release.status}，只有 pending 状态允许签发上传链接`,
        data: null,
      });
      return;
    }

    const hostHeader = req.get('host');
    const admin = new URL(getEnvironment().adminOrigin);
    const requestOrigin = hostHeader && hostHeader !== admin.host
      ? req.protocol + '://' + hostHeader
      : admin.origin;
    const batch = await storageDriverService.createPresignedUploadUrls({
      buildId: release.id,
      previewId: release.previewId,
      project: release.project,
      version: release.version,
      ossPrefix: release.ossPrefix,
      files: req.body?.files,
      requestOrigin,
    });

    await releaseService.recordUploadRequirements(release, batch.urls.some(item => item.path === 'meta.json'));
    res.setHeader('Cache-Control', 'no-store');
    res.json(successResponse(batch, '获取上传链接成功'));
  } catch (error) {
    if (error instanceof UploadUrlValidationError) {
      res.status(400).json({ code: 400, message: error.message, data: null });
      return;
    }
    next(error);
  }
});

router.put(
  '/releases/builds/:id/local-upload',
  async (req, res, next) => {
    try {
      const env = getEnvironment();
      if (env.storage.driver !== 'local') {
        res.status(404).json({ code: 404, message: '当前实例未启用本地磁盘存储', data: null });
        return;
      }

      const id = Number(req.params.id);
      if (!Number.isSafeInteger(id) || id <= 0) {
        res.status(400).json({ code: 400, message: '构建 ID 必须是正整数', data: null });
        return;
      }

      const rawPath = typeof req.query.path === 'string' ? req.query.path : '';
      const rawExpires = typeof req.query.expires === 'string' ? Number(req.query.expires) : 0;
      const rawSig = typeof req.query.sig === 'string' ? req.query.sig : '';

      const relativePath = normalizeUploadRelativePath(rawPath);
      if (!verifyLocalUploadToken(env.releaseToken, id, relativePath, rawExpires, rawSig)) {
        res.status(403).json({ code: 403, message: '上传签名无效或已过期', data: null });
        return;
      }

      const release = await releaseService.getBuildById(id);
      if (!release) {
        res.status(404).json({ code: 404, message: `未找到构建记录: ${id}`, data: null });
        return;
      }
      if (release.status !== 'pending') {
        res.status(409).json({
          code: 409,
          message: `构建状态为 ${release.status}，不允许继续上传`,
          data: null,
        });
        return;
      }

      if (!Buffer.isBuffer(req.body)) {
        res.status(400).json({ code: 400, message: '上传内容必须是原始文件', data: null });
        return;
      }
      const objectKey = await releaseService.writePendingLocalObject(release, relativePath, req.body);
      res.status(200).json(successResponse({ objectKey }, '上传成功'));
    } catch (error) {
      if (error instanceof UploadUrlValidationError) {
        res.status(400).json({ code: 400, message: error.message, data: null });
        return;
      }
      next(error);
    }
  },
);

router.post('/releases/builds/:id/finalize', async (req, res, next) => {
  try {
    const release = await releaseService.finalizeBuild(Number(req.params.id), {
      buildInfo: req.body.buildInfo,
    });

    res.json(successResponse({
      ...release,
      ...buildDomainPayload(release.project, release.version, release.previewId, release.buildInfo),
      canGuardAccessByBuild: true,
    }, '构建发布成功'));
  } catch (error) {
    if (error instanceof ArtifactMismatchError) {
      res.status(409).json(errorResponse(error.message, 409, { reason: 'artifact_mismatch' }));
      return;
    }
    next(error);
  }
});

router.post('/releases/builds/:id/fail', async (req, res, next) => {
  try {
    const release = await releaseService.failBuild(Number(req.params.id), {
      failureReason: req.body.failureReason || '发布失败',
      buildInfo: req.body.buildInfo,
    });

    res.json(successResponse(release, '构建状态已更新为失败'));
  } catch (error) {
    next(error);
  }
});

router.get('/releases/projects', async (_req, res, next) => {
  try {
    const projects = await releaseService.getAllProjects();
    res.json(successResponse(projects, '获取项目列表成功'));
  } catch (error) {
    next(error);
  }
});

router.get('/releases/projects/overview', async (_req, res, next) => {
  try {
    const [projects, allDomainBindings] = await Promise.all([
      releaseService.getProjectOverviews(),
      domainBindingService.listBindings().catch(() => []),
    ]);
    const domainStats = new Map<string, { total: number; enabled: number }>();
    const primaryHosts = new Map<string, string>();
    for (const binding of allDomainBindings) {
      const key = binding.project.trim().toLowerCase();
      const current = domainStats.get(key) || { total: 0, enabled: 0 };
      current.total += 1;
      if (binding.enabled) {
        current.enabled += 1;
        if (!primaryHosts.has(key) && /^[a-z0-9.-]+$/i.test(binding.host)) primaryHosts.set(key, binding.host);
      }
      domainStats.set(key, current);
    }
    const enriched = await Promise.all(
      projects.map(async (item) => {
        const domains = domainStats.get(item.project.trim().toLowerCase()) || { total: 0, enabled: 0 };
        const host = primaryHosts.get(item.project.trim().toLowerCase());
        const base = {
          ...item,
          ...(!item.liveUrl && host ? { liveDomain: host, liveUrl: buildDomainUrl(host) } : {}),
          ...(await isEnvironment(item.project) ? {isEnvironment:true} : {}),
          domainCount: domains.total,
          enabledDomainCount: domains.enabled,
        };
        try {
          const policy = await projectReleasePolicyService.getProjectPolicy(item.project);
          return {
            ...base,
            buildMode: policy.buildMode,
            rolloutEnabled: Boolean(policy.enabled),
            rolloutCandidateVersion: policy.candidateBuild?.version ?? null,
            rolloutCandidateLabel: policy.candidateBuild?.versionLabel ?? null,
            rolloutCandidatePreviewId: policy.candidateBuild?.previewId ?? null,
            rolloutRuleCount: policy.rules?.groups?.length ?? 0,
          };
        } catch {
          return base;
        }
      }),
    );
    let recentStats: Record<string, unknown> = {};
    if (getEnvironment().analyticsEnabled) {
      try {
        recentStats = await analyticsService.recentProjectStats(
          enriched.map((item) => item.project).filter((name) => name !== 'mofu'),
          7,
        );
      } catch {
        recentStats = {};
      }
    }
    const payload = enriched.map((item) => ({
      ...item,
      ...(recentStats[item.project] ? { recentAnalytics: recentStats[item.project] } : {}),
    }));
    res.json(successResponse(payload, '获取项目概览成功'));
  } catch (error) {
    next(error);
  }
});

router.get('/releases/projects/:project/rollout-policy', async (req, res, next) => {
  try {
    const policy = await projectReleasePolicyService.getProjectPolicy(req.params.project);
    res.json(successResponse(policy, '获取条件灰度策略成功'));
  } catch (error) {
    next(error);
  }
});

router.put('/releases/projects/:project/rollout-policy', async (req, res, next) => {
  try {
    const policy = await projectReleasePolicyService.updateProjectPolicy(
      req.params.project,
      req.body,
    );
    res.json(successResponse(policy, '更新条件灰度策略成功'));
  } catch (error) {
    next(error);
  }
});

router.post('/releases/projects/:project/rollout-policy/promote', async (req, res, next) => {
  try {
    const policy = await projectReleasePolicyService.promoteCandidate(
      req.params.project,
      req.body,
    );
    res.json(successResponse(policy, '候选版本已全量发布'));
  } catch (error) {
    next(error);
  }
});

router.post('/releases/projects/:project/rollout-policy/discard', async (req, res, next) => {
  try {
    const policy = await projectReleasePolicyService.discardCandidate(
      req.params.project,
      req.body,
    );
    res.json(successResponse(policy, '条件灰度已结束'));
  } catch (error) {
    next(error);
  }
});

router.post('/releases/projects/:project/rollout-policy/evaluate', async (req, res, next) => {
  try {
    const evaluation = await projectReleasePolicyService.evaluateProjectPolicy(
      req.params.project,
      req.body,
    );
    res.json(successResponse(evaluation, '条件灰度规则评估成功'));
  } catch (error) {
    next(error);
  }
});

router.delete('/releases/projects/:project', async (req, res, next) => {
  try {
    if (req.body?.deleteRepository !== undefined && typeof req.body.deleteRepository !== 'boolean') {
      res.status(400).json(errorResponse('deleteRepository 必须是布尔值', 400));
      return;
    }
    const deleteRepository = req.body?.deleteRepository === true;
    if (deleteRepository) {
      const owner = getGithubOwner();
      if (!owner || !process.env.MOFU_BOOTSTRAP_GITHUB_TOKEN?.trim()
        || req.body.expectedRepository !== `${owner}/${req.params.project}`) {
        res.status(409).json(errorResponse('无法确认 GitHub 仓库，请核对集成配置和仓库名称后重试。', 409));
        return;
      }
    }
    const result = await releaseService.deleteProject(req.params.project, { deleteRepository });
    if (!deleteRepository || result.isEnvironment) {
      res.json(successResponse(result, '删除项目成功'));
      return;
    }

    const repositoryResult = await bootstrapDispatchService.deleteProjectRepository(req.params.project).catch(() => null);
    if (!repositoryResult) {
      res.status(502).json(errorResponse('项目已删除，GitHub 仓库的删除结果未确认。请前往 GitHub 核对。', 502));
      return;
    }
    res.json(successResponse({
      ...result,
      repositoryDeleted: repositoryResult.repositoryDeleted,
      repositoryUrl: repositoryResult.repositoryUrl,
    }, repositoryResult.repositoryDeleted ? '删除项目和仓库成功' : '删除项目成功，仓库不存在'));
  } catch (error) {
    next(error);
  }
});

router.post('/bootstrap/projects', async (req, res, next) => {
  try {
    const result = await bootstrapDispatchService.dispatchProjectCreation({
      project: req.body.project,
      displayName: req.body.displayName,
      description: req.body.description,
      template: req.body.template,
      visibility: req.body.visibility,
    });
    res.json(successResponse(result, '项目创建任务已提交'));
  } catch (error) {
    next(error);
  }
});

router.post('/releases/projects/:project/dispatch-build', async (req, res, next) => {
  try {
    const result = await bootstrapDispatchService.dispatchProjectBuild(req.params.project);
    res.json(successResponse(result, '已发起项目构建'));
  } catch (error) {
    next(error);
  }
});

router.get('/releases/projects/:project/domain-bindings', async (req, res, next) => {
  try {
    const bindings = await domainBindingService.listBindings(req.params.project);
    res.json(successResponse(bindings, '获取域名绑定成功'));
  } catch (error) {
    next(error);
  }
});

router.post('/releases/projects/:project/domain-bindings', async (req, res, next) => {
  try {
    const binding = await domainBindingService.createBinding({
      project: req.params.project,
      host: req.body.host,
      enabled: req.body.enabled,
    });
    res.json(successResponse(binding, '创建域名绑定成功'));
  } catch (error) {
    next(error);
  }
});

router.put('/releases/projects/:project/domain-bindings/:id', async (req, res, next) => {
  try {
    const binding = await domainBindingService.updateBinding(Number(req.params.id), {
      host: req.body.host,
      enabled: req.body.enabled,
    }, req.params.project);
    if (!binding) {
      res.status(404).json({ code: 404, message: '域名绑定不存在', data: null });
      return;
    }
    res.json(successResponse(binding, '更新域名绑定成功'));
  } catch (error) {
    next(error);
  }
});

router.delete('/releases/projects/:project/domain-bindings/:id', async (req, res, next) => {
  try {
    const success = await domainBindingService.removeBinding(Number(req.params.id), req.params.project);
    if (!success) {
      res.status(404).json({ code: 404, message: '域名绑定不存在', data: null });
      return;
    }
    res.json(successResponse(null, '删除域名绑定成功'));
  } catch (error) {
    next(error);
  }
});

router.get('/releases/projects/:project/current', async (req, res, next) => {
  try {
    const release = await releaseService.getCurrentBuild(req.params.project);
    res.json(successResponse(release, '获取当前发布成功'));
  } catch (error) {
    next(error);
  }
});

router.get('/releases/projects/:project/builds', async (req, res, next) => {
  try {
    const requestedLimit = req.query.limit;
    let limit: number | undefined;
    if (requestedLimit !== undefined) {
      const parsedLimit = Number(requestedLimit);
      if (!Number.isSafeInteger(parsedLimit) || parsedLimit < 1 || parsedLimit > 100) {
        res.status(400).json({ code: 400, message: 'limit 必须是 1 到 100 的整数', data: null });
        return;
      }
      limit = parsedLimit;
    }

    if (req.query.pagination === 'cursor') {
      const cursor = req.query.beforeVersion;
      const beforeVersion = cursor === undefined ? undefined : Number(cursor);
      if (beforeVersion !== undefined && (typeof cursor !== 'string' || !Number.isSafeInteger(beforeVersion) || beforeVersion < 1)) {
        res.status(400).json({ code: 400, message: 'beforeVersion 必须是正整数', data: null });
        return;
      }
      const status = req.query.status ?? 'all';
      if (!['all', 'ready', 'pending', 'failed'].includes(String(status)) || typeof status !== 'string') {
        res.status(400).json({ code: 400, message: '构建状态筛选无效', data: null });
        return;
      }
      const query = req.query.query;
      const search = typeof query === 'string' ? query.trim() : '';
      if ((query !== undefined && typeof query !== 'string') || !isBuildHistorySearch(search)) {
        res.status(400).json({ code: 400, message: '请输入有效的标签、提交号或预览标识', data: null });
        return;
      }
      const page = await releaseService.listBuildHistory(req.params.project, {
        limit,
        beforeVersion,
        status: status as 'all' | 'ready' | 'pending' | 'failed',
        query,
      });
      res.json(successResponse(page, '获取构建历史成功'));
      return;
    }
    const releases = await releaseService.listBuilds(req.params.project, limit);
    res.json(successResponse(releases, '获取构建列表成功'));
  } catch (error) {
    next(error);
  }
});

router.get('/releases/projects/:project/builds/version/:version', async (req, res, next) => {
  try {
    const build = await releaseService.getBuildDetail(req.params.project, req.params.version);
    if (!build) {
      res.status(404).json({ code: 404, message: '构建不存在', data: null });
      return;
    }

    res.json(successResponse(build, '获取构建详情成功'));
  } catch (error) {
    next(error);
  }
});

// 脚本库相关接口
router.get('/script-library', async (_req, res, next) => {
  try {
    const scripts = await scriptLibraryService.getAllScripts();
    res.json(successResponse(scripts, '获取脚本库成功'));
  } catch (error) {
    next(error);
  }
});

router.get('/script-library/usage-summaries', async (_req, res, next) => {
  try {
    const summaries = await scriptConfigService.getScriptUsageSummaries();
    res.json(successResponse(summaries, '获取脚本启用概览成功'));
  } catch (error) {
    next(error);
  }
});

// Use a distinct route for a summary. Earlier gateways ignore query filters
// and would send every project's values before the console could reject them.
const listScriptStatuses = (summary: boolean): RequestHandler => async (req, res, next) => {
  try {
    res.set('Cache-Control', 'private, no-store');
    const statuses = await scriptConfigService.getScriptProjectStatuses(Number(req.params.id), summary);
    if (!statuses) {
      res.status(404).json({ code: 404, message: '脚本不存在', data: null });
      return;
    }

    res.json(successResponse(statuses, '获取脚本项目状态成功'));
  } catch (error) {
    next(error);
  }
};

router.get('/script-library/:id/project-summaries', listScriptStatuses(true));
router.get('/script-library/:id/projects', listScriptStatuses(false));

router.post('/script-library', async (req, res, next) => {
  try {
    const { name, description, category, scriptContent, scriptVariables, defaultInjectPosition, defaultEnabled } = req.body;
    const script = await scriptLibraryService.createScript({
      name,
      description,
      category,
      scriptContent,
      scriptVariables,
      defaultInjectPosition,
      defaultEnabled,
    });
    res.json(successResponse(script, '创建脚本成功'));
  } catch (error) {
    next(error);
  }
});

router.put('/script-library/:id', async (req, res, next) => {
  try {
    const { name, description, category, scriptContent, scriptVariables, defaultInjectPosition, defaultEnabled } = req.body;
    const script = await scriptLibraryService.updateScript(Number(req.params.id), {
      name,
      description,
      category,
      scriptContent,
      scriptVariables,
      defaultInjectPosition,
      defaultEnabled,
    });
    if (!script) {
      res.status(404).json({ code: 404, message: '脚本不存在', data: null });
      return;
    }
    res.json(successResponse(script, '更新脚本成功'));
  } catch (error) {
    next(error);
  }
});

router.delete('/script-library/:id', async (req, res, next) => {
  try {
    await scriptConfigService.removeScriptConfigsByScriptId(Number(req.params.id));
    const success = await scriptLibraryService.deleteScript(Number(req.params.id));
    if (!success) {
      res.status(404).json({ code: 404, message: '脚本不存在', data: null });
      return;
    }
    res.json(successResponse(null, '删除脚本成功'));
  } catch (error) {
    next(error);
  }
});

// 项目脚本配置相关接口
router.get('/releases/projects/:project/script-configs/:scriptId', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'private, no-store');
    const scriptId = Number(req.params.scriptId);
    if (!/^[1-9]\d*$/.test(req.params.scriptId) || !Number.isSafeInteger(scriptId)) {
      res.status(400).json(errorResponse('无效的脚本 ID', 400));
      return;
    }
    const result = await scriptConfigService.getResolvedProjectScripts(req.params.project);
    res.json(successResponse(result.filter(item => item.scriptId === scriptId), '获取项目脚本配置成功'));
  } catch (error) {
    next(error);
  }
});

router.get('/releases/projects/:project/scripts', async (req, res, next) => {
  try {
    res.set('Cache-Control', 'private, no-store');
    const result = await scriptConfigService.getResolvedProjectScripts(req.params.project);
    res.json(successResponse(result, '获取项目脚本配置成功'));
  } catch (error) {
    next(error);
  }
});

router.post('/releases/projects/:project/scripts', async (req, res, next) => {
  try {
    const { scriptId, customInjectPosition, enabled, variableValues } = req.body;
    const config = await scriptConfigService.addScriptToProject(req.params.project, {
      scriptId,
      customInjectPosition,
      enabled,
      variableValues,
    });
    res.json(successResponse(config, '添加脚本到项目成功'));
  } catch (error) {
    next(error);
  }
});

router.put('/releases/projects/:project/scripts/:id', async (req, res, next) => {
  try {
    const { enabled, customInjectPosition, variableValues } = req.body;
    const config = await scriptConfigService.updateProjectScript(
      req.params.project,
      Number(req.params.id),
      { enabled, customInjectPosition, variableValues }
    );
    if (!config) {
      res.status(404).json({ code: 404, message: '项目脚本配置不存在', data: null });
      return;
    }
    res.json(successResponse(config, '更新项目脚本配置成功'));
  } catch (error) {
    next(error);
  }
});

router.delete('/releases/projects/:project/scripts/:id', async (req, res, next) => {
  try {
    const success = await scriptConfigService.removeScriptFromProject(
      req.params.project,
      Number(req.params.id)
    );
    if (!success) {
      res.status(404).json({ code: 404, message: '项目脚本配置不存在', data: null });
      return;
    }
    res.json(successResponse(null, '移除项目脚本成功'));
  } catch (error) {
    next(error);
  }
});

router.post('/releases/projects/:project/builds/rollback-previous', async (req, res, next) => {
  const id = req.body?.expectedCurrentBuildId;
  if (!Number.isSafeInteger(id) || id <= 0) {
    res.status(400).json(errorResponse('请提供当前线上构建 ID。', 400));
    return;
  }
  try {
    const release = await releaseService.rollbackPrevious(req.params.project, id);
    res.json(successResponse(release, '已回滚至上次上线版本'));
  } catch (error) {
    next(error);
  }
});

router.post('/releases/projects/:project/builds/:id/activate', async (req, res, next) => {
  // Legacy clients send no body or {}. Never downgrade a malformed
  // confirmation to an unconditional activation.
  const hasBody = Number(req.get('content-length')) > 0 || !!req.get('transfer-encoding');
  const body = req.body ?? {};
  const fields = Object.keys(body);
  const { expectedCurrentBuildId, expectedRevision } = body;
  const validCurrent = expectedCurrentBuildId === null || (Number.isSafeInteger(expectedCurrentBuildId) && expectedCurrentBuildId > 0);
  const validRevision = Number.isSafeInteger(expectedRevision) && expectedRevision >= 0 && expectedRevision <= 0xffff_ffff;
  if ((hasBody && !req.is('application/json')) || Array.isArray(body) ||
      (fields.length !== 0 && (fields.length !== 2 || !validCurrent || !validRevision))) {
    res.status(400).json(errorResponse('请提供有效的线上构建 ID 和发布策略版本。', 400));
    return;
  }
  try {
    const release = await releaseService.activateBuild(
      req.params.project,
      Number(req.params.id),
      fields.length ? { expectedCurrentBuildId, expectedRevision } : undefined,
    );
    res.json(successResponse(release, '切换当前版本成功'));
  } catch (error) {
    next(error);
  }
});

router.get('/releases/projects/:project/runtime', async (req, res, next) => {
  try {
    const runtimeConfig = await getRuntimeConfig(req.params.project);
    res.json(successResponse(runtimeConfig, '获取运行时发布配置成功'));
  } catch (error) {
    next(error);
  }
});

router.get('/releases/projects/:project/runtime-settings', async (req, res, next) => {
  try {
    const settings = await projectRuntimeConfigService.getResolvedConfig(req.params.project);
    res.json(successResponse(settings, '获取项目运行配置成功'));
  } catch (error) {
    next(error);
  }
});

router.put('/releases/projects/:project/runtime-settings', async (req, res, next) => {
  try {
    if (req.body.accessPolicy !== undefined) {
      if (!isProjectAccessPolicy(req.body.accessPolicy)) {
        return res.status(400).json({
          code: 400,
          message: 'accessPolicy 仅支持 public、passcode 或 offline',
          data: null,
        });
      }
      if (req.body.accessPolicy === 'passcode') {
        const project = req.params.project.trim().toLowerCase();
        if (!authGateService.isEnabled() || !authGateService.shouldProtectProject(project, { accessPolicy: 'passcode' })) {
          return res.status(400).json(errorResponse('请先启用站点口令。auth 和 404 保留项目不支持口令访问。', 400));
        }
      }
      if (req.body.accessPolicy === 'offline' && req.params.project.trim().toLowerCase() === 'mofu') {
        return res.status(400).json({
          code: 400,
          message: 'Hachime 控制台不支持设为已下线',
          data: null,
        });
      }
    }
    const expectedCurrentBuildId = req.body.expectedCurrentBuildId;
    if (expectedCurrentBuildId !== undefined &&
        (!Number.isSafeInteger(expectedCurrentBuildId) || expectedCurrentBuildId < 1)) {
      return res.status(400).json(errorResponse('请核对预期线上版本标识。', 400));
    }
    const settings = await projectRuntimeConfigService.updateConfig(req.params.project, {
      routingMode: req.body.routingMode,
      indexFile: req.body.indexFile,
      assetPrefixes: req.body.assetPrefixes,
      accessPolicy: req.body.accessPolicy,
      displayName: req.body.displayName,
      description: req.body.description,
      analyticsConfig: req.body.analyticsConfig,
    }, expectedCurrentBuildId);
    res.json(successResponse(settings, '更新项目运行配置成功'));
  } catch (error) {
    next(error);
  }
});

router.get('/releases/projects/:project/index', async (req, res, next) => {
  try {
    const runtimeSettings = await projectRuntimeConfigService.getResolvedConfig(req.params.project);
    if (runtimeSettings.accessPolicy === 'offline') {
      renderOfflineHtml(res, req.params.project, runtimeSettings.displayName);
      return;
    }
    const runtimeConfig = addRuntimeSettings(await releaseService.getRuntimeConfig(req.params.project), runtimeSettings);

    if (!runtimeConfig?.indexUrl) {
      await renderFallbackHtml(res);
      return;
    }

    res.redirect(302, runtimeConfig.indexUrl);
  } catch (error) {
    next(error);
  }
});

router.get('/releases/runtime', async (req, res, next) => {
  let isolateRollout = true;
  try {
    const target = await resolveProject(req);
    if (!target) {
      res.set('Cache-Control', 'no-store').sendStatus(404);
      return;
    }
    const { project, version } = target;
    isolateRollout = version === undefined;
    const runtimeSettings = await projectRuntimeConfigService.getResolvedConfig(project);
    if (runtimeSettings.accessPolicy === 'offline') {
      res.setHeader('Cache-Control', 'no-store');
      res.status(503).json({
        code: 503,
        message: '该站点已下线',
        data: null,
      });
      return;
    }
    const isProtected = authGateService.shouldProtectProject(project, runtimeSettings);
    if (rejectCrossOriginRead(req, res, isProtected)) return;
    if (isProtected && !authGateService.hasAuthCookie(req.headers.cookie)) {
      rejectProjectRequest(req, res);
      return;
    }
    const selection = await selectRuntimeConfig(req, project, version, 'runtime', runtimeSettings);
    isolateRollout = selection.cacheIsolation;
    const runtimeConfig = selection.runtimeConfig;
    applyRolloutCacheHeaders(res, selection.cacheIsolation, 'runtime');
    if (isProtected) applyProjectHtmlCacheHeaders(res, project, runtimeSettings, selection.cacheIsolation);

    if (!runtimeConfig) {
      applyErrorCacheHeaders(res, selection.cacheIsolation);
      res.status(404).json({
        code: 404,
        message: '当前子域名没有对应的发布项目',
        data: null,
      });
      return;
    }

    applyRolloutCookie(res, selection.cookieAction);
    // Intentionally project the public contract. The build row, storage
    // internals and metadata from CI belong to authenticated operators.
    res.json(successResponse({
      project: runtimeConfig.project,
      version: runtimeConfig.version,
      versionLabel: runtimeConfig.versionLabel,
      previewId: runtimeConfig.previewId,
      status: runtimeConfig.status,
      isCurrent: runtimeConfig.isCurrent,
      liveDomain: runtimeConfig.liveDomain,
      liveUrl: runtimeConfig.liveUrl,
      routingMode: runtimeConfig.routingMode,
      indexFile: runtimeConfig.indexFile,
      assetPrefixes: runtimeConfig.assetPrefixes,
    }, '获取运行时发布配置成功'));
  } catch (error) {
    applyErrorCacheHeaders(res, isolateRollout);
    next(error);
  }
});

router.get('/releases/index', async (req, res) => {
  let isolateRollout = true;
  try {
    const target = await resolveProject(req);
    if (!target) {
      res.set('Cache-Control', 'no-store').sendStatus(404);
      return;
    }
    const { project, version } = target;
    isolateRollout = version === undefined;
    const runtimeSettings = await projectRuntimeConfigService.getResolvedConfig(project);
    if (runtimeSettings.accessPolicy === 'offline') {
      renderOfflineHtml(res, project, runtimeSettings.displayName);
      return;
    }
    const isDocumentNavigation = isDocumentNavigationRequest(req);
    if (rejectCrossOriginRead(req, res, authGateService.shouldProtectProject(project, runtimeSettings))) return;
    if (maybeRedirectToAuth(req, project, runtimeSettings, true)) {
      await renderAuthGateHtml(req, res, project);
      return;
    }

    const selection = await selectRuntimeConfig(
      req,
      project,
      version,
      'html',
      runtimeSettings,
    );
    isolateRollout = selection.cacheIsolation;
    const runtimeConfig = selection.runtimeConfig;

    if (!runtimeConfig?.indexUrl) {
      if (candidateHtmlMustFailClosed(selection, isDocumentNavigation)) {
        sendRolloutFetchError(res, selection.cacheIsolation);
        return;
      }
      applyRolloutCookie(res, rolloutFallbackCookieAction(selection));
      await renderFallbackHtml(res, selection.cacheIsolation);
      return;
    }

    try {
      const htmlResult = await fetchHtmlWithStableFallback(
        selection,
        isDocumentNavigation,
        (selectedRuntime, variant) => fetchProjectHtml(project, selectedRuntime, {
          debug: res.locals.previewDebug,
          rolloutVariant: res.locals.isPreview || version !== undefined ? 'preview' : variant,
          config: runtimeSettings.analyticsConfig,
        }),
      );
      if (!htmlResult.htmlContent || !htmlResult.runtimeConfig) {
        applyRolloutCookie(res, rolloutFallbackCookieAction(selection));
        await renderFallbackHtml(res, selection.cacheIsolation);
        return;
      }

      applyRuntimeHeaders(res, buildRuntimeMetaPayload(project, htmlResult.runtimeConfig, res.locals.isPreview));
      applyProjectHtmlCacheHeaders(
        res,
        project,
        runtimeSettings,
        selection.cacheIsolation,
      );
      applyRolloutCookie(res, htmlResult.cookieAction);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      res.send(htmlResult.htmlContent);
    } catch (error) {
      if (candidateHtmlMustFailClosed(selection, isDocumentNavigation)) {
        sendRolloutFetchError(res, selection.cacheIsolation, error);
        return;
      }
      applyRolloutCookie(res, rolloutFallbackCookieAction(selection));
      await renderFallbackHtml(res, selection.cacheIsolation);
    }
  } catch {
    await renderFallbackHtml(res, isolateRollout);
  }
});

// 兜底：按项目路由模式决定回入口还是回静态资源
router.get('/*', async (req, res, next) => {
  let routeState: {
    project: string;
    runtimeSettings: ResolvedRuntimeSettings;
    selection: ResolvedRolloutSelection;
  } | null = null;
  let explicitVersion = false;

  try {
    if (res.locals.gatewayTarget === null || req.path.startsWith('/api/') || req.path.startsWith('/releases/')) {
      return next();
    }

    const target = await resolveProject(req);
    if (!target) {
      res.set('Cache-Control', 'no-store').sendStatus(404);
      return;
    }
    const { project, version } = target;
    explicitVersion = version !== undefined;
    const runtimeSettings = await projectRuntimeConfigService.getResolvedConfig(project);
    const isDocumentNavigation = isDocumentNavigationRequest(req);
    const servesProjectHtml = willServeProjectHtml(req.path, runtimeSettings);
    const explicitHistoryHtml = (runtimeSettings.routingMode === 'history' ||
      (res.locals.previewDebug && runtimeSettings.routingMode === 'hash')) && isHtmlDocumentPath(req.path);
    if (runtimeSettings.accessPolicy === 'offline') {
      res.setHeader('Cache-Control', 'no-store');
      if (servesProjectHtml && prefersHtml(req)) {
        renderOfflineHtml(res, project, runtimeSettings.displayName);
      } else {
        res.status(503).send('Service Unavailable');
      }
      return;
    }
    const isProtected = authGateService.shouldProtectProject(project, runtimeSettings);
    if (rejectCrossOriginRead(req, res, isProtected)) return;
    if (isProtected && !authGateService.hasAuthCookie(req.headers.cookie)) {
      if (servesProjectHtml && prefersHtml(req)) {
        await renderAuthGateHtml(req, res, project);
      } else {
        rejectProjectRequest(req, res);
      }
      return;
    }

    const selection = await selectRuntimeConfig(
      req,
      project,
      version,
      servesProjectHtml ? 'html' : 'asset',
      runtimeSettings,
    );
    routeState = { project, runtimeSettings, selection };
    const runtimeConfig = selection.runtimeConfig;

    if (!runtimeConfig?.publicUrl) {
      if (explicitHistoryHtml) {
        sendRolloutFetchError(res, selection.cacheIsolation);
        return;
      }
      if (servesProjectHtml) {
        if (candidateHtmlMustFailClosed(selection, isDocumentNavigation)) {
          sendRolloutFetchError(res, selection.cacheIsolation);
          return;
        }
        applyRolloutCookie(res, rolloutFallbackCookieAction(selection));
        await renderFallbackHtml(res, selection.cacheIsolation);
        return;
      }

      applyErrorCacheHeaders(res, selection.cacheIsolation);
      return res.sendStatus(404);
    }

    if (shouldServeSpaEntry(req.path, runtimeSettings)) {
      const htmlResult = await fetchHtmlWithStableFallback(
        selection,
        isDocumentNavigation,
        (selectedRuntime, variant) => fetchProjectHtml(project, selectedRuntime, {
          debug: res.locals.previewDebug,
          rolloutVariant: res.locals.isPreview || explicitVersion ? 'preview' : variant,
          config: runtimeSettings.analyticsConfig,
        }),
      );
      if (!htmlResult.htmlContent || !htmlResult.runtimeConfig) {
        applyRolloutCookie(res, rolloutFallbackCookieAction(selection));
        await renderFallbackHtml(res, selection.cacheIsolation);
        return;
      }

      applyRuntimeHeaders(res, buildRuntimeMetaPayload(project, htmlResult.runtimeConfig, res.locals.isPreview));
      applyProjectHtmlCacheHeaders(
        res,
        project,
        runtimeSettings,
        selection.cacheIsolation,
      );
      applyRolloutCookie(res, htmlResult.cookieAction);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.send(htmlResult.htmlContent);
    }

    const candidatePaths =
      !isAssetLikePath(req.path, runtimeSettings) && runtimeSettings.routingMode === 'static'
        ? buildStaticAssetCandidates(req.path, runtimeConfig)
        : [req.path.replace(/^\/+/, '')];

    const shouldInjectFileHtml = explicitHistoryHtml || (
      runtimeSettings.routingMode === 'static' &&
      candidatePaths.some((candidatePath) => candidatePath.endsWith('.html'))
    );

    if (shouldInjectFileHtml) {
      const htmlResult = await fetchHtmlWithStableFallback(
        selection,
        isDocumentNavigation,
        (selectedRuntime, variant) => fetchReleaseHtml(project, selectedRuntime, candidatePaths, {
          debug: res.locals.previewDebug,
          rolloutVariant: res.locals.isPreview || explicitVersion ? 'preview' : variant,
          config: runtimeSettings.analyticsConfig,
        }),
      );
      if (!htmlResult.htmlContent || !htmlResult.runtimeConfig) {
        if (explicitHistoryHtml) {
          sendRolloutFetchError(res, selection.cacheIsolation);
          return;
        }
        applyRolloutCookie(res, rolloutFallbackCookieAction(selection));
        await renderFallbackHtml(res, selection.cacheIsolation);
        return;
      }

      applyRuntimeHeaders(res, buildRuntimeMetaPayload(project, htmlResult.runtimeConfig, res.locals.isPreview));
      if (explicitHistoryHtml && explicitVersion && !authGateService.shouldProtectProject(project, runtimeSettings)) {
        // These files were already immutable at an explicit version address before injection.
        applyRolloutCacheHeaders(res, selection.cacheIsolation, 'asset');
      } else {
        applyProjectHtmlCacheHeaders(res, project, runtimeSettings, selection.cacheIsolation);
      }
      applyRolloutCookie(res, htmlResult.cookieAction);
      res.setHeader('Content-Type', 'text/html; charset=utf-8');
      return res.send(htmlResult.htmlContent);
    }

    const { response, assetPath, webm, range } = await fetchReleaseAssetStream(runtimeConfig, candidatePaths, req);

    if (webm) {
      if (response.status === 416) {
        response.data?.destroy?.();
        applyErrorCacheHeaders(res, true);
        const contentRange = response.headers['content-range'];
        if (typeof contentRange === 'string' && /^bytes \*\/\d+$/.test(contentRange)) {
          res.setHeader('Content-Range', contentRange);
        }
        res.status(416).end();
        return;
      }
      const partial = response.status === 206;
      const length = response.headers['content-length']?.toString();
      if (partial && !validPartialRange(range, String(response.headers['content-range']), length)) {
        response.data.destroy();
        applyErrorCacheHeaders(res, true);
        res.sendStatus(502);
        return;
      }
      if (partial) res.status(206);
      if (length && /^\d+$/.test(length)) res.setHeader('Content-Length', length);
    }

    const privateAsset = isProtected || res.locals.isPreview || res.locals.requiresOidc?.(project);
    Object.entries(response.headers).forEach(([key, value]) => {
      if (webm && key.toLowerCase() === 'content-range' && response.status !== 206) return;
      // No upstream cookies, storage metadata or CORS overrides on protected responses.
      if (privateAsset && !PRIVATE_ASSET_HEADERS.has(key.toLowerCase())) return;
      if (key.toLowerCase() === 'vary') {
        if (value) res.vary(String(value));
        return;
      }
      // Axios 会自动解压 gzip/br 等编码后的响应体。
      // 这时上游的 content-length 已经不再代表当前透传给浏览器的字节数，
      // 如果继续原样转发，浏览器会按错误长度提前截断 JS/CSS 资源。
      if (key !== 'content-encoding' && key !== 'transfer-encoding' && key !== 'content-length') {
        res.setHeader(key, value as string);
      }
    });

    const fallback = assetContentTypeFallback(decodeURIComponent(assetPath), res.getHeader('Content-Type'));
    if (fallback) res.setHeader('Content-Type', fallback);
    applyRolloutCacheHeaders(res, selection.cacheIsolation, 'asset');
    // Stable document URLs can outlive a release. Keep crawler files fresh as well
    // as HTML, without shortening explicitly versioned assets or media caching.
    const stableDocument = !explicitVersion && (
      isHtmlDocumentPath(req.path)
      || isCrawlerDocumentPath(req.path)
      || /^(?:text\/html|application\/xhtml\+xml)(?:\s*;|\s*$)/i.test(String(response.headers['content-type'] || '').trim())
    );
    if (stableDocument || authGateService.shouldProtectProject(project, runtimeSettings)) {
      applyProjectHtmlCacheHeaders(res, project, runtimeSettings, selection.cacheIsolation);
    } else if (!explicitVersion && !selection.cacheIsolation && !isFingerprintPath(req.path)) {
      // A stable URL may serve different bytes after activation or rollback.
      res.setHeader('Cache-Control', 'public, no-cache');
    }
    if (webm && req.method === 'HEAD') {
      response.data.destroy();
      res.end();
      return;
    }
    if (webm) res.once('close', () => response.data.destroy());
    response.data.on('error', () => {
      if (!res.headersSent) {
        res.removeHeader('Content-Length');
        res.removeHeader('Content-Range');
        applyErrorCacheHeaders(res, selection.cacheIsolation);
        res.sendStatus(502);
      } else {
        res.destroy();
      }
    });
    response.data.pipe(res);
  } catch (error) {
    if (error instanceof UploadUrlValidationError || error instanceof URIError) {
      applyErrorCacheHeaders(res, true);
      res.sendStatus(404);
      return;
    }
    if (routeState) {
      try {
        const { project, runtimeSettings, selection } = routeState;

        if (shouldFallbackAssetMissToSpa(req, runtimeSettings, error)) {
          const htmlResult = await fetchHtmlWithStableFallback(
            selection,
            true,
            (selectedRuntime, variant) => fetchProjectHtml(project, selectedRuntime, {
              debug: res.locals.previewDebug,
              rolloutVariant: res.locals.isPreview || explicitVersion ? 'preview' : variant,
              config: runtimeSettings.analyticsConfig,
            }),
          );
          if (htmlResult.htmlContent && htmlResult.runtimeConfig) {
            applyRuntimeHeaders(res, buildRuntimeMetaPayload(project, htmlResult.runtimeConfig, res.locals.isPreview));
            applyProjectHtmlCacheHeaders(
              res,
              project,
              runtimeSettings,
              selection.cacheIsolation,
            );
            applyRolloutCookie(res, htmlResult.cookieAction);
            res.setHeader('Content-Type', 'text/html; charset=utf-8');
            res.send(htmlResult.htmlContent);
            return;
          }
        }
      } catch {
        // Ignore fallback resolution failures and continue with the default handling below.
      }
    }

    const isolateRollout = routeState?.selection.cacheIsolation ?? !explicitVersion;
    if (routeState && isAssetLikePath(req.path, routeState.runtimeSettings)) {
      applyErrorCacheHeaders(res, isolateRollout);
      if (axios.isAxiosError(error) && error.response?.status) {
        res.sendStatus(error.response.status);
        return;
      }
      res.sendStatus(404);
      return;
    }

    if (routeState && candidateHtmlMustFailClosed(
      routeState.selection,
      isDocumentNavigationRequest(req),
    )) {
      sendRolloutFetchError(res, isolateRollout, error);
      return;
    }

    if (prefersHtml(req)) {
      if (routeState) {
        applyRolloutCookie(res, rolloutFallbackCookieAction(routeState.selection));
      }
      await renderFallbackHtml(res, isolateRollout);
      return;
    }

    applyErrorCacheHeaders(res, isolateRollout);
    if (axios.isAxiosError(error) && error.response?.status) {
      res.sendStatus(error.response.status);
      return;
    }

    res.sendStatus(404);
  }
});

export default router;
