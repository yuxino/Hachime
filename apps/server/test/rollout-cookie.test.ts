import { describe, expect, it } from 'vitest';
import {
  ROLLOUT_COOKIE_NAME,
  ROLLOUT_COOKIE_OPTIONS,
  createRolloutCookieValue,
  deriveRolloutCookieSecret,
  verifyRolloutCookieValue,
} from '../src/utils/rollout-cookie';

const ROOT_SECRET = 'admin-token-that-is-long-enough-for-cookie-signing';
const NOW = Date.UTC(2026, 7, 23, 12, 0, 0);
const binding = {
  project: 'mofu',
  stableBuildId: 41,
  candidateBuildId: 42,
  revision: 7,
  targetBuildId: 42,
  groupId: 'query-preview',
};

describe('rollout cookie', () => {
  it('round-trips every release binding and adds a bounded server expiry', () => {
    const value = createRolloutCookieValue(binding, ROOT_SECRET, NOW);

    expect(verifyRolloutCookieValue(value, ROOT_SECRET, NOW + 1_000)).toEqual({
      version: 1,
      ...binding,
      expiresAt: Math.floor(NOW / 1_000) + 43_200,
    });
  });

  it('rejects tampering, expiry, malformed payloads, and another signing root', () => {
    const value = createRolloutCookieValue(binding, ROOT_SECRET, NOW);
    const [version, encoded, signature] = value.split('.');
    const tampered = `${version}.${encoded.slice(0, -1)}A.${signature}`;

    expect(verifyRolloutCookieValue(tampered, ROOT_SECRET, NOW)).toBeNull();
    expect(verifyRolloutCookieValue(value, `${ROOT_SECRET}-other`, NOW)).toBeNull();
    expect(verifyRolloutCookieValue(value, ROOT_SECRET, NOW + 43_200_000)).toBeNull();
    expect(verifyRolloutCookieValue('v1.not-base64.signature', ROOT_SECRET, NOW)).toBeNull();
    expect(verifyRolloutCookieValue('x'.repeat(2_049), ROOT_SECRET, NOW)).toBeNull();
  });

  it('uses a domain-separated derived key and host-only secure cookie options', () => {
    const derived = deriveRolloutCookieSecret(ROOT_SECRET);

    expect(derived).toHaveLength(32);
    expect(derived.equals(Buffer.from(ROOT_SECRET))).toBe(false);
    expect(ROLLOUT_COOKIE_NAME).toBe('__Host-mofu_rollout');
    expect(ROLLOUT_COOKIE_OPTIONS).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: 'lax',
      path: '/',
    });
    expect(ROLLOUT_COOKIE_OPTIONS).not.toHaveProperty('domain');
    expect(ROLLOUT_COOKIE_OPTIONS).not.toHaveProperty('maxAge');
    expect(ROLLOUT_COOKIE_OPTIONS).not.toHaveProperty('expires');
  });
});
