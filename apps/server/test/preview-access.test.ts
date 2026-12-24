import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { beforeAll, afterAll, expect, it, vi } from 'vitest';
let app: import('express').Express;
let db: typeof import('../src/config/database');
let auth: typeof import('../src/services/preview-grant.service');
let dir: string, admin: string, release: string;
const projects = '/api/v1/releases/projects';
const path = '/api/v1/admin/previews';
const entry = '/__hachime/access';
const origin = 'http://127.0.0.1:4321';

async function deploy(project: string, n: number) {
  const post = (sub: string) =>
    request(app)
      .post('/api/v1/releases/builds/' + sub)
      .set('Authorization', release);
  const reserved = await post('reserve')
    .send({ project, requestKey: 'preview:test:' + project + ':' + n })
    .expect(200);
  const id = reserved.body.data.id;
  const batch = await post(id + '/upload-urls')
    .send({
      files: [
        { path: 'index.html', contentType: 'text/html' },
        { path: 'app.js', contentType: 'text/javascript' },
        { path: 'meta.json', contentType: 'application/json' },
      ],
    })
    .expect(200);
  for (const [index, item] of batch.body.data.urls.entries()) {
    const u = new URL(item.url);
    await request(app)
      .put(u.pathname + u.search)
      .set('Content-Type', ['text/html', 'text/javascript', 'application/json'][index])
      .send(
        index === 2
          ? JSON.stringify({
              project,
              ...(n === 1 ? { previewId: reserved.body.data.previewId } : { version: n }),
              buildInfo: { secret: 'omit' },
              files: ['index.html', 'app.js'],
            })
          : index === 0
            ? '<html><body>' + project + ' ' + n + '</body></html>'
            : 'const version=' + n,
      )
      .expect(200);
  }
  return (
    await post(id + '/finalize')
      .send({})
      .expect(200)
  ).body.data;
}

beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'test-private-preview-'));
  for (const key of [
    'MOFU_ADMIN_TOKEN',
    'MOFU_RELEASE_TOKEN',
    'MOFU_ADMIN_ORIGIN',
    'MOFU_ROOT_DOMAIN',
    'RELEASE_ROOT_DOMAIN',
    'MOFU_SETUP_TOKEN',
  ])
    vi.stubEnv(key, '');
  vi.stubEnv('MOFU_DATA_DIR', dir);
  vi.stubEnv('MOFU_INSTANCE_CONFIG_PATH', join(dir, 'config.json'));
  vi.stubEnv('SQLITE_PATH', join(dir, 'db.sqlite'));
  vi.stubEnv('LOCAL_STORAGE_DIR', join(dir, 'releases'));
  vi.stubEnv('HACHIME_SETUP_TOKEN', 'test-setup-local-only');
  vi.stubEnv('MOFU_SETUP_ENABLED', 'true');
  app = (await import('../src/app')).app;
  db = await import('../src/config/database');
  auth = await import('../src/services/preview-grant.service');
  const init = await request(app)
    .post('/api/v1/setup/complete')
    .set('X-Setup-Token', 'test-setup-local-only')
    .send({ adminOrigin: origin })
    .expect(200);
  admin = 'Bearer ' + init.body.data.adminToken;
  release = 'Bearer ' + init.body.data.releaseToken;
  await deploy('sora', 1);
  await deploy('sora', 2);
  await request(app)
    .post(projects + '/sora/environments')
    .set('Authorization', admin)
    .send({ label: 'review' })
    .expect(201);
  await deploy('sora-review', 1);
}, 20000);

afterAll(async () => {
  if (db?.AppDataSource.isInitialized) await db.AppDataSource.destroy();
  vi.unstubAllEnvs();
  if (dir) await rm(dir, { recursive: true, force: true });
});

const send = (project: string, version: number | null, mode = 'private') =>
  request(app).post(path).set('Authorization', admin).send({ project, version, mode });
async function issue(project: string, version: number | null, mode = 'private') {
  const response = await send(project, version, mode).expect(200);
  expect(response.headers['cache-control']).toContain('no-store');
  return new URL(response.body.data.url);
}
const exchange = (u: URL, token = u.hash.slice(1)) =>
  request(app).post(entry).set('Host', u.host).set('Origin', u.origin).send({ token });
const read = (u: URL, cookie = '', p = '/') => request(app).get(p).set('Host', u.host).set('Cookie', cookie);
const revoke = (project: string, version: number | null) =>
  request(app).delete(path).set('Authorization', admin).send({ project, version }).expect(200);
