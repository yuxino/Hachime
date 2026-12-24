import request from 'supertest';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../src/config/database', () => ({ AppDataSource: {}, ensureDataSourceInitialized: vi.fn() }));
const ADMIN = `admin-${'a'.repeat(40)}`;
const RELEASE = `release-${'b'.repeat(40)}`;
let app: import('express').Express;
let releases: typeof import('../src/services/release.service').releaseService;
beforeAll(async () => {
  const environment = {
    NODE_ENV: 'test', MOFU_ADMIN_TOKEN: ADMIN, MOFU_RELEASE_TOKEN: RELEASE, MOFU_ADMIN_ORIGIN: 'https://hachime.example.com',
    DB_HOST: '127.0.0.1', DB_PORT: '3306', DB_USER: 'test', DB_PASSWORD: 'test', DB_NAME: 'mofu_test',
    OSS_REGION: 'oss-cn-test', OSS_BUCKET: 'mofu-test', OSS_ACCESS_KEY_ID: 'test-key', OSS_ACCESS_KEY_SECRET: 'test-secret',
    RELEASE_PUBLIC_BASE_URL: 'https://cdn.example.com', AUTH_GATE_ENABLED: 'false',
  };
  for (const [name, value] of Object.entries(environment)) vi.stubEnv(name, value);
  ({ app } = await import('../src/app'));
  ({ releaseService: releases } = await import('../src/services/release.service'));
});
afterAll(() => vi.unstubAllEnvs());
beforeEach(() => vi.restoreAllMocks());

describe('release history route contract', () => {
  it('preserves the legacy array endpoint and opts into cursor pages explicitly', async () => {
    const legacy = vi.spyOn(releases, 'listBuilds').mockResolvedValue([]);
    const page = { items: [], hasMore: false, nextCursor: null };
    const history = vi.spyOn(releases, 'listBuildHistory').mockResolvedValue(page);
    const old = await request(app).get('/api/v1/releases/projects/mofu/builds?limit=10').set('Authorization', `Bearer ${ADMIN}`).expect(200);
    expect(old.body.data).toEqual([]);
    expect(legacy).toHaveBeenCalledWith('mofu', 10);
    const response = await request(app).get('/api/v1/releases/projects/mofu/builds?pagination=cursor&beforeVersion=96&status=ready&query=abcd&limit=25').set('Authorization', `Bearer ${ADMIN}`).expect(200);
    expect(response.body.data).toEqual(page);
    expect(history).toHaveBeenCalledWith('mofu', { beforeVersion: 96, status: 'ready', query: 'abcd', limit: 25 });
  });
  it.each(['v1.0.0_rc1', '发行/测试-1', 'rc+demo', 'a1b2c3d4e5'])('accepts the displayed release identifier %s', async query => {
    const history = vi.spyOn(releases, 'listBuildHistory').mockResolvedValue({ items: [], hasMore: false, nextCursor: null });
    await request(app).get('/api/v1/releases/projects/mofu/builds?pagination=cursor&query=' + encodeURIComponent(query))
      .set('Authorization', 'Bearer ' + ADMIN).expect(200);
    expect(history).toHaveBeenCalledWith('mofu', expect.objectContaining({ query }));
  });
  it.each([11, 40, 64])('passes a %i-digit commit prefix intact to history search', async (length) => {
    const query = '9'.repeat(length);
    const history = vi.spyOn(releases, 'listBuildHistory').mockResolvedValue({ items: [], hasMore: false, nextCursor: null });
    await request(app).get('/api/v1/releases/projects/mofu/builds?pagination=cursor&query=' + query)
      .set('Authorization', 'Bearer ' + ADMIN).expect(200);
    expect(history).toHaveBeenCalledWith('mofu', expect.objectContaining({ query }));
  });
  it.each([
    'beforeVersion=0', 'beforeVersion=nan', 'beforeVersion[]=12', 'status=unknown', 'limit=101',
    'query=%25', 'query=v0', 'query=0000000000', 'query=v12345678901', 'query=v' + '9'.repeat(40), 'query=' + '9'.repeat(65),
  ])('rejects invalid history input: %s', async (query) => {
    const history = vi.spyOn(releases, 'listBuildHistory');
    await request(app).get(`/api/v1/releases/projects/mofu/builds?pagination=cursor&${query}`).set('Authorization', `Bearer ${ADMIN}`).expect(400);
    expect(history).not.toHaveBeenCalled();
  });
  it('requires the existing admin authorization for history', async () => {
    const history = vi.spyOn(releases, 'listBuildHistory');
    await request(app).get('/api/v1/releases/projects/mofu/builds?pagination=cursor').expect(401);
    await request(app).get('/api/v1/releases/projects/mofu/builds?pagination=cursor').set('Authorization', `Bearer ${RELEASE}`).expect(403);
    expect(history).not.toHaveBeenCalled();
  });
});
