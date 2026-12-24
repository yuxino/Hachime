import request from 'supertest';
import { mkdtemp, rm, readFile, writeFile } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';

it('keeps setup retryable, then serves the first local release through real gateway routes', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'hachime-local-'));
  const config = path.join(dir, 'instance-config.json');
  const origin = 'http://127.0.0.1:4321';
  const setup = 'test-only-setup';
  for (const name of ['MOFU_ADMIN_TOKEN', 'MOFU_RELEASE_TOKEN', 'MOFU_ADMIN_ORIGIN',
    'MOFU_ROOT_DOMAIN', 'RELEASE_ROOT_DOMAIN', 'MOFU_SETUP_TOKEN', 'MOFU_GITHUB_OWNER']) {
    vi.stubEnv(name, '');
  }
  vi.stubEnv('MOFU_DATA_DIR', dir);
  vi.stubEnv('MOFU_INSTANCE_CONFIG_PATH', config);
  vi.stubEnv('SQLITE_PATH', path.join(dir, 'test.sqlite'));
  vi.stubEnv('LOCAL_STORAGE_DIR', path.join(dir, 'releases'));
  vi.stubEnv('HACHIME_SETUP_TOKEN', setup);
  vi.stubEnv('MOFU_SETUP_ENABLED', 'true');
  const { app } = await import('../src/app');
  const db = await import('../src/config/database');
  const instance = await import('../src/config/instance-config');
  const complete = (body: object) => request(app).post('/api/v1/setup/complete')
    .set('X-Setup-Token', setup).send({ adminOrigin: origin, ...body });
  try {
    await request(app).get('/readyz').expect(200, { status: 'setup_required', database: 'unconfigured' });
    await complete({ releaseRootDomain: 'https://wrong.test/path' }).expect(400);
    await complete({ database: { type: 'mysql', port: -1 } }).expect(400);
    await complete({ database: { type: 'mysql', username: 'test', password: 'stub',
      host: '127.0.0.1', port: 1 } }).expect(400);
    await expect(readFile(config)).rejects.toMatchObject({ code: 'ENOENT' });
    expect((await request(app).get('/api/v1/setup/status')).body.data.setupRequired).toBe(true);

    const attempts = await Promise.all([complete({}), complete({})]);
    expect(attempts.map(r => r.status).sort()).toEqual([200, 409]);
    const { adminToken, releaseToken } = attempts.find(r => r.status === 200)!.body.data;
    await request(app).get('/readyz').expect(200, { status: 'ok', database: 'connected' });
    const saved = JSON.parse(await readFile(config, 'utf8'));
    expect(saved.adminToken).toEqual(adminToken);
    expect(() => instance.writePersistedInstanceConfig({ ...saved, adminToken: 'overwrite' })).toThrow();
    expect(instance.readPersistedInstanceConfig()?.adminToken).toEqual(adminToken);
    const status = await request(app).get('/api/v1/setup/status').expect(200);
    expect(status.body.data).toMatchObject({ analyticsEnabled: false, githubIntegrationEnabled: false });
    const post = (url: string) => request(app).post('/api/v1/releases/builds/' + url)
      .set('Origin', origin).set('Authorization', 'Bearer ' + releaseToken);
    const { body: { data: { id } } } = await post('reserve').send({
      project: 'demo', requestKey: 'console:demo:1', buildInfo: { deploySource: 'console' },
    }).expect(200);
    const files = [
      ['index.html', 'text/html', '<html><head></head><body>demo</body></html>'],
      ['assets/app.js', 'application/javascript', 'window.example = "hello";'],
      ['assets/main.css', 'text/css', 'body {color: red}'],
      ['data.json', 'application/json', JSON.stringify({ text: '你好'.repeat(20000) })],
      ['assets/empty.txt', 'text/plain', ''],
    ];
    const image = { path: 'assets/lake.AVIF', contentType: 'application/octet-stream' };
    const bytes = Buffer.from('00000018667479706176696600000000617669666d696631', 'hex');
    const batch = await post(id + '/upload-urls')
      .send({ files: [...files.map(([path, contentType]) => ({ path, contentType })), image] }).expect(200);
    for (const [index, [, type, content]] of files.entries()) {
      const url = new URL(batch.body.data.urls[index].url);
      await request(app).put(url.pathname + url.search).set('Content-Type', type).send(content).expect(200);
    }
    const signed = batch.body.data.urls[files.length];
    expect.soft(signed.headers['Content-Type']).toBe('image/avif');
    const imageUrl = new URL(signed.url);
    // Older clients uploaded with the generic type. Those files must work unchanged.
    await request(app).put(imageUrl.pathname + imageUrl.search).set('Content-Type', image.contentType).send(bytes).expect(200);
    const release = await post(id + '/finalize').send({ buildInfo: { fileCount: files.length + 1 } }).expect(200);
    expect(release.body.data).toMatchObject({
      liveUrl: 'http://demo.localhost:4321', versionUrl: expect.stringMatching(/^http:\/\/pv-[0-9a-f]{24}\.localhost:4321$/),
    });
    const list = await request(app).get('/api/v1/releases/projects/overview')
      .set('Authorization', 'Bearer ' + adminToken).expect(200);
    expect(list.body.data[0]).toMatchObject({ deploySource: 'console', latestAvailableUrl: release.body.data.versionUrl });
    await request(app).put('/api/v1/releases/projects/demo/runtime-settings')
      .set('Authorization', 'Bearer ' + adminToken).send({ accessPolicy: 'passcode' }).expect(400);
    const page = await request(app).get('/article').set('Host', 'demo.localhost:4321').expect(200);
    expect(page.text).toContain('<body>demo</body>');
    const liveImage = await request(app).get('/' + image.path + '?v=1').set('Host', 'demo.localhost:4321').expect(200);
    expect.soft(liveImage.headers['content-type']).toBe('image/avif');
    expect(liveImage.body).toEqual(bytes);
    expect(liveImage.headers['cache-control']).toBe('public, no-cache');
    const raw = await request(app).get('/__local-releases/' + signed.objectKey).expect(200);
    expect.soft(raw.headers['content-type']).toBe('image/avif');
    expect(raw.headers['content-security-policy']).toBe("sandbox; default-src 'none'");
    expect(raw.headers['x-content-type-options']).toBe('nosniff');
    expect(raw.headers['cache-control']).toBe('private, no-cache');
    const preview = new URL(release.body.data.versionUrl);
    await request(app).get('/').set('Host', preview.host).expect(404);
    await request(app).get('/' + image.path).set('Host', preview.host).expect(404);
    await request(app).get('/').set('Host', 'demo-v1.localhost:4321').expect(404);
    const grant = await request(app).post('/api/v1/admin/previews')
      .set('Authorization', 'Bearer ' + adminToken).set('Origin', origin)
      .send({ project: 'demo', version: 1, mode: 'private' }).expect(200);
    const access = new URL(grant.body.data.url);
    expect(access.origin).toBe(preview.origin);
    expect(access.hash).toMatch(/^#[A-Za-z0-9_-]{43}$/);
    const exchange = await request(app).post('/__hachime/access')
      .set('Host', access.host).set('Origin', access.origin)
      .send({ token: access.hash.slice(1) }).expect(204);
    const cookie = exchange.headers['set-cookie'][0].split(';')[0];
    const privateImage = await request(app).get('/' + image.path).set('Host', preview.host).set('Cookie', cookie).expect(200);
    expect.soft(privateImage.headers['content-type']).toBe('image/avif');
    expect(privateImage.headers['cache-control']).toContain('no-store');
    expect(privateImage.body).toEqual(bytes);
    for (const [file, type, content] of files.slice(1)) {
      const response = await request(app).get('/' + file).set('Host', preview.host).set('Cookie', cookie).expect(200);
      expect(response.headers['content-type']).toContain(type);
      expect(response.text).toEqual(content);
    }
    await request(app).get('/assets/missing.css').set('Host', 'demo.localhost:4321').expect(404);
    await request(app).get('/').set('Host', 'demo.unbound.example').expect(404);
    await writeFile(config, '{');
    expect(() => instance.readPersistedInstanceConfig()).toThrow('无法读取实例配置');
  } finally {
    if (db.AppDataSource.isInitialized) await db.AppDataSource.destroy();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
}, 15000);