const cookieFrom = (response: request.Response) => response.headers['set-cookie'][0].split(';')[0];

it('requires explicit admin authority and a real, unambiguous target', async () => {
  await request(app).post(path).send({}).expect(401);
  await request(app)
    .post(path)
    .set('Authorization', release)
    .send({ project: 'sora', version: 1, mode: 'share' })
    .expect(403);
  await send('sora', 1, 'automatic').expect(400);
  await send('sora', null).expect(404);
  await send('sora', 999).expect(404);
  await send('sora', 0).expect(400);
  await request(app).post(path).set('Authorization', admin).send({ project: 'sora', version: 1 }).expect(400);
  await request(app).get('/').set('Host', 'sora.localhost:4321').expect(200);
});

it('keeps the locator separate from credentials and protects assets and runtime endpoints', async () => {
  const url = await issue('sora', 1);
  expect(url.hostname).toMatch(/^pv-[a-f0-9]{24}\.localhost$/);
  expect(url.search).toBe('');
  const unavailable = await read(url).set('Accept', 'text/html').set('Accept-Language', 'en').expect(404);
  expect(unavailable.text).toContain('ask for a new link');
  expect(unavailable.text).not.toContain('sora');
  const bootstrap = await read(url, '', entry).expect(200);
  expect(bootstrap.text).not.toContain(url.hash.slice(1));
  expect(bootstrap.headers['content-security-policy']).toContain("default-src 'none'");
  expect(bootstrap.headers['referrer-policy']).toBe('no-referrer');
  expect(bootstrap.headers['x-robots-tag']).toContain('noindex');
  for (const p of [
    '/',
    '/deep',
    '/app.js',
    '/api/v1/releases/runtime',
    '/releases/index',
    '/api/v1/releases/index',
  ]) {
    await read(url, '', p).expect(404);
    await request(app).get(p).set('Host', 'sora-v1.localhost:4321').expect(404);
  }
  for (const file of [
    'sora/1/index.html',
    'sora/1/app.js',
    'sora-review/1/index.html',
    'sora/2/%2e%2e%2f1/app.js',
  ]) {
    await request(app)
      .get('/__local-releases/fe-build/' + file)
      .expect(404);
  }
});

it('redeems a private grant exactly once, including concurrent requests, and confines the session', async () => {
  const u = await issue('sora', 1),
    other = await issue('sora', 2);
  await exchange(other, u.hash.slice(1)).expect(404);
  await request(app)
    .post(entry)
    .set('Host', u.host)
    .send({ token: u.hash.slice(1) })
    .expect(403);
  const attempts = await Promise.all([exchange(u), exchange(u)]);
  expect(attempts.map((r) => r.status).sort()).toEqual([204, 404]);
  const ok = attempts.find((r) => r.status === 204)!;
  expect(ok.headers['set-cookie'][0]).toContain('HttpOnly');
  expect(ok.headers['set-cookie'][0]).not.toContain('Domain=');
  const cookie = cookieFrom(ok);
  const open = await read(u, cookie).expect(200);
  expect(open.text).toContain('sora 1');
  expect(open.headers['cache-control']).toContain('no-store');
  expect(open.headers['x-robots-tag']).toContain('noindex');
  const asset = await read(u, cookie, '/app.js').expect(200);
  expect(asset.headers['cache-control']).toContain('no-store');
  const runtime = await read(u, cookie, '/api/v1/releases/runtime').expect(200);
  expect(runtime.body.data.previewId).toBe(u.hostname.slice(3, 27));
  for (const field of ['id', 'buildInfo', 'ossPrefix', 'legacyPreview', 'failureReason', 'requestKey']) {
    expect(runtime.body.data).not.toHaveProperty(field);
  }
  await read(other, cookie).expect(404);
  await read(u, cookie + 'a').expect(404);
  await revoke('sora', 1);
  await read(u, cookie).expect(404);
});

it('revokes shared links and issued sessions without interrupting production or another target', async () => {
  const u = await issue('sora-review', null, 'share');
  const version = await issue('sora-review', 1);
  expect(u.host).toBe('sora-review.localhost:4321');
  await read(u).expect(404);
  const one = cookieFrom(await exchange(u).expect(204));
  const two = cookieFrom(await exchange(u).expect(204));
  const privateCookie = cookieFrom(await exchange(version).expect(204));
  await read(u, one).expect(200);
  await read(u, privateCookie).expect(404);
  await read(version, two).expect(404);
  await revoke('sora-review', null);
  await exchange(u).expect(404);
  await read(u, two).expect(404);
  await read(version, privateCookie).expect(200);
  await request(app).get('/').set('Host', 'sora.localhost:4321').expect(200);
});

