import { once } from 'node:events';
import { mkdtemp, rm } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { exportJWK, generateKeyPair, SignJWT } from 'jose';
import request from 'supertest';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

let app: Server;
let uploadOrigin: string;
let db: typeof import('../src/config/database');
let directory: string;
let nonce: string | undefined;
const admin = 'Bearer ' + 'a'.repeat(48);
const release = 'Bearer ' + 'b'.repeat(48);
const issuer = 'https://identity.example.org';
const settings = {
  private: { accessPolicy: 'passcode', routingMode: 'static', analyticsConfig: { enabled: false } },
  retired: { accessPolicy: 'offline' },
  secure: { accessPolicy: 'passcode' },
};
const host = (project: string) => project + '.example.org';
const read = (project: string, path = '/') =>
  request(app).get(path).set('Host', host(project)).set('X-Forwarded-Proto', 'https').set('Accept', 'text/html');
const change = (project: string, values: object) =>
  request(app).put('/api/v1/releases/projects/' + project + '/runtime-settings')
    .set('Authorization', admin).send(values).expect(200);

async function deploy(project: string, sequence = 1) {
  const post = (path: string) => request(app).post('/api/v1/releases/builds/' + path).set('Authorization', release);
  const reservation = await post('reserve').send({ project, requestKey: 'policy-check:' + project + ':' + sequence }).expect(200);
  const id = reservation.body.data.id;
  const files = [
    { path: 'index.html', contentType: 'text/html' },
    { path: 'mark.svg', contentType: 'image/svg+xml' },
  ];
  const batch = await post(id + '/upload-urls').send({ files }).expect(200);
  for (const [index, item] of batch.body.data.urls.entries()) {
    const u = new URL(item.url);
    expect(u.origin).toBe(uploadOrigin);
    const text = 'marker-for-' + project;
    await request(app).put(u.pathname + u.search)
      .set('Content-Type', files[index].contentType)
      .send(index === 0 ? '<html><body>' + text + '</body></html>' : '<svg><title>' + text + '</title></svg>')
      .expect(200);
  }
  await post(id + '/finalize').send({}).expect(200);
  return id as number;
}

beforeAll(async () => {
  directory = await mkdtemp(join(tmpdir(), 'hachime-policy-'));
  for (const [key, value] of Object.entries({
    NODE_ENV: 'test', MOFU_SETUP_ENABLED: 'false', MOFU_DATA_DIR: directory,
    MOFU_INSTANCE_CONFIG_PATH: join(directory, 'config.json'), DB_TYPE: 'sqlite',
    SQLITE_PATH: join(directory, 'db.sqlite'), STORAGE_DRIVER: 'local', LOCAL_STORAGE_DIR: join(directory, 'artifacts'),
    MOFU_ADMIN_ORIGIN: 'https://admin.example.org', RELEASE_ROOT_DOMAIN: 'example.org',
    MOFU_ADMIN_TOKEN: admin.slice(7), MOFU_RELEASE_TOKEN: release.slice(7),
    AUTH_GATE_ENABLED: 'true', AUTH_GATE_PASSWORD: 'test-only', AUTH_GATE_COOKIE_SECRET: 'c'.repeat(48),
    RELEASE_PROJECT_RUNTIME_CONFIG: JSON.stringify(settings),
    HACHIME_OIDC_CLIENT_SECRET: 'test-only',
    HACHIME_OIDC_CONFIG: JSON.stringify({
      issuer, authorizationEndpoint: issuer + '/authorize', tokenEndpoint: issuer + '/token',
      jwksUri: issuer + '/keys', clientId: 'demo',
      projects: Object.fromEntries(['auth', '404', 'secure', 'secure-qa'].map(p => [p, {
        origins: ['https://' + host(p)], groups: ['QA'],
      }])),
    }),
  })) vi.stubEnv(key, value);
  // Replace only the provider's transport. The assembled gateway, OIDC
  // library, signature verification and local storage all run unmodified.
  const provider = await import('../src/services/oidc-provider');
  const { loadOidc } = provider;
  const pair = await generateKeyPair('RS256');
  vi.spyOn(provider, 'loadOidc').mockImplementation(() => loadOidc(undefined, undefined, async (url, opts) => {
    if (url === issuer + '/keys') return Response.json({
      keys: [{ ...(await exportJWK(pair.publicKey)), kid: 'qa', alg: 'RS256', use: 'sig' }],
    });
    if (url !== issuer + '/token' || opts.method !== 'POST' || !nonce) throw new Error('Unexpected request');
    const token = await new SignJWT({ groups: ['QA'], nonce })
      .setProtectedHeader({ alg: 'RS256', kid: 'qa' })
      .setSubject('reviewer')
      .setIssuer(issuer)
      .setAudience('demo')
      .setIssuedAt()
      .setExpirationTime('2m')
      .sign(pair.privateKey);
    return Response.json({ token_type: 'bearer', access_token: 'private-test-token', id_token: token });
  }));
  // request(expressApp) opens a fresh wildcard listener per request. Keep
  // presigning and PUT on one isolated loopback origin, including in parallel CI.
  app = createServer((await import('../src/app')).app);
  app.listen(0, '127.0.0.1');
  await once(app, 'listening');
  const address = app.address();
  if (!address || typeof address === 'string') throw new Error('Missing HTTP test listener');
  uploadOrigin = 'http://127.0.0.1:' + address.port;
  db = await import('../src/config/database');
  for (const project of ['auth', '404', 'secure', 'private', 'retired', 'team']) await deploy(project);
}, 20000);

