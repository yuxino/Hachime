import express from 'express';
import request from 'supertest';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadEnvironment } from '../src/config/env';
import { getDataDir } from '../src/config/instance-config';
import { createControlPlaneAuth } from '../src/middleware/control-plane-auth';

const ADMIN_TOKEN = `admin-${'a'.repeat(40)}`;
const RELEASE_TOKEN = `release-${'b'.repeat(40)}`;

function buildEnvironment(overrides: Record<string, string | undefined> = {}) {
  return {
    NODE_ENV: 'test',
    MOFU_ADMIN_TOKEN: ADMIN_TOKEN,
    MOFU_RELEASE_TOKEN: RELEASE_TOKEN,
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
    AUTH_GATE_PASSWORD: 'gate-password',
    AUTH_GATE_COOKIE_SECRET: 'cookie-secret-that-is-at-least-32-characters',
    ...overrides,
  } as NodeJS.ProcessEnv;
}

function createProtectedApp() {
  const app = express();
  const router = express.Router();
  const handler: express.RequestHandler = (_req, res) => {
    res.json({ role: res.locals.controlPlaneRole || null });
  };

  app.use(createControlPlaneAuth({ adminToken: ADMIN_TOKEN, releaseToken: RELEASE_TOKEN }));
  app.get('/readyz', handler);
  router.get('/releases/projects', handler);
  router.get('/ci/tasks', handler);
  router.post('/ci/live-logs', handler);
  router.get('/releases/runtime', handler);
  router.get('/releases/index', handler);
  router.post('/releases/builds/reserve', handler);
  router.post('/auth/verify', handler);
  router.get('/auth/session', handler);
  router.get('/analytics', handler);
  router.get('/analytics/dashboard', handler);
  router.get('/analytics/projects/demo', handler);
  router.post('/analytics/collect', handler);
  app.use('/api/v1', router);
  app.use('/', router);
  return app;
}

function createPersonalModeApp() {
  const app = express();
  const router = express.Router();
  const handler: express.RequestHandler = (_req, res) => {
    res.json({
      role: res.locals.controlPlaneRole || null,
      adminAuthRequired: res.locals.adminAuthRequired,
    });
  };

  app.use(createControlPlaneAuth({
    adminAuthEnabled: false,
    adminToken: ADMIN_TOKEN,
    releaseToken: RELEASE_TOKEN,
  }));
  router.get('/admin/session', handler);
  router.get('/releases/projects', handler);
  router.get('/ci/tasks', handler);
  router.post('/ci/live-logs', handler);
  router.post('/releases/builds/reserve', handler);
  app.use('/api/v1', router);
  app.use('/', router);
  return app;
}

