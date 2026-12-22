import express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import {
  createAuthVerifyRateLimiter,
  InMemorySlidingWindowRateLimiter,
} from '../src/middleware/auth-verify-rate-limit';

function createRateLimitedApp(options: {
  maxAttempts?: number;
  windowMs?: number;
  now?: () => number;
} = {}) {
  const app = express();
  app.set('trust proxy', 'loopback');
  app.post(
    '/auth/verify',
    createAuthVerifyRateLimiter(options),
    (req, res) => res.json({ ip: req.ip }),
  );
  return app;
}

describe('auth verify sliding-window rate limit', () => {
  it('returns 429 with Retry-After after the per-IP budget is exhausted', async () => {
    const app = createRateLimitedApp({ maxAttempts: 2, windowMs: 60_000 });

    await request(app)
      .post('/auth/verify')
      .set('X-Forwarded-For', '203.0.113.10')
      .expect(200);
    await request(app)
      .post('/AUTH/VERIFY')
      .set('X-Forwarded-For', '203.0.113.10')
      .expect(200);
    const blocked = await request(app)
      .post('/auth/verify')
      .set('X-Forwarded-For', '203.0.113.10')
      .expect(429);

    expect(blocked.headers['retry-after']).toBe('60');
    expect(blocked.headers['ratelimit-remaining']).toBe('0');
    expect(blocked.body).toMatchObject({ code: 429, data: null });
  });

  it('uses the nearest untrusted hop, so prepended forged XFF values cannot rotate identities', async () => {
    const app = createRateLimitedApp({ maxAttempts: 2, windowMs: 60_000 });

    const first = await request(app)
      .post('/auth/verify')
      .set('X-Forwarded-For', '198.51.100.1, 203.0.113.20')
      .expect(200);
    const second = await request(app)
      .post('/auth/verify')
      .set('X-Forwarded-For', '198.51.100.2, 203.0.113.20')
      .expect(200);
    await request(app)
      .post('/auth/verify')
      .set('X-Forwarded-For', '198.51.100.3, 203.0.113.20')
      .expect(429);

    expect(first.body.ip).toBe('203.0.113.20');
    expect(second.body.ip).toBe('203.0.113.20');

    await request(app)
      .post('/auth/verify')
      .set('X-Forwarded-For', '198.51.100.3, 203.0.113.21')
      .expect(200);
  });

  it('expires attempts according to a true sliding window', () => {
    let now = 1_000;
    const limiter = new InMemorySlidingWindowRateLimiter({
      maxAttempts: 2,
      windowMs: 1_000,
      now: () => now,
    });

    expect(limiter.consume('203.0.113.30').allowed).toBe(true);
    now = 1_500;
    expect(limiter.consume('203.0.113.30').allowed).toBe(true);
    now = 1_999;
    expect(limiter.consume('203.0.113.30')).toMatchObject({
      allowed: false,
      retryAfterSeconds: 1,
    });
    now = 2_001;
    expect(limiter.consume('203.0.113.30')).toMatchObject({
      allowed: true,
      remaining: 0,
    });
  });
});

describe('auth verify production wiring', () => {
  let productionApp: express.Express;

  beforeAll(async () => {
    const environment = {
      NODE_ENV: 'test',
      MOFU_ADMIN_TOKEN: `admin-${'a'.repeat(40)}`,
      MOFU_ADMIN_AUTH_ENABLED: 'false',
      MOFU_RELEASE_TOKEN: `release-${'b'.repeat(40)}`,
      MOFU_ADMIN_ORIGIN: 'https://hachime.example.com',
      DB_HOST: '127.0.0.1',
      DB_PORT: '3306',
      DB_USER: 'mofu',
      DB_PASSWORD: 'database-secret',
      DB_NAME: 'mofu_test',
      OSS_REGION: 'oss-cn-test',
      OSS_BUCKET: 'mofu-test',
      OSS_ACCESS_KEY_ID: 'test-access-key-id',
      OSS_ACCESS_KEY_SECRET: 'test-access-key-secret',
      RELEASE_PUBLIC_BASE_URL: 'https://cdn.example.com',
      AUTH_GATE_PASSWORD: 'correct-password',
      AUTH_GATE_COOKIE_SECRET: 'cookie-secret-that-is-at-least-32-characters',
    };
    for (const [name, value] of Object.entries(environment)) {
      vi.stubEnv(name, value);
    }

    ({ app: productionApp } = await import('../src/app'));
  });

  afterAll(() => {
    vi.unstubAllEnvs();
  });

  it('shares one IP budget across API/root aliases and ignores forged leftmost XFF hops', async () => {
    for (let attempt = 0; attempt < 10; attempt += 1) {
      const path = attempt % 2 === 0 ? '/api/v1/auth/verify' : '/auth/verify';
      await request(productionApp)
        .post(path)
        .set('X-Forwarded-For', `198.51.100.${attempt + 1}, 203.0.113.44`)
        .send({ password: 'wrong-password' })
        .expect(401);
    }

    await request(productionApp)
      .post('/api/v1/AUTH/VERIFY/')
      .set('X-Forwarded-For', '198.51.100.250, 203.0.113.44')
      .send({ password: 'wrong-password' })
      .expect(429);
  });

  it('reports personal mode without caching it and keeps release/root scopes closed', async () => {
    const session = await request(productionApp)
      .get('/api/v1/admin/session')
      .expect(200);

    expect(session.headers['cache-control']).toBe('no-store');
    expect(session.body).toMatchObject({
      code: 0,
      data: { authenticated: true, authRequired: false },
    });
    await request(productionApp).post('/api/v1/releases/builds/reserve').expect(401);
    await request(productionApp).get('/admin/session').expect(404);
  });
});
