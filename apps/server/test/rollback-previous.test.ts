import request from 'supertest';
import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { expect, it, vi } from 'vitest';

it('rolls back to the previous activation, never to an untested candidate or across projects', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'hachime-rollback-'));
  const origin = 'http://127.0.0.1:4321';
  const setup = 'test-only-setup';
  for (const name of ['MOFU_ADMIN_TOKEN', 'MOFU_RELEASE_TOKEN', 'MOFU_ADMIN_ORIGIN',
    'MOFU_ROOT_DOMAIN', 'RELEASE_ROOT_DOMAIN', 'MOFU_SETUP_TOKEN', 'MOFU_GITHUB_OWNER']) vi.stubEnv(name, '');
  vi.stubEnv('MOFU_DATA_DIR', dir);
  vi.stubEnv('MOFU_INSTANCE_CONFIG_PATH', path.join(dir, 'instance-config.json'));
  vi.stubEnv('SQLITE_PATH', path.join(dir, 'test.sqlite'));
  vi.stubEnv('LOCAL_STORAGE_DIR', path.join(dir, 'releases'));
  vi.stubEnv('HACHIME_SETUP_TOKEN', setup);
  vi.stubEnv('MOFU_SETUP_ENABLED', 'true');
  const { app } = await import('../src/app');
  const db = await import('../src/config/database');
  try {
    const init = await request(app).post('/api/v1/setup/complete').set('X-Setup-Token', setup)
      .send({ adminOrigin: origin }).expect(200);
    const { adminToken, releaseToken } = init.body.data;
    const projects = '/api/v1/releases/projects/demo';
    const url = projects + '/builds/rollback-previous';
    const admin = 'Bearer ' + adminToken;
    const policy = async () => (await request(app).get(projects + '/rollout-policy')
      .set('Authorization', admin).expect(200)).body.data;
    const rollback = (id: number) => request(app).post(url).set('Authorization', admin)
      .send({ expectedCurrentBuildId: id });
    const post = (p: string) => request(app).post('/api/v1/releases/builds/' + p)
      .set('Authorization', 'Bearer ' + releaseToken);
    async function publish(project: string, n: number) {
      const reservation = await post('reserve').send({ project, requestKey: 'test:rollback:' + project + ':' + n }).expect(200);
      const { id } = reservation.body.data;
      const batch = await post(id + '/upload-urls').send({ files: [{ path: 'index.html' }] }).expect(200);
      const url = new URL(batch.body.data.urls[0].url);
      await request(app).put(url.pathname + url.search).set('Content-Type', 'text/html').send('<html>test</html>').expect(200);
      await post(id + '/finalize').send({}).expect(200);
      return id;
    }
    const first = await publish('demo', 1);
    await request(app).post(url).send({}).expect(401);
    await request(app).post(url).set('Authorization', 'Bearer ' + releaseToken).send({}).expect(403);
    for (const id of [null, '1', -1, 1.5]) {
      await request(app).post(url).set('Authorization', admin).send({ expectedCurrentBuildId: id }).expect(400);
    }
    await rollback(first).expect(409);
    const second = await publish('demo', 2);
    const view = await policy();
    await request(app).put(projects + '/rollout-policy').set('Authorization', admin).send({
      expectedRevision: view.revision, buildMode: 'stage', candidateBuildId: null, enabled: false, rules: view.rules,
    }).expect(200);
    const candidate = await publish('demo', 3);
    await publish('other', 1);
    await publish('other', 2);
    await rollback(first).expect(409);
    expect((await policy()).stableBuild.id).toBe(second);
    const results = await Promise.all([rollback(second), rollback(second)]);
    expect(results.map(r => r.status).sort()).toEqual([200, 409]);
    expect(results.find(r => r.status === 200)?.body.data).toMatchObject({ id: first, version: 1, isCurrent: true });
    expect((await policy()).stableBuild.id).toBe(first);
    // The last activated build may have a lower version than a staged upload.
    expect((await rollback(first).expect(200)).body.data.id).toBe(second);
    const staged = await request(app).get(projects + '/builds/version/3').set('Authorization', admin).expect(200);
    expect(staged.body.data).toMatchObject({ id: candidate, activatedAt: null, status: 'uploaded', isCurrent: false });
  } finally {
    if (db.AppDataSource.isInitialized) await db.AppDataSource.destroy();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
}, 20000);
