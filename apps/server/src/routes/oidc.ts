import * as oidc from 'openid-client';
import express, { type Request, type Response, type RequestHandler } from 'express';
import { randomBytes } from 'node:crypto';
import { createAuthVerifyRateLimiter } from '../middleware/auth-verify-rate-limit';
import { type Provider } from '../services/oidc-provider';
import { DEFAULT_GATE_BRAND, gateCsp, renderBrandedGate } from '../services/gate-brand';
import { getGateBrand } from '../services/gate-brand-settings';
import { extractHostname } from '../utils/project';
import { protectResponse } from './preview-access';

const prefix = '/__hachime/sso/';
const callback = prefix + 'callback';
const browserCookie = '__Host-hachime_oidc_pending';
const sessionCookie = '__Host-hachime_oidc';
const cookieOpts = { path: '/', httpOnly: true, secure: true } as const;
const random = () => randomBytes(32).toString('base64url');
const minute = 60000;
const originOf = (req: Request) => (req.secure ? 'https://' + req.headers.host : '');
type Session = { project: string; origin: string; audience?: string; end: number };
type Transaction = Session & { state: string; nonce: string; verifier: string; returnTo: string };

function cookie(req: Request, key: string) {
  const values =
    req.headers.cookie
      ?.split(';')
      .map((v) => v.trim())
      .filter((v) => v.startsWith(key + '=')) ?? [];
  if (values.length !== 1) return '';
  const value = values[0].slice(key.length + 1);
  return /^[A-Za-z0-9_-]{43}$/.test(value) ? value : '';
}
function safePath(input: unknown, origin: string) {
  if (
    typeof input !== 'string' ||
    !/^\/(?!\/)/.test(input) ||
    input.length > 2048 ||
    /[?#\\\x00-\x20]/.test(input)
  )
    return '/';
  const url = new URL(input, origin);
  if (
    url.origin !== origin ||
    url.pathname.startsWith('//') ||
    /^\/(?:api|__hachime)(?:\/|$)/i.test(url.pathname)
  )
    return '/';
  return url.pathname;
}
function secureResponse(res: Response) {
  protectResponse(res);
  res.removeHeader('Access-Control-Allow-Origin');
  res.removeHeader('Access-Control-Allow-Credentials');
  res.set('Cross-Origin-Resource-Policy', 'same-origin');
  res.set('X-Content-Type-Options', 'nosniff');
  res.set(
    'Content-Security-Policy',
    "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
  );
}
function errorPage(req: Request, res: Response, status: number) {
  const zh = /^zh/i.test(req.get('Accept-Language') || '');
  const retry = status === 503;
  res
    .status(status)
    .type('text')
    .send(
      zh
        ? retry
          ? '暂时无法验证组织账号，请返回原页重试。'
          : '登录已失效或账号无权访问，请返回原页重试。'
        : retry
          ? 'Sign-in is temporarily unavailable. Return to the site to retry.'
          : 'Sign-in expired or access denied. Return to the site to retry.',
    );
}

// Single-process by design. No ID/access tokens, claims or identity profiles
// are stored. A restart invalidates the transaction and session stores.
export function createOidcGateway(provider: NonNullable<Provider>) {
  const transactions = new Map<string, Transaction>();
  const sessions = new Map<string, Session>();
  const sweep = (store: Map<string, Session>) => {
    for (const [key, item] of store) if (item.end <= Date.now()) store.delete(key);
  };
  const limit = createAuthVerifyRateLimiter({ windowMs: minute, maxAttempts: 30 });
  const callbacks = express.Router();
  // form_post must be processed before generic CORS and SameSite=Lax preview
  // cookies. This route never serves project content. The destination rechecks
  // the preview grant, offline state, SSO and passcode independently.
  callbacks.post(
    callback,
    limit,
    express.urlencoded({ extended: false, limit: '12kb', parameterLimit: 16 }),
    async (req, res) => {
      secureResponse(res);
      const origin = originOf(req);
      const binding = cookie(req, browserCookie);
      const tx = transactions.get(binding);
      if (
        !tx ||
        tx.end <= Date.now() ||
        tx.origin !== origin ||
        req.get('Origin') !== provider.idpOrigin ||
        req.originalUrl !== callback ||
        !req.is('application/x-www-form-urlencoded') ||
        tx.state !== req.body?.state ||
        typeof req.body.code !== 'string' ||
        !req.body.code ||
        Object.values(req.body).some((v) => typeof v !== 'string') ||
        req.body.error !== undefined
      ) {
        errorPage(req, res, 403);
        return;
      }
      transactions.delete(binding);
      res.clearCookie(browserCookie, { ...cookieOpts, sameSite: 'none' });
      try {
        const form = new URLSearchParams(req.body);
        const result = await oidc.authorizationCodeGrant(
          provider.config,
          new globalThis.Request(origin + callback, {
            method: 'POST',
            body: form,
          }),
          {
            pkceCodeVerifier: tx.verifier,
            expectedNonce: tx.nonce,
            expectedState: tx.state,
            idTokenExpected: true,
          },
        );
        const claims = result.claims();
        const groups = provider.rules.get(tx.project)!.groups;
        if (
          !claims ||
          !claims.sub ||
          claims.iss !== provider.issuer ||
          claims.aud !== provider.clientId ||
          (claims.azp !== undefined && claims.azp !== provider.clientId) ||
          claims.iat > Date.now() / 1000 + 30 ||
          (groups &&
            (!Array.isArray(claims.groups) ||
              !claims.groups.every((g) => typeof g === 'string') ||
              !claims.groups.some((g) => groups.includes(g))))
        ) {
          errorPage(req, res, 403);
          return;
        }
        const end = Math.min(Date.now() + 30 * minute, claims.exp * 1000);
        sweep(sessions);
        if (sessions.size >= 10000 || !Number.isFinite(end) || end <= Date.now()) {
          errorPage(req, res, 503);
          return;
        }
        const session = random();
        sessions.delete(cookie(req, sessionCookie));
        sessions.set(session, { end, origin, project: tx.project, audience: tx.audience });
        res.cookie(sessionCookie, session, { ...cookieOpts, sameSite: 'lax', maxAge: end - Date.now() });
        res.redirect(303, origin + tx.returnTo);
      } catch {
        errorPage(req, res, 503);
      }
    },
  );
  const login: RequestHandler = async (req, res) => {
    const origin = originOf(req);
    const project: string = res.locals.gatewayTarget.project;
    sweep(transactions);
    if (transactions.size >= 2000) {
      errorPage(req, res, 503);
      return;
    }
    try {
      const state = oidc.randomState(),
        nonce = oidc.randomNonce(),
        verifier = oidc.randomPKCECodeVerifier();
      const url = oidc.buildAuthorizationUrl(provider.config, {
        scope: 'openid',
        response_type: 'code',
        response_mode: 'form_post',
        redirect_uri: origin + callback,
        state,
        nonce,
        code_challenge_method: 'S256',
        code_challenge: await oidc.calculatePKCECodeChallenge(verifier),
      });
      const binding = random();
      transactions.delete(cookie(req, browserCookie));
      transactions.set(binding, {
        state,
        nonce,
        verifier,
        origin,
        project,
        audience: res.locals.gatewayAudience,
        end: Date.now() + 5 * minute,
        returnTo: safePath(req.body?.returnTo, origin),
      });
      res.cookie(browserCookie, binding, { ...cookieOpts, sameSite: 'none', maxAge: 5 * minute });
      // A same-origin interstitial keeps form-action 'self' on the gate.
      const csp = random();
      res.set(
        'Content-Security-Policy',
        "default-src 'none'; frame-ancestors 'none'; base-uri 'none'; script-src 'nonce-" + csp + "'",
      );
      res
        .type('html')
        .send(
          '<!doctype html><meta charset="utf-8"><title>Hachime</title><script nonce="' +
            csp +
            '">location.replace(' +
            JSON.stringify(url.href).replace(/</g, '\\u003c') +
            ')</script>',
        );
    } catch {
      errorPage(req, res, 503);
    }
  };
  const guard: RequestHandler = async (req, res, next) => {
    // Shared auth/404 templates run on the requesting project's origin.
    // A session for that project never authorizes a separate template.
    res.locals.requiresOidc = (name: string) => provider.rules.has(name);
    const project: string | undefined = res.locals.gatewayTarget?.project;
    const policy = project && provider.rules.get(project);
    if (!project || !policy) {
      // A domain reassignment must not silently unprotect a registered origin.
      if (project && provider.registered.has('https://' + extractHostname(req.headers.host))) {
        secureResponse(res);
        res.sendStatus(403);
        return;
      }
      next();
      return;
    }
    secureResponse(res);
    const origin = originOf(req);
    if (res.locals.previewDebug || !policy.origins.includes(origin) || (req.get('Origin') && req.get('Origin') !== origin)) {
      res.sendStatus(403);
      return;
    }
    const id = cookie(req, sessionCookie);
    if (req.path === prefix + 'login' || req.path === prefix + 'logout') {
      if (
        req.method !== 'POST' ||
        req.get('Origin') !== origin ||
        !req.is('application/x-www-form-urlencoded')
      ) {
        res.sendStatus(403);
        return;
      }
      if (req.path === prefix + 'logout') {
        sessions.delete(id);
        transactions.delete(cookie(req, browserCookie));
        res.clearCookie(browserCookie, { ...cookieOpts, sameSite: 'none' });
        res.clearCookie(sessionCookie, { ...cookieOpts, sameSite: 'lax' });
        res.redirect(303, '/');
        return;
      }
      limit(req, res, () => {
        void login(req, res, next);
      });
      return;
    }
    const session = sessions.get(id);
    if (
      session &&
      session.end > Date.now() &&
      session.project === project &&
      session.origin === origin &&
      session.audience === res.locals.gatewayAudience
    ) {
      res.removeHeader('Content-Security-Policy');
      res.set('Referrer-Policy', 'same-origin');
      next();
      return;
    }
    if (
      req.method !== 'GET' ||
      !req.headers.accept?.includes('text/html') ||
      /^\/(?:api|__hachime)(?:\/|$)/i.test(req.path)
    ) {
      res.sendStatus(401);
      return;
    }
    try {
      const nonce = random();
      const brand = (await getGateBrand(project)) ?? DEFAULT_GATE_BRAND;
      res.set('Referrer-Policy', 'same-origin');
      res.set('Content-Security-Policy', gateCsp(nonce, 'sso'));
      res
        .status(401)
        .type('html')
        .send(renderBrandedGate(brand, nonce, 'sso'));
    } catch {
      errorPage(req, res, 503);
    }
  };
  return { callbacks, guard };
}
