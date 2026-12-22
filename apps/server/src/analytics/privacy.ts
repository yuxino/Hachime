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
    redactNext = /^(users?|accounts?|profiles?|emails?|tokens?|invite|reset|verify|auth)$/i.test(value);
    // Dynamic IDs, emails, encoded separators and long/opaque values collapse together.
    if (sensitive || value.length > 32 || !/^[a-z][a-z_-]*(?:\.html)?$/i.test(value)) return ':id';
    return value;
  });
  return `/${segments.join('/')}`.slice(0, 200);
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
    const result = url.protocol + '//' + host + url.pathname;
    return result.length <= 2048 ? result : null;
  } catch { return null; }
}

/** Same-origin full page address for admin timelines, without credentials/query/fragment. */
export function normalizeAnalyticsPageUrl(input: unknown, origin: string): string | null {
  if (typeof input !== 'string' || !input || input.length > 2048) return null;
  try {
    const url = new URL(input);
    if (!['http:', 'https:'].includes(url.protocol) || url.origin !== origin) return null;
    const result = url.origin + url.pathname;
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
