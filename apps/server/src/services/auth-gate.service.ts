import type { CookieOptions } from 'express';
import { getReleaseRootDomain } from '../config/release';
import { authGateConfig } from '../config/auth-gate';
import type { ProjectRuntimeSettings } from '../config/project-runtime';
import {
  createSignedCookieValue,
  secureStringEquals,
  verifySignedCookieValue,
} from '../utils/signed-cookie';

function normalizeTarget(target: string) {
  return typeof target === 'string' ? target.trim() : '';
}

function normalizeHost(host?: string | null) {
  return String(host || '')
    .replace(/:\d+$/, '')
    .trim()
    .toLowerCase();
}

function isLocalHostname(hostname: string) {
  return hostname === 'localhost' || hostname === '127.0.0.1';
}

function deriveRootDomainFromHost(host: string) {
  const hostname = normalizeHost(host);
  if (!hostname || isLocalHostname(hostname)) {
    return '';
  }

  const rootDomain = normalizeHost(getReleaseRootDomain());
  // Custom domains use host-only cookies; never infer a public-suffix boundary.
  return rootDomain && rootDomain !== 'localhost' && (hostname === rootDomain || hostname.endsWith(`.${rootDomain}`))
    ? rootDomain
    : '';
}

function isAllowedRedirectHostname(hostname: string, host?: string | null) {
  const normalizedHostname = normalizeHost(hostname);
  if (!normalizedHostname) {
    return false;
  }

  if (isLocalHostname(normalizedHostname)) {
    return true;
  }

  if (normalizedHostname === normalizeHost(host)) return true;
  const rootDomain = deriveRootDomainFromHost(String(host || ''));
  if (!rootDomain) {
    return false;
  }

  return normalizedHostname === rootDomain || normalizedHostname.endsWith(`.${rootDomain}`);
}

function isAuthHostname(hostname: string, host?: string | null) {
  const normalizedHostname = normalizeHost(hostname);
  if (!normalizedHostname) {
    return false;
  }

  const rootDomain = deriveRootDomainFromHost(String(host || ''));
  if (!rootDomain) {
    return false;
  }

  return normalizedHostname === `${authGateConfig.authProject}.${rootDomain}`;
}

function buildRedirectTarget(target?: string | null, host?: string | null) {
  const normalized = target ? normalizeTarget(target) : '';
  if (!normalized) {
    return '';
  }

  if (normalized.startsWith('/')) {
    if (normalized.startsWith('//') || normalized.includes('\\') || /[\u0000-\u0020]/.test(normalized) || isAuthHostname(String(host || ''), host)) {
      return '';
    }

    return normalized;
  }

  try {
    const url = new URL(normalized);
    if (!['http:', 'https:'].includes(url.protocol)) {
      return '';
    }

    if (!isAllowedRedirectHostname(url.hostname, host)) {
      return '';
    }

    if (isAuthHostname(url.hostname, host)) {
      return '';
    }

    return url.toString();
  } catch {
    return '';
  }
}

function shouldUseSecureProtocol(hostname: string) {
  return !isLocalHostname(hostname) && !hostname.endsWith('.localhost');
}

function resolveCookieDomain(host?: string | null) {
  const rootDomain = deriveRootDomainFromHost(String(host || ''));
  if (!rootDomain) {
    return undefined;
  }

  return `.${rootDomain}`;
}

function buildCookieOptions(host?: string | null): CookieOptions {
  const normalizedHost = normalizeHost(host);
  const domain = resolveCookieDomain(host);

  return {
    ...(domain ? { domain } : {}),
    path: '/',
    httpOnly: true,
    maxAge: authGateConfig.cookieMaxAgeSeconds * 1000,
    sameSite: authGateConfig.cookieSameSite as CookieOptions['sameSite'],
    secure: authGateConfig.cookieSecure && shouldUseSecureProtocol(normalizedHost),
  };
}

function buildCookieClearOptions(host?: string | null): CookieOptions {
  const { maxAge, ...options } = buildCookieOptions(host);
  return options;
}

function parseCookies(cookieHeader?: string) {
  if (!cookieHeader) {
    return Object.create(null) as Record<string, string>;
  }

  return cookieHeader.split(';').reduce<Record<string, string>>((result, chunk) => {
    const [rawName, ...rest] = chunk.split('=');
    const name = rawName?.trim();
    if (!name) {
      return result;
    }

    if (Object.prototype.hasOwnProperty.call(result, name)) {
      result[name] = '';
      return result;
    }
    try {
      result[name] = decodeURIComponent(rest.join('=').trim());
    } catch {
      result[name] = '';
    }
    return result;
  }, Object.create(null) as Record<string, string>);
}

function shouldProtectProject(project?: string | null, runtimeSettings?: Pick<ProjectRuntimeSettings, 'accessPolicy'> | null) {
  const normalizedProject = project?.trim().toLowerCase();
  if (!normalizedProject) {
    return false;
  }

  if (authGateConfig.excludedProjects.includes(normalizedProject)) {
    return false;
  }

  return runtimeSettings?.accessPolicy === 'passcode';
}

export const authGateService = {
  isEnabled() {
    return authGateConfig.enabled;
  },

  verifyPassword(password?: string | null) {
    return Boolean(typeof password === 'string' && password && authGateConfig.password && secureStringEquals(password, authGateConfig.password));
  },

  buildRedirectTarget,

  buildSuccessPayload(redirect: string) {
    return {
      granted: true,
      redirect,
      cookieName: authGateConfig.cookieName,
      message: redirect ? '鉴权成功，正在返回目标页面。' : '鉴权成功。',
    };
  },

  getCookieName() {
    return authGateConfig.cookieName;
  },

  getCookieValue() {
    return createSignedCookieValue(
      authGateConfig.cookieSecret,
      authGateConfig.cookieMaxAgeSeconds,
    );
  },

  getAuthProject() {
    return authGateConfig.authProject;
  },

  getCookieOptions(host?: string | null) {
    return buildCookieOptions(host);
  },

  getCookieClearOptions(host?: string | null) {
    return buildCookieClearOptions(host);
  },

  getLegacyHostCookieClearOptions(host?: string | null): CookieOptions | null {
    const options = buildCookieClearOptions(host);
    // A previous host-scoped cookie can coexist with the shared root-domain cookie.
    // Never clear the root host itself: that would delete the newly issued session.
    if (!options.domain || normalizeHost(host) === options.domain.replace(/^\./, '')) return null;
    const { domain: _domain, ...hostOptions } = options;
    return hostOptions;
  },

  hasAuthCookie(cookieHeader?: string) {
    if (!authGateService.isEnabled()) return false;
    const cookies = parseCookies(cookieHeader);
    const cookieValue = cookies[authGateConfig.cookieName];
    return Boolean(
      cookieValue && verifySignedCookieValue(cookieValue, authGateConfig.cookieSecret),
    );
  },

  hasInvalidAuthCookie(cookieHeader?: string) {
    const cookies = parseCookies(cookieHeader);
    const cookieValue = cookies[authGateConfig.cookieName];
    return typeof cookieValue === 'string' && !verifySignedCookieValue(cookieValue, authGateConfig.cookieSecret);
  },

  shouldProtectProject,
};
