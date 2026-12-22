import { createHash, timingSafeEqual } from 'node:crypto';
import type { NextFunction, Request, Response } from 'express';
import { errorResponse } from '../utils/response';

type ControlPlaneRole = 'admin' | 'release';
type ControlPlaneRequirement = ControlPlaneRole | 'deny';

type ControlPlaneAuthOptions = {
  adminToken: string;
  releaseToken: string;
  adminAuthEnabled?: boolean;
};

type ControlPlaneAuthOptionsInput = ControlPlaneAuthOptions | (() => ControlPlaneAuthOptions);

function matchesPathPrefix(pathname: string, prefix: string): boolean {
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

function normalizePathname(pathname: string): string {
  const withoutQuery = pathname.split('?', 1)[0]?.trim() || '/';
  const withLeadingSlash = withoutQuery.startsWith('/') ? withoutQuery : `/${withoutQuery}`;
  const withoutTrailingSlash = withLeadingSlash.length > 1
    ? withLeadingSlash.replace(/\/+$/, '')
    : withLeadingSlash;

  return withoutTrailingSlash.toLowerCase();
}

function stripApiPrefix(pathname: string): { apiPath: string; isApi: boolean } {
  if (pathname === '/api/v1') {
    return { apiPath: '/', isApi: true };
  }
  if (pathname.startsWith('/api/v1/')) {
    return { apiPath: pathname.slice('/api/v1'.length), isApi: true };
  }
  return { apiPath: pathname, isApi: false };
}

function isPublicApiPath(pathname: string, method: string): boolean {
  const upperMethod = method.toUpperCase();
  if (upperMethod === 'PUT' && /^\/releases\/builds\/[1-9]\d*\/local-upload$/.test(pathname)) {
    return true;
  }
  const publicMethods: Record<string, string[]> = {
    '/auth/verify': ['POST'],
    '/auth/session': ['GET', 'HEAD'],
    '/analytics/collect': ['POST'],
    '/integrations/github-release': ['POST'],
    '/setup/status': ['GET', 'HEAD'],
    '/setup/complete': ['POST'],
    '/health': ['GET', 'HEAD'],
    '/livez': ['GET', 'HEAD'],
    '/readyz': ['GET', 'HEAD'],
    '/releases/runtime': ['GET', 'HEAD'],
    '/releases/index': ['GET', 'HEAD'],
  };
  return publicMethods[pathname]?.includes(upperMethod) ?? false;
}

export function classifyControlPlaneRequest(pathname: string, method = 'GET'): ControlPlaneRequirement | null {
  // Express routes are case-insensitive by default. Authentication must classify
  // the same canonical path that the router will accept, including trailing slashes.
  const { apiPath, isApi } = stripApiPrefix(normalizePathname(pathname));

  if (isApi) {
    if (isPublicApiPath(apiPath, method)) {
      return null;
    }
    if (apiPath === '/ci/live-logs') {
      return 'release';
    }
    if (matchesPathPrefix(apiPath, '/releases/builds')) {
      return 'release';
    }
    return 'admin';
  }

  // The console's exact SPA entry shares this namespace with the analytics API.
  // Only document reads fall through to the hosted-site router and its passcode gate.
  if (apiPath === '/analytics' && ['GET', 'HEAD'].includes(method.toUpperCase())) return null;

  if (
    matchesPathPrefix(apiPath, '/releases/builds') ||
    matchesPathPrefix(apiPath, '/releases/projects') ||
    matchesPathPrefix(apiPath, '/script-library') ||
    matchesPathPrefix(apiPath, '/ci') ||
    matchesPathPrefix(apiPath, '/bootstrap') ||
    matchesPathPrefix(apiPath, '/integrations') ||
    matchesPathPrefix(apiPath, '/admin') ||
    matchesPathPrefix(apiPath, '/analytics') ||
    matchesPathPrefix(apiPath, '/auth/session')
  ) {
    return 'deny';
  }

  return null;
}

function parseBearerToken(header?: string): string | null {
  const match = header?.match(/^Bearer\s+([^\s]+)$/i);
  return match?.[1] || null;
}

function secureTokenEquals(provided: string, expected: string): boolean {
  const providedDigest = createHash('sha256').update(provided).digest();
  const expectedDigest = createHash('sha256').update(expected).digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}

export function createControlPlaneAuth(optionsInput: ControlPlaneAuthOptionsInput) {
  return (req: Request, res: Response, next: NextFunction): void => {
    const options = typeof optionsInput === 'function' ? optionsInput() : optionsInput;
    const requiredRole = classifyControlPlaneRequest(req.path, req.method);
    if (!requiredRole) {
      next();
      return;
    }

    if (requiredRole === 'deny') {
      res.status(404).json(errorResponse('接口不存在', 404));
      return;
    }

    if (requiredRole === 'admin' && options.adminAuthEnabled === false) {
      res.locals.controlPlaneRole = 'admin';
      res.locals.adminAuthRequired = false;
      next();
      return;
    }

    // Credentials and failures must never be cached by shared proxies.
    res.setHeader('Cache-Control', 'no-store');
    res.vary('Authorization');
    const providedToken = parseBearerToken(req.headers.authorization);
    const expectedToken = requiredRole === 'admin' ? options.adminToken : options.releaseToken;
    if (!expectedToken || !providedToken || !secureTokenEquals(providedToken, expectedToken)) {
      const otherToken = requiredRole === 'admin' ? options.releaseToken : options.adminToken;
      if (otherToken && providedToken && secureTokenEquals(providedToken, otherToken)) {
        res.status(403).json(errorResponse('凭据没有此接口的访问权限', 403));
        return;
      }
      res.setHeader('WWW-Authenticate', 'Bearer');
      res.status(401).json(errorResponse('未授权', 401));
      return;
    }

    res.locals.controlPlaneRole = requiredRole;
    if (requiredRole === 'admin') {
      res.locals.adminAuthRequired = true;
    }
    next();
  };
}
