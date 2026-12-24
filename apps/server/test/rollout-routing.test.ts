import express from 'express';
import { Readable } from 'node:stream';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const managedReleaseMocks = vi.hoisted(() => ({
  fetch: vi.fn(),
  analyticsEnabled: false,
}));

vi.mock('../src/services/gate-brand-settings', () => ({ getGateBrand: async () => null }));
vi.mock('../src/config/database', () => ({
  AppDataSource: {},
  ensureDataSourceInitialized: vi.fn(),
}));

vi.mock('../src/config/env', () => ({
  getEnvironment: () => ({
    analyticsEnabled: managedReleaseMocks.analyticsEnabled,
    nodeEnv: 'test',
    port: 2003,
    adminToken: 'admin-token-that-is-long-enough-for-cookie-signing',
    releaseToken: 'release-token-that-is-long-enough-for-tests',
    adminOrigin: 'https://admin.example.com',
    database: {
      host: '127.0.0.1',
      port: 3306,
      username: 'mofu',
      password: 'secret',
      name: 'mofu_test',
      synchronize: false,
    },
    storage: {
      region: 'oss-cn-test',
      bucket: 'mofu-test',
      accessKeyId: 'test-key',
      accessKeySecret: 'test-secret',
      endpoint: null,
      publicBaseUrl: 'https://cdn.example.com',
    },
    releaseRootDomain: 'example.com',
    authGate: { enabled: false, password: '', cookieSecret: '' },
  }),
}));

vi.mock('../src/utils/managed-release-http', () => ({
  buildManagedReleaseRequestConfig: (config: object = {}) => config,
  fetchManagedRelease: managedReleaseMocks.fetch,
}));

import type { ProjectReleasePolicyView } from '../src/services/project-release-policy.service';
import {
  RolloutRequestService,
  rolloutRequestService,
  type RolloutRequestContext,
  type RolloutRuntimeConfig,
} from '../src/services/rollout-request.service';
import routes from '../src/routes';
import { authGateService } from '../src/services/auth-gate.service';
import { domainBindingService } from '../src/services/domain-binding.service';
import { projectRuntimeConfigService } from '../src/services/project-runtime-config.service';
import { releaseService } from '../src/services/release.service';
import { scriptConfigService } from '../src/services/script-config.service';
import { analyticsService } from '../src/analytics/service';
import { ROLLOUT_COOKIE_NAME } from '../src/utils/rollout-cookie';
import {
  getProjectAssetCacheHeaders,
  getProjectHtmlCacheHeaders,
} from '../src/utils/html-cache';

const ROOT_SECRET = 'admin-token-that-is-long-enough-for-cookie-signing';
const NOW = Date.UTC(2026, 7, 23, 12, 0, 0);

function runtime(id: number, version: number, isCurrent: boolean): RolloutRuntimeConfig {
  return {
    id,
    project: 'mofu',
    version,
    status: isCurrent ? 'active' : 'uploaded',
    isCurrent,
    publicUrl: `https://cdn.example.com/mofu/${version}/`,
    indexUrl: `https://cdn.example.com/mofu/${version}/index.html`,
  } as RolloutRuntimeConfig;
}

function policy(revision = 3): ProjectReleasePolicyView {
  return {
    project: 'mofu',
    buildMode: 'stage',
    enabled: true,
    revision,
    candidateBuildId: 22,
    rules: {
      schemaVersion: 1,
      groups: [
        {
          id: 'preview-query',
          name: 'Preview query',
          enabled: true,
          match: 'all',
          action: 'candidate',
          conditions: [
            { source: 'query', key: 'preview', operator: 'equals', value: 'yes' },
          ],
        },
      ],
    },
    stableBuild: {
      id: 21,
      project: 'mofu',
      version: 7,
      status: 'active',
      isCurrent: true,
      publicUrl: 'https://cdn.example.com/mofu/7/',
      createdAt: new Date(),
      activatedAt: new Date(),
    },
    candidateBuild: {
      id: 22,
      project: 'mofu',
      version: 8,
      status: 'uploaded',
      isCurrent: false,
      publicUrl: 'https://cdn.example.com/mofu/8/',
      createdAt: new Date(),
      activatedAt: null,
    },
  };
}

function rolloutContext(overrides: Partial<RolloutRequestContext> = {}): RolloutRequestContext {
  return {
    project: 'mofu',
    method: 'GET',
    path: '/',
    hostname: 'hachime.example.com',
    ip: '203.0.113.7',
    userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)',
    secChUaMobile: '?0',
    query: {},
    cookies: {},
    headers: {},
    isDocumentNavigation: true,
    responseKind: 'html',
    ...overrides,
  };
}

function setup(policyView = policy()) {
  const stable = runtime(21, 7, true);
  const candidate = runtime(22, 8, false);
  const policyReader = { getProjectPolicy: vi.fn().mockResolvedValue(policyView) };
  const runtimeReader = {
    getRuntimeConfig: vi.fn().mockResolvedValue(stable),
    getRuntimeConfigByVersion: vi.fn().mockImplementation(async (_project, version) => (
      version === 8 ? candidate : null
    )),
  };
  const service = new RolloutRequestService({
    policyReader,
    runtimeReader,
    signingRootSecret: () => ROOT_SECRET,
    now: () => NOW,
  });
  return { service, policyReader, runtimeReader, stable, candidate };
}