describe('loadEnvironment', () => {
  it('fails fast when a required token is missing', () => {
    expect(() => loadEnvironment(buildEnvironment({ MOFU_ADMIN_TOKEN: undefined }))).toThrow(
      'MOFU_ADMIN_TOKEN',
    );
  });

  it('accepts a ten-character admin token but keeps the release token strong', () => {
    expect(() => loadEnvironment(buildEnvironment({ MOFU_ADMIN_TOKEN: 'short' }))).toThrow(
      '至少 10 个字符',
    );
    expect(loadEnvironment(buildEnvironment({ MOFU_ADMIN_TOKEN: 'a'.repeat(10) })).adminToken)
      .toBe('a'.repeat(10));
    expect(() => loadEnvironment(buildEnvironment({ MOFU_RELEASE_TOKEN: 'a'.repeat(31) })))
      .toThrow('至少 32 个字符');
    expect(() =>
      loadEnvironment(buildEnvironment({ MOFU_RELEASE_TOKEN: ADMIN_TOKEN })),
    ).toThrow('不能相同');
  });

  it('does not require passcode secrets when the auth gate is disabled', () => {
    expect(() =>
      loadEnvironment(
        buildEnvironment({
          AUTH_GATE_ENABLED: 'false',
          AUTH_GATE_PASSWORD: undefined,
          AUTH_GATE_COOKIE_SECRET: undefined,
        }),
      ),
    ).not.toThrow();
  });

  it('keeps admin authentication enabled by default and validates explicit values', () => {
    expect(loadEnvironment(buildEnvironment()).adminAuthEnabled).toBe(true);
    expect(loadEnvironment(buildEnvironment({ MOFU_ADMIN_AUTH_ENABLED: 'false' })).adminAuthEnabled)
      .toBe(false);
    expect(loadEnvironment(buildEnvironment({ MOFU_ADMIN_AUTH_ENABLED: '0' })).adminAuthEnabled)
      .toBe(false);
    expect(() => loadEnvironment(buildEnvironment({ MOFU_ADMIN_AUTH_ENABLED: 'sometimes' })))
      .toThrow('布尔环境变量');
  });

  it('rejects malformed numeric, environment, and admin-origin values', () => {
    expect(() => loadEnvironment(buildEnvironment({ DB_PORT: '3306junk' }))).toThrow('DB_PORT');
    expect(() => loadEnvironment(buildEnvironment({ NODE_ENV: 'prodution' }))).toThrow('NODE_ENV');
    expect(() =>
      loadEnvironment(buildEnvironment({ MOFU_ADMIN_ORIGIN: 'https://hachime.example.com/admin' })),
    ).toThrow('origin');
  });

  it('accepts a release base path but rejects URL credentials, parameters, and fragments', () => {
    expect(
      loadEnvironment(
        buildEnvironment({ RELEASE_PUBLIC_BASE_URL: 'https://cdn.example.com/releases/base/' }),
      ).storage.publicBaseUrl,
    ).toBe('https://cdn.example.com/releases/base');

    for (const value of [
      'https://user:password@cdn.example.com/releases',
      'https://cdn.example.com/releases?token=secret',
      'https://cdn.example.com/releases#fragment',
    ]) {
      expect(() =>
        loadEnvironment(buildEnvironment({ RELEASE_PUBLIC_BASE_URL: value })),
      ).toThrow('RELEASE_PUBLIC_BASE_URL');
    }
  });

  it('uses an absolute local CI task store path and accepts an explicit absolute override', () => {
    const env = buildEnvironment();
    expect(loadEnvironment(env).ciTaskStorePath).toBe(
      join(getDataDir(env), 'ci-tasks.json'),
    );
    expect(loadEnvironment(buildEnvironment({
      CI_TASK_STORE_PATH: '/srv/mofu-data/custom-ci-tasks.json',
    })).ciTaskStorePath).toBe('/srv/mofu-data/custom-ci-tasks.json');
    expect(() => loadEnvironment(buildEnvironment({
      CI_TASK_STORE_PATH: '../release-local/ci-tasks.json',
    }))).toThrow('CI_TASK_STORE_PATH');
    expect(() => loadEnvironment(buildEnvironment({
      CI_TASK_STORE_PATH: '/',
    }))).toThrow('CI_TASK_STORE_PATH');
    expect(loadEnvironment(env).scriptCategoryStorePath).toBe(
      join(getDataDir(env), 'script-categories.json'),
    );
    expect(loadEnvironment(buildEnvironment({
      SCRIPT_CATEGORY_STORE_PATH: '/srv/mofu-data/script-categories.json',
    })).scriptCategoryStorePath).toBe('/srv/mofu-data/script-categories.json');
    expect(() => loadEnvironment(buildEnvironment({
      SCRIPT_CATEGORY_STORE_PATH: '../script-categories.json',
    }))).toThrow('SCRIPT_CATEGORY_STORE_PATH');
  });
});

