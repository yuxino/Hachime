import { createHmac, timingSafeEqual } from 'node:crypto';
import type { CookieOptions } from 'express';

export const ROLLOUT_COOKIE_NAME = '__Host-mofu_rollout';
export const ROLLOUT_COOKIE_TTL_SECONDS = 12 * 60 * 60;
const MAX_COOKIE_VALUE_LENGTH = 2_048;
const MAX_COOKIE_HEADER_LENGTH = 16 * 1_024;
const MAX_COOKIE_PAIRS = 128;
const SIGNING_CONTEXT = 'mofu:rollout-cookie:v1';

export const ROLLOUT_COOKIE_OPTIONS: Readonly<CookieOptions> = Object.freeze({
  httpOnly: true,
  secure: true,
  sameSite: 'lax',
  path: '/',
});

export type RolloutCookieBinding = {
  project: string;
  stableBuildId: number;
  candidateBuildId: number;
  revision: number;
  targetBuildId: number;
  groupId: string | null;
  bucket?: number;
};

export type RolloutCookiePayload = RolloutCookieBinding & {
  version: 1;
  expiresAt: number;
};

export function parseRolloutRequestCookies(cookieHeader?: string): Record<string, string> {
  const cookies: Record<string, string> = Object.create(null) as Record<string, string>;
  if (!cookieHeader || cookieHeader.length > MAX_COOKIE_HEADER_LENGTH) return cookies;

  for (const chunk of cookieHeader.split(';').slice(0, MAX_COOKIE_PAIRS)) {
    const separator = chunk.indexOf('=');
    if (separator <= 0) continue;
    const name = chunk.slice(0, separator).trim();
    if (!name || name.length > 256 || Object.prototype.hasOwnProperty.call(cookies, name)) continue;
    const encodedValue = chunk.slice(separator + 1).trim();
    if (encodedValue.length > MAX_COOKIE_VALUE_LENGTH) continue;
    try {
      cookies[name] = decodeURIComponent(encodedValue);
    } catch {
      continue;
    }
  }
  return cookies;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isPositiveId(value: unknown): value is number {
  return Number.isSafeInteger(value) && Number(value) > 0;
}

function isValidPayload(value: unknown): value is RolloutCookiePayload {
  if (!isRecord(value)) return false;
  const expectedKeys = [
    'candidateBuildId',
    'expiresAt',
    'groupId',
    'project',
    'revision',
    'stableBuildId',
    'targetBuildId',
    'version',
  ];
  if (Object.prototype.hasOwnProperty.call(value, 'bucket')) {
    if (!Number.isInteger(value.bucket) || Number(value.bucket) < 0 || Number(value.bucket) > 99) return false;
    expectedKeys.unshift('bucket');
  }
  if (Object.keys(value).sort().join('\0') !== expectedKeys.join('\0')) return false;

  return value.version === 1
    && typeof value.project === 'string'
    && /^[a-z0-9][a-z0-9-]{0,62}$/.test(value.project)
    && isPositiveId(value.stableBuildId)
    && isPositiveId(value.candidateBuildId)
    && Number.isSafeInteger(value.revision)
    && Number(value.revision) >= 0
    && isPositiveId(value.targetBuildId)
    && (value.targetBuildId === value.stableBuildId
      || value.targetBuildId === value.candidateBuildId)
    && (value.groupId === null
      || (typeof value.groupId === 'string'
        && value.groupId.length > 0
        && value.groupId.length <= 64))
    && Number.isSafeInteger(value.expiresAt)
    && Number(value.expiresAt) > 0;
}

export function deriveRolloutCookieSecret(rootSecret: string): Buffer {
  if (rootSecret.length < 32) {
    throw new Error('条件灰度 Cookie 签名根密钥至少需要 32 个字符');
  }
  return createHmac('sha256', rootSecret).update(SIGNING_CONTEXT).digest();
}

function signatureFor(payload: string, rootSecret: string): string {
  return createHmac('sha256', deriveRolloutCookieSecret(rootSecret))
    .update(payload)
    .digest('base64url');
}

export function createRolloutCookieValue(
  binding: RolloutCookieBinding,
  rootSecret: string,
  nowMs = Date.now(),
): string {
  const payload: RolloutCookiePayload = {
    version: 1,
    ...binding,
    expiresAt: Math.floor(nowMs / 1_000) + ROLLOUT_COOKIE_TTL_SECONDS,
  };
  if (!isValidPayload(payload)) {
    throw new Error('条件灰度 Cookie 绑定信息无效');
  }

  const encoded = Buffer.from(JSON.stringify(payload), 'utf8').toString('base64url');
  const signedPayload = `v1.${encoded}`;
  return `${signedPayload}.${signatureFor(signedPayload, rootSecret)}`;
}

export function verifyRolloutCookieValue(
  value: string,
  rootSecret: string,
  nowMs = Date.now(),
): RolloutCookiePayload | null {
  if (value.length > MAX_COOKIE_VALUE_LENGTH) return null;
  const match = value.match(/^v1\.([A-Za-z0-9_-]+)\.([A-Za-z0-9_-]{43})$/);
  if (!match) return null;

  const signedPayload = `v1.${match[1]}`;
  let expectedSignature: Buffer;
  try {
    expectedSignature = Buffer.from(signatureFor(signedPayload, rootSecret));
  } catch {
    return null;
  }
  const providedSignature = Buffer.from(match[2]);
  if (expectedSignature.length !== providedSignature.length
    || !timingSafeEqual(expectedSignature, providedSignature)) {
    return null;
  }

  try {
    const decoded = Buffer.from(match[1], 'base64url').toString('utf8');
    const payload: unknown = JSON.parse(decoded);
    if (!isValidPayload(payload)) return null;
    if (payload.expiresAt <= Math.floor(nowMs / 1_000)) return null;
    return payload;
  } catch {
    return null;
  }
}
