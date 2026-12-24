import { randomBytes } from 'node:crypto';
import { Router, type RequestHandler, type Response } from 'express';
import { getEnvironment } from '../config/env';
import {
  buildDomainUrl,
  buildProjectDomain,
  buildVersionDomain,
  getReleaseRootDomain,
} from '../config/release';
import { domainBindingService } from '../services/domain-binding.service';
import { releaseService } from '../services/release.service';
import { projectRuntimeConfigService } from '../services/project-runtime-config.service';
import { getEnvironmentKey } from '../services/project-environment.service';
import { createAuthVerifyRateLimiter } from '../middleware/auth-verify-rate-limit';
import { extractHostname, isReservedPreviewLabel, resolveProjectFromHost } from '../utils/project';
import { errorResponse, successResponse } from '../utils/response';
import {
  environmentAudience,
  issueGrant,
  redeemGrant,
  revokeGrants,
  validSession,
  versionAudience,
} from '../services/preview-grant.service';

const exchangePath = '/__hachime/access';
const limit = createAuthVerifyRateLimiter({ maxAttempts: 30, windowMs: 60000 });
type Target = { project: string; version?: number; audience?: string };

async function resolveTarget(host: string): Promise<Target | null> {
  const root = getReleaseRootDomain();
  const parsed = root ? resolveProjectFromHost(host, root) : null;
  if (parsed?.version !== undefined) {
    const old = await releaseService.findVersionTarget(parsed.project, parsed.version);
    if (!old || old.legacyPreview !== true || (await getEnvironmentKey(parsed.project))) return null;
    return parsed;
  }
  const bound = await domainBindingService.resolveProjectByHost(host);
  if (!bound && parsed && isReservedPreviewLabel(parsed.project)) {
    const preview = await releaseService.findPreviewTarget(parsed.project.slice(3));
    if (preview)
      return {
        project: preview.project,
        version: preview.version,
        audience: versionAudience(preview.previewId),
      };
  }
  const project = bound?.project || parsed?.project;
  if (!project || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(project)) return null;
  const key = await getEnvironmentKey(project);
  return key ? { project, audience: environmentAudience(key) } : { project };
}

export function protectResponse(res: Response) {
  res.set('X-Robots-Tag', 'noindex, nofollow, noarchive');
  res.set('Referrer-Policy', 'no-referrer');
  res.set('Cache-Control', 'private, no-store');
  res.vary('Cookie');
  // Public asset and HTML handlers may set long-lived caching later.
  const original = res.writeHead;
  res.writeHead = function (...args: unknown[]) {
    res.setHeader('Cache-Control', 'private, no-store');
    return Reflect.apply(original, res, args);
  } as typeof res.writeHead;
}

function exchangePage(res: Response) {
  const nonce = randomBytes(18).toString('base64url');
  res.set(
    'Content-Security-Policy',
    "default-src 'none'; base-uri 'none'; frame-ancestors 'none'; connect-src 'self'; script-src 'nonce-" +
      nonce +
      "'",
  );
  res.type('html')
    .send(`<!doctype html><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>Hachime</title>
  <p id="status">Hachime</p><script nonce="${nonce}">
  (async()=>{
    const token=location.hash.slice(1);
    history.replaceState(null,'',location.pathname);
    try {
      const result=await fetch(location.pathname,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({token}),redirect:'error',cache:'no-store'});
      if(result.status===204){location.replace('/');return}
    } catch {}
    document.getElementById('status').textContent=/^zh/i.test(navigator.language)?'链接已失效，请重新获取预览链接。':'This link is no longer valid. Request a new preview link.';
  })();</script>`);
}

