import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { BuildRelease } from '../src/entities/build-release.entity';

vi.mock('../src/config/database', () => ({ AppDataSource: {}, ensureDataSourceInitialized: vi.fn() }));

const ADMIN = `admin-${'a'.repeat(40)}`;
const RELEASE = `release-${'b'.repeat(40)}`;

let app: import('express').Express;
let releases: typeof import('../src/services/release.service').releaseService;
let resolveDeploySource: typeof import('../src/services/release.service').resolveDeploySource;
let storage: typeof import('../src/services/storage-driver.service').storageDriverService;
let normalizeUploadRelativePath: typeof import('../src/services/oss-upload.service').normalizeUploadRelativePath;

beforeAll(async () => {
  const environment = {
    NODE_ENV: 'test',
    MOFU_ADMIN_TOKEN: ADMIN,
    MOFU_RELEASE_TOKEN: RELEASE,
    MOFU_ADMIN_ORIGIN: 'https://hachime.example.com',
    DB_HOST: '127.0.0.1',
    DB_PORT: '3306',
    DB_USER: 'test',
    DB_PASSWORD: 'test',
    DB_NAME: 'mofu_test',
    OSS_REGION: 'oss-cn-shenzhen',
    OSS_BUCKET: 'mofu-test',
    OSS_ACCESS_KEY_ID: 'test-key',
    OSS_ACCESS_KEY_SECRET: 'test-secret',
    RELEASE_PUBLIC_BASE_URL: 'https://cdn.example.com',
    AUTH_GATE_ENABLED: 'false',
  };
  for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
  ({ app } = await import('../src/app'));
  ({ releaseService: releases, resolveDeploySource } = await import('../src/services/release.service'));
  ({ storageDriverService: storage } = await import('../src/services/storage-driver.service'));
  ({ normalizeUploadRelativePath } = await import('../src/services/oss-upload.service'));
});

afterAll(() => vi.unstubAllEnvs());
beforeEach(() => vi.restoreAllMocks());

function makePendingRelease(overrides: Partial<BuildRelease> = {}): BuildRelease {
  return {
    id: 42,
    project: 'demo',
    version: 3,
    requestKey: 'cli:demo:12345678',
    previewId: 'a'.repeat(24),
    status: 'pending',
    activationModeSnapshot: 'immediate',
    ossPrefix: 'fe-build/demo/3/',
    ossBucket: 'mofu-test',
    ossRegion: 'oss-cn-shenzhen',
    ossEndpoint: null,
    publicUrl: 'https://cdn.example.com/fe-build/demo/3/',
    isCurrent: false,
    buildInfo: { deploySource: 'cli' },
    failureReason: null,
    activatedAt: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    ...overrides,
  } as BuildRelease;
}

