import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

const root = '/api/v1/releases/projects';
const builds = '/api/v1/releases/builds';
const envPath = (project: string) => `${root}/${project}/environments`;
let app: import('express').Express;
let db: typeof import('../src/config/database');
let env: typeof import('../src/services/project-environment.service');
let dir: string;
let admin: string;
let release: string;

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'hachime-environments-'));
  for (const name of ['MOFU_ADMIN_TOKEN', 'MOFU_RELEASE_TOKEN', 'MOFU_ADMIN_ORIGIN', 'MOFU_ROOT_DOMAIN',
    'RELEASE_ROOT_DOMAIN', 'MOFU_SETUP_TOKEN', 'MOFU_GITHUB_OWNER']) vi.stubEnv(name, '');
  const setup = 'test-only-env-setup';
  vi.stubEnv('MOFU_DATA_DIR', dir);
  vi.stubEnv('MOFU_INSTANCE_CONFIG_PATH', path.join(dir, 'instance-config.json'));
  vi.stubEnv('SQLITE_PATH', path.join(dir, 'test.sqlite'));
  vi.stubEnv('LOCAL_STORAGE_DIR', path.join(dir, 'releases'));
  vi.stubEnv('HACHIME_SETUP_TOKEN', setup);
  vi.stubEnv('MOFU_SETUP_ENABLED', 'true');
  app = (await import('../src/app')).app;
  db = await import('../src/config/database');
  env = await import('../src/services/project-environment.service');
  const init = await request(app).post('/api/v1/setup/complete').set('X-Setup-Token', setup)
    .send({ adminOrigin: 'http://127.0.0.1:4321' }).expect(200);
  admin = 'Bearer ' + init.body.data.adminToken;
  release = 'Bearer ' + init.body.data.releaseToken;
}, 20_000);

afterAll(async () => {
  if (db?.AppDataSource.isInitialized) await db.AppDataSource.destroy();
  vi.unstubAllEnvs();
  if (dir) await rm(dir, { recursive: true, force: true });
});

function create(project: string, label: unknown) {
  return request(app).post(envPath(project)).set('Authorization', admin).send({ label });
}

async function uploadEntry(id: number) {
  const batch = await request(app).post(`${builds}/${id}/upload-urls`).set('Authorization', release)
    .send({ files: [{ path: 'index.html' }] }).expect(200);
  const url = new URL(batch.body.data.urls[0].url);
  await request(app).put(url.pathname + url.search).set('Content-Type', 'text/html').send('<html>test</html>').expect(200);
}

async function publish(project: string, n: number) {
  const reservation = await request(app).post(builds + '/reserve').set('Authorization', release)
    .send({ project, requestKey: `test:environment:${project}:${n}` }).expect(200);
  expect(reservation.body.data).toMatchObject({ version: n, ossPrefix: `fe-build/${project}/${n}/` });
  const { id } = reservation.body.data;
  await uploadEntry(id);
  await request(app).post(`${builds}/${id}/finalize`).set('Authorization', release).send({}).expect(200);
  return id;
}

async function read(project: string, resource: string) {
  return (await request(app).get(`${root}/${project}/${resource}`).set('Authorization', admin).expect(200)).body.data;
}

function alias(project: string, host: string) {
  return request(app).post(`${root}/${project}/domain-bindings`).set('Authorization', admin).send({ host, enabled: false });
}

