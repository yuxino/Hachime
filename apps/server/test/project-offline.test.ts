import type express from 'express';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

// This fixture represents a legacy production project, not an environment.
vi.mock('../src/services/project-environment.service', () => ({
  getEnvironmentKey: async () => null, isEnvironment: async () => false,
}));
vi.mock('../src/config/database', () => ({ AppDataSource: {}, ensureDataSourceInitialized: vi.fn() }));
const upstream = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('../src/utils/managed-release-http', () => ({ fetchManagedRelease: upstream.fetch }));

let app: express.Express;
let releases: typeof import('../src/services/release.service').releaseService;
let runtimeSettings: typeof import('../src/services/project-runtime-config.service').projectRuntimeConfigService;
let domains: typeof import('../src/services/domain-binding.service').domainBindingService;
let rollout: typeof import('../src/services/rollout-request.service').rolloutRequestService;
let releasePolicy: typeof import('../src/services/project-release-policy.service').projectReleasePolicyService;

const ADMIN_TOKEN = 'admin-token-long-enough';

beforeAll(async () => {
  const env = {
    NODE_ENV: 'test',
    MOFU_ADMIN_TOKEN: ADMIN_TOKEN,
    MOFU_ADMIN_AUTH_ENABLED: 'true',
    MOFU_RELEASE_TOKEN: 'release-token-that-is-at-least-32-characters',
    MOFU_ADMIN_ORIGIN: 'https://admin.example.com',
    DB_HOST: 'localhost',
    DB_PORT: '3306',
    DB_USER: 'test',
    DB_PASSWORD: 'test',
    DB_NAME: 'test',
    OSS_REGION: 'oss-cn-test',
    OSS_BUCKET: 'test',
    OSS_ACCESS_KEY_ID: 'test',
    OSS_ACCESS_KEY_SECRET: 'test',
    RELEASE_PUBLIC_BASE_URL: 'https://cdn.example.com',
    RELEASE_ROOT_DOMAIN: 'example.com',
    AUTH_GATE_ENABLED: 'false',
    ANALYTICS_ENABLED: 'false',
  };
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  ({ app } = await import('../src/app'));
  ({ releaseService: releases } = await import('../src/services/release.service'));
  ({ projectRuntimeConfigService: runtimeSettings } = await import('../src/services/project-runtime-config.service'));
  ({ domainBindingService: domains } = await import('../src/services/domain-binding.service'));
  ({ rolloutRequestService: rollout } = await import('../src/services/rollout-request.service'));
  ({ projectReleasePolicyService: releasePolicy } = await import('../src/services/project-release-policy.service'));
});

afterAll(() => vi.unstubAllEnvs());

beforeEach(() => {
  vi.restoreAllMocks();
  upstream.fetch.mockReset();
  vi.spyOn(releases, 'findVersionTarget').mockImplementation(async (project, version) => ({
    project, version, previewId:'123456789abcde123456789a', legacyPreview:true, isCurrent:false,
  }));
  vi.spyOn(domains, 'resolveProjectByHost').mockResolvedValue(null);
  vi.spyOn(domains, 'listBindings').mockResolvedValue([]);
  vi.spyOn(rollout, 'select').mockResolvedValue({
    action: 'stable',
    runtimeConfig: null,
    stableRuntimeConfig: null,
    cacheIsolation: false,
    cookieAction: null,
    stableFallbackCookieAction: null,
  } as never);
});

describe('project offline policy & overview domain stats', () => {
  it('returns 503 offline HTML for browser requests and 503 for assets and runtime API when project is offline', async () => {
    vi.spyOn(runtimeSettings, 'getResolvedConfig').mockResolvedValue({
      accessPolicy: 'offline',
      routingMode: 'history',
      indexFile: 'index.html',
      assetPrefixes: ['assets'],
      displayName: '旧版官网',
      description: null,
    });

    const htmlRes = await request(app)
      .get('/')
      .set('Host', 'retired.example.com')
      .set('Accept', 'text/html')
      .expect(503);
    expect(htmlRes.headers['cache-control']).toContain('no-store');
    expect(htmlRes.text).toContain('旧版官网 已下线');

    const assetRes = await request(app)
      .get('/assets/app.js')
      .set('Host', 'retired.example.com')
      .expect(503);
    expect(assetRes.headers['cache-control']).toContain('no-store');

    const runtimeRes = await request(app)
      .get('/api/v1/releases/runtime')
      .set('Host', 'retired.example.com')
      .expect(503);
    expect(runtimeRes.body.code).toBe(503);
    expect(upstream.fetch).not.toHaveBeenCalled();
    expect(rollout.select).not.toHaveBeenCalled();
  });

  it('rejects setting mofu itself offline or unknown accessPolicy values', async () => {
    const updateSpy = vi.spyOn(runtimeSettings, 'updateConfig');

    await request(app)
      .put('/api/v1/releases/projects/mofu/runtime-settings')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .send({ accessPolicy: 'offline' })
      .expect(400);

    await request(app)
      .put('/api/v1/releases/projects/demo/runtime-settings')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .send({ accessPolicy: 'invalid-mode' })
      .expect(400);

    expect(updateSpy).not.toHaveBeenCalled();

    updateSpy.mockResolvedValue({
      routingMode: 'history',
      indexFile: 'index.html',
      assetPrefixes: ['assets'],
      accessPolicy: 'offline',
      displayName: 'Demo',
      description: null,
    });

    const okRes = await request(app)
      .put('/api/v1/releases/projects/demo/runtime-settings')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .send({ accessPolicy: 'offline' })
      .expect(200);
    expect(okRes.body.data.accessPolicy).toBe('offline');
  });

  it('includes domainCount and enabledDomainCount in project overviews', async () => {
    vi.spyOn(releases, 'getProjectOverviews').mockResolvedValue([
      {
        project: 'satori-web',
        displayName: 'Satori',
        description: null,
        routingMode: 'history',
        indexFile: 'index.html',
        accessPolicy: 'public',
        liveDomain: 'satori-web.example.com',
        liveUrl: 'https://satori-web.example.com',
        currentVersion: 2,
        currentVersionDomain: 'satori-web-v2.example.com',
        currentVersionUrl: 'https://satori-web-v2.example.com',
        latestAvailableVersion: 2,
        latestAvailableUrl: 'https://satori-web-v2.example.com',
        currentStatus: 'active',
        iconUrl: null,
        lastBuildVersion: 2,
        lastBuildStatus: 'active',
        lastBuildAt: new Date('2026-12-20T00:00:00Z'),
      },
    ]);
    vi.spyOn(domains, 'listBindings').mockResolvedValue([
      { id: 1, host: 'satori.example.com', project: 'satori-web', enabled: false } as never,
    ]);
    vi.spyOn(releasePolicy, 'getProjectPolicy').mockRejectedValue(new Error('skip'));

    const res = await request(app)
      .get('/api/v1/releases/projects/overview')
      .set('Authorization', `Bearer ${ADMIN_TOKEN}`)
      .expect(200);

    expect(res.body.data).toEqual([
      expect.objectContaining({
        project: 'satori-web',
        domainCount: 1,
        enabledDomainCount: 0,
      }),
    ]);
  });
});
