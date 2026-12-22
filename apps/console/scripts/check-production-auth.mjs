import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

const PRODUCTION_ENV_URL = new URL('../.env.production', import.meta.url);
const REQUEST_TIMEOUT_MS = 10_000;

export function readDotEnvValue(source, key) {
  for (const line of source.split(/\r?\n/)) {
    const match = line.match(/^\s*([A-Za-z_][A-Za-z0-9_]*)\s*=\s*(.*?)\s*$/);
    if (!match || match[1] !== key) continue;

    const value = match[2];
    if (
      value.length >= 2 &&
      ((value.startsWith('"') && value.endsWith('"')) ||
        (value.startsWith("'") && value.endsWith("'")))
    ) {
      return value.slice(1, -1).trim();
    }
    return value.trim();
  }
  return null;
}

export function buildAdminSessionUrl(rawBaseUrl) {
  const baseUrl = new URL(rawBaseUrl);
  if (
    baseUrl.protocol !== 'https:' ||
    baseUrl.username ||
    baseUrl.password ||
    baseUrl.search ||
    baseUrl.hash ||
    !/\/api\/v1\/?$/.test(baseUrl.pathname)
  ) {
    throw new Error('VITE_API_BASE_URL must be a credential-free HTTPS /api/v1 URL.');
  }

  baseUrl.pathname = `${baseUrl.pathname.replace(/\/+$/, '')}/admin/session`;
  return baseUrl;
}

export async function assertAnonymousAdminSessionIsRejected(response) {
  const challenge = response.headers.get('www-authenticate') || '';
  if (response.status === 401 && /^\s*Bearer(?:\s|$)/i.test(challenge)) {
    return;
  }

  if (response.ok) {
    throw new Error('Production admin session is anonymously accessible; refusing to release.');
  }

  throw new Error(
    `Production admin auth preflight expected a Bearer 401, received HTTP ${response.status}.`,
  );
}

export async function checkProductionAdminAuth({
  fetchImpl = globalThis.fetch,
  env = process.env,
  envUrl = PRODUCTION_ENV_URL,
} = {}) {
  const envSource = await readFile(envUrl, 'utf8');
  const rawBaseUrl = env.VITE_API_BASE_URL?.trim() || readDotEnvValue(envSource, 'VITE_API_BASE_URL');
  if (!rawBaseUrl) {
    throw new Error('VITE_API_BASE_URL is missing from the environment and .env.production.');
  }

  const sessionUrl = buildAdminSessionUrl(rawBaseUrl);
  const response = await fetchImpl(sessionUrl, {
    headers: { Accept: 'application/json' },
    redirect: 'error',
    signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
  });
  await assertAnonymousAdminSessionIsRejected(response);
  return sessionUrl.origin;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const origin = await checkProductionAdminAuth();
    console.log(`Production control-plane auth is enforced at ${origin}.`);
  } catch (error) {
    console.error(error instanceof Error ? error.message : error);
    process.exitCode = 1;
  }
}
