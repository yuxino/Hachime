import type express from 'express';
import { Readable } from 'node:stream';
import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createSignedCookieValue, verifySignedCookieValue } from '../src/utils/signed-cookie';

// This fixture represents a legacy production project, not an environment.
vi.mock('../src/services/project-environment.service', () => ({
  getEnvironmentKey: async () => null, isEnvironment: async () => false,
}));
vi.mock('../src/services/gate-brand-settings', () => ({ getGateBrand: async () => null }));
vi.mock('../src/config/database', () => ({ AppDataSource: {}, ensureDataSourceInitialized: vi.fn() }));
const upstream = vi.hoisted(() => ({ fetch: vi.fn() }));
vi.mock('../src/utils/managed-release-http', () => ({ fetchManagedRelease: upstream.fetch }));
const SECRET = 'test-cookie-secret-longer-than-thirty-two-characters';

let app: express.Express;
let gate: typeof import('../src/services/auth-gate.service').authGateService;
let releases: typeof import('../src/services/release.service').releaseService;
let runtimeSettings: typeof import('../src/services/project-runtime-config.service').projectRuntimeConfigService;
let domains: typeof import('../src/services/domain-binding.service').domainBindingService;
let rollout: typeof import('../src/services/rollout-request.service').rolloutRequestService;
let scripts: typeof import('../src/services/script-config.service').scriptConfigService;
const runtime = { id: 1, project: 'private', version: 1, status: 'active', publicUrl: 'https://cdn.example.com/private/1/', indexUrl: 'https://cdn.example.com/private/1/index.html' };
const cookie = () => `access_token=${createSignedCookieValue(SECRET, 60)}`;

beforeAll(async () => {
  const env = {
    NODE_ENV: 'test', MOFU_ADMIN_TOKEN: 'admin-token-long-enough', MOFU_ADMIN_AUTH_ENABLED: 'true',
    MOFU_RELEASE_TOKEN: 'release-token-that-is-at-least-32-characters', MOFU_ADMIN_ORIGIN: 'https://admin.example.com',
    DB_HOST: 'localhost', DB_PORT: '3306', DB_USER: 'test', DB_PASSWORD: 'test', DB_NAME: 'test',
    OSS_REGION: 'oss-cn-test', OSS_BUCKET: 'test', OSS_ACCESS_KEY_ID: 'test', OSS_ACCESS_KEY_SECRET: 'test',
    RELEASE_PUBLIC_BASE_URL: 'https://cdn.example.com', RELEASE_ROOT_DOMAIN: 'example.com',
    AUTH_GATE_ENABLED: 'true', AUTH_GATE_PASSWORD: 'correct-password', AUTH_GATE_COOKIE_SECRET: SECRET,
  };
  for (const [name, value] of Object.entries(env)) vi.stubEnv(name, value);
  ({ app } = await import('../src/app'));
  ({ authGateService: gate } = await import('../src/services/auth-gate.service'));
  ({ releaseService: releases } = await import('../src/services/release.service'));
  ({ projectRuntimeConfigService: runtimeSettings } = await import('../src/services/project-runtime-config.service'));
  ({ domainBindingService: domains } = await import('../src/services/domain-binding.service'));
  ({ rolloutRequestService: rollout } = await import('../src/services/rollout-request.service'));
  ({ scriptConfigService: scripts } = await import('../src/services/script-config.service'));
});
afterAll(() => vi.unstubAllEnvs());
beforeEach(() => {
  vi.restoreAllMocks();
  upstream.fetch.mockReset();
  vi.spyOn(releases, 'findVersionTarget').mockImplementation(async (project, version) => ({
    project, version, previewId:'123456789abcde123456789a', legacyPreview:true, isCurrent:false,
  }));
  vi.spyOn(domains, 'resolveProjectByHost').mockResolvedValue(null);
  vi.spyOn(scripts, 'getEnabledProjectScripts').mockResolvedValue([]);
  vi.spyOn(runtimeSettings, 'getResolvedConfig').mockResolvedValue({ accessPolicy: 'passcode', routingMode: 'static', indexFile: 'index.html', assetPrefixes: ['assets'] } as never);
  vi.spyOn(releases, 'getRuntimeConfig').mockResolvedValue(runtime as never);
  vi.spyOn(rollout, 'select').mockResolvedValue({ action: 'stable', runtimeConfig: runtime, stableRuntimeConfig: null, cacheIsolation: false, cookieAction: null, stableFallbackCookieAction: null } as never);
});