describe('control-plane auth', () => {
  it('allows admin routes in explicit personal mode without opening release or root aliases', async () => {
    const app = createPersonalModeApp();

    await request(app)
      .get('/api/v1/admin/session')
      .expect(200, { role: 'admin', adminAuthRequired: false });
    await request(app)
      .get('/api/v1/releases/projects')
      .expect(200, { role: 'admin', adminAuthRequired: false });
    await request(app).post('/api/v1/releases/builds/reserve').expect(401);
    await request(app)
      .post('/api/v1/releases/builds/reserve')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .expect(403);
    await request(app)
      .post('/api/v1/releases/builds/reserve')
      .set('Authorization', `Bearer ${RELEASE_TOKEN}`)
      .expect(200, { role: 'release' });
    await request(app)
      .post('/api/v1/ci/live-logs')
      .set('Authorization', `Bearer ${RELEASE_TOKEN}`)
      .expect(200, { role: 'release' });
    await request(app)
      .post('/api/v1/ci/live-logs')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .expect(403);
    await request(app).get('/releases/projects').expect(404);
  });

  it('requires the admin token for API management routes and rejects root aliases', async () => {
    const app = createProtectedApp();

    await request(app).get('/api/v1/releases/projects').expect(401);
    await request(app).get('/api/v1/ci/tasks').expect(401);
    await request(app).get('/ci/tasks').expect(404);
    await request(app).get('/releases/projects').expect(404);
    await request(app)
      .get('/api/v1/releases/projects')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .expect(200, { role: 'admin' });
    await request(app)
      .get('/api/v1/ci/tasks')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .expect(200, { role: 'admin' });
    await request(app)
      .get('/releases/projects')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .expect(404);
  });

  it('keeps admin and release credentials in separate scopes', async () => {
    const app = createProtectedApp();

    await request(app)
      .post('/api/v1/releases/builds/reserve')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .expect(403);
    await request(app)
      .get('/api/v1/releases/projects')
      .set('Authorization', `Bearer ${RELEASE_TOKEN}`)
      .expect(403);
    await request(app)
      .post('/api/v1/releases/builds/reserve')
      .set('Authorization', `Bearer ${RELEASE_TOKEN}`)
      .expect(200, { role: 'release' });
    await request(app)
      .post('/releases/builds/reserve')
      .set('Authorization', `Bearer ${RELEASE_TOKEN}`)
      .expect(404);
  });

  it('allows only GET/HEAD of the exact analytics page while keeping API aliases closed', async () => {
    const app = createProtectedApp();
    for (const path of ['/analytics', '/analytics/', '/ANALYTICS', '/Analytics/']) {
      await request(app).get(path).expect(200, { role: null });
      await request(app).head(path).expect(200);
      await request(app).post(path).expect(404);
    }
    for (const path of ['/analytics/dashboard', '/analytics/projects/demo', '/analytics/collect', '/ANALYTICS/DASHBOARD/']) {
      await request(app).get(path).expect(404);
      await request(app).head(path).expect(404);
      await request(app).post(path).expect(404);
    }
    await request(app).get('/api/v1/analytics').expect(401);
    await request(app).head('/api/v1/analytics').expect(401);
    await request(app).get('/api/v1/analytics/dashboard').expect(401);
    await request(app).get('/API/V1/ANALYTICS/DASHBOARD/').expect(401);
    await request(app).get('/api/v1/analytics/dashboard')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`).expect(200, { role: 'admin' });
  });

  it('protects analytics aliases, method variants, and verifier scope', async () => {
    const app = createProtectedApp();
    await request(app).post('/api/v1/analytics/collect').expect(200);
    await request(app).get('/api/v1/analytics/collect').expect(401);
    await request(app).post('/analytics/collect').expect(404);
    await request(app).get('/analytics/projects/demo').expect(404);
    await request(app).get('/api/v1/analytics/projects/demo').expect(401);
    await request(app).get('/auth/session').expect(404);
    await request(app).post('/api/v1/auth/session').expect(401);
    const rejected = await request(app).get('/api/v1/releases/projects')
      .set('Authorization', 'Bearer tampered').expect(401);
    expect(rejected.body.data).toBeNull();
    expect(rejected.headers['cache-control']).toBe('no-store');
    await request(app).get('/api/v1/releases/projects')
      .set('Cookie', 'access_token=forged').expect(401);
    await request(app).get('/api/v1/releases/projects?token=' + ADMIN_TOKEN).expect(401);
  });

  it('leaves public runtime and health paths open', async () => {
    const app = createProtectedApp();

    await request(app).get('/readyz').expect(200, { role: null });
    await request(app).get('/api/v1/releases/runtime').expect(200, { role: null });
    await request(app).get('/releases/index').expect(200, { role: null });
  });

  it('applies the same policy to mixed-case and trailing-slash routes Express accepts', async () => {
    const app = createProtectedApp();

    await request(app).get('/API/V1/RELEASES/PROJECTS').expect(401);
    await request(app).post('/Api/V1/Releases/Builds/Reserve').expect(401);
    await request(app).get('/RELEASES/PROJECTS').expect(404);
    await request(app).post('/api/v1/auth/verify/').expect(200, { role: null });
    await request(app)
      .get('/API/V1/RELEASES/PROJECTS')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .expect(200, { role: 'admin' });
    await request(app)
      .post('/Api/V1/Releases/Builds/Reserve')
      .set('Authorization', `Bearer ${RELEASE_TOKEN}`)
      .expect(200, { role: 'release' });
  });
});
