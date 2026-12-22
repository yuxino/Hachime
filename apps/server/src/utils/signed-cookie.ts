import { createHmac, timingSafeEqual } from 'node:crypto';

function signatureFor(payload: string, secret: string): string {
  return createHmac('sha256', secret).update(payload).digest('base64url');
}

export function createSignedCookieValue(
  secret: string,
  maxAgeSeconds: number,
  nowMs = Date.now(),
): string {
  const expiresAt = Math.floor(nowMs / 1000) + maxAgeSeconds;
  const payload = `v1.${expiresAt}`;
  return `${payload}.${signatureFor(payload, secret)}`;
}

export function verifySignedCookieValue(
  value: string,
  secret: string,
  nowMs = Date.now(),
): boolean {
  if (!secret || value.length > 256) return false;
  const match = value.match(/^v1\.(\d+)\.([A-Za-z0-9_-]+)$/);
  if (!match) {
    return false;
  }

  const expiresAt = Number.parseInt(match[1], 10);
  if (!Number.isSafeInteger(expiresAt) || expiresAt <= Math.floor(nowMs / 1000)) {
    return false;
  }

  const payload = `v1.${expiresAt}`;
  const expected = Buffer.from(signatureFor(payload, secret));
  const provided = Buffer.from(match[2]);
  return expected.length === provided.length && timingSafeEqual(expected, provided);
}

export function secureStringEquals(provided: string, expected: string): boolean {
  const providedDigest = createHmac('sha256', 'mofu-constant-time-compare').update(provided).digest();
  const expectedDigest = createHmac('sha256', 'mofu-constant-time-compare').update(expected).digest();
  return timingSafeEqual(providedDigest, expectedDigest);
}
