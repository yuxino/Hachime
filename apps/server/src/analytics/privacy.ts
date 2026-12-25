import { isIP } from 'node:net';
import { normalizeAnalyticsAppReferrer } from './source';

/** Duplicate cookie names can exist at different paths; any explicit pause wins. */
export function analyticsCollectionPaused(cookie: unknown): boolean {
  return typeof cookie === 'string' && cookie.split(';').some(part => part.trim() === 'mofu_analytics_paused_v1=1');
}

/** Accept only UUIDv4-shaped browser identities; the tracker uses secure randomness. */
export function normalizeAnalyticsVisitorId(input: unknown): string | null {
  return typeof input === 'string' && input.length === 36 && /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(input)
    ? input.toLowerCase() : null;
}

/** Static labels only: no URLs, email addresses, payload properties or arbitrary text. */
export function normalizeAnalyticsEventName(input: unknown): string | null {
  return typeof input === 'string' && input.trim() === input && /^[\p{L}\p{N}][\p{L}\p{N} _.-]{0,49}$/u.test(input) ? input : null;
}

/** Shared by the server and injected tracker: never retain query strings or fragments. */
export function normalizeAnalyticsPath(input: unknown, publicPaths: readonly string[] = []): string | null {
  if (typeof input !== 'string' || input.length > 2048 || !input.startsWith('/') || input.startsWith('//')) return null;
  const path = input.split(/[?#]/, 1)[0];
  const publicPath = path.replace(/\/+$/, '') || '/';
  if (publicPaths.includes(publicPath)) return publicPath;
  let redactNext = false;
  const segments = path.split('/').filter(Boolean).slice(0, 12).map((segment) => {
    let value: string;
    try { value = decodeURIComponent(segment); } catch { return ':id'; }
    const sensitive = redactNext;
    redactNext = /^(users?|accounts?|profiles?|emails?|tokens?|invite|reset|verify|auth|oauth|session|secret|password|recover|reset-password|magic-link)$/i.test(value);
    // Dynamic IDs, emails, encoded separators and long/opaque values collapse together.
    if (sensitive || value.length > 32 || !/^[a-z][a-z_-]*(?:\.html)?$/i.test(value)) return ':id';
    return value;
  });
  return `/${segments.join('/')}`.slice(0, 200);
}

/** Serialize these helpers verbatim into the client. Keep them independent of Node APIs. */
export function redactAnalyticsPath(path: string): string {
  let hideNext = false;
  return path.split(/[?#]/, 1)[0].split('/').map(part => {
    if (!part) return '';
    let decoded: string;
    try { decoded = decodeURIComponent(part); } catch { hideNext = true; return ':id'; }
    const sensitive = hideNext;
    hideNext = /^(users?|accounts?|profiles?|emails?|tokens?|invite|reset|verify|auth|oauth|session|secret|password|recover|reset-password|magic-link)$/i.test(decoded);
    if (sensitive || /[@/?#\\\u0000-\u001f]|%[a-f\d]{2}|[a-z\d_-]{32,}/i.test(decoded)
      || /^\d{5,}$/.test(decoded) || /^[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}$/i.test(decoded)) return ':id';
    return part;
  }).join('/');
}

export function sanitizeErrorMessage(raw: string): string {
  return raw.slice(0, 2048)
    .replace(/[\u0000-\u001f\u007f]+/g, ' ')
    .replace(/\bhttps?:\/\/[^\s"'<>]+/gi, match => {
      try {
        const url = new URL(match);
        return url.protocol + '//' + url.hostname + redactAnalyticsPath(url.pathname);
      } catch { return '[url]'; }
    })
    .replace(/(^|\s)(\/[^\s"'<>]+)/g, (_, space, path) => space + redactAnalyticsPath(path))
    .replace(/\b(?:bearer\s+|(?:token|api[-_]?key|authorization|password|secret|code|session|access_token|refresh_token)\s*[:=]\s*(?:bearer\s+)?)[^\s&,;]+/gi, '[redacted]')
    .replace(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, '[email]')
    .replace(/\b[A-Za-z0-9_-]{32,}\b/g, '[redacted]')
    .trim().slice(0, 240);
}

export function sanitizeErrorSource(raw: unknown): string | undefined {
  if (typeof raw !== 'string' || !raw.trim()) return undefined;
  const trimmed = raw.trim();
  try {
    const url = new URL(trimmed);
    if (url.protocol === 'http:' || url.protocol === 'https:') {
      return redactAnalyticsPath(url.pathname).slice(0, 256);
    }
  } catch {
    if (trimmed.startsWith('/') && !trimmed.startsWith('//')) return redactAnalyticsPath(trimmed).slice(0, 256);
  }
  return undefined;
}

/** Shared with the browser: a useful click destination, never credentials or private URL data. */
export function normalizeAnalyticsTarget(input: unknown): string | null {
  if (typeof input !== 'string' || !input || input.length > 2048) return null;
  try {
    const url = new URL(input);
    if (url.protocol !== 'https:' && url.protocol !== 'http:') return null;
    const host = url.hostname.toLowerCase().replace(/\.$/, '');
    // URL canonicalization catches integer/hex/abbreviated IPv4 too. Omit all literal
    // IPs and non-public hostnames rather than exposing intranet addresses to reports.
    if (!/^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(host) || /^[0-9.]+$/.test(host) || /(?:^|\.)(?:localhost|local|internal|lan|home|invalid)$/.test(host)) return null;
    const path = redactAnalyticsPath(url.pathname);
    // The tracker serializes this function. Keep the package list in sync with
    // attribution.ts and retain only a recognized suffix on masked filenames.
    const suffix = path.endsWith('/:id')
      ? /\.(?:dmg|exe|zip|msi|apk|rpm|pkg|deb|appimage)$/i.exec(url.pathname)?.[0].toLowerCase()
      : undefined;
    const result = url.protocol + '//' + host + path + (suffix ?? '');
    return result.length <= 2048 ? result : null;
  } catch { return null; }
}

/** Same-origin full page address for admin timelines, without credentials/query/fragment. */
export function normalizeAnalyticsPageUrl(input: unknown, origin: string): string | null {
  if (typeof input !== 'string' || !input || input.length > 2048) return null;
  try {
    const url = new URL(input);
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin) return null;
    const result = url.origin + redactAnalyticsPath(url.pathname);
    return result.length <= 2048 ? result : null;
  } catch { return null; }
}

export function analyticsSharedDomain(hostname: string, configured: string | null | undefined): string | null {
  const root = (configured || '').trim().toLowerCase();
  const host = hostname.toLowerCase();
  return /^[a-z0-9-]+(?:\.[a-z0-9-]+)+$/.test(root) && !isIP(root) && (host === root || host.endsWith('.' + root)) ? root : null;
}

export function normalizeAnalyticsReferrer(input: unknown, currentHost: string): string {
  if (typeof input !== 'string' || !input || input.length > 2048) return 'direct';
  const app = normalizeAnalyticsAppReferrer(input);
  if (app) return `android-app:${app.slice('android-app://'.length)}`;
  try {
    const url = new URL(input);
    if (!['http:', 'https:'].includes(url.protocol)) return 'direct';
    const hostname = url.hostname.toLowerCase().replace(/\.$/, '');
    // URL canonicalization also catches abbreviated, integer and hex IPv4 forms.
    // Classify literal IPs before same-host checks so local testing does not retain them.
    const address = hostname.startsWith('[') && hostname.endsWith(']') ? hostname.slice(1, -1) : hostname;
    if (isIP(address) || hostname === 'localhost' || hostname.endsWith('.localhost')) return 'other';
    if (hostname === currentHost.toLowerCase().replace(/\.$/, '')) return 'internal';
    // Keep ordinary DNS hostnames only, never credentials, port, path, search or fragment.
    return hostname.slice(0, 253);
  } catch { return 'direct'; }
}