it('does not let a sibling origin read a credentialed preview or its assets', async () => {
  const u = await issue('sora', 2);
  const cookie = cookieFrom(await exchange(u).expect(204));
  const page = await read(u, cookie).set('Origin', u.origin).expect(200);
  expect(page.headers['cross-origin-resource-policy']).toBe('same-origin');
  for (const p of ['/', '/app.js', '/api/v1/releases/runtime']) {
    const blocked = await read(u, cookie, p).set('Origin', 'https://another.localhost').expect(403);
    expect(blocked.headers['access-control-allow-origin']).toBeUndefined();
    expect(blocked.headers['access-control-allow-credentials']).toBeUndefined();
  }
});
it('bounds lifetimes and never persists the emailed or copied credential', async () => {
  const audience = auth.environmentAudience('test');
  const now = Date.now();
  const a = await auth.issueGrant(audience, 'private', now);
  expect(await auth.redeemGrant(a.token, audience, 'a.test', now + 300000)).toBeNull();
  const b = await auth.issueGrant(audience, 'share', now);
  const rows = await db.AppDataSource.query('SELECT * FROM preview_grants');
  expect(JSON.stringify(rows)).not.toContain(b.token);
  const login = await auth.redeemGrant(b.token, audience, 'a.test', now + 86400000 - 3000);
  expect(login?.maxAge).toBe(3000);
  expect(await auth.validSession(login?.value, audience, 'a.test', now + 86400000)).toBe(false);
  expect(await auth.redeemGrant(b.token, audience, 'a.test', now + 86400000)).toBeNull();
});

it('throttles repeated rejected ticket exchanges', async () => {
  const u = await issue('sora', 1);
  let status = 0;
  for (let i = 0; i < 31 && status !== 429; i++) status = (await exchange(u, 'bad')).status;
  expect(status).toBe(429);
});

it('allows only an administrator to inspect the files of an inactive private build, without exposing build metadata', async () => {
  const path = projects + '/sora/builds/version/';
  const byVersion = path + '1/manifest';
  await request(app).get(byVersion).expect(401);
  await request(app).get(byVersion).set('Authorization', release).expect(403);
  const response = await request(app).get(byVersion).set('Authorization', admin).expect(200);
  const manifest = response.body.data;
  expect(manifest).toEqual({
    project: 'sora',
    previewId: expect.stringMatching(/^[0-9a-f]{24}$/),
    files: ['index.html', 'app.js'],
    uploadedAt: null,
  });
  expect(response.headers['cache-control']).toContain('no-store');
  await request(app)
    .get(path + manifest.previewId + '/manifest')
    .set('Authorization', admin)
    .expect(200);
  await request(app)
    .get(projects + '/sora-review/builds/version/' + manifest.previewId + '/manifest')
    .set('Authorization', admin)
    .expect(404);
  const old = await request(app)
    .get(path + '2/manifest')
    .set('Authorization', admin)
    .expect(200);
  expect(old.body.data.version).toBe(2);
  await request(app).get('/__local-releases/fe-build/sora/1/meta.json').expect(404);
});

it('refuses conflicting manifest identities, duplicate files and non-relative paths', async () => {
  const { readManifest } = await import('../src/routes/manifest');
  const target = { project: 'sora', version: 1, previewId: 'a'.repeat(24) };
  for (const change of [
    { version: 2 },
    { previewId: 'b'.repeat(24) },
    { project: 'sora-pre' },
    { files: ['app.js', 'app.js'] },
    { files: ['../other'] },
    { files: ['https://other.example.org/app.js'] },
  ]) {
    expect(() =>
      readManifest(JSON.stringify({ ...target, files: ['index.html'], ...change }), target),
    ).toThrow();
  }
});

it('refuses to issue unusable links when SSO excludes the preview origin', async () => {
  const { default: express } = await import('express');
  const { createPreviewRouter } = await import('../src/routes/preview-access');
  const testApp = express();
  testApp.use(express.json(), (_req, res, next) => {
    res.locals.controlPlaneRole = 'admin';
    res.locals.adminAuthRequired = true;
    next();
  });
  testApp.use(
    '/api/v1',
    createPreviewRouter(() => false),
  );
  const denied = await request(testApp)
    .post(path)
    .send({ project: 'sora', version: 1, mode: 'share' })
    .expect(409);
  expect(denied.text).not.toContain('#');
});