describe('public rollout request selection', () => {
  it('reevaluates a query on navigation and keeps candidate assets sticky', async () => {
    const { service } = setup();
    const navigation = await service.select(rolloutContext({ query: { preview: 'yes' } }));

    expect(navigation.action).toBe('candidate');
    expect(navigation.runtimeConfig?.id).toBe(22);
    expect(navigation.matchedGroupId).toBe('preview-query');
    expect(navigation.cookieAction?.type).toBe('set');

    const stickyValue = navigation.cookieAction?.type === 'set'
      ? navigation.cookieAction.value
      : '';
    const asset = await service.select(rolloutContext({
      path: '/assets/app.js',
      isDocumentNavigation: false,
      responseKind: 'asset',
      cookies: { [ROLLOUT_COOKIE_NAME]: stickyValue },
    }));

    expect(asset.action).toBe('candidate');
    expect(asset.runtimeConfig?.id).toBe(22);
    expect(asset.reason).toBe('sticky');
    expect(asset.cookieAction).toBeNull();
  });

  it('disables shared caching for staged HTML and assets without changing version caches', () => {
    expect(getProjectHtmlCacheHeaders(false, true)).toEqual({
      'Cache-Control': 'private, no-store, max-age=0',
      Pragma: 'no-cache',
    });
    expect(getProjectAssetCacheHeaders(true)).toEqual({
      'Cache-Control': 'private, no-store, max-age=0',
      Pragma: 'no-cache',
    });
    expect(getProjectHtmlCacheHeaders(false, false)).toEqual({
      'Cache-Control': 'public, max-age=60',
    });
    expect(getProjectAssetCacheHeaders(false)).toEqual({
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
  });

  it('uses the stable build for a control request and writes a stable binding', async () => {
    const { service } = setup();
    const result = await service.select(rolloutContext());

    expect(result.action).toBe('stable');
    expect(result.runtimeConfig?.id).toBe(21);
    expect(result.reason).toBe('no-match');
    expect(result.cookieAction?.type).toBe('set');
  });

  it('treats a tampered sticky like a normal stable request', async () => {
    const first = setup();
    const selected = await first.service.select(rolloutContext({ query: { preview: 'yes' } }));
    const valid = selected.cookieAction?.type === 'set' ? selected.cookieAction.value : '';
    const tampered = `${valid.slice(0, -1)}${valid.endsWith('A') ? 'B' : 'A'}`;

    const tamperedResult = await first.service.select(rolloutContext({
      path: '/assets/app.js',
      isDocumentNavigation: false,
      responseKind: 'asset',
      cookies: { [ROLLOUT_COOKIE_NAME]: tampered },
    }));
    expect(tamperedResult).toMatchObject({
      action: 'stable',
      reason: 'invalid-sticky',
      runtimeConfig: { id: 21 },
      cookieAction: null,
    });
  });

  it('fails closed for a signed candidate sticky invalidated by policy semantics', async () => {
    const first = setup();
    const selected = await first.service.select(rolloutContext({ query: { preview: 'yes' } }));
    const valid = selected.cookieAction?.type === 'set' ? selected.cookieAction.value : '';

    const changedCandidate = policy();
    changedCandidate.candidateBuildId = 23;
    if (!changedCandidate.candidateBuild) throw new Error('candidate fixture missing');
    changedCandidate.candidateBuild = {
      ...changedCandidate.candidateBuild,
      id: 23,
      version: 9,
      publicUrl: 'https://cdn.example.com/mofu/9/',
    };
    const disabled = { ...policy(), enabled: false };

    for (const [policyView, responseKind] of [
      [policy(4), 'asset'],
      [changedCandidate, 'runtime'],
      [disabled, 'html'],
    ] as const) {
      const current = setup(policyView);
      const result = await current.service.select(rolloutContext({
        path: responseKind === 'asset' ? '/assets/app.js' : '/fragment',
        isDocumentNavigation: false,
        responseKind,
        cookies: { [ROLLOUT_COOKIE_NAME]: valid },
      }));

      expect(result).toMatchObject({
        action: 'candidate',
        reason: 'candidate-unavailable',
        runtimeConfig: null,
        stableRuntimeConfig: { id: 21 },
        cookieAction: null,
        stableFallbackCookieAction: null,
      });
      expect(current.runtimeReader.getRuntimeConfigByVersion).not.toHaveBeenCalled();
    }
  });

  it('reevaluates and overwrites an old candidate sticky on document navigation', async () => {
    const first = setup();
    const selected = await first.service.select(rolloutContext({ query: { preview: 'yes' } }));
    const valid = selected.cookieAction?.type === 'set' ? selected.cookieAction.value : '';

    const nextRevision = setup(policy(4));
    const navigation = await nextRevision.service.select(rolloutContext({
      cookies: { [ROLLOUT_COOKIE_NAME]: valid },
    }));
    expect(navigation).toMatchObject({
      action: 'stable',
      reason: 'no-match',
      runtimeConfig: { id: 21 },
      cookieAction: { type: 'set' },
    });
  });

  it('overwrites an old candidate sticky when candidate loading fails on navigation', async () => {
    const { service, runtimeReader } = setup();
    const first = await service.select(rolloutContext({ query: { preview: 'yes' } }));
    const candidateSticky = first.cookieAction?.type === 'set' ? first.cookieAction.value : '';
    runtimeReader.getRuntimeConfigByVersion.mockResolvedValue(null);

    const fallbackNavigation = await service.select(rolloutContext({
      query: { preview: 'yes' },
      cookies: { [ROLLOUT_COOKIE_NAME]: candidateSticky },
    }));
    expect(fallbackNavigation).toMatchObject({
      action: 'stable',
      reason: 'invalid-state',
      runtimeConfig: { id: 21 },
      cookieAction: { type: 'set' },
    });

    const stableSticky = fallbackNavigation.cookieAction?.type === 'set'
      ? fallbackNavigation.cookieAction.value
      : '';
    const nextAsset = await service.select(rolloutContext({
      path: '/assets/app.js',
      isDocumentNavigation: false,
      responseKind: 'asset',
      cookies: { [ROLLOUT_COOKIE_NAME]: stableSticky },
    }));
    expect(nextAsset).toMatchObject({
      action: 'stable',
      reason: 'sticky',
      runtimeConfig: { id: 21 },
    });
    expect(runtimeReader.getRuntimeConfigByVersion).toHaveBeenCalledTimes(2);
  });

  it('does not fetch a stable asset when a sticky candidate runtime is unavailable', async () => {
    const { service, runtimeReader } = setup();
    const first = await service.select(rolloutContext({ query: { preview: 'yes' } }));
    const candidateSticky = first.cookieAction?.type === 'set' ? first.cookieAction.value : '';
    runtimeReader.getRuntimeConfigByVersion.mockResolvedValue(null);

    const asset = await service.select(rolloutContext({
      path: '/assets/app.js',
      isDocumentNavigation: false,
      responseKind: 'asset',
      cookies: { [ROLLOUT_COOKIE_NAME]: candidateSticky },
    }));

    expect(asset).toMatchObject({
      action: 'candidate',
      reason: 'candidate-unavailable',
      runtimeConfig: null,
      stableRuntimeConfig: { id: 21 },
      cookieAction: null,
    });
  });

  it('does not prepare a stable fallback for sticky candidate fragments', async () => {
    const { service } = setup();
    const first = await service.select(rolloutContext({ query: { preview: 'yes' } }));
    const candidateSticky = first.cookieAction?.type === 'set' ? first.cookieAction.value : '';

    const fragment = await service.select(rolloutContext({
      path: '/fragment',
      isDocumentNavigation: false,
      responseKind: 'html',
      cookies: { [ROLLOUT_COOKIE_NAME]: candidateSticky },
    }));

    expect(fragment).toMatchObject({
      action: 'candidate',
      reason: 'sticky',
      runtimeConfig: { id: 22 },
      stableFallbackCookieAction: null,
    });
  });

  it('accepts a historical active non-current candidate consistently', async () => {
    const legacyPolicy = policy();
    if (!legacyPolicy.candidateBuild) throw new Error('candidate fixture missing');
    legacyPolicy.candidateBuild.status = 'active';
    const { service, runtimeReader } = setup(legacyPolicy);
    runtimeReader.getRuntimeConfigByVersion.mockResolvedValue({
      ...runtime(22, 8, false),
      status: 'active',
    });

    const result = await service.select(rolloutContext({ query: { preview: 'yes' } }));

    expect(result).toMatchObject({
      action: 'candidate',
      reason: 'rule-match',
      runtimeConfig: { id: 22, status: 'active' },
    });
  });

  it('bypasses policy and sticky state on an explicit project-vN host', async () => {
    const { service, policyReader, runtimeReader } = setup();
    runtimeReader.getRuntimeConfigByVersion.mockResolvedValue(runtime(30, 6, false));

    const result = await service.select(rolloutContext({ version: 6 }));

    expect(result.runtimeConfig?.version).toBe(6);
    expect(result.reason).toBe('explicit-version');
    expect(result.cacheIsolation).toBe(false);
    expect(result.cookieAction).toBeNull();
    expect(policyReader.getProjectPolicy).not.toHaveBeenCalled();
    expect(runtimeReader.getRuntimeConfig).not.toHaveBeenCalled();
  });

  it.each([
    ['bot', { userAgent: 'Googlebot/2.1' }],
    ['HEAD', { method: 'HEAD' }],
    ['robots', { path: '/robots.txt' }],
    ['sitemap', { path: '/sitemap.xml' }],
  ])('fails stable for %s traffic', async (_label, overrides) => {
    const { service, runtimeReader } = setup();
    const result = await service.select(rolloutContext({
      query: { preview: 'yes' },
      ...overrides,
    }));

    expect(result.action).toBe('stable');
    expect(result.reason).toBe('excluded-request');
    expect(runtimeReader.getRuntimeConfigByVersion).not.toHaveBeenCalled();
  });

  it('fails stable and isolates cache when policy loading fails', async () => {
    const { service, policyReader } = setup();
    policyReader.getProjectPolicy.mockRejectedValue(new Error('database unavailable'));

    const result = await service.select(rolloutContext({ query: { preview: 'yes' } }));

    expect(result.action).toBe('stable');
    expect(result.runtimeConfig?.id).toBe(21);
    expect(result.reason).toBe('policy-unavailable');
    expect(result.cacheIsolation).toBe(true);
    expect(result.cookieAction).toBeNull();
  });

  it('treats a corrupted stored policy envelope as isolated invalid state', async () => {
    const corrupted = {
      ...policy(),
      enabled: false,
      buildMode: 'legacy',
    } as unknown as ProjectReleasePolicyView;
    const { service } = setup(corrupted);

    const result = await service.select(rolloutContext());

    expect(result).toMatchObject({
      action: 'stable',
      reason: 'invalid-state',
      cacheIsolation: true,
      runtimeConfig: { id: 21 },
    });
  });
});

const runtimeSettings = {
  routingMode: 'history' as const,
  indexFile: 'index.html',
  assetPrefixes: ['assets/'],
  accessPolicy: 'public' as const,
  displayName: null,
  description: null,
};

function publicApp() {
  const app = express();
  app.set('trust proxy', 'loopback');
  app.use(routes);
  return app;
}

function candidateSelection(): Awaited<ReturnType<typeof rolloutRequestService.select>> {
  return {
    action: 'candidate',
    reason: 'rule-match',
    runtimeConfig: runtime(22, 8, false),
    stableRuntimeConfig: runtime(21, 7, true),
    cacheIsolation: true,
    matchedGroupId: 'preview-query',
    cookieAction: { type: 'set', value: 'candidate-cookie' },
    stableFallbackCookieAction: { type: 'set', value: 'stable-cookie' },
  };
}

describe('public rollout routes', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    managedReleaseMocks.analyticsEnabled = false;
    managedReleaseMocks.fetch.mockReset();
    vi.spyOn(domainBindingService, 'resolveProjectByHost').mockResolvedValue(null);
    vi.spyOn(projectRuntimeConfigService, 'getResolvedConfig').mockResolvedValue(runtimeSettings);
    vi.spyOn(scriptConfigService, 'getEnabledProjectScripts').mockResolvedValue([]);
  });

  it.each(['history', 'static'] as const)('injects analytics into actual managed %s HTML only when enabled', async (routingMode) => {
    managedReleaseMocks.analyticsEnabled = true;
    vi.mocked(projectRuntimeConfigService.getResolvedConfig).mockResolvedValue({ ...runtimeSettings, routingMode });
    vi.spyOn(rolloutRequestService, 'select').mockResolvedValue(candidateSelection());
    managedReleaseMocks.fetch.mockResolvedValue({ data: '<html><head></head><body>project</body></html>', headers: { 'content-type': 'text/html' } });
    const load = () => request(publicApp()).get('/about').set('Host', 'hachime.example.com').set('Accept', 'text/html').set('Sec-Fetch-Dest', 'document').set('Sec-Fetch-Mode', 'navigate');
    const enabled = await load().expect(200);
    expect(enabled.text).toContain('id="mofu-analytics"');
    managedReleaseMocks.analyticsEnabled = false;
    const disabled = await load().expect(200);
    expect(disabled.text).not.toContain('id="mofu-analytics"');
  });

  it('collects only actual configured release hosts or bound custom domains', async () => {
    managedReleaseMocks.analyticsEnabled = true;
    const record = vi.spyOn(analyticsService, 'record').mockResolvedValue(undefined);
    vi.spyOn(releaseService, 'getRuntimeConfig').mockResolvedValue(runtime(21, 7, true) as never);
    const app = express(); app.use(express.json()); app.use('/api/v1', routes);
    const post = (host: string) => request(app).post('/api/v1/analytics/collect').set('Host', host).set('Origin', `http://${host}`).send({ path: '/docs' });
    await post('hachime.example.com').expect(204);
    expect(record).toHaveBeenCalledWith('hachime', '/docs', 'direct', expect.any(Date), expect.objectContaining({ country: 'ZZ' }), undefined);
    await post('mofu.attacker.example').expect(404);
    expect(record).toHaveBeenCalledTimes(1);
    vi.mocked(domainBindingService.resolveProjectByHost).mockResolvedValue({ project: 'custom' });
    await post('custom.example.net').expect(204);
    expect(record).toHaveBeenLastCalledWith('custom', '/docs', 'direct', expect.any(Date), expect.objectContaining({ country: 'ZZ' }), undefined);
  });

  it('limits project build queries without changing the response shape', async () => {
    const listBuilds = vi.spyOn(releaseService, 'listBuilds').mockResolvedValue([]);

    const response = await request(publicApp())
      .get('/releases/projects/mofu/builds?limit=10')
      .expect(200);

    expect(response.body.data).toEqual([]);
    expect(listBuilds).toHaveBeenCalledWith('mofu', 10);

    await request(publicApp())
      .get('/releases/projects/mofu/builds?limit=0')
      .expect(400);
    expect(listBuilds).toHaveBeenCalledOnce();
  });

  it('falls back candidate HTML before sending bytes and rewrites sticky to stable', async () => {
    vi.spyOn(rolloutRequestService, 'select').mockResolvedValue(candidateSelection());
    managedReleaseMocks.fetch.mockImplementation(async (url: string) => {
      if (url.includes('/8/')) {
        throw { isAxiosError: true, response: { status: 404 } };
      }
      return {
        data: '<!doctype html><html><head></head><body>stable</body></html>',
        headers: { 'content-type': 'text/html' },
      };
    });

    const response = await request(publicApp())
      .get('/?preview=yes')
      .set('Host', 'hachime.example.com')
      .set('Accept', 'text/html')
      .set('Sec-Fetch-Dest', 'document')
      .set('Sec-Fetch-Mode', 'navigate')
      .expect(200);

    expect(managedReleaseMocks.fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://cdn.example.com/mofu/8/index.html',
      'https://cdn.example.com/mofu/7/index.html',
    ]);
    expect(response.headers['x-release-version']).toBe('7');
    expect(response.headers['cache-control']).toBe('private, no-store, max-age=0');
    expect(response.headers['clear-site-data']).toBeUndefined();
    expect(response.headers.vary).toContain('Cookie');
    expect(response.headers['set-cookie']?.join(';')).toContain(
      '__Host-mofu_rollout=stable-cookie',
    );
    expect(response.headers['set-cookie']?.join(';')).not.toContain('candidate-cookie');
  });

  it('fails a candidate fragment closed without fetching stable HTML or changing sticky', async () => {
    vi.spyOn(rolloutRequestService, 'select').mockResolvedValue({
      ...candidateSelection(),
      cookieAction: null,
      stableFallbackCookieAction: null,
    });
    managedReleaseMocks.fetch.mockImplementation(async (url: string) => {
      if (url.includes('/8/')) {
        throw { isAxiosError: true, response: { status: 404 } };
      }
      throw new Error(`unexpected stable fetch: ${url}`);
    });

    const response = await request(publicApp())
      .get('/fragment')
      .set('Host', 'hachime.example.com')
      .set('Accept', '*/*')
      .set('Sec-Fetch-Dest', 'empty')
      .set('Sec-Fetch-Mode', 'cors')
      .expect(404);

    expect(managedReleaseMocks.fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://cdn.example.com/mofu/8/index.html',
    ]);
    expect(response.headers['x-release-version']).toBeUndefined();
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('private, no-store, max-age=0');
    expect(response.headers.vary).toContain('Cookie');
  });

  it('fails an HTML request without Fetch Metadata closed instead of guessing navigation', async () => {
    vi.spyOn(rolloutRequestService, 'select').mockResolvedValue({
      ...candidateSelection(),
      cookieAction: null,
      stableFallbackCookieAction: null,
    });
    managedReleaseMocks.fetch.mockRejectedValue({
      isAxiosError: true,
      response: { status: 404 },
    });

    const response = await request(publicApp())
      .get('/releases/index')
      .set('Host', 'hachime.example.com')
      .set('Accept', 'text/html')
      .expect(404);

    expect(managedReleaseMocks.fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://cdn.example.com/mofu/8/index.html',
    ]);
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('private, no-store, max-age=0');
    expect(response.headers.vary).toContain('Cookie');
  });

  it('selects candidate HTML through the public releases index endpoint', async () => {
    vi.spyOn(rolloutRequestService, 'select').mockResolvedValue(candidateSelection());
    managedReleaseMocks.fetch.mockResolvedValue({
      data: '<!doctype html><html><head></head><body>candidate</body></html>',
      headers: { 'content-type': 'text/html' },
    });

    const response = await request(publicApp())
      .get('/releases/index?preview=yes')
      .set('Host', 'hachime.example.com')
      .set('Accept', 'text/html')
      .set('Sec-Fetch-Dest', 'document')
      .set('Sec-Fetch-Mode', 'navigate')
      .expect(200);

    expect(managedReleaseMocks.fetch).toHaveBeenCalledWith(
      'https://cdn.example.com/mofu/8/index.html',
      expect.objectContaining({ responseType: 'text' }),
    );
    expect(response.headers['x-release-version']).toBe('8');
    expect(response.text).toContain('name="mofu:rolloutVariant" content="candidate"');
    const setCookie = response.headers['set-cookie']?.join(';') || '';
    expect(setCookie).toContain('__Host-mofu_rollout=candidate-cookie');
    expect(setCookie).toContain('Path=/');
    expect(setCookie).toContain('HttpOnly');
    expect(setCookie).toContain('Secure');
    expect(setCookie).toContain('SameSite=Lax');
    expect(setCookie).not.toContain('Domain=');
    expect(response.headers['cache-control']).toBe('private, no-store, max-age=0');
    expect(response.headers['clear-site-data']).toBeUndefined();
  });

  it('uses the selected candidate for static HTML routes', async () => {
    vi.mocked(projectRuntimeConfigService.getResolvedConfig).mockResolvedValue({
      ...runtimeSettings,
      routingMode: 'static',
    });
    vi.spyOn(rolloutRequestService, 'select').mockResolvedValue(candidateSelection());
    managedReleaseMocks.fetch.mockResolvedValue({
      data: '<!doctype html><html><head></head><body>candidate about</body></html>',
      headers: { 'content-type': 'text/html' },
    });

    const response = await request(publicApp())
      .get('/about?preview=yes')
      .set('Host', 'hachime.example.com')
      .set('Accept', 'text/html')
      .set('Sec-Fetch-Dest', 'document')
      .set('Sec-Fetch-Mode', 'navigate')
      .expect(200);

    expect(managedReleaseMocks.fetch).toHaveBeenCalledWith(
      'https://cdn.example.com/mofu/8/about/index.html',
      expect.objectContaining({ responseType: 'text' }),
    );
    expect(response.headers['x-release-version']).toBe('8');
    expect(response.text).toContain('name="mofu:rolloutVariant" content="candidate"');
    expect(response.headers['cache-control']).toBe('private, no-store, max-age=0');
    expect(response.headers['clear-site-data']).toBeUndefined();
  });

  it('never fetches a stable asset after a candidate asset 404', async () => {
    vi.spyOn(rolloutRequestService, 'select').mockResolvedValue(candidateSelection());
    managedReleaseMocks.fetch.mockRejectedValue({
      isAxiosError: true,
      response: { status: 404 },
    });

    const response = await request(publicApp())
      .get('/assets/app.js')
      .set('Host', 'hachime.example.com')
      .set('Accept', '*/*')
      .set('Sec-Fetch-Dest', 'script')
      .expect(404);

    expect(managedReleaseMocks.fetch).toHaveBeenCalledTimes(1);
    expect(managedReleaseMocks.fetch).toHaveBeenCalledWith(
      'https://cdn.example.com/mofu/8/assets/app.js',
      expect.objectContaining({ responseType: 'stream' }),
    );
    expect(response.headers['cache-control']).toBe('private, no-store, max-age=0');
    expect(response.headers['clear-site-data']).toBeUndefined();
    expect(response.headers.vary).toContain('Cookie');
  });

  it('does not fetch a stable asset when sticky candidate resolution is unavailable', async () => {
    vi.spyOn(rolloutRequestService, 'select').mockResolvedValue({
      action: 'candidate',
      reason: 'candidate-unavailable',
      runtimeConfig: null,
      stableRuntimeConfig: runtime(21, 7, true),
      cacheIsolation: true,
      matchedGroupId: 'preview-query',
      cookieAction: null,
      stableFallbackCookieAction: null,
    });

    const response = await request(publicApp())
      .get('/assets/app.js')
      .set('Host', 'hachime.example.com')
      .set('Accept', '*/*')
      .set('Sec-Fetch-Dest', 'script')
      .expect(404);

    expect(managedReleaseMocks.fetch).not.toHaveBeenCalled();
    expect(response.headers['cache-control']).toBe('private, no-store, max-age=0');
    expect(response.headers.vary).toContain('Cookie');
    expect(response.headers['set-cookie']).toBeUndefined();
  });

  it('does not return stable runtime when signed candidate intent is unavailable', async () => {
    vi.spyOn(rolloutRequestService, 'select').mockResolvedValue({
      action: 'candidate',
      reason: 'candidate-unavailable',
      runtimeConfig: null,
      stableRuntimeConfig: runtime(21, 7, true),
      cacheIsolation: true,
      matchedGroupId: 'preview-query',
      cookieAction: null,
      stableFallbackCookieAction: null,
    });

    const response = await request(publicApp())
      .get('/releases/runtime')
      .set('Host', 'hachime.example.com')
      .set('Accept', 'application/json')
      .expect(404);

    expect(response.body.data).toBeNull();
    expect(response.headers['set-cookie']).toBeUndefined();
    expect(response.headers['cache-control']).toBe('private, no-store, max-age=0');
    expect(response.headers.vary).toContain('Cookie');
  });

  it('does not clear browser caches on an explicit version HTML response', async () => {
    vi.mocked(domainBindingService.resolveProjectByHost).mockResolvedValue({ project: 'other' });
    vi.spyOn(rolloutRequestService, 'select').mockResolvedValue({
      action: 'stable',
      reason: 'explicit-version',
      runtimeConfig: runtime(21, 7, false),
      stableRuntimeConfig: null,
      cacheIsolation: false,
      matchedGroupId: null,
      cookieAction: null,
      stableFallbackCookieAction: null,
    });
    managedReleaseMocks.fetch.mockResolvedValue({
      data: '<!doctype html><html><head></head><body>version seven</body></html>',
      headers: { 'content-type': 'text/html' },
    });

    const response = await request(publicApp())
      .get('/')
      .set('Host', 'mofu-v7.example.com')
      .set('Accept', 'text/html')
      .set('Sec-Fetch-Dest', 'document')
      .set('Sec-Fetch-Mode', 'navigate')
      .expect(200);

    expect(response.headers['cache-control']).toBe('public, max-age=60');
    expect(response.headers['clear-site-data']).toBeUndefined();
    expect(response.headers.vary || '').not.toContain('Cookie');
    expect(domainBindingService.resolveProjectByHost).not.toHaveBeenCalled();
  });

  it('keeps explicit version assets immutable and bypasses rollout cache isolation', async () => {
    vi.mocked(domainBindingService.resolveProjectByHost).mockResolvedValue({ project: 'other' });
    const explicitRuntime = runtime(21, 7, false);
    const select = vi.spyOn(rolloutRequestService, 'select').mockResolvedValue({
      action: 'stable',
      reason: 'explicit-version',
      runtimeConfig: explicitRuntime,
      stableRuntimeConfig: null,
      cacheIsolation: false,
      matchedGroupId: null,
      cookieAction: null,
      stableFallbackCookieAction: null,
    });
    managedReleaseMocks.fetch.mockResolvedValue({
      data: Readable.from(['version-seven']),
      headers: { 'content-type': 'application/javascript' },
    });

    const response = await request(publicApp())
      .get('/assets/app.js')
      .set('Host', 'mofu-v7.example.com')
      .set('Accept', '*/*')
      .set('Sec-Fetch-Dest', 'script')
      .expect(200);

    expect(select).toHaveBeenCalledWith(expect.objectContaining({
      project: 'mofu',
      version: 7,
    }));
    expect(domainBindingService.resolveProjectByHost).not.toHaveBeenCalled();
    expect(response.headers['cache-control']).toBe('public, max-age=31536000, immutable');
    expect(response.headers.vary || '').not.toContain('Cookie');
    expect(response.text).toBe('version-seven');
  });

  it('never marks an explicit version asset error immutable', async () => {
    vi.spyOn(rolloutRequestService, 'select').mockResolvedValue({
      action: 'stable',
      reason: 'explicit-version',
      runtimeConfig: runtime(21, 7, false),
      stableRuntimeConfig: null,
      cacheIsolation: false,
      matchedGroupId: null,
      cookieAction: null,
      stableFallbackCookieAction: null,
    });
    managedReleaseMocks.fetch.mockRejectedValue({
      isAxiosError: true,
      response: { status: 404 },
    });

    const response = await request(publicApp())
      .get('/assets/missing.js')
      .set('Host', 'mofu-v7.example.com')
      .set('Accept', '*/*')
      .set('Sec-Fetch-Dest', 'script')
      .expect(404);

    expect(response.headers['cache-control']).toBe('private, no-store, max-age=0');
    expect(response.headers.vary || '').not.toContain('Cookie');
  });

  it('checks the passcode gate before HTML selection regardless of Accept', async () => {
    const select = vi.spyOn(rolloutRequestService, 'select');
    vi.spyOn(authGateService, 'shouldProtectProject').mockReturnValue(true);
    vi.spyOn(authGateService, 'hasAuthCookie').mockReturnValue(false);
    vi.spyOn(releaseService, 'getRuntimeConfig').mockResolvedValue(runtime(90, 1, true));
    managedReleaseMocks.fetch.mockResolvedValue({
      data: '<!doctype html><html><head></head><body>auth</body></html>',
      headers: { 'content-type': 'text/html' },
    });

    for (const pathname of ['/', '/releases/index']) {
      const response = await request(publicApp())
        .get(pathname)
        .set('Host', 'hachime.example.com')
        .set('Accept', '*/*')
        .expect(401);

      expect(response.headers['cache-control']).toBe('private, no-store, max-age=0');
      expect(response.headers.vary).toContain('Cookie');
    }
    expect(select).not.toHaveBeenCalled();
  });

  it('checks the passcode before static HTML and real assets', async () => {
    vi.mocked(projectRuntimeConfigService.getResolvedConfig).mockResolvedValue({
      ...runtimeSettings,
      routingMode: 'static',
    });
    const select = vi.spyOn(rolloutRequestService, 'select').mockResolvedValue({
      ...candidateSelection(),
      action: 'stable',
      runtimeConfig: runtime(21, 7, true),
      cookieAction: null,
      stableFallbackCookieAction: null,
    });
    vi.spyOn(authGateService, 'shouldProtectProject').mockReturnValue(true);
    vi.spyOn(authGateService, 'hasAuthCookie').mockReturnValue(false);
    vi.spyOn(releaseService, 'getRuntimeConfig').mockResolvedValue(runtime(90, 1, true));
    managedReleaseMocks.fetch.mockResolvedValue({
      data: '<!doctype html><html><head></head><body>auth</body></html>',
      headers: { 'content-type': 'text/html' },
    });

    await request(publicApp())
      .get('/about')
      .set('Host', 'hachime.example.com')
      .set('Accept', '*/*')
      .expect(401);
    expect(select).not.toHaveBeenCalled();

    managedReleaseMocks.fetch.mockResolvedValue({
      data: Readable.from(['asset']),
      headers: { 'content-type': 'application/javascript' },
    });
    await request(publicApp())
      .get('/assets/app.js')
      .set('Host', 'hachime.example.com')
      .set('Accept', '*/*')
      .expect(401);
    expect(select).not.toHaveBeenCalled();
    expect(managedReleaseMocks.fetch).not.toHaveBeenCalled();
  });

  it('isolates the public runtime payload for a staged live host', async () => {
    const select = vi.spyOn(rolloutRequestService, 'select').mockResolvedValue({
      ...candidateSelection(),
      action: 'stable',
      reason: 'policy-inactive',
      runtimeConfig: runtime(21, 7, true),
      cookieAction: null,
      stableFallbackCookieAction: null,
    });

    const response = await request(publicApp())
      .get('/releases/runtime')
      .set('Host', 'hachime.example.com')
      .set('Accept', 'application/json')
      .expect(200);

    expect(response.body.data).toMatchObject({ project: 'mofu', version: 7 });
    expect(response.body.data).not.toHaveProperty('id');
    expect(response.body.data).not.toHaveProperty('buildInfo');
    expect(response.headers['cache-control']).toBe('private, no-store, max-age=0');
    expect(response.headers.vary).toContain('Cookie');
    expect(select).toHaveBeenCalledWith(expect.objectContaining({
      isDocumentNavigation: false,
    }));
  });

  it('applies the same no-store boundary to a staged custom domain', async () => {
    vi.mocked(domainBindingService.resolveProjectByHost).mockResolvedValue({ project: 'mofu' });
    const select = vi.spyOn(rolloutRequestService, 'select').mockResolvedValue({
      ...candidateSelection(),
      action: 'stable',
      reason: 'policy-inactive',
      runtimeConfig: runtime(21, 7, true),
      cookieAction: null,
      stableFallbackCookieAction: null,
    });

    const response = await request(publicApp())
      .get('/releases/runtime')
      .set('Host', 'preview.customer.test')
      .set('Accept', 'application/json')
      .expect(200);

    expect(select).toHaveBeenCalledWith(expect.objectContaining({
      project: 'mofu',
      hostname: 'preview.customer.test',
      version: undefined,
    }));
    expect(response.headers['cache-control']).toBe('private, no-store, max-age=0');
    expect(response.headers.vary).toContain('Cookie');
  });

  it('keeps staged fallback errors isolated when the 404 project is unavailable', async () => {
    vi.spyOn(rolloutRequestService, 'select').mockResolvedValue({
      action: 'stable',
      reason: 'invalid-state',
      runtimeConfig: null,
      stableRuntimeConfig: null,
      cacheIsolation: true,
      matchedGroupId: null,
      cookieAction: null,
      stableFallbackCookieAction: null,
    });
    vi.spyOn(releaseService, 'getRuntimeConfig').mockResolvedValue(null);

    const response = await request(publicApp())
      .get('/')
      .set('Host', 'hachime.example.com')
      .set('Accept', 'text/html')
      .set('Sec-Fetch-Dest', 'document')
      .set('Sec-Fetch-Mode', 'navigate')
      .expect(404);

    expect(response.headers['cache-control']).toBe('private, no-store, max-age=0');
    expect(response.headers['clear-site-data']).toBeUndefined();
    expect(response.headers.vary).toContain('Cookie');
  });

  it('does not treat fetch-style HTML responses as document navigation', async () => {
    const select = vi.spyOn(rolloutRequestService, 'select').mockResolvedValue({
      ...candidateSelection(),
      action: 'stable',
      reason: 'sticky',
      runtimeConfig: runtime(21, 7, true),
      cookieAction: null,
      stableFallbackCookieAction: null,
    });

    await request(publicApp())
      .get('/releases/runtime')
      .set('Host', 'hachime.example.com')
      .set('Accept', 'text/html')
      .set('Sec-Fetch-Dest', 'empty')
      .set('Sec-Fetch-Mode', 'cors')
      .expect(200);

    expect(select).toHaveBeenCalledWith(expect.objectContaining({
      isDocumentNavigation: false,
    }));
  });
});