afterAll(async () => {
  if (app?.listening) await new Promise<void>(resolve => app.close(() => resolve()));
  if (db?.AppDataSource.isInitialized) await db.AppDataSource.destroy();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  if (directory) await rm(directory, { recursive: true, force: true });
});

it.each([['private', 401], ['retired', 503]] as const)(
  'retains the environment policy on the first unrelated edit of %s',
  async (project, status) => {
    await read(project).expect(status);
    const edited = await change(project, { displayName: 'New name' });
    expect(edited.body.data).toMatchObject(settings[project]);
    await read(project).expect(status);
    await read(project, '/mark.svg').expect(status);
    await read('admin', '/__local-releases/fe-build/' + project + '/1/mark.svg').expect(404);
  },
);

it('does not publish OIDC-only templates inside unrelated gate and error pages', async () => {
  await read('auth').expect(401);
  await read('404').expect(401);
  await read('secure', '/mark.svg').expect(401);
  await read('admin', '/__local-releases/fe-build/secure/1/mark.svg').expect(404);
  await change('team', { accessPolicy: 'passcode' });
  const gate = await read('team').expect(401);
  expect(gate.text).not.toContain('marker-for-auth');
  expect(gate.text).toContain('Access verification');
  const fallback = await read('missing').expect(404);
  expect(fallback.text).not.toContain('marker-for-404');
});

it('enforces the 404 project policy when no release is available', async () => {
  const response = await read('empty', '/api/v1/releases/index').expect(404);
  expect(response.text).not.toContain('marker-for-404');
});

it('serializes partial edits with policy changes so stale display data never restores public access', async () => {
  const { projectRuntimeConfigService: service } = await import('../src/services/project-runtime-config.service');
  await service.updateConfig('team', { accessPolicy: 'public', displayName: 'Before' });
  await Promise.all([
    service.updateConfig('team', { accessPolicy: 'offline' }),
    service.updateConfig('team', { displayName: 'After' }),
  ]);
  expect(await service.getResolvedConfig('team')).toMatchObject({ displayName: 'After', accessPolicy: 'offline' });
  await read('team', '/mark.svg').expect(503);
});

it('never treats a malformed operator policy as public or logs the raw settings', async () => {
  const { projectRuntimeConfigService: service } = await import('../src/services/project-runtime-config.service');
  const log = vi.spyOn(console, 'error').mockImplementation(() => {});
  try {
    for (const raw of ['{"broken-secret":', '{"team":{"accessPolicy":"unknown"}}']) {
      vi.stubEnv('RELEASE_PROJECT_RUNTIME_CONFIG', raw);
      await expect(service.getResolvedConfig('team')).rejects.toThrow(/RELEASE_PROJECT_RUNTIME_CONFIG/);
    }
    expect(JSON.stringify(log.mock.calls)).not.toContain('broken-secret');
  } finally {
    log.mockRestore();
    vi.stubEnv('RELEASE_PROJECT_RUNTIME_CONFIG', JSON.stringify(settings));
  }
});

it('keeps a signed passcode session usable on site without allowing credentialed sibling reads', async () => {
  const origin = 'https://' + host('private');
  const response = await request(app).post('/api/v1/auth/verify')
    .set('Host', host('private')).set('X-Forwarded-Proto', 'https').set('Origin', origin)
    .send({ password: 'test-only' }).expect(200);
  const session = response.headers['set-cookie'][0].split(';')[0];
  for (const path of ['/', '/mark.svg', '/api/v1/releases/runtime', '/api/v1/releases/index']) {
    const own = () => read('private', path).set('Cookie', session);
    await own().set('Origin', origin).expect(200);
    await own().expect(200);
    const denied = await own().set('Origin', 'https://sibling.example.org').expect(403);
    expect(denied.headers['access-control-allow-origin']).toBeUndefined();
    expect(denied.headers['access-control-allow-credentials']).toBeUndefined();
    expect(denied.headers['cache-control']).toContain('no-store');
    expect(denied.text ?? '').not.toContain('marker-for-private');
  }
});

