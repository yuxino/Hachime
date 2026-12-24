import express from 'express';
import request from 'supertest';
import { Readable } from 'node:stream';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import routes from '../src/routes';
import { analyticsService } from '../src/analytics/service';
import { domainBindingService } from '../src/services/domain-binding.service';
import { projectRuntimeConfigService } from '../src/services/project-runtime-config.service';
import { releaseService } from '../src/services/release.service';
import { rolloutRequestService } from '../src/services/rollout-request.service';
import { scriptConfigService } from '../src/services/script-config.service';

const upstream = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('../src/config/database', () => ({ AppDataSource: {}, ensureDataSourceInitialized: vi.fn() }));
vi.mock('../src/config/env', () => ({ getEnvironment: () => ({
  nodeEnv: 'test', analyticsEnabled: true, adminOrigin: 'https://admin.example.com',
  releaseRootDomain: 'example.com', storage: { publicBaseUrl: 'https://storage.example.com' },
  authGate: { enabled: false },
}) }));
vi.mock('../src/utils/managed-release-http', () => ({ fetchManagedRelease: upstream.fetch }));

const runtime = {
  project: 'sora', version: 3, status: 'active', isCurrent: true,
  ossPrefix: 'fe-build/sora/3/', publicUrl: 'https://storage.example.com/fe-build/sora/3/',
  indexUrl: 'https://storage.example.com/fe-build/sora/3/index.html',
  buildInfo: { gitCommit: 'aabbccddeeff', gitBranch: 'internal-branch' },
};
const settings = {
  routingMode: 'history' as const, accessPolicy: 'public' as const, indexFile: 'index.html',
  assetPrefixes: ['assets/'], displayName: null, description: null,
};

// Exercise the router after previewBoundary has identified and authenticated the target.
function gateway(kind: 'version' | 'environment' | 'console' | 'live') {
  const app = express();
  app.use(express.json());
  app.use((_req, res, next) => {
    res.locals.gatewayTarget = kind === 'console' ? null : { project: 'sora', version: kind === 'version' ? 3 : undefined };
    res.locals.isPreview = kind === 'environment' || kind === 'version';
    next();
  });
  app.use(routes);
  return app;
}

beforeEach(() => {
  vi.restoreAllMocks();
  vi.spyOn(projectRuntimeConfigService, 'getResolvedConfig').mockResolvedValue(settings);
  vi.spyOn(scriptConfigService, 'getEnabledProjectScripts').mockResolvedValue([]);
  vi.spyOn(analyticsService, 'record').mockResolvedValue(undefined);
  vi.spyOn(domainBindingService, 'resolveProjectByHost').mockResolvedValue(null);
  vi.spyOn(releaseService, 'getRuntimeConfig').mockResolvedValue(runtime as never);
  vi.spyOn(rolloutRequestService, 'select').mockResolvedValue({
    action: 'stable', runtimeConfig: runtime, cacheIsolation: false, cookieAction: null,
  } as never);
  upstream.fetch.mockReset().mockImplementation(async (_url: string, config: { responseType: string }) => (
    config.responseType === 'stream'
      ? { data: Readable.from(['hello']), headers: { 'content-type': 'text/javascript', 'content-location': runtime.publicUrl, 'x-oss-request-id': 'origin' } }
      : { data: '<html><head></head><body>hello</body></html>', headers: { 'content-type': 'text/html' } }
  ));
});

describe('preview isolation after authorization', () => {
  it.each(['environment', 'version'] as const)('omits tracking and origin metadata on %s HTML and streamed assets', async kind => {
    const app = gateway(kind);
    const get = (path: string) => request(app).get(path).set('Host', 'sora.example.com');
    for (const path of ['/', '/guide.html', '/releases/index']) {
      const result = await get(path).expect(200);
      expect(result.text).toContain('mofu:version');
      expect(result.text).not.toMatch(/mofu-analytics|storage\.example|fe-build|internal-branch|aabbccddeeff/);
      expect(Object.keys(result.headers)).not.toContain('x-release-oss-prefix');
      expect(Object.keys(result.headers)).not.toContain('x-release-public-url');
      expect(Object.keys(result.headers)).not.toContain('x-release-build-branch');
    }
    const asset = await get('/assets/app.js').expect(200);
    expect(asset.headers['content-type']).toContain('text/javascript');
    expect(asset.headers).not.toHaveProperty('content-location');
    expect(asset.headers).not.toHaveProperty('x-oss-request-id');
  });

  it('ignores explicit collection attempts in previews but still records production visits', async () => {
    const collect = (kind: 'version' | 'environment' | 'live') => request(gateway(kind))
      .post('/analytics/collect').set('Host', 'sora.example.com').set('Origin', 'http://sora.example.com').send({ path: '/' });
    await collect('version').expect(204);
    await collect('environment').expect(204);
    expect(analyticsService.record).not.toHaveBeenCalled();
    await collect('live').expect(204);
    expect(analyticsService.record).toHaveBeenCalledTimes(1);
    const live = await request(gateway('live')).get('/').set('Host', 'sora.example.com').expect(200);
    expect(live.text).toContain('mofu-analytics');
  });

  it('stops all HTML entry points when a project is taken offline after preview authorization', async () => {
    vi.mocked(projectRuntimeConfigService.getResolvedConfig).mockResolvedValue({ ...settings, accessPolicy: 'offline' });
    for (const path of ['/releases/index', '/releases/runtime', '/']) {
      await request(gateway('version')).get(path).set('Host', 'sora.example.com').expect(503);
    }
    expect(rolloutRequestService.select).not.toHaveBeenCalled();
    expect(upstream.fetch).not.toHaveBeenCalled();
  });

  it('validates decoded object paths inside the selected release before fetching', async () => {
    for (const path of ['/assets/%2e%2e%2fexample.js', '/assets/%2e%2e%2fexample.html']) {
      await request(gateway('live')).get(path).set('Host', 'sora.example.com').expect(404);
    }
    expect(upstream.fetch).not.toHaveBeenCalled();
    await request(gateway('live')).get('/assets/hello%20world.js').set('Host', 'sora.example.com').expect(200);
    expect(upstream.fetch).toHaveBeenCalledTimes(1);
  });

  it('never resolves the console host a second time as a site or a custom domain', async () => {
    const app = gateway('console');
    for (const path of ['/missing.js', '/guide.html', '/releases/index', '/releases/runtime']) {
      await request(app).get(path).set('Host', 'admin.example.com').expect(404);
    }
    expect(domainBindingService.resolveProjectByHost).not.toHaveBeenCalled();
    expect(rolloutRequestService.select).not.toHaveBeenCalled();
    expect(upstream.fetch).not.toHaveBeenCalled();
  });
});
