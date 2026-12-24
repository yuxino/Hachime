import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const SETUP_TOKEN = 'setup-token-verify-1234567890';
let tempDataDir: string;
let app: import('express').Express;
let AppDataSource: import('typeorm').DataSource;

beforeAll(async () => {
  tempDataDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mofu-sqlite-setup-'));
  vi.stubEnv('NODE_ENV', 'test');
  vi.stubEnv('MOFU_SETUP_ENABLED', 'true');
  vi.stubEnv('MOFU_SETUP_TOKEN', SETUP_TOKEN);
  vi.stubEnv('MOFU_DATA_DIR', tempDataDir);
  vi.stubEnv('MOFU_ADMIN_TOKEN', '');
  vi.stubEnv('MOFU_RELEASE_TOKEN', '');
  vi.stubEnv('DB_HOST', '');
  vi.stubEnv('OSS_ACCESS_KEY_ID', '');
  vi.stubEnv('OSS_ACCESS_KEY_SECRET', '');
  vi.stubEnv('OSS_BUCKET', '');
  vi.stubEnv('OSS_REGION', '');
  vi.stubEnv('RELEASE_PUBLIC_BASE_URL', '');

  vi.resetModules();
  const appMod = await import('../src/app');
  app = appMod.app;
  const dbMod = await import('../src/config/database');
  AppDataSource = dbMod.AppDataSource;
});

afterAll(async () => {
  const dbMod = await import('../src/config/database');
  if (dbMod.AppDataSource.isInitialized) {
    await dbMod.AppDataSource.destroy().catch(() => undefined);
  }
  const envMod = await import('../src/config/env');
  envMod.resetEnvironmentCache();
  vi.unstubAllEnvs();
  await fs.rm(tempDataDir, { recursive: true, force: true });
});