describe('oss upload presign service', () => {
  it('validates relative paths strictly against traversal and control chars', () => {
    expect(normalizeUploadRelativePath('index.html')).toBe('index.html');
    expect(normalizeUploadRelativePath('assets/app.123.js')).toBe('assets/app.123.js');

    for (const invalid of [
      '',
      ' ',
      '/index.html',
      'assets/',
      '../secret.txt',
      'assets/../../etc/passwd',
      'assets/./app.js',
      'assets//app.js',
      'assets\\app.js',
      'index.html\nEvil: 1',
    ]) {
      expect(() => normalizeUploadRelativePath(invalid)).toThrow();
    }
  });

  it('signs PUT urls only for a reservation-specific staging area', async () => {
    const batch = await storage.createPresignedUploadUrls({
      buildId: 42, previewId: 'a'.repeat(24), project: 'demo', version: 3, ossPrefix: 'fe-build/demo/3/',
      files: [
        { path: 'index.html', contentType: 'text/html; charset=utf-8', cacheControl: 'no-store' },
        { path: 'assets/main.js', contentType: 'application/javascript; charset=utf-8' },
        { path: 'assets/cover.AVIF', contentType: 'application/octet-stream' },
      ],
    });
    expect(batch.buildId).toBe(42);
    expect(batch.ossPrefix).toBe('fe-build/demo/3/');
    expect(batch.expiresIn).toBe(900);
    expect(batch.urls).toHaveLength(3);
    expect(batch.urls[2].headers['Content-Type']).toBe('image/avif');
    for (const item of batch.urls) {
      expect(item.objectKey).toBe(batch.ossPrefix + item.path);
      const url = new URL(item.url);
      expect(url.pathname).toBe('/fe-upload/' + 'a'.repeat(24) + '/' + item.path);
      expect(url.searchParams.get('Signature')).toBeTruthy();
    }
    expect(batch.urls[0].headers).toEqual({ 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  });

  it('rejects duplicate paths, CRLF headers and missing upload identity', async () => {
    const sign = (files: unknown, previewId: string | null = 'a'.repeat(24)) => storage.createPresignedUploadUrls({
      project: 'demo', version: 1, buildId: 1, ossPrefix: 'fe-build/demo/1/', previewId, files,
    });
    await expect(sign([{ path: 'index.html' }, { path: 'index.html' }])).rejects.toThrow('重复路径');
    await expect(sign([{ path: 'index.html', contentType: 'text/html\r\nX-Injected: 1' }])).rejects.toThrow('contentType');
    await expect(sign([{ path: 'index.html' }], null)).rejects.toThrow('构建标识');
  });
});

describe('deploySource resolution', () => {
  it('keeps GitLab CI independent of the CLI transport and legacy GitHub records', () => {
    expect(resolveDeploySource({
      deploySource: 'gitlab',
      releaseRequestKey: 'cli:demo:123456',
      github: { runId: null },
    })).toBe('gitlab');
  });

  it('distinguishes cli builds from github and legacy builds', () => {
    expect(resolveDeploySource({ deploySource: 'cli' })).toBe('cli');
    expect(resolveDeploySource({ releaseRequestKey: 'cli:demo:123456' })).toBe('cli');
    expect(resolveDeploySource({ deploySource: 'github' })).toBe('github');
    expect(resolveDeploySource({ github: { repository: 'acme-labs/orbit-web' } })).toBe('github');
    expect(resolveDeploySource(null)).toBe('github');
  });
});

describe('POST /api/v1/releases/builds/:id/upload-urls', () => {
  it('enforces release token auth', async () => {
    await request(app)
      .post('/api/v1/releases/builds/42/upload-urls')
      .send({ files: [{ path: 'index.html' }] })
      .expect(401);

    await request(app)
      .post('/api/v1/releases/builds/42/upload-urls')
      .set('Authorization', `Bearer ${ADMIN}`)
      .send({ files: [{ path: 'index.html' }] })
      .expect(403);
  });

  it('returns 400 for invalid build id or bad files payload', async () => {
    await request(app)
      .post('/api/v1/releases/builds/not-a-number/upload-urls')
      .set('Authorization', `Bearer ${RELEASE}`)
      .send({ files: [{ path: 'index.html' }] })
      .expect(400);

    vi.spyOn(releases, 'getBuildById').mockResolvedValue(makePendingRelease());
    await request(app)
      .post('/api/v1/releases/builds/42/upload-urls')
      .set('Authorization', `Bearer ${RELEASE}`)
      .send({ files: [{ path: '../evil.js' }] })
      .expect(400);
  });

  it('returns 404 when build is missing and 409 when build is not pending', async () => {
    vi.spyOn(releases, 'getBuildById').mockResolvedValueOnce(null);
    await request(app)
      .post('/api/v1/releases/builds/999/upload-urls')
      .set('Authorization', `Bearer ${RELEASE}`)
      .send({ files: [{ path: 'index.html' }] })
      .expect(404);

    vi.spyOn(releases, 'getBuildById').mockResolvedValueOnce(makePendingRelease({ status: 'active' }));
    await request(app)
      .post('/api/v1/releases/builds/42/upload-urls')
      .set('Authorization', `Bearer ${RELEASE}`)
      .send({ files: [{ path: 'index.html' }] })
      .expect(409);
  });

  it('issues presigned upload urls with no-store header for pending builds', async () => {
    vi.spyOn(releases, 'getBuildById').mockResolvedValue(makePendingRelease());

    const recorded = vi.spyOn(releases, 'recordUploadRequirements').mockResolvedValue();
    const res = await request(app)
      .post('/api/v1/releases/builds/42/upload-urls')
      .set('Authorization', `Bearer ${RELEASE}`)
      .send({
        files: [
          {
            path: 'index.html',
            contentType: 'text/html; charset=utf-8',
            cacheControl: 'no-store',
          },
        ],
      })
      .expect(200);

    expect(recorded).toHaveBeenCalledWith(expect.objectContaining({ id: 42 }), false);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.code).toBe(0);
    expect(res.body.data.buildId).toBe(42);
    expect(res.body.data.ossPrefix).toBe('fe-build/demo/3/');
    expect(res.body.data.urls).toHaveLength(1);
    expect(res.body.data.urls[0].objectKey).toBe('fe-build/demo/3/index.html');
    expect(res.body.data.urls[0].url).toMatch(/^https:\/\/mofu-test\.oss-cn-shenzhen\.aliyuncs\.com\/fe-upload\/a{24}\/index\.html\?/);
  });
});
