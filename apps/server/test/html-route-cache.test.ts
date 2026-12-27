import express from 'express';
import { Readable } from 'node:stream';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const upstream = vi.hoisted(() => ({ fetch: vi.fn(), analyticsEnabled: false }));
vi.mock('../src/services/gate-brand-settings', () => ({ getGateBrand: async () => null }));
vi.mock('../src/config/database', () => ({ AppDataSource: {}, ensureDataSourceInitialized: vi.fn() }));
vi.mock('../src/config/env', () => ({ getEnvironment: () => ({
  nodeEnv: 'test', analyticsEnabled: upstream.analyticsEnabled,
  adminToken: 'cache-test-admin-token-long-enough-for-signing',
  releaseToken: 'cache-test-release-token-long-enough',
  releaseRootDomain: 'example.com',
  storage: { publicBaseUrl: 'https://cdn.example.com' },
  authGate: { enabled: false, password: '', cookieSecret: '' },
}) }));
vi.mock('../src/utils/managed-release-http', () => ({
  buildManagedReleaseRequestConfig: (config: object = {}) => config,
  fetchManagedRelease: upstream.fetch,
}));

import routes from '../src/routes';
import { authGateService } from '../src/services/auth-gate.service';
import { domainBindingService } from '../src/services/domain-binding.service';
import { projectRuntimeConfigService } from '../src/services/project-runtime-config.service';
import { rolloutRequestService, type RolloutRuntimeConfig } from '../src/services/rollout-request.service';
import { scriptConfigService } from '../src/services/script-config.service';
import { releaseService } from '../src/services/release.service';

const IMMUTABLE = 'public, max-age=31536000, immutable';
const PRIVATE = 'private, no-store, max-age=0';
const runtime = {
  id: 10, project: 'satori', version: 10, status: 'active', isCurrent: true,
  publicUrl: 'https://cdn.example.com/satori/10/',
  indexUrl: 'https://cdn.example.com/satori/10/index.html',
} as RolloutRuntimeConfig;
const settings = {
  routingMode: 'history' as const, indexFile: 'index.html', assetPrefixes: ['assets/'],
  accessPolicy: 'public' as const, displayName: null, description: null,
};

function response(contentType: string) {
  upstream.fetch.mockImplementation(async (_url: string, options: { responseType: string }) => ({
    data: options.responseType === 'text' ? '<!doctype html><html><body>release 10</body></html>' : Readable.from(['<!doctype html><html><body>release 10</body></html>']),
    headers: { 'content-type': contentType, 'cache-control': IMMUTABLE },
  }));
}
function load(path: string, host = 'satori.example.com', method: 'get' | 'head' = 'get') {
  const app = express();
  app.use(routes);
  return request(app)[method](path).set('Host', host);
}