describe('zero-config setup wizard + SQLite + local storage end-to-end', () => {
  let adminToken = '';
  let releaseToken = '';

  it('reports setupRequired=true with all 5 storage presets before initialization', async () => {
    const res = await request(app).get('/api/v1/setup/status').expect(200);
    expect(res.body.data.setupRequired).toBe(true);
    expect(res.body.data.initialized).toBe(false);
    const drivers = res.body.data.providers.map((p: { driver: string }) => p.driver);
    expect(drivers).toEqual(['local', 'aliyun-oss', 'tencent-cos', 'cloudflare-r2', 's3']);
  });

  it('rejects invalid setup token and initializes SQLite + local storage on valid token', async () => {
    await request(app)
      .post('/api/v1/setup/complete')
      .set('X-Setup-Token', 'wrong-token')
      .send({ storage: { driver: 'local' } })
      .expect(401);

    const res = await request(app)
      .post('/api/v1/setup/complete')
      .set('X-Setup-Token', SETUP_TOKEN)
      .send({
        storage: { driver: 'local' },
        database: { type: 'sqlite' },
        releaseRootDomain: 'demo.local',
      })
      .expect(200);

    expect(res.body.code).toBe(0);
    expect(res.body.data.initialized).toBe(true);
    expect(res.body.data.databaseType).toBe('sqlite');
    expect(res.body.data.storageDriver).toBe('local');
    adminToken = res.body.data.adminToken;
    releaseToken = res.body.data.releaseToken;
    expect(adminToken.length).toBeGreaterThanOrEqual(10);
    expect(releaseToken.length).toBeGreaterThanOrEqual(32);

    // Repeating setup must fail with 409
    await request(app)
      .post('/api/v1/setup/complete')
      .set('X-Setup-Token', SETUP_TOKEN)
      .send({ storage: { driver: 'local' } })
      .expect(409);

    const status = await request(app).get('/api/v1/setup/status').expect(200);
    expect(status.body.data.setupRequired).toBe(false);
    expect(status.body.data.initialized).toBe(true);
  });

  it('runs full reserve -> presign -> local upload -> serve -> finalize -> overview -> delete on SQLite', async () => {
    // 1. Reserve build
    const reserveRes = await request(app)
      .post('/api/v1/releases/builds/reserve')
      .set('Authorization', `Bearer ${releaseToken}`)
      .send({
        project: 'ai-site',
        requestKey: 'cli:ai-site:202612220001',
        buildInfo: { deploySource: 'cli' },
      })
      .expect(200);

    const buildId = reserveRes.body.data.id;
    expect(reserveRes.body.data.version).toBe(1);
    expect(reserveRes.body.data.ossPrefix).toBe('fe-build/ai-site/1/');

    // 2. Request presigned upload URLs (local driver)
    const signRes = await request(app)
      .post(`/api/v1/releases/builds/${buildId}/upload-urls`)
      .set('Authorization', `Bearer ${releaseToken}`)
      .send({
        files: [
          { path: 'index.html', contentType: 'text/html; charset=utf-8', cacheControl: 'no-store' },
          { path: 'assets/app.js', contentType: 'application/javascript', cacheControl: 'public, max-age=31536000' },
        ],
      })
      .expect(200);

    expect(signRes.body.data.urls).toHaveLength(2);
    const indexUrl = new URL(signRes.body.data.urls[0].url);
    const jsUrl = new URL(signRes.body.data.urls[1].url);

    // 3. Forged signature rejected
    const forgedParams = new URLSearchParams(indexUrl.search);
    forgedParams.set('sig', 'forged-signature');
    await request(app)
      .put(`${indexUrl.pathname}?${forgedParams.toString()}`)
      .set('Content-Type', 'text/html; charset=utf-8')
      .send('<h1>bad</h1>')
      .expect(403);

    // 4. Valid signed PUT uploads succeed
    await request(app)
      .put(`${indexUrl.pathname}${indexUrl.search}`)
      .set('Content-Type', 'text/html; charset=utf-8')
      .send('<!doctype html><html><body>Hello SQLite Hachime</body></html>')
      .expect(200);

    await request(app)
      .put(`${jsUrl.pathname}${jsUrl.search}`)
      .set('Content-Type', 'application/javascript')
      .send('console.log("ok")')
      .expect(200);

    // 5. Pending local uploads must remain private until publication.
    await request(app)
      .get('/__local-releases/fe-build/ai-site/1/index.html')
      .expect(404);

    // 6. Finalize build
    const finalizeRes = await request(app)
      .post(`/api/v1/releases/builds/${buildId}/finalize`)
      .set('Authorization', `Bearer ${releaseToken}`)
      .send({ buildInfo: { deploySource: 'cli', fileCount: 2 } })
      .expect(200);
    expect(finalizeRes.body.data.status).toBe('active');
    expect(finalizeRes.body.data.isCurrent).toBe(true);

    const served = await request(app)
      .get('/__local-releases/fe-build/ai-site/1/index.html')
      .expect(200);
    expect(served.text).toContain('Hello SQLite Hachime');

    // 7. Admin overview shows deploySource='cli'
    const overviewRes = await request(app)
      .get('/api/v1/releases/projects/overview')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(overviewRes.body.data).toHaveLength(1);
    expect(overviewRes.body.data[0].project).toBe('ai-site');
    expect(overviewRes.body.data[0].deploySource).toBe('cli');
    expect(overviewRes.body.data[0].currentVersion).toBe(1);

    // 8. Delete project removes DB rows AND local disk files
    const delRes = await request(app)
      .delete('/api/v1/releases/projects/ai-site')
      .set('Authorization', `Bearer ${adminToken}`)
      .expect(200);
    expect(delRes.body.data.deletedBuildCount).toBe(1);
    expect(delRes.body.data.deletedOssObjectCount).toBe(2);

    await request(app)
      .get('/__local-releases/fe-build/ai-site/1/index.html')
      .expect(404);
  });

  it('exposes GitLab CI metadata in the overview, version detail, timeline and commit search', async () => {
    const buildInfo = {
      deploySource: 'gitlab',
      gitBranch: 'main',
      gitCommit: 'abc12345'.repeat(8),
      gitlab: {
        serverUrl: 'https://forge.example',
        repository: 'org/team/site',
        pipelineId: '9',
        pipelineUrl: 'https://forge.example/org/team/site/-/pipelines/9',
      },
    };
    await request(app).post('/api/v1/releases/builds/reserve')
      .set('Authorization', 'Bearer ' + releaseToken)
      .send({ project: 'gitlab-demo', requestKey: 'gitlab:demo-1234', buildInfo })
      .expect(200);

    const read = async (path: string) => (await request(app)
      .get('/api/v1/releases/projects/' + path)
      .set('Authorization', 'Bearer ' + adminToken).expect(200)).body.data;
    expect(await read('overview')).toContainEqual(expect.objectContaining({
      project: 'gitlab-demo', deploySource: 'gitlab',
    }));
    const metadata = { deploySource: 'gitlab', buildInfo };
    expect(await read('gitlab-demo/builds/version/1')).toMatchObject(metadata);
    expect((await read('gitlab-demo/builds?limit=10'))[0]).toMatchObject(metadata);
    for (const query of ['ABC1234', buildInfo.gitCommit]) {
      const history = await read('gitlab-demo/builds?pagination=cursor&query=' + query);
      expect(history.items).toMatchObject([metadata]);
    }
  });

  it('generates S3-compatible presigned PUT URLs for Tencent COS', async () => {
    const envMod = await import('../src/config/env');
    vi.stubEnv('MOFU_INSTANCE_CONFIG_PATH', path.join(tempDataDir, 'nonexistent.json'));
    vi.stubEnv('MOFU_SETUP_ENABLED', 'false');
    vi.stubEnv('DB_TYPE', 'sqlite');
    vi.stubEnv('STORAGE_DRIVER', 'tencent-cos');
    vi.stubEnv('MOFU_ADMIN_TOKEN', 'admin-token-1234567890');
    vi.stubEnv('MOFU_RELEASE_TOKEN', 'release-token-123456789012345678901234567890');
    vi.stubEnv('MOFU_ADMIN_ORIGIN', 'https://hachime.example.com');
    vi.stubEnv('OSS_REGION', 'ap-guangzhou');
    vi.stubEnv('OSS_BUCKET', 'demo-1250000000');
    vi.stubEnv('OSS_ACCESS_KEY_ID', 'AKID_TEST_KEY');
    vi.stubEnv('OSS_ACCESS_KEY_SECRET', 'TEST_SECRET_KEY');
    vi.stubEnv('RELEASE_PUBLIC_BASE_URL', 'https://demo-1250000000.cos.ap-guangzhou.myqcloud.com');
    vi.stubEnv('AUTH_GATE_ENABLED', 'false');
    envMod.reloadEnvironment();

    const { storageDriverService } = await import('../src/services/storage-driver.service');
    const batch = await storageDriverService.createPresignedUploadUrls({
      previewId: 'a'.repeat(24),
      buildId: 1,
      project: 'cos-demo',
      version: 1,
      ossPrefix: 'fe-build/cos-demo/1/',
      files: [{ path: 'index.html', contentType: 'text/html; charset=utf-8', cacheControl: 'no-store' }],
    });
    expect(batch.urls).toHaveLength(1);
    expect(batch.urls[0].url).toContain('cos.ap-guangzhou.myqcloud.com');
    expect(batch.urls[0].url).toContain('X-Amz-Signature=');
    expect(new URL(batch.urls[0].url).pathname).toBe('/fe-upload/' + 'a'.repeat(24) + '/index.html');
  });
});