it('keeps a signed sample across reloads and widening a cohort, including stable traffic', async () => {
  const view = policy();
  const rule = { source: 'percentage' as const, percent: 10 };
  view.rules.groups[0].conditions = [rule];
  const { policyReader, runtimeReader } = setup(view);
  const chooseBucket = vi.fn().mockReturnValueOnce(15).mockReturnValue(85);
  const service = new RolloutRequestService({
    policyReader, runtimeReader, signingRootSecret: () => ROOT_SECRET, now: () => NOW, chooseBucket,
  });
  const first = await service.select(rolloutContext());
  expect(first.action).toBe('stable');
  if (first.cookieAction?.type !== 'set') throw Error('Missing rollout cookie');
  const cookies = { [ROLLOUT_COOKIE_NAME]: first.cookieAction.value };
  expect((await service.select(rolloutContext({ cookies }))).action).toBe('stable');
  view.revision++;
  rule.percent = 20;
  const expanded = await service.select(rolloutContext({cookies}));
  expect(expanded.action).toBe('candidate');
  if (expanded.cookieAction?.type !== 'set') throw Error('Missing candidate cookie');
  const assigned = { [ROLLOUT_COOKIE_NAME]: expanded.cookieAction.value };
  expect((await service.select(rolloutContext({cookies:assigned,isDocumentNavigation:false,responseKind:'asset'}))).action).toBe('candidate');
  view.revision++;
  rule.percent = 50;
  const afterWidening = await service.select(rolloutContext({ cookies:assigned, isDocumentNavigation:false, responseKind:'asset' }));
  expect(afterWidening.action).toBe('candidate');
  expect(afterWidening.runtimeConfig?.id).toBe(22);
  rule.percent = 5;
  view.revision++;
  const afterReduction = await service.select(rolloutContext({ cookies:assigned, isDocumentNavigation:false,responseKind:'asset' }));
  expect(afterReduction.runtimeConfig).toBeNull();
  expect(afterReduction.reason).toBe('candidate-unavailable');
  expect(chooseBucket).toHaveBeenCalledTimes(1);
  expect((await service.select(rolloutContext({cookies:{[ROLLOUT_COOKIE_NAME]:'invalid'}}))).action).toBe('stable');
  expect(chooseBucket).toHaveBeenCalledTimes(2);
});