it('keeps the live site protected when a delayed deploy requests public access for an older build', async () => {
  const project = 'guarded';
  const first = await deploy(project);
  await change(project, { accessPolicy: 'passcode' });
  const second = await deploy(project, 2);
  const publish = (expectedCurrentBuildId: unknown) => request(app)
    .put('/api/v1/releases/projects/' + project + '/runtime-settings')
    .set('Authorization', admin)
    .send({ accessPolicy: 'public', expectedCurrentBuildId });
  await read(project).expect(401);
  await publish(first).expect(409);
  for (const bad of [null, 0, -1, '2', 2.2]) await publish(bad).expect(400);
  await read(project, '/mark.svg').expect(401);
  await publish(second).expect(200);
  await read(project).expect(200);
  // The standalone admin policy command is still independent of a build.
  await change(project, { accessPolicy: 'offline' });
  await read(project).expect(503);
});

it('requires all three independent permissions for an environment document and its assets', async () => {
  const project = 'secure-qa';
  const origin = 'https://' + host(project);
  const headers = { Host: host(project), 'X-Forwarded-Proto': 'https' };
  const target = { project, version: null };
  const grantPath = '/api/v1/admin/previews';
  const sessionCookie = (response: request.Response, name: string) =>
    (response.headers['set-cookie'] as unknown as string[]).find(c => c.startsWith(name + '='))!.split(';')[0];
  const post = (path: string, source = origin) => request(app).post(path).set(headers).set('Origin', source);

  await request(app).post('/api/v1/releases/projects/secure/environments')
    .set('Authorization', admin).send({ label: 'qa' }).expect(201);
  await deploy(project);
  await change(project, { accessPolicy: 'passcode' });
  await read(project).expect(404);
  const grant = await request(app).post(grantPath).set('Authorization', admin)
    .send({ ...target, mode: 'private' }).expect(200);
  const link = new URL(grant.body.data.url);
  expect(link.origin).toBe(origin);
  const exchange = await post(link.pathname).send({ token: link.hash.slice(1) }).expect(204);
  const preview = sessionCookie(exchange, '__Host-hachime_preview');
  const first = await read(project).set('Cookie', preview).expect(401);
  expect(first.text).toContain('/__hachime/sso/login');
  const start = await post('/__hachime/sso/login').set('Cookie', preview)
    .type('form').send({ returnTo: '/draft' }).expect(200);
  const transaction = sessionCookie(start, '__Host-hachime_oidc_pending');
  const url = new URL(JSON.parse(start.text.match(/location\.replace\((.+)\)<\/script>/)![1]));
  nonce = url.searchParams.get('nonce')!;
  const callback = await post('/__hachime/sso/callback', issuer).set('Cookie', transaction)
    .type('form').send({ code: 'test-code', state: url.searchParams.get('state') }).expect(303);
  expect(callback.headers.location).toBe(origin + '/draft');
  const oidc = sessionCookie(callback, '__Host-hachime_oidc');
  const verified = preview + '; ' + oidc;
  const second = await read(project).set('Cookie', verified).expect(401);
  expect(second.text).toContain('Access verification');
  expect(second.text).not.toContain('marker-for-auth');
  const verify = await post('/api/v1/auth/verify').set('Cookie', verified)
    .send({ password: 'test-only' }).expect(200);
  const pass = sessionCookie(verify, 'access_token');
  const all = verified + '; ' + pass;
  for (const path of ['/draft', '/mark.svg', '/api/v1/releases/runtime']) {
    const site = (cookie: string) => read(project, path).set('Cookie', cookie);
    await site(oidc + '; ' + pass).expect(404);
    await site(preview + '; ' + pass).expect(401);
    await site(verified).expect(401);
    const allowed = await site(all).expect(200);
    expect(allowed.headers['cache-control']).toContain('no-store');
    expect(allowed.headers['cross-origin-resource-policy']).toBe('same-origin');
    if (path === '/draft') expect(allowed.text).toContain('marker-for-secure-qa');
  }
  await read('secure', '/mark.svg').set('Cookie', all).expect(401);
  await read('admin', '/__local-releases/fe-build/secure-qa/1/mark.svg').set('Cookie', all).expect(404);
  await request(app).delete(grantPath).set('Authorization', admin).send(target).expect(200);
  await read(project, '/mark.svg').set('Cookie', all).expect(404);
});