describe('optional private project environments on SQLite', () => {
  it('requires admin authority and an existing parent, refuses aliases and reserved hosts', async () => {
    const url = envPath('acme');
    for (const verb of ['get', 'post'] as const) {
      await request(app)[verb](url).expect(401);
      await request(app)[verb](url).set('Authorization', release).expect(403);
      await request(app)[verb](url.replace('/api/v1', '')).set('Authorization', admin).expect(404);
    }
    await create('unknown', 'pre').expect(404);
    await publish('acme', 1);
    await request(app).post(url).set('Authorization', admin).send({ label: 'test', project: 'other' }).expect(400);
    for (const label of ['prod', 'production', 'v2', 'qa-v1', 'pv-' + 'a'.repeat(24), 'root-pv-' + 'b'.repeat(24),
      'a'.repeat(59), 'STG', '-test', 'test-', 'qa--a', 'demo.test', '   ', '', 123, null, ['pre']]) {
      await create('acme', label).expect(400);
    }
    await create('pv', 'f'.repeat(24)).expect(400);
    expect(await read('acme', 'environments')).toEqual({ parentProject: 'acme', environment: null, environments: [] });
    expect(await env.isEnvironment('acme')).toBe(false);
  });

  it('never adopts existing releases, unbuilt projects, disabled domains or settings', async () => {
    await publish('store', 1);
    await publish('store-old', 1);
    await request(app).put(root + '/store-qa/runtime-settings').set('Authorization', admin)
      .send({ displayName: 'Already taken' }).expect(200);
    await alias('store', 'store-sandbox.localhost').expect(200);
    await alias('store-stg', 'unrelated.test').expect(200);
    vi.stubEnv('RELEASE_PROJECT_RUNTIME_CONFIG', JSON.stringify({ 'store-dev': { routingMode: 'static' } }));
    for (const name of ['old', 'qa', 'sandbox', 'stg', 'dev']) {
      await create('store', name).expect(409);
      expect(await env.isEnvironment(`store-${name}`)).toBe(false);
    }
    expect((await read('store-qa', 'runtime-settings')).displayName).toBe('Already taken');
    expect((await read('store-old', 'current')).version).toBe(1);
  });

  it('serializes concurrent claims, alias writes and nested claims without guessing from names', async () => {
    await publish('app', 1);
    await publish('app-red', 1);
    const contenders = await Promise.all([create('app', 'red-stg'), create('app-red', 'stg'), create('app', 'red-stg')]);
    expect(contenders.map(r => r.status).sort()).toEqual([201, 409, 409]);
    const parent = (await read('app-red-stg', 'environments')).parentProject;
    expect(['app', 'app-red']).toContain(parent);
    expect(await read(parent, 'environments')).toMatchObject({ environments: [{ project: 'app-red-stg' }] });
    await create('app-red-stg', 'nested').expect(409);
    await alias('app', 'app-red-stg.localhost').expect(409);
    const other = await alias('app', 'unrelated.localhost').expect(200);
    await request(app).put(`${root}/app/domain-bindings/${other.body.data.id}`).set('Authorization', admin)
      .send({ host: 'app-red-stg.localhost' }).expect(409);
    const wrong = `${root}/app-red-stg/domain-bindings/${other.body.data.id}`;
    await request(app).put(wrong).set('Authorization', admin).send({ enabled: true }).expect(404);
    await request(app).delete(wrong).set('Authorization', admin).expect(404);
    expect(await read('app', 'domain-bindings')).toEqual([expect.objectContaining({ host: 'unrelated.localhost', enabled: false })]);
    const race = await Promise.all([create('app', 'qa'), alias('app-red', 'app-qa.localhost')]);
    expect(race.filter(r => r.status === 409)).toHaveLength(1);
    expect(race.filter(r => r.status === 201 || r.status === 200)).toHaveLength(1);
  });

  it('isolates builds, runtime, telemetry, rollout and rollback, then rotates access on reuse', async () => {
    const stable = await publish('demo', 1);
    const result = await create('demo', 'pre').expect(201);
    expect(result.body.data).toEqual({ project: 'demo-pre', label: 'pre' });
    const key = await env.getEnvironmentKey('demo-pre');
    expect(key).toMatch(/^[0-9a-f]{32}$/);
    expect(await env.getEnvironmentKey('demo')).toBeNull();
    expect(JSON.stringify(await read('demo', 'environments'))).not.toContain(key);
    expect((await request(app).get(root).set('Authorization', admin).expect(200)).body.data).toContain('demo-pre');
    const first = await publish('demo-pre', 1);
    const second = await publish('demo-pre', 2);
    await request(app).put(root + '/demo-pre/runtime-settings').set('Authorization', admin)
      .send({ routingMode: 'hash', analyticsConfig: { enabled: false } }).expect(200);
    expect(await read('demo-pre', 'runtime-settings')).toMatchObject({ routingMode: 'hash', analyticsConfig: { enabled: false } });
    expect(await read('demo', 'runtime-settings')).toMatchObject({ routingMode: 'history' });
    expect((await read('demo', 'runtime-settings')).analyticsConfig?.enabled).not.toBe(false);
    expect(await env.getEnvironmentKey('demo-pre')).toBe(key);
    const policy = await read('demo-pre', 'rollout-policy');
    await request(app).put(root + '/demo-pre/rollout-policy').set('Authorization', admin)
      .send({ expectedRevision: policy.revision, buildMode: 'stage', candidateBuildId: null, enabled: false, rules: policy.rules }).expect(200);
    const staged = await publish('demo-pre', 3);
    expect((await read('demo', 'rollout-policy')).buildMode).toBe('immediate');
    expect((await read('demo-pre', 'current')).id).toBe(second);
    await request(app).post(root + '/demo-pre/builds/rollback-previous').set('Authorization', admin)
      .send({ expectedCurrentBuildId: second }).expect(200);
    expect((await read('demo-pre', 'current')).id).toBe(first);
    expect((await read('demo-pre', 'builds/version/3'))).toMatchObject({ id: staged, status: 'uploaded' });
    await request(app).delete(root + '/demo').set('Authorization', admin).expect(409);
    expect((await read('demo', 'current')).id).toBe(stable);
    await request(app).delete(root + '/demo-pre').set('Authorization', admin).expect(200);
    expect(await env.isEnvironment('demo-pre')).toBe(false);
    expect((await read('demo', 'environments')).environments).toEqual([]);
    await create('demo', 'pre').expect(201);
    const replaced = await env.getEnvironmentKey('demo-pre');
    expect(replaced).toMatch(/^[0-9a-f]{32}$/);
    expect(replaced).not.toBe(key);
    expect((await read('demo', 'current')).id).toBe(stable);
  });

  it('requires a grant on every environment host and rejects revoked and stale grants', async () => {
    await publish('team', 1);
    for (const label of ['qa', 'pre']) {
      await create('team', label).expect(201);
      await publish('team-' + label, 1);
    }
    const target = { project: 'team-qa', version: null };
    const grants = '/api/v1/admin/previews';
    const issue = async () => new URL((await request(app).post(grants).set('Authorization', admin)
      .send({ ...target, mode: 'share' }).expect(200)).body.data.url);
    const redeem = (url: URL) => request(app).post(url.pathname).set('Host', url.host).set('Origin', url.origin)
      .send({ token: url.hash.slice(1) });
    const runtime = (host: string) => request(app).get('/api/v1/releases/runtime').set('Host', host);
    const first = await issue();
    await runtime('team.localhost:4321').expect(200);
    await runtime(first.host).expect(404);
    const session = await redeem(first).expect(204);
    const cookie = session.headers['set-cookie'][0].split(';')[0];
    await runtime(first.host).set('Cookie', cookie).expect(200).expect('Cache-Control', /private, no-store/);
    await runtime('team-pre.localhost:4321').set('Cookie', cookie).expect(404);
    await request(app).delete(grants).set('Authorization', admin).send(target).expect(200);
    await redeem(first).expect(404);
    await runtime(first.host).set('Cookie', cookie).expect(404);
    const old = await issue();
    const previous = await redeem(old).expect(204);
    await request(app).delete(root + '/team-qa').set('Authorization', admin).expect(200);
    await create('team', 'qa').expect(201);
    await publish('team-qa', 1);
    await redeem(old).expect(404);
    await runtime(old.host).set('Cookie', previous.headers['set-cookie'][0].split(';')[0]).expect(404);
    await redeem(await issue()).expect(204);
  });

  it('keeps concurrent SQLite environment, release and rollout transactions independent across projects', async () => {
    const { releaseService } = await import('../src/services/release.service');
    const { projectReleasePolicyService } = await import('../src/services/project-release-policy.service');
    await publish('main-red', 1);
    await publish('main-blue', 1);
    const outcomes = await Promise.allSettled([
      env.createProjectEnvironment('main-red', 'stg'),
      env.createProjectEnvironment('main-blue', 'qa'),
      releaseService.reserveBuild({ project: 'main-green', requestKey: 'test:green:one' }),
      projectReleasePolicyService.getProjectPolicy('main-red'),
      projectReleasePolicyService.getProjectPolicy('main-blue'),
    ]);
    expect(outcomes.filter(item => item.status === 'rejected')).toEqual([]);
    expect(await env.isEnvironment('main-red-stg')).toBe(true);
    expect(await env.isEnvironment('main-blue-qa')).toBe(true);
    const green = await releaseService.reserveBuild({ project: 'main-green', requestKey: 'test:green:one' });
    expect(green.version).toBe(1);
    expect(db.AppDataSource.createQueryRunner().isTransactionActive).toBe(false);
  });

  it('never rolls back another SQLite owner when a waiter times out or the owner aborts', async () => {
    const { beginReleaseTransaction, ProjectReleaseLockBusyError } = await import('../src/utils/project-release-lock');
    const { releaseService } = await import('../src/services/release.service');
    const { projectRuntimeConfigService } = await import('../src/services/project-runtime-config.service');
    const { issueGrant, redeemGrant, environmentAudience } = await import('../src/services/preview-grant.service');
    const pending = await releaseService.reserveBuild({ project: 'writer', requestKey: 'test:writer:first' });
    await uploadEntry(pending.id);
    const runner = db.AppDataSource.createQueryRunner();
    const owner = await beginReleaseTransaction(runner);
    const audience = environmentAudience('test-environment');
    try {
      await runner.query("INSERT INTO project_runtime_configs (project) VALUES ('will-rollback')");
      await expect(beginReleaseTransaction(db.AppDataSource.createQueryRunner(), 0))
        .rejects.toBeInstanceOf(ProjectReleaseLockBusyError);
      expect(runner.isTransactionActive).toBe(true);
      expect(await runner.query("SELECT project FROM project_runtime_configs WHERE project = 'will-rollback'"))
        .toEqual([{ project: 'will-rollback' }]);
      const operations = Promise.all([
        issueGrant(audience, 'private'),
        projectRuntimeConfigService.updateConfig('survives-rollback', { routingMode: 'static' }),
        releaseService.finalizeBuild(pending.id, {}),
      ]);
      await new Promise<void>(resolve => setImmediate(resolve));
      await owner.rollback();
      await owner.release();
      const [ticket] = await operations;
      expect(await redeemGrant(ticket.token, audience, 'writer.localhost')).not.toBeNull();
      expect((await projectRuntimeConfigService.getResolvedConfig('survives-rollback')).routingMode).toBe('static');
      expect((await releaseService.getCurrentBuild('writer'))?.id).toBe(pending.id);
      expect(await runner.query("SELECT project FROM project_runtime_configs WHERE project = 'will-rollback'")).toEqual([]);
      expect(runner.isTransactionActive).toBe(false);
    } finally {
      await owner.release();
      await runner.release();
    }
  });

  it('keeps script switches and parameters local and exposes only configured keys in summaries', async () => {
    await publish('scope', 1);
    await create('scope', 'qa').expect(201);
    const library = '/api/v1/script-library';
    const script = await request(app).post(library).set('Authorization', admin).send({
      name: 'Scope', scriptContent: '<script>window.marker="{{site_id}}"</script>',
      scriptVariables: [{ key: 'site_id', label: 'Site' }], defaultEnabled: false,
    }).expect(200);
    const scriptId = script.body.data.id;
    const projects = library + '/' + scriptId + '/projects';
    const summary = library + '/' + scriptId + '/project-summaries';
    const qa = root + '/scope-qa/scripts';
    for (const path of [summary, qa]) {
      await request(app).get(path).expect(401);
      await request(app).get(path).set('Authorization', release).expect(403);
    }
    await request(app).post(root + '/scope/scripts').set('Authorization', admin)
      .send({ scriptId, enabled: true, variableValues: { site_id: 'private-parent' } }).expect(200);
    const readQa = async () => (await read('scope-qa', 'scripts')).find((item: { scriptId: number }) => item.scriptId === scriptId);
    expect(await readQa()).toMatchObject({ enabled: false, inherited: true, variableValues: null });
    const override = await request(app).post(qa).set('Authorization', admin)
      .send({ scriptId, enabled: false, variableValues: { site_id: 'private-qa' } }).expect(200);
    const byId = root + '/scope-qa/script-configs/';
    const details = byId + scriptId;
    await request(app).get(details).expect(401);
    await request(app).get(details).set('Authorization', release).expect(403);
    const unrelated = await request(app).get(byId + '999999').set('Authorization', admin).expect(200);
    expect(unrelated.body.data).toEqual([]);
    await request(app).get(byId + 'bad').set('Authorization', admin).expect(400);
    await request(app).get(byId + '0').set('Authorization', admin).expect(400);
    const detail = await request(app).get(details + '?scriptId=999999').set('Authorization', admin).expect(200);
    expect(detail.headers['cache-control']).toContain('no-store');
    expect(detail.body.data).toMatchObject([{ project: 'scope-qa', scriptId, variableValues: { site_id: 'private-qa' } }]);
    expect(detail.text).not.toContain('private-parent');
    await request(app).put(library + '/' + scriptId).set('Authorization', admin).send({ defaultEnabled: true }).expect(200);
    expect(await readQa()).toMatchObject({ enabled: false, inherited: false, variableValues: { site_id: 'private-qa' } });
    const result = await request(app).get(summary).set('Authorization', admin).expect(200);
    expect(result.headers['cache-control']).toContain('no-store');
    expect(result.text).not.toMatch(/private-parent|private-qa|localVariableValues/);
    expect(result.body.data).toContainEqual(expect.objectContaining({ project: 'scope-qa', localVariableKeys: ['site_id'] }));
    const legacy = await request(app).get(projects).set('Authorization', admin).expect(200);
    expect(legacy.body.data).toContainEqual(expect.objectContaining({ project: 'scope', localVariableValues: { site_id: 'private-parent' } }));
    // Removing a definition does not delete saved values. Restore will delete those too.
    await request(app).put(library + '/' + scriptId).set('Authorization', admin).send({ scriptVariables: [] }).expect(200);
    const pendingRemoval = await request(app).get(summary).set('Authorization', admin).expect(200);
    expect(pendingRemoval.body.data).toContainEqual(expect.objectContaining({ project: 'scope-qa', localVariableKeys: ['site_id'] }));
    expect(pendingRemoval.text).not.toContain('private-qa');
    await request(app).put(library + '/' + scriptId).set('Authorization', admin)
      .send({ scriptVariables: [{ key: 'site_id', label: 'Site' }] }).expect(200);
    const { scriptConfigService } = await import('../src/services/script-config.service');
    const rendered = async (project: string) => (await scriptConfigService.getEnabledProjectScripts(project))
      .map(item => item.content).join('');
    expect(await rendered('scope-qa')).not.toContain('window.marker');
    await request(app).delete(qa + '/' + override.body.data.id).set('Authorization', admin).expect(200);
    expect(await readQa()).toMatchObject({ enabled: true, inherited: true, variableValues: null });
    expect(await rendered('scope-qa')).toContain('window.marker=""');
    expect(await rendered('scope')).toContain('window.marker="private-parent"');
    await request(app).delete(library + '/' + scriptId).set('Authorization', admin).expect(200);
  });

  it('rolls back partial creates and never interprets an unavailable environment registry as public', async () => {
    await publish('safe', 1);
    const source = db.AppDataSource;
    await source.query("CREATE TRIGGER reject_env BEFORE INSERT ON project_environments BEGIN SELECT RAISE(ABORT, 'test abort'); END");
    try {
      await create('safe', 'qa').expect(500);
      expect(await source.query("SELECT id FROM project_runtime_configs WHERE project = 'safe-qa'")).toEqual([]);
    } finally {
      await source.query('DROP TRIGGER reject_env');
    }
    await create('safe', 'qa').expect(201);
    await source.query('ALTER TABLE project_environments RENAME TO unavailable_environments');
    try {
      await expect(env.isEnvironment('safe-qa')).rejects.toThrow();
      await expect(env.getEnvironmentKey('safe')).rejects.toThrow();
    } finally {
      await source.query('ALTER TABLE unavailable_environments RENAME TO project_environments');
    }
  });
});
