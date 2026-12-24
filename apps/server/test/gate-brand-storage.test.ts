import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { expect, it, vi } from 'vitest';
import { DEFAULT_GATE_BRAND } from '../src/services/gate-brand';

it('persists a CLI-only project’s gate through SQLite without changing access or publishing its private page', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hachime-brand-'));
  const admin = 'test-admin-' + 'a'.repeat(36);
  const release = 'test-release-' + 'b'.repeat(36);
  const settings = { accessPolicy: 'passcode', routingMode: 'history', displayName: 'Internal demo' };
  for (const [key, value] of Object.entries({
    NODE_ENV: 'test', MOFU_SETUP_ENABLED: 'false', MOFU_DATA_DIR: dir,
    MOFU_INSTANCE_CONFIG_PATH: join(dir, 'config.json'), DB_TYPE: 'sqlite', SQLITE_PATH: join(dir, 'gate.sqlite'),
    STORAGE_DRIVER: 'local', LOCAL_STORAGE_DIR: join(dir, 'artifacts'), MOFU_ADMIN_ORIGIN: 'https://admin.example.com',
    RELEASE_ROOT_DOMAIN: 'example.com', MOFU_ADMIN_TOKEN: admin, MOFU_RELEASE_TOKEN: release,
    AUTH_GATE_ENABLED: 'true', AUTH_GATE_PASSWORD: 'test-only', AUTH_GATE_COOKIE_SECRET: 'c'.repeat(48),
    RELEASE_PROJECT_RUNTIME_CONFIG: JSON.stringify({ demo: settings }),
  })) vi.stubEnv(key, value);
  const { app } = await import('../src/app');
  const db = await import('../src/config/database');
  const { ProjectRuntimeConfig } = await import('../src/entities/project-runtime-config.entity');
  const host = 'demo.example.com';
  const endpoint = '/api/v1/releases/projects/demo/gate-brand';
  const read = () => request(app).get('/deep/link').set('Host', host).set('Accept', 'text/html').expect(401);
  const save = (brand: unknown) => request(app).put(endpoint).set('Authorization', 'Bearer ' + admin).send({ brand });
  try {
    await request(app).post('/api/v1/releases/builds/reserve').set('Authorization', 'Bearer ' + release)
      .send({ project: 'demo', requestKey: 'cli:demo:brand' }).expect(200);
    const initial = await read();
    expect(initial.text).toContain('Access verification');
    await request(app).get(endpoint).expect(401);
    await request(app).put(endpoint).set('Authorization', 'Bearer ' + release).send({ brand: null }).expect(403);
    const brand = { ...DEFAULT_GATE_BRAND, titleEn: 'Design review', title: '设计评审', layout: 'split', theme: 'cat' };
    await save({ ...brand, script: 'extra' }).expect(400);
    await save(brand).expect(200);
    const record = await db.AppDataSource.getRepository(ProjectRuntimeConfig).findOneByOrFail({ project: 'demo' });
    expect(record).toMatchObject(settings);
    expect(record).not.toHaveProperty('gateBrand');
    const response = await request(app).get(endpoint).set('Authorization', 'Bearer ' + admin).expect(200);
    expect(response.body.data).toMatchObject({ brand, sso: 'off' });
    const page = await read();
    expect(page.text).toContain('Design review');
    expect(page.text).toContain('设计评审');
    expect(page.text).not.toContain('test-only');
    await request(app).post('/api/v1/auth/verify').set('Host', host).send({ password: 'bad' }).expect(401);
    const accepted = await request(app).post('/api/v1/auth/verify').set('Host', host).send({ password: 'test-only' }).expect(200);
    const cookie = (accepted.headers['set-cookie'] as unknown as string[]).find(item => item.startsWith('access_token=v1.'))!;
    const session = await request(app).get('/api/v1/auth/session').set('Host', host).set('Cookie', cookie.split(';')[0]).expect(200);
    expect(session.body.data.authenticated).toBe(true);
    await save(null).expect(200);
    expect((await read()).text).not.toContain('Design review');
    expect(await db.AppDataSource.getRepository(ProjectRuntimeConfig).findOneBy({ project: 'demo' })).toMatchObject(settings);
  } finally {
    if (db.AppDataSource.isInitialized) await db.AppDataSource.destroy();
    vi.unstubAllEnvs();
    await rm(dir, { recursive: true, force: true });
  }
}, 15000);