describe('managed HTML cache policy', () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    upstream.fetch.mockReset();
    upstream.analyticsEnabled = false;
    vi.spyOn(domainBindingService, 'resolveProjectByHost').mockResolvedValue(null);
    vi.spyOn(projectRuntimeConfigService, 'getResolvedConfig').mockResolvedValue(settings);
    vi.spyOn(scriptConfigService, 'getEnabledProjectScripts').mockResolvedValue([]);
    vi.spyOn(authGateService, 'shouldProtectProject').mockReturnValue(false);
    vi.spyOn(authGateService, 'hasAuthCookie').mockReturnValue(true);
    vi.spyOn(rolloutRequestService, 'select').mockResolvedValue({
      action: 'stable', reason: 'disabled', runtimeConfig: runtime, stableRuntimeConfig: runtime,
      cacheIsolation: false, matchedGroupId: null, cookieAction: null,
    });
  });

  it.each(['/en.html', '/zh.html', '/EN.HTML', '/guide.htm'])(
    'overrides upstream immutable caching for stable history-mode document %s', async (path) => {
      response('application/octet-stream');
      const result = await load(path).expect(200);
      expect(result.headers['cache-control']).toBe('public, max-age=60');
      expect(upstream.fetch).toHaveBeenCalledWith(`https://cdn.example.com/satori/10${path}`, expect.objectContaining({ responseType: 'text' }));
    },
  );

  it.each(['text/html; charset=utf-8', 'TEXT/HTML', 'application/xhtml+xml'])(
    'recognizes streamed HTML by its actual content type %s', async (type) => {
      response(type);
      expect((await load('/assets/document.bin').expect(200)).headers['cache-control']).toBe('public, max-age=60');
    },
  );

  it.each(['/media/demo.m4a','/assets/app.js','/assets/style.css','/sw.js','/config.json','/manifest.webmanifest'])(
    'revalidates a mutable project URL after a release or rollback at %s', async (path) => {
      response('application/octet-stream');
      const result = await load(path).expect(200);
      expect(result.headers['cache-control']).toBe('public, no-cache');
    },
  );

  it.each(['/assets/app.01234567.js', '/assets/style.01234567.css', '/assets/index-QkV2xg9Z.js'])(
    'retains immutable resource caching for %s', async (path) => {
      response(path.endsWith('.m4a') ? 'audio/mp4' : 'application/octet-stream');
      expect((await load(path).expect(200)).headers['cache-control']).toBe(IMMUTABLE);
    },
  );

  it.each([
    ['/sitemap.xml', 'application/xml'],
    ['/sitemaps/pages.XML', 'application/octet-stream'],
    ['/robots.txt', 'text/plain; charset=utf-8'],
    ['/llms.txt', 'text/plain; charset=utf-8'],
    ['/llms-full.txt', 'text/plain; charset=utf-8'],
  ])('keeps stable crawler document %s fresh for GET and HEAD', async (path, contentType) => {
    response(contentType);
    for (const method of ['get', 'head'] as const) {
      const result = await load(path, 'satori.example.com', method).expect(200);
      expect(result.headers['cache-control']).toBe('public, max-age=60');
      expect(result.headers['content-type']).toBe(contentType);
      if (method === 'head') expect(result.text).toBeUndefined();
    }
    expect(upstream.fetch.mock.calls.every(([url]) => url === `https://cdn.example.com/satori/10${path}`)).toBe(true);
  });

  it('uses the same short crawler policy on a bound custom domain', async () => {
    vi.mocked(domainBindingService.resolveProjectByHost).mockResolvedValue({ project: 'satori' });
    response('application/xml');
    const result = await load('/sitemap.xml', 'satori.example.net').expect(200);
    expect(result.headers['cache-control']).toBe('public, max-age=60');
    expect(upstream.fetch).toHaveBeenCalledExactlyOnceWith('https://cdn.example.com/satori/10/sitemap.xml', expect.objectContaining({ responseType: 'stream' }));
  });

  it('serves the new sitemap body after the stable release switches', async () => {
    upstream.fetch.mockImplementation(async (url: string) => ({
      data: Readable.from([`<?xml version="1.0"?><urlset><loc>${url.includes('/11/') ? 'new' : 'old'}</loc></urlset>`]),
      headers: { 'content-type': 'application/xml', 'cache-control': IMMUTABLE },
    }));
    const before = await load('/sitemap.xml').expect(200);
    expect(before.text).toContain('<loc>old</loc>');
    const next = { ...runtime, id: 11, version: 11, publicUrl: 'https://cdn.example.com/satori/11/' };
    vi.mocked(rolloutRequestService.select).mockResolvedValue({
      action: 'stable', reason: 'disabled', runtimeConfig: next, stableRuntimeConfig: next,
      cacheIsolation: false, matchedGroupId: null, cookieAction: null,
    });
    const after = await load('/sitemap.xml').expect(200);
    expect(after.text).toContain('<loc>new</loc>');
    expect(after.text).not.toContain('<loc>old</loc>');
    expect(before.headers['cache-control']).toBe('public, max-age=60');
    expect(after.headers['cache-control']).toBe('public, max-age=60');
  });

  it.each([
    ['/assets/lake.avif', 'application/octet-stream', 'image/avif'],
    ['/assets/lake.AVIF?v=2', 'Application/Octet-Stream; charset=binary', 'image/avif'],
    ['/assets/lake.avif', 'binary/octet-stream', 'image/avif'],
    ['/assets/lake.avif', undefined, 'image/avif'],
    ['/assets/lake.avif', 'image/avif-sequence', 'image/avif-sequence'],
    ['/assets/lake.avif.bin', 'application/octet-stream', 'application/octet-stream'],
    ['/assets/clip.WEBM?v=2', 'Application/Octet-Stream; charset=binary', 'video/webm'],
    ['/assets/mic.webm', 'audio/webm; codecs=opus', 'audio/webm; codecs=opus'],
    ['/assets/mic.WeBa', undefined, 'audio/webm'],
    ['/assets/mic.webm.part', 'application/octet-stream', 'application/octet-stream'],
  ])('repairs only missing or generic media metadata for %s (%s)', async (path, original, expected) => {
    upstream.fetch.mockImplementation(async () => ({
      data: Readable.from([Buffer.from('fixture')]),
      headers: original ? { 'content-type': original } : {},
    }));
    for (const method of ['get', 'head'] as const) {
      const result = await load(path, 'satori.example.com', method).expect(200);
      expect(result.headers['content-type']).toBe(expected);
      expect(result.headers['cache-control']).toBe('public, no-cache');
    }
  });

  it('passes only a single byte range to storage and preserves the partial response', async () => {
    upstream.fetch.mockResolvedValueOnce({
      status: 206, data: Readable.from(['cd']),
      headers: { 'content-type': 'application/octet-stream', 'content-range': 'bytes 2-3/6', 'content-length': '2' },
    });
    const result = await load('/assets/clip.%77ebm').set('Range', 'bytes=2-3').set('Cookie', 'site=example').expect(206);
    expect(upstream.fetch.mock.calls[0][1].headers).toEqual({ Range: 'bytes=2-3', 'Accept-Encoding': 'identity' });
    expect(result.headers).toMatchObject({
      'content-type': 'video/webm', 'content-range': 'bytes 2-3/6', 'content-length': '2', 'cache-control': 'public, no-cache',
    });
  });

  it.each([
    ['bytes=2-3', '', true],
    ['bytes=2-3', '"old-build"', false],
    ['bytes=0-1,4-5', '', false],
    ['bytes=4-1', '', false],
    ['bytes=-', '', false],
  ] as const)('keeps full WebM responses intact for Range %s and If-Range %s', async (range, condition, forward) => {
    upstream.fetch.mockResolvedValueOnce({
      status: 200, data: Readable.from(['abcdef']),
      headers: { 'content-length': '6', 'content-range': 'bytes 0-1/6' },
    });
    const req = load('/assets/voice.weba').set('Range', range);
    if (condition) req.set('If-Range', condition);
    const result = await req.expect(200);
    expect(upstream.fetch.mock.calls[0][1].headers.Range).toBe(forward ? range : undefined);
    expect(result.headers['content-range']).toBeUndefined();
    expect(result.headers['content-length']).toBe('6');
  });

  it.each([['bytes 0-1/6', '2'], ['bytes 2-3/6', '6'], ['invalid', '2']])(
    'refuses mismatched WebM partial responses (%s, length %s)', async (contentRange, length) => {
      upstream.fetch.mockResolvedValueOnce({
        status: 206, data: Readable.from(['cd']),
        headers: { 'content-range': contentRange, 'content-length': length },
      });
      const result = await load('/assets/clip.webm').set('Range', 'bytes=2-3').expect(502);
      expect(result.headers['content-range']).toBeUndefined();
      expect(result.headers['cache-control']).toContain('no-store');
    },
  );

  it('returns only the unsatisfied range size, without storage metadata or error body', async () => {
    upstream.fetch.mockRejectedValueOnce({ isAxiosError: true, response: {
      status: 416, data: Readable.from(['private details']),
      headers: { 'content-range': 'bytes */6', 'set-cookie': 'upstream=true', 'x-amz-meta-test': 'private' },
    } });
    const result = await load('/clip.webm').set('Range', 'bytes=6-').expect(416);
    expect(result.headers['content-range']).toBe('bytes */6');
    expect(result.headers['cache-control']).toContain('no-store');
    expect(result.headers['x-amz-meta-test']).toBeUndefined();
    expect(result.headers['set-cookie']).toBeUndefined();
    expect(result.text).toBe('');
  });

  it('retries precompressed WebM as a full stream without encoded range metadata', async () => {
    upstream.fetch.mockResolvedValueOnce({
      status: 206, data: Readable.from(['compressed']), headers: { 'content-encoding': 'gzip' },
    }).mockResolvedValueOnce({
      status: 200, data: Readable.from(['abcdef']), headers: { 'content-length': '42', 'accept-ranges': 'bytes' },
    });
    const result = await load('/clip.webm').set('Range', 'bytes=2-3').expect(200);
    expect(upstream.fetch.mock.calls[1][1].headers).toBeUndefined();
    expect(result.headers['content-length']).toBeUndefined();
    expect(result.headers['accept-ranges']).toBeUndefined();
  });

  it.each(['/sitemap.xml', '/robots.txt', '/llms.txt'])('retains immutable crawler content on an explicit version at %s', async (path) => {
    response(path.endsWith('.xml') ? 'application/xml' : 'text/plain');
    const result = await load(path, 'satori-v10.example.com').expect(200);
    expect(result.headers['cache-control']).toBe(IMMUTABLE);
    expect(rolloutRequestService.select).toHaveBeenCalledWith(expect.objectContaining({ project: 'satori', version: 10 }));
  });

  it.each([false, true])('keeps crawler responses private when rollout isolation is %s', async (isolateRollout) => {
    vi.mocked(authGateService.shouldProtectProject).mockReturnValue(!isolateRollout);
    vi.mocked(rolloutRequestService.select).mockResolvedValue({
      action: 'stable', reason: 'disabled', runtimeConfig: runtime, stableRuntimeConfig: runtime,
      cacheIsolation: isolateRollout, matchedGroupId: null, cookieAction: null,
    });
    response('application/xml');
    const result = await load('/sitemap.xml').expect(200);
    expect(result.headers['cache-control']).toBe(PRIVATE);
    expect(result.headers.vary).toContain('Cookie');
  });

  it.each(['satori.example.com', 'satori-v10.example.com'])('keeps missing crawler files as uncached 404s on %s', async (host) => {
    upstream.fetch.mockRejectedValue({ isAxiosError: true, response: { status: 404 } });
    const result = await load('/sitemap.xml', host).expect(404);
    expect(result.headers['cache-control']).toBe(PRIVATE);
    expect(upstream.fetch).toHaveBeenCalledTimes(1);
  });

  it.each([
    { host: 'satori.example.com', isolateRollout: false },
    { host: 'satori-v10.example.com', isolateRollout: false },
    { host: 'satori.example.net', isolateRollout: false },
    { host: 'satori.example.com', isolateRollout: true },
  ])('keeps a successfully fetched global 404 document uncached on $host (rollout: $isolateRollout)', async ({ host, isolateRollout }) => {
    vi.mocked(projectRuntimeConfigService.getResolvedConfig).mockResolvedValue({ ...settings, routingMode: 'static' });
    if (host.endsWith('.net')) vi.mocked(domainBindingService.resolveProjectByHost).mockResolvedValue({ project: 'satori' });
    vi.mocked(rolloutRequestService.select).mockResolvedValue({
      action: 'stable', reason: 'disabled', runtimeConfig: runtime, stableRuntimeConfig: runtime,
      cacheIsolation: isolateRollout, matchedGroupId: null, cookieAction: null,
    });
    const fallbackUrl = 'https://cdn.example.com/404/2/index.html';
    vi.spyOn(releaseService, 'getRuntimeConfig').mockResolvedValue({ ...runtime, project: '404', version: 2, indexUrl: fallbackUrl });
    upstream.fetch.mockImplementation(async (url: string) => {
      if (url !== fallbackUrl) throw { isAxiosError: true, response: { status: 404 } };
      return { data: '<!doctype html><html><body><main>Shared not-found document</main></body></html>', headers: { 'cache-control': IMMUTABLE } };
    });
    for (const method of ['get', 'head'] as const) {
      const result = await load('/missing-route', host, method).set('Accept', 'text/html').expect(404);
      expect(result.headers['cache-control']).toBe(PRIVATE);
      expect(result.headers.pragma).toBe('no-cache');
      expect(result.headers['content-type']).toBe('text/html; charset=utf-8');
      if (isolateRollout) expect(result.headers.vary).toContain('Cookie');
      if (method === 'get') expect(result.text).toContain('Shared not-found document');
      else expect(result.text).toBeUndefined();
    }
    expect(upstream.fetch.mock.calls.map(([url]) => url)).toEqual([
      'https://cdn.example.com/satori/10/missing-route/index.html',
      'https://cdn.example.com/satori/10/missing-route.html', fallbackUrl,
      'https://cdn.example.com/satori/10/missing-route/index.html',
      'https://cdn.example.com/satori/10/missing-route.html', fallbackUrl,
    ]);
  });

  it('retains immutable HTML on an explicitly versioned release domain', async () => {
    response('text/html; charset=utf-8');
    const result = await load('/en.html', 'satori-v10.example.com').expect(200);
    expect(result.headers['cache-control']).toBe(IMMUTABLE);
    expect(rolloutRequestService.select).toHaveBeenCalledWith(expect.objectContaining({ project: 'satori', version: 10 }));
  });

  it('applies the same stable HTML policy to custom domains', async () => {
    vi.mocked(domainBindingService.resolveProjectByHost).mockResolvedValue({ project: 'satori' });
    response('text/html');
    expect((await load('/zh.html', 'satori.example.net').expect(200)).headers['cache-control']).toBe('public, max-age=60');
  });

  it('preserves private no-store and Cookie variation for rollout-isolated HTML', async () => {
    vi.mocked(rolloutRequestService.select).mockResolvedValue({
      action: 'stable', reason: 'invalid-state', runtimeConfig: runtime, stableRuntimeConfig: runtime,
      cacheIsolation: true, matchedGroupId: null, cookieAction: null,
    });
    response('text/html');
    const result = await load('/en.html').expect(200);
    expect(result.headers['cache-control']).toBe(PRIVATE);
    expect(result.headers.vary).toContain('Cookie');
  });

  it('keeps authenticated HTML private even on a versioned host', async () => {
    vi.mocked(authGateService.shouldProtectProject).mockReturnValue(true);
    response('text/html');
    const result = await load('/en.html', 'satori-v10.example.com').expect(200);
    expect(result.headers['cache-control']).toBe(PRIVATE);
  });

  it.each(['/en.html', '/zh.html', '/guide.htm', '/EN.HTML'])(
    'injects analytics and runtime metadata into the exact history-mode file %s', async (path) => {
      upstream.analyticsEnabled = true;
      response('text/html');
      const result = await load(path).expect(200);
      expect(upstream.fetch).toHaveBeenCalledExactlyOnceWith(`https://cdn.example.com/satori/10${path}`, expect.objectContaining({ responseType: 'text' }));
      expect(rolloutRequestService.select).toHaveBeenCalledWith(expect.objectContaining({ responseKind: 'html', path }));
      expect(result.text.match(/id="mofu-analytics"/g)).toHaveLength(1);
      expect(result.text).toContain('mofu-runtime');
      expect(result.text).toContain('release 10');
      expect(result.headers['x-release-project']).toBe('satori');
      expect(result.headers['x-release-version']).toBe('10');
    },
  );

  it('still injects runtime metadata when analytics is disabled', async () => {
    response('text/html');
    const result = await load('/en.html').expect(200);
    expect(result.text).toContain('mofu-runtime');
    expect(result.text).not.toContain('id="mofu-analytics"');
  });

  it('keeps missing explicit HTML as a no-store 404 without fetching a SPA entry', async () => {
    const fallback = vi.spyOn(releaseService, 'getRuntimeConfig').mockResolvedValue(runtime);
    upstream.fetch.mockRejectedValue({ isAxiosError: true, response: { status: 404 } });
    const result = await load('/missing.html').set('Accept', 'text/html').set('Sec-Fetch-Dest', 'document').set('Sec-Fetch-Mode', 'navigate').expect(404);
    expect(upstream.fetch).toHaveBeenCalledExactlyOnceWith('https://cdn.example.com/satori/10/missing.html', expect.objectContaining({ responseType: 'text' }));
    expect(fallback).not.toHaveBeenCalled();
    expect(result.headers['cache-control']).toBe(PRIVATE);
    expect(result.headers['x-release-version']).toBeUndefined();
    expect(result.text).not.toContain('mofu-runtime');
  });

  it('returns 404 without using another project when the explicit HTML runtime is unavailable', async () => {
    const fallback = vi.spyOn(releaseService, 'getRuntimeConfig').mockResolvedValue(runtime);
    vi.mocked(rolloutRequestService.select).mockResolvedValue({
      action: 'stable', reason: 'disabled', runtimeConfig: null, stableRuntimeConfig: null,
      cacheIsolation: false, matchedGroupId: null, cookieAction: null,
    });
    const result = await load('/en.html').set('Accept', 'text/html').expect(404);
    expect(upstream.fetch).not.toHaveBeenCalled();
    expect(fallback).not.toHaveBeenCalled();
    expect(result.headers['cache-control']).toBe(PRIVATE);
  });

  it('falls back a top-level candidate document to the same stable file and updates the sticky cookie', async () => {
    upstream.analyticsEnabled = true;
    vi.mocked(rolloutRequestService.select).mockResolvedValue({
      action: 'candidate', reason: 'rule-match', runtimeConfig: { ...runtime, id: 11, version: 11, publicUrl: 'https://cdn.example.com/satori/11/' }, stableRuntimeConfig: runtime,
      cacheIsolation: true, matchedGroupId: 'preview', cookieAction: { type: 'set', value: 'candidate-cookie' }, stableFallbackCookieAction: { type: 'set', value: 'stable-cookie' },
    });
    upstream.fetch.mockImplementation(async (url: string) => {
      if (url.includes('/11/')) throw { isAxiosError: true, response: { status: 404 } };
      return { data: '<html><body>stable English page</body></html>', headers: { 'content-type': 'text/html' } };
    });
    const result = await load('/en.html').set('Accept', 'text/html').set('Sec-Fetch-Dest', 'document').set('Sec-Fetch-Mode', 'navigate').expect(200);
    expect(upstream.fetch.mock.calls.map(([url]) => url)).toEqual(['https://cdn.example.com/satori/11/en.html', 'https://cdn.example.com/satori/10/en.html']);
    expect(result.text).toContain('stable English page');
    expect(result.text).toContain('id="mofu-analytics"');
    expect(result.headers['x-release-version']).toBe('10');
    expect(result.headers['cache-control']).toBe(PRIVATE);
    expect(result.headers['set-cookie']?.join(';')).toContain('stable-cookie');
    expect(result.headers['set-cookie']?.join(';')).not.toContain('candidate-cookie');
  });

  it('does not cross versions for a failed candidate HTML fragment request', async () => {
    vi.mocked(rolloutRequestService.select).mockResolvedValue({
      action: 'candidate', reason: 'rule-match', runtimeConfig: { ...runtime, id: 11, version: 11, publicUrl: 'https://cdn.example.com/satori/11/' }, stableRuntimeConfig: runtime,
      cacheIsolation: true, matchedGroupId: 'preview', cookieAction: null, stableFallbackCookieAction: null,
    });
    upstream.fetch.mockRejectedValue({ isAxiosError: true, response: { status: 404 } });
    const result = await load('/en.html').set('Accept', 'text/html').set('Sec-Fetch-Dest', 'empty').set('Sec-Fetch-Mode', 'cors').expect(404);
    expect(upstream.fetch).toHaveBeenCalledExactlyOnceWith('https://cdn.example.com/satori/11/en.html', expect.objectContaining({ responseType: 'text' }));
    expect(result.headers['set-cookie']).toBeUndefined();
    expect(result.headers['cache-control']).toBe(PRIVATE);
  });

  it('checks the passcode gate before selecting or fetching explicit HTML', async () => {
    vi.mocked(authGateService.shouldProtectProject).mockReturnValue(true);
    vi.mocked(authGateService.hasAuthCookie).mockReturnValue(false);
    const result = await load('/en.html').set('Accept', '*/*').expect(401);
    expect(rolloutRequestService.select).not.toHaveBeenCalled();
    expect(upstream.fetch).not.toHaveBeenCalled();
    expect(result.headers['cache-control']).toBe(PRIVATE);
  });

  it('renders the private auth document for an explicit HTML browser navigation', async () => {
    upstream.analyticsEnabled = true;
    vi.mocked(authGateService.shouldProtectProject).mockReturnValue(true);
    vi.mocked(authGateService.hasAuthCookie).mockReturnValue(false);
    vi.spyOn(releaseService, 'getRuntimeConfig').mockResolvedValue({ ...runtime, project: 'auth', indexUrl: 'https://cdn.example.com/auth/1/index.html' });
    upstream.fetch.mockResolvedValue({ data: '<html><body>enter passcode</body></html>', headers: { 'content-type': 'text/html' } });
    const result = await load('/en.html').set('Accept', 'text/html').set('Sec-Fetch-Dest', 'document').set('Sec-Fetch-Mode', 'navigate').expect(401);
    expect(rolloutRequestService.select).not.toHaveBeenCalled();
    expect(upstream.fetch).toHaveBeenCalledExactlyOnceWith('https://cdn.example.com/auth/1/index.html', expect.objectContaining({ responseType: 'text' }));
    expect(result.text).toContain('enter passcode');
    expect(result.text).toContain('authRedirect');
    expect(result.text).not.toContain('mofu:authProject');
    expect(result.text).not.toContain('mofu:ossPrefix');
    expect(result.text).not.toContain('mofu:buildCommit');
    expect(result.text).not.toContain('id="mofu-analytics"');
    expect(result.headers['x-release-project']).toBeUndefined();
    expect(result.headers['x-release-oss-prefix']).toBeUndefined();
    expect(result.headers['cache-control']).toBe(PRIVATE);
    expect(result.headers.vary).toContain('Cookie');
  });
});
