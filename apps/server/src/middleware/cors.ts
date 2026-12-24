import type { RequestHandler } from 'express';
import { classifyControlPlaneRequest } from './control-plane-auth';
import { errorResponse } from '../utils/response';

type CorsOptions = {
  adminOrigin: string;
  rootDomain: string | null;
  development: boolean;
  isBoundHost: (hostname: string) => Promise<boolean>;
};

export function createCorsMiddleware(options: CorsOptions): RequestHandler {
  return async (req, res, next) => {
    res.vary('Origin');
    const origin = req.headers.origin;
    let allowed = !origin;
    if (origin) {
      try {
        const url = new URL(origin);
        if (url.origin !== origin || !['http:', 'https:'].includes(url.protocol)) {
          throw new Error('Invalid origin');
        }
        const method = req.method === 'OPTIONS'
          ? String(req.headers['access-control-request-method'] || '')
          : req.method;
        if (classifyControlPlaneRequest(req.path, method)) {
          allowed = origin === options.adminOrigin;
        } else {
          const isLocal = ['localhost', '127.0.0.1'].includes(url.hostname);
          const sameOrigin = origin === `${req.protocol}://${req.headers.host}`;
          const root = options.rootDomain;
          allowed = sameOrigin || (options.development && isLocal)
            || (url.protocol === 'https:' && !url.port && Boolean(root)
              && (url.hostname === root || url.hostname.endsWith(`.${root}`)));
          // Bound custom domains remain supported without trusting a suffix inferred from Host.
          if (!allowed && url.protocol === 'https:' && !url.port) {
            allowed = await options.isBoundHost(url.hostname);
          }
        }
      } catch {
        allowed = false;
      }
    }
    if (!allowed || (!origin && req.headers['sec-fetch-site'] === 'cross-site'
      && !['GET', 'HEAD', 'OPTIONS'].includes(req.method))) {
      res.setHeader('Cache-Control', 'no-store');
      res.status(403).json(errorResponse('请求来源不被允许', 403));
      return;
    }
    if (origin) {
      res.setHeader('Access-Control-Allow-Origin', origin);
      res.setHeader('Access-Control-Allow-Credentials', 'true');
      res.setHeader('Access-Control-Allow-Headers', 'Content-Type, Authorization, X-Setup-Token, Cache-Control');
      res.setHeader('Access-Control-Allow-Methods', 'GET,POST,PUT,PATCH,DELETE,OPTIONS');
      res.setHeader('Access-Control-Max-Age', '600');
    }
    if (req.method === 'OPTIONS') {
      res.status(204).end();
      return;
    }
    next();
  };
}