// Run before all public project routes, including /api/v1/releases/index,
// /releases/runtime, assets and aliases. Never choose a project twice.
export const previewBoundary: RequestHandler = async (req, res, next) => {
  try {
    const env = getEnvironment();
    const host = extractHostname(req.headers.host);
    if (
      env.setupRequired ||
      !host ||
      host === new URL(env.adminOrigin).hostname ||
      host === getReleaseRootDomain() ||
      ['localhost', '127.0.0.1', '[::1]'].includes(host)
    ) {
      res.locals.gatewayTarget = null;
      // The admin origin must not double as an unguarded project route.
      if (!env.setupRequired && /^\/(?:api\/v1\/)?releases\/(?:index|runtime)\/?$/i.test(req.path)) {
        res.sendStatus(404);
        return;
      }
      next();
      return;
    }
    const target = await resolveTarget(host);
    if (!target) {
      res.set('Cache-Control', 'no-store').sendStatus(404);
      return;
    }
    res.locals.gatewayTarget = { project: target.project, version: target.version };
    res.locals.isPreview = Boolean(target.audience) || target.version !== undefined;
    res.locals.gatewayAudience = target.audience;
    const audience = target.audience;
    if (!audience) {
      if (target.version != null) protectResponse(res);
      next();
      return;
    }
    protectResponse(res);
    const local = host.endsWith('.localhost') && getReleaseRootDomain() === 'localhost';
    // The public gateway's CORS policy trusts some sibling sites. A
    // private preview must never inherit that credentialed access.
    res.removeHeader('Access-Control-Allow-Origin');
    res.removeHeader('Access-Control-Allow-Credentials');
    res.set('Cross-Origin-Resource-Policy', 'same-origin');
    const expected = (local ? 'http' : 'https') + '://' + req.headers.host;
    if (req.get('origin') && req.get('origin') !== expected) {
      res.sendStatus(403);
      return;
    }
    const cookie = local ? 'hachime_preview' : '__Host-hachime_preview';
    if (!local && !req.secure) {
      res.sendStatus(404);
      return;
    }
    if (req.path === exchangePath && req.method === 'GET') {
      exchangePage(res);
      return;
    }
    if (req.path === exchangePath && req.method === 'POST') {
      limit(req, res, () => {
        void (async () => {
          if (!req.is('application/json') || req.get('origin') !== expected) {
            res.sendStatus(403);
            return;
          }
          const session = await redeemGrant(req.body?.token, audience, host);
          if (!session) {
            res.sendStatus(404);
            return;
          }
          res.cookie(cookie, session.value, {
            httpOnly: true,
            secure: !local,
            sameSite: 'lax',
            path: '/',
            maxAge: session.maxAge,
          });
          res.status(204).end();
        })().catch(next);
      });
      return;
    }
    const values =
      req.headers.cookie
        ?.split(';')
        .map((c) => c.trim())
        .filter((c) => c.startsWith(cookie + '=')) ?? [];
    if (values.length !== 1 || !(await validSession(values[0].slice(cookie.length + 1), audience, host))) {
      if (req.method === 'GET' && req.get('Accept')?.includes('text/html')) {
        res.set('Content-Security-Policy', "default-src 'none'; base-uri 'none'; frame-ancestors 'none'");
        res
          .status(404)
          .type('text')
          .send(
            /^zh/i.test(req.get('Accept-Language') || '')
              ? '此页面暂时无法访问。请从控制台重新打开，或向分享者索取新链接。'
              : 'Page unavailable. Open it again from the console or ask for a new link.',
          );
      } else {
        res.sendStatus(404);
      }
      return;
    }
    next();
  } catch (error) {
    next(error);
  }
};

export function createPreviewRouter(
  allowedOrigin: (project: string, origin: string) => boolean = () => true,
) {
  const router = Router();
  router.all(
    '/admin/previews',
    createAuthVerifyRateLimiter({ maxAttempts: 60, windowMs: 60000 }),
    async (req, res, next) => {
      try {
        protectResponse(res);
        if (res.locals.controlPlaneRole !== 'admin' || res.locals.adminAuthRequired !== true) {
          res.sendStatus(403);
          return;
        }
        const { project, version, mode } = req.body ?? {};
        const revoke = req.method === 'DELETE';
        if (!revoke && req.method !== 'POST') {
          res.sendStatus(405);
          return;
        }
        if (
          typeof project !== 'string' ||
          !/^[a-z0-9][a-z0-9-]{0,62}$/.test(project) ||
          (version !== null && (!Number.isSafeInteger(version) || version < 1)) ||
          (!revoke && mode !== 'private' && mode !== 'share') ||
          Object.keys(req.body).some((k) => !['project', 'version', 'mode'].includes(k))
        ) {
          res.status(400).json(errorResponse('请核对项目、版本与访问方式', 400));
          return;
        }
        const build = version === null ? null : await releaseService.findVersionTarget(project, version);
        const key = version === null ? await getEnvironmentKey(project) : null;
        const audience = key
          ? environmentAudience(key)
          : build?.previewId
            ? versionAudience(build.previewId)
            : null;
        if (!audience) {
          res.sendStatus(404);
          return;
        }
        if (revoke) {
          await revokeGrants(audience);
          res.json(successResponse({ revoked: true }));
          return;
        }
        const config = await projectRuntimeConfigService.getResolvedConfig(project);
        if (config.accessPolicy === 'offline' || (key && !(await releaseService.getCurrentBuild(project)))) {
          res.sendStatus(409);
          return;
        }
        const domain = key
          ? buildProjectDomain(project)
          : buildVersionDomain(project, version, build!.previewId);
        const origin = buildDomainUrl(domain);
        if (
          !domain ||
          !origin ||
          !allowedOrigin(project, origin) ||
          domain === new URL(getEnvironment().adminOrigin).hostname ||
          (await resolveTarget(domain))?.audience !== audience
        ) {
          res.sendStatus(409);
          return;
        }
        const grant = await issueGrant(audience, mode);
        res.json(
          successResponse({ url: origin + exchangePath + '#' + grant.token, expiresAt: grant.expiresAt }),
        );
      } catch (error) {
        next(error);
      }
    },
  );
  return router;
}