describe('project passcode server boundary', () => {
  it('serves the analytics SPA entry through the real root router and keeps the site passcode gate', async () => {
    vi.mocked(runtimeSettings.getResolvedConfig).mockResolvedValue({ accessPolicy: 'public', routingMode: 'history', indexFile: 'index.html', assetPrefixes: ['assets'] } as never);
    upstream.fetch.mockResolvedValue({ data: '<html><head></head><body>analytics console entry</body></html>', headers: { 'content-type': 'text/html' } });
    for (const path of ['/analytics', '/analytics/', '/ANALYTICS']) {
      const response = await request(app).get(path).set('Host', 'private.example.com').set('Accept', 'text/html').expect(200);
      expect(response.text).toContain('analytics console entry');
      await request(app).head(path).set('Host', 'private.example.com').set('Accept', 'text/html').expect(200);
    }
    vi.mocked(runtimeSettings.getResolvedConfig).mockResolvedValue({ accessPolicy: 'passcode', routingMode: 'history', indexFile: 'index.html', assetPrefixes: ['assets'] } as never);
    upstream.fetch.mockClear(); vi.mocked(rollout.select).mockClear();
    const unauthorized = await request(app).get('/analytics').set('Host', 'private.example.com').set('Accept', 'application/json').expect(401);
    expect(unauthorized.body.data).toBeNull();
    expect(upstream.fetch).not.toHaveBeenCalled();
    expect(rollout.select).not.toHaveBeenCalled();
    await request(app).get('/analytics').set('Host', 'private.example.com').set('Cookie', cookie()).set('Accept', 'text/html').expect(200);
  });

  it('issues an HttpOnly session and verifies it server-side without accepting admin credentials', async () => {
    const login = await request(app).post('/api/v1/auth/verify').set('Host', 'private.example.com')
      .send({ password: 'correct-password', redirect: '/settings' }).expect(200);
    const header = String(login.headers['set-cookie'][0]);
    expect(header).toContain('HttpOnly');
    expect(header).toContain('Secure');
    expect(header).toContain('Domain=.example.com');
    expect(login.body.data.redirect).toBe('/settings');
    const session = await request(app).get('/api/v1/auth/session').set('Cookie', header.split(';')[0]).expect(200);
    expect(session.body.data).toEqual({ authenticated: true });
    expect(session.headers['cache-control']).toContain('no-store');
    await request(app).get('/api/v1/auth/session').set('Authorization', 'Bearer admin-token-long-enough').expect(401);
    await request(app).get('/api/v1/admin/session').set('Cookie', header.split(';')[0]).expect(401);
  });

  it('removes a stale host cookie on login without weakening duplicate-cookie rejection', async () => {
    const duplicate = `${cookie()}; access_token=legacy-value`;
    await request(app).get('/api/v1/auth/session').set('Cookie', duplicate).expect(401);
    const login = await request(app).post('/auth/verify').set('Host', 'private.example.com')
      .set('Cookie', duplicate).send({ password: 'correct-password' }).expect(200);
    const headers = login.headers['set-cookie'] as unknown as string[];
    expect(headers).toHaveLength(2);
    expect(headers[0]).toContain('Domain=.example.com');
    expect(headers[1]).toMatch(/^access_token=;/);
    expect(headers[1]).not.toContain('Domain=');
    expect(headers[1]).toContain('Expires=Thu, 01 Jan 1970');
    await request(app).get('/api/v1/auth/session').set('Cookie', headers[0].split(';')[0]).expect(200);
    expect(gate.getLegacyHostCookieClearOptions('example.com')).toBeNull();
    expect(gate.getLegacyHostCookieClearOptions('custom.example.org')).toBeNull();
  });

  it.each([
    ['missing', ''], ['tampered', 'access_token=v1.9999999999.forged'],
    ['expired', `access_token=${createSignedCookieValue(SECRET, 1, Date.now() - 60_000)}`],
    ['malformed', 'access_token=%E0%A4%A'],
  ])('rejects %s session before runtime, JSON, asset or version data is read', async (_name, value) => {
    for (const path of ['/api/v1/auth/session', '/api/v1/releases/runtime', '/releases/runtime', '/data.json', '/assets/app.js']) {
      const call = request(app).get(path).set('Host', 'private-v1.example.com');
      if (value) call.set('Cookie', value);
      const response = await call.expect(401);
      expect(response.body.data).toBeNull();
      expect(response.headers['cache-control']).toContain('no-store');
    }
    expect(rollout.select).not.toHaveBeenCalled();
    expect(upstream.fetch).not.toHaveBeenCalled();
  });

  it('allows authenticated runtime and resource reads with private caching even on version hosts', async () => {
    const config = await request(app).get('/api/v1/releases/runtime').set('Host', 'private-v1.example.com').set('Cookie', cookie()).expect(200);
    expect(config.body.data.project).toBe('private');
    expect(config.headers['cache-control']).toContain('no-store');
    upstream.fetch.mockResolvedValue({ data: Readable.from(['{"private":true}']), headers: { 'cache-control': 'public, max-age=31536000', 'content-type': 'application/json', vary: 'Accept-Encoding' } });
    const asset = await request(app).get('/data.json').set('Host', 'private-v1.example.com').set('Cookie', cookie()).expect(200);
    expect(asset.body).toEqual({ private: true });
    expect(asset.headers['cache-control']).toContain('no-store');
    expect(asset.headers.vary).toContain('Cookie');
    expect(asset.headers.vary).toContain('Origin');
    expect(asset.headers.vary).toContain('Accept-Encoding');
  });

  it('keeps upstream cookies and CORS policies out of protected live assets', async () => {
    upstream.fetch.mockResolvedValue({
      data: Readable.from(['<svg></svg>']),
      headers: {
        'content-type': 'image/svg+xml',
        'set-cookie': 'storage-only=private',
        'access-control-allow-origin': 'https://other.example.com',
        'access-control-allow-credentials': 'true',
        'x-storage-debug': 'internal',
      },
    });
    const asset = await request(app).get('/mark.svg').set('Host', 'private.example.com')
      .set('Cookie', cookie()).expect(200);
    expect(asset.headers['content-type']).toMatch(/^image\/svg/);
    expect(asset.headers['cross-origin-resource-policy']).toBe('same-origin');
    for (const header of ['set-cookie', 'access-control-allow-origin', 'access-control-allow-credentials', 'x-storage-debug']) {
      expect(asset.headers[header]).toBeUndefined();
    }
  });

  it('fails closed when gate is disabled or cookie names are duplicated', async () => {
    await request(app).get('/api/v1/auth/session').set('Cookie', `${cookie()}; ${cookie()}`).expect(401);
    vi.spyOn(gate, 'isEnabled').mockReturnValue(false);
    await request(app).get('/api/v1/auth/session').set('Cookie', cookie()).expect(403);
    expect(gate.shouldProtectProject('private', { accessPolicy: 'passcode' } as never)).toBe(true);
    await request(app).get('/api/v1/releases/runtime').set('Host', 'private.example.com').set('Cookie', cookie()).expect(401);
    await request(app).get('/data.json').set('Host', 'private.example.com').set('Cookie', cookie()).expect(401);
    expect(rollout.select).not.toHaveBeenCalled();
  });

  it('rejects malformed passwords and open redirects and keeps custom-domain cookies host-only', async () => {
    for (const password of [null, {}, [], 123]) {
      await request(app).post('/api/v1/auth/verify').send({ password }).expect(401);
    }
    for (const redirect of ['//evil.example.net', '/\\evil.example.net', 'https://evil.example.net', '/\n/evil.example.net']) {
      expect(gate.buildRedirectTarget(redirect, 'private.example.com')).toBe('');
    }
    expect(gate.buildRedirectTarget('/settings', 'custom.example.co.uk')).toBe('/settings');
    expect(gate.getCookieOptions('custom.example.co.uk')).not.toHaveProperty('domain');
  });
});

describe('signed-cookie expiration', () => {
  it('checks server expiry and rejects an empty signing key', () => {
    const now = 1_000_000;
    const value = createSignedCookieValue(SECRET, 60, now);
    expect(verifySignedCookieValue(value, SECRET, now + 59_000)).toBe(true);
    expect(verifySignedCookieValue(value, SECRET, now + 60_000)).toBe(false);
    expect(verifySignedCookieValue(value, 'different-key', now)).toBe(false);
    expect(verifySignedCookieValue(createSignedCookieValue('', 60, now), '', now)).toBe(false);
  });
});
