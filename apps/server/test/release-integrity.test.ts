import { mkdtemp, rm } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const root = '/api/v1/releases/projects';
const builds = '/api/v1/releases/builds';
let app: import('express').Express;
let db: typeof import('../src/config/database');
let dir: string;
let admin: string;
let release: string;

beforeAll(async () => {
  dir = await mkdtemp(path.join(os.tmpdir(), 'hachime-delivery-'));
  for (const name of ['MOFU_ADMIN_TOKEN', 'MOFU_RELEASE_TOKEN', 'MOFU_ADMIN_ORIGIN', 'MOFU_ROOT_DOMAIN',
    'RELEASE_ROOT_DOMAIN', 'MOFU_SETUP_TOKEN', 'MOFU_GITHUB_OWNER']) vi.stubEnv(name, '');
  const setup = 'test-only-delivery-setup';
  vi.stubEnv('MOFU_DATA_DIR', dir);
  vi.stubEnv('MOFU_INSTANCE_CONFIG_PATH', path.join(dir, 'instance-config.json'));
  vi.stubEnv('SQLITE_PATH', path.join(dir, 'test.sqlite'));
  vi.stubEnv('LOCAL_STORAGE_DIR', path.join(dir, 'releases'));
  vi.stubEnv('HACHIME_SETUP_TOKEN', setup);
  vi.stubEnv('MOFU_SETUP_ENABLED', 'true');
  app = (await import('../src/app')).app;
  db = await import('../src/config/database');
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

type Candidate = { project: string; id: number; version: number; previewId: string; ossPrefix: string };
const post = (suffix: string) => request(app).post(builds + '/' + suffix).set('Authorization', release);
async function reserve(project: string, key: string): Promise<Candidate> {
  return (await post('reserve').send({ project, requestKey: 'integrity:' + project + ':' + key }).expect(200)).body.data;
}
async function upload(build: Candidate, files: Record<string, string>) {
  const items = Object.keys(files).map(path => ({ path, contentType: 'application/octet-stream' }));
  const { body: { data } } = await post(build.id + '/upload-urls').send({ files: items }).expect(200);
  for (const item of data.urls) {
    const u = new URL(item.url);
    await request(app).put(u.pathname + u.search).set('Content-Type', 'application/octet-stream')
      .send(Buffer.from(files[item.path])).expect(200);
  }
}
const finalize = (build: Candidate, fileCount = 1) => post(build.id + '/finalize').send({ buildInfo: { fileCount } });
async function live(project: string, text: string) {
  const page = await request(app).get('/news').set('Host', project + '.localhost:4321').expect(200);
  expect(page.text).toContain(text);
}
async function deploy(project: string, name: string) {
  const build = await reserve(project, name);
  await upload(build, { 'index.html': '<html><body>' + name + '</body></html>' });
  await finalize(build).expect(200);
  return build;
}

const activate = (build: Candidate) => request(app)
  .post(root + '/' + build.project + '/builds/' + build.id + '/activate');

it('keeps a one-off preview off the live host through retries, without changing the project policy', async () => {
  const project = 'draft';
  const input = { project, requestKey: 'test:one-off', buildInfo: { activationModeSnapshot: 'immediate' } };
  const endpoint = builds + '/reserve-preview';
  await request(app).post(endpoint).send(input).expect(401);
  await request(app).post(endpoint).set('Authorization', admin).send(input).expect(403);
  await post('reserve-preview').send({ ...input, expectedPreviewId: null }).expect(400);
  const recovery = { ...input, expectedPreviewId: 'a'.repeat(24) };
  await post('reserve-preview').send(recovery).expect(409);
  const { body: { data: draft } } = await post('reserve-preview').send(input).expect(200);
  expect(draft).toMatchObject({ version: 1, activationModeSnapshot: 'stage' });
  const wrongId = draft.previewId === recovery.expectedPreviewId ? 'b'.repeat(24) : recovery.expectedPreviewId;
  await post('reserve-preview').send({ ...input, expectedPreviewId: wrongId }).expect(409);
  await post('reserve').send(input).expect(409);
  await upload(draft, { 'index.html': '<p>preview</p>' });
  const attempt = { buildInfo: { previewOnly: false, activationModeSnapshot: 'immediate' } };
  await post(draft.id + '/finalize').send(attempt).expect(200);
  await finalize(draft).expect(200);
  const retry = await post('reserve-preview').send({ ...input, expectedPreviewId: draft.previewId }).expect(200);
  expect(retry.body.data).toMatchObject({ id: draft.id, status: 'uploaded', isCurrent: false, activatedAt: null,
    activationModeSnapshot: 'stage', buildInfo: { previewOnly: true } });
  for (const host of [project, project + '-v1', 'pv-' + draft.previewId]) {
    await request(app).get('/').set('Host', host + '.localhost:4321').expect(404);
  }
  await request(app).get('/__local-releases/' + draft.ossPrefix + 'index.html').expect(404);
  await request(app).post('/api/v1/admin/previews').set('Authorization', release)
    .send({ project, version: 1, mode: 'share' }).expect(403);
  await deploy(project, 'ordinary');
  await finalize(draft).expect(200);
  await live(project, 'ordinary');
});

it('rejects an outdated activation even when an ordinary deploy left the policy revision unchanged', async () => {
  const project = 'confirm-live';
  const target = await deploy(project, 'target');
  const observed = await deploy(project, 'observed');
  const current = await deploy(project, 'current');
  const expected = { expectedCurrentBuildId: observed.id, expectedRevision: 0 };
  await activate(target).send(expected).expect(401);
  await activate(target).set('Authorization', release).send(expected).expect(403);
  await activate(target).set('Authorization', admin).send(expected).expect(409);
  await live(project, 'current');
  await activate(target).set('Authorization', admin).send({ ...expected, expectedCurrentBuildId: current.id }).expect(200);
  await live(project, 'target');
});

it('allows only one first activation and preserves a newer rollout on replay, even for the current build', async () => {
  const project = 'confirm-first';
  const policy = root + '/' + project + '/rollout-policy';
  const plan = await request(app).put(policy).set('Authorization', admin).send({
    buildMode: 'stage', enabled: false, candidateBuildId: null, expectedRevision: 0, rules: { schemaVersion: 1, groups: [] },
  }).expect(200);
  const first = await deploy(project, 'first');
  const second = await deploy(project, 'second');
  const expected = { expectedCurrentBuildId: null, expectedRevision: plan.body.data.revision };
  const results = await Promise.all([first, second].map(build => activate(build).set('Authorization', admin).send(expected)));
  expect(results.map(response => response.status).sort()).toEqual([200, 409]);
  const [current, candidate] = results[0].status === 200 ? [first, second] : [second, first];
  const rollout = await request(app).put(policy).set('Authorization', admin).send({
    buildMode: 'stage', enabled: true, candidateBuildId: candidate.id, expectedRevision: expected.expectedRevision,
    rules: { schemaVersion: 1, groups: [{
      id: 'preview', name: 'Preview', enabled: true, match: 'all', action: 'candidate',
      conditions: [{ source: 'header', key: 'x-preview', operator: 'equals', value: 'yes' }],
    }] },
  }).expect(200);
  for (const build of [current, candidate]) {
    await activate(build).set('Authorization', admin).send({ ...expected, expectedCurrentBuildId: current.id }).expect(409);
  }
  const { body: { data: draft } } = await post('reserve-preview').send({ project, requestKey: 'rollout:preview' }).expect(200);
  await upload(draft, { 'index.html': '<p>separate preview</p>' });
  await finalize(draft).expect(200);
  const view = await request(app).get(policy).set('Authorization', admin).expect(200);
  expect(view.body.data).toMatchObject({
    enabled: true, revision: rollout.body.data.revision, stableBuild: { id: current.id }, candidateBuildId: candidate.id,
  });
});

it('requires a complete activation snapshot while supporting legacy requests with no body', async () => {
  const target = await deploy('confirm-shape', 'target');
  const current = await deploy(target.project, 'current');
  for (const body of [
    [], { expectedCurrentBuildId: current.id }, { expectedRevision: 0 },
    { expectedCurrentBuildId: current.id, expectedRevision: 0, extra: true },
    ...['1', -1, 0, 1.5, false].map(expectedCurrentBuildId => ({ expectedCurrentBuildId, expectedRevision: 0 })),
    ...['0', -1, 0.5, null, 2 ** 32].map(expectedRevision => ({ expectedCurrentBuildId: current.id, expectedRevision })),
  ]) {
    await activate(target).set('Authorization', admin).send(body).expect(400);
  }
  await activate(target).set('Authorization', admin).type('text').send('{"expectedRevision":0}').expect(400);
  await live(target.project, 'current');
  await activate(target).set('Authorization', admin).expect(200);
  await live(target.project, 'target');
});

it('rejects empty and partial uploads without replacing a healthy live site, then permits completion', async () => {
  const first = await deploy('incomplete', 'stable');
  const next = await reserve(first.project, 'next');
  await finalize(next, 2).expect(409).expect(response => {
    expect(response.body.data).toEqual({ reason: 'artifact_mismatch' });
  });
  await live(first.project, 'stable');
  await upload(next, { 'index.html': '<html>next</html>', 'meta.json': JSON.stringify({
    project: next.project, previewId: next.previewId, files: ['index.html', 'main.js'],
  }) });
  await finalize(next, 2).expect(409).expect(response => {
    expect(response.body.data).toEqual({ reason: 'artifact_mismatch' });
  });
  await live(first.project, 'stable');
  await upload(next, { 'main.js': 'window.active=true;' });
  const confirmed = await finalize(next, 2).expect(200);
  expect(confirmed.body.data.canGuardAccessByBuild).toBe(true);
  await live(first.project, 'next');
});

it.each(['sign', 'reserve', 'finalize'])('requires the manifest declared at %s even if the file count matches', async stage => {
  const project = 'manifest-' + stage;
  const build = (await post('reserve').send({
    project, requestKey: 'manifest:' + project, buildInfo: { manifestRequired: stage === 'reserve', stagedUpload: true },
  }).expect(200)).body.data;
  expect(build.buildInfo.stagedUpload).toBeUndefined();
  if (stage === 'sign') {
    await post(build.id + '/upload-urls').send({ files: [{ path: 'meta.json' }] }).expect(200);
  }
  await upload(build, { 'index.html': 'contents' });
  const confirm = () => post(build.id + '/finalize').send({
    buildInfo: { fileCount: 1, manifestRequired: stage === 'finalize', stagedUpload: false },
  });
  await confirm().expect(409).expect(r => expect(r.body.data.reason).toBe('artifact_mismatch'));
  await upload(build, { 'meta.json': JSON.stringify({ project, previewId: build.previewId, files: ['index.html'] }) });
  await confirm().expect(200).expect(r => expect(r.body.data.buildInfo.manifestRequired).toBe(true));
});

it('keeps a newer release live when an earlier upload finishes late and its confirmation is retried', async () => {
  const late = await reserve('ordered', 'late');
  await upload(late, { 'index.html': '<html>delayed</html>' });
  await deploy(late.project, 'winner');
  for (const attempt of [1, 2]) {
    const result = await finalize(late).expect(200);
    expect(result.body.data, 'confirmation ' + attempt).toMatchObject({ status: 'uploaded', isCurrent: false });
    await live(late.project, 'winner');
  }
});

it('does not switch to rollback content that has disappeared from storage', async () => {
  const first = await deploy('rollback', 'missing');
  const now = await deploy('rollback', 'stable');
  const { getEnvironment } = await import('../src/config/env');
  await rm(path.join(getEnvironment().storage.localRootDir, first.ossPrefix, 'index.html'));
  await request(app).post(root + '/rollback/builds/rollback-previous').set('Authorization', admin)
    .send({ expectedCurrentBuildId: now.id }).expect(409);
  await live('rollback', 'stable');
});

const remove = (project: string) => request(app).delete(root + '/' + project).set('Authorization', admin);

it('keeps active, previous and staged builds intact when the first deletion transaction aborts', async () => {
  const project = 'abort-delete';
  const previous = await deploy(project, 'old');
  const active = await deploy(project, 'current');
  const policy = root + '/' + project + '/rollout-policy';
  const settings = { buildMode: 'stage', enabled: false, rules: { schemaVersion: 1, groups: [] } };
  const plan = await request(app).put(policy).set('Authorization', admin)
    .send({ ...settings, candidateBuildId: null, expectedRevision: 0 }).expect(200);
  const candidate = await deploy(project, 'candidate');
  await request(app).put(policy).set('Authorization', admin)
    .send({ ...settings, candidateBuildId: candidate.id, expectedRevision: plan.body.data.revision }).expect(200);
  await db.AppDataSource.query("CREATE TRIGGER reject_cleanup BEFORE DELETE ON project_release_policies BEGIN SELECT RAISE(ABORT,'db unavailable'); END");
  try {
    await remove(project).expect(500);
  } finally {
    await db.AppDataSource.query('DROP TRIGGER reject_cleanup');
  }
  await live(project, 'current');
  const view = await request(app).get(policy).set('Authorization', admin).expect(200);
  expect(view.body.data).toMatchObject({ stableBuild: { id: active.id }, candidateBuild: { id: candidate.id } });
  await request(app).post(root + '/' + project + '/builds/rollback-previous').set('Authorization', admin)
    .send({ expectedCurrentBuildId: active.id }).expect(200);
  await live(previous.project, 'old');
  await request(app).post(root + '/' + project + '/builds/' + candidate.id + '/activate').set('Authorization', admin)
    .send({}).expect(200);
  await live(project, 'candidate');
});

it('keeps the project when the optional repository deletion cannot be confirmed', async () => {
  const project = 'local-project';
  await deploy(project, 'live');
  const { bootstrapDispatchService } = await import('../src/services/bootstrap-dispatch.service');
  const deleteRepo = vi.spyOn(bootstrapDispatchService, 'deleteProjectRepository')
    .mockRejectedValue(new Error('No real GitHub request is allowed'));
  try {
    await remove(project).send({ deleteRepository: true }).expect(409);
    vi.stubEnv('MOFU_GITHUB_OWNER', 'qa-tests');
    vi.stubEnv('MOFU_BOOTSTRAP_GITHUB_TOKEN', 'fixture');
    await remove(project).send({ deleteRepository: true, expectedRepository: 'old/local-project' }).expect(409);
    await remove('missing').send({ deleteRepository: true, expectedRepository: 'qa-tests/missing' }).expect(409);
    expect(deleteRepo).not.toHaveBeenCalled();
    await live(project, 'live');
  } finally {
    vi.stubEnv('MOFU_GITHUB_OWNER', '');
    vi.stubEnv('MOFU_BOOTSTRAP_GITHUB_TOKEN', '');
    deleteRepo.mockRestore();
  }
});

it('resumes deletion after the second storage prefix fails without leaving live or reusable references', async () => {
  const project = 'interrupted-delete';
  const active = await deploy(project, 'live');
  const pending = await reserve(project, 'next');
  await upload(pending, { 'index.html': '<html>pending</html>' });
  await request(app).delete(root + '/' + project).expect(401);
  await remove(project).send({ deleteRepository: 'false' }).expect(400);
  await request(app).delete(root + '/' + project).set('Authorization', release).expect(403);
  await live(project, 'live');
  const { ossCleanupService } = await import('../src/services/oss-cleanup.service');
  const actual = ossCleanupService.removeReleasePrefix.bind(ossCleanupService);
  const cleanup = vi.spyOn(ossCleanupService, 'removeReleasePrefix').mockImplementation(async (name, version, prefix) => {
    if (version === 2) throw new Error('storage refused fixture-private-cause');
    return actual(name, version, prefix);
  });
  try {
    const error = await remove(project).expect(409);
    expect(error.text).not.toContain('fixture-private-cause');
    expect(error.body.message).toContain('重试删除');
    expect(cleanup.mock.calls.map(args => args[1])).toEqual([1, 2]);
  } finally {
    cleanup.mockRestore();
  }
  const { releaseService } = await import('../src/services/release.service');
  expect(await releaseService.getCurrentBuild(project)).toBeNull();
  expect(await releaseService.findPreviewTarget(active.previewId)).toBeNull();
  expect((await releaseService.listBuildHistory(project)).items.map(item => item.status)).toEqual(['deleting', 'deleting']);
  await finalize(pending).expect(409);
  await post('reserve').send({ project, requestKey: 'integrity:test:blocked' }).expect(409);
  await remove(project).expect(200);
  expect((await remove(project).expect(200)).body.data.deletedBuildCount).toBe(0);
  const reused = await deploy(project, 'reused');
  expect(reused.version).toBe(1);
  expect(reused.previewId).not.toBe(active.previewId);
  await live(project, 'reused');
});

it('retains a resumable marker after final database cleanup fails', async () => {
  const project = 'late-db-error';
  const first = await deploy(project, 'old');
  await db.AppDataSource.query("CREATE TRIGGER reject_build_delete BEFORE DELETE ON build_releases BEGIN SELECT RAISE(ABORT,'db unavailable'); END");
  try {
    await remove(project).expect(409);
  } finally {
    await db.AppDataSource.query('DROP TRIGGER reject_build_delete');
  }
  const { releaseService } = await import('../src/services/release.service');
  expect((await releaseService.getBuildById(first.id))?.status).toBe('deleting');
  expect(await releaseService.getCurrentBuild(project)).toBeNull();
  await remove(project).expect(200);
  expect(await releaseService.getBuildById(first.id)).toBeNull();
});

it('removes old grant rows and sessions when a private environment and its version are recreated', async () => {
  const { PreviewGrant } = await import('../src/entities/preview-grant.entity');
  const { getEnvironmentKey } = await import('../src/services/project-environment.service');
  const { versionAudience, environmentAudience, validSession } = await import('../src/services/preview-grant.service');
  const owner = 'env-cleanup';
  const project = owner + '-review';
  const create = () => request(app).post(root + '/' + owner + '/environments')
    .set('Authorization', admin).send({ label: 'review' }).expect(201);
  await deploy(owner, 'production');
  await create();
  const first = await deploy(project, 'old');
  const key = await getEnvironmentKey(project);
  expect(key).toBeTruthy();
  const rows = db.AppDataSource.getRepository(PreviewGrant);
  const sessions = [];
  for (const version of [null, 1]) {
    const audience = version === null ? environmentAudience(key!) : versionAudience(first.previewId);
    const share = await request(app).post('/api/v1/admin/previews').set('Authorization', admin)
      .send({ project, version, mode: 'share' }).expect(200);
    const url = new URL(share.body.data.url);
    const redeem = () => request(app).post(url.pathname).set('Host', url.host).set('Origin', url.origin)
      .send({ token: url.hash.slice(1) });
    const session = await redeem().expect(204);
    const cookie = session.headers['set-cookie'][0].split(';')[0];
    const check = () => validSession(cookie.split('=')[1], audience, url.hostname);
    expect(await check()).toBe(true);
    expect(await rows.countBy({ audience })).toBe(1);
    sessions.push({ check, audience, redeem, cookie, host: url.host });
  }
  await remove(project).expect(200);
  expect(await getEnvironmentKey(project)).toBeNull();
  await create();
  const second = await deploy(project, 'new');
  expect(second.previewId).not.toBe(first.previewId);
  expect(await getEnvironmentKey(project)).not.toBe(key);
  for (const { check, audience, redeem, cookie, host } of sessions) {
    expect(await rows.countBy({ audience })).toBe(0);
    expect(await check()).toBe(false);
    await redeem().expect(404);
    await request(app).get('/').set('Host', host).set('Cookie', cookie).expect(404);
  }
  await live(owner, 'production');
});

it('checks the configured entry and exact manifest file membership, not just a matching count', async () => {
  const project = 'custom-entry';
  await request(app).put(root + '/' + project + '/runtime-settings').set('Authorization', admin)
    .send({ indexFile: 'landing.html' }).expect(200);
  const release = await reserve(project, 'explicit');
  const meta = (files: string[], previewId = release.previewId) => JSON.stringify({ project, previewId, files });
  const files = ['landing.html', 'lib.js'];
  await upload(release, { 'landing.html': '', 'lib.js': '/* hi */', 'meta.json': meta(files) });
  await finalize(release, 2).expect(409);
  await upload(release, { 'landing.html': 'welcome', 'meta.json': meta(['landing.html', 'typo.js']) });
  await finalize(release, 2).expect(409);
  await upload(release, { 'meta.json': meta(files, 'a'.repeat(24)) });
  await finalize(release, 2).expect(409);
  await upload(release, { 'meta.json': meta(files) });
  await finalize(release, 2).expect(200);
  await live(project, 'welcome');
});

it('holds the project lock from final validation through activation, fencing a late local PUT', async () => {
  const build = await reserve('put-race', 'race');
  await upload(build, { 'index.html': 'original' });
  const batch = await post(build.id + '/upload-urls').send({ files: [{ path: 'index.html' }] }).expect(200);
  const url = new URL(batch.body.data.urls[0].url);
  const { storageDriverService } = await import('../src/services/storage-driver.service');
  const original = storageDriverService.inspectRelease.bind(storageDriverService);
  let resume!: () => void, began!: () => void;
  const ready = new Promise<void>(resolve => { began = resolve; });
  const hold = new Promise<void>(resolve => { resume = resolve; });
  const guard = vi.spyOn(storageDriverService, 'inspectRelease').mockImplementationOnce(async (...args) => {
    const result = await original(...args);
    began();
    await hold;
    return result;
  });
  const { releaseService } = await import('../src/services/release.service');
  const check = vi.spyOn(releaseService, 'writePendingLocalObject');
  try {
    const processing = finalize(build).then(result => result.status);
    await ready;
    const put = request(app).put(url.pathname + url.search).set('Content-Type', 'text/html')
      .send('late').then(response => response.status);
    await vi.waitFor(() => expect(check).toHaveBeenCalledOnce());
    resume();
    expect(await Promise.all([processing, put])).toEqual([200, 409]);
    await live(build.project, 'original');
  } finally {
    resume();
    guard.mockRestore();
    check.mockRestore();
  }
});

it('rolls back the current pointer if activation fails after clearing the previous pointer', async () => {
  const active = await deploy('switch-failure', 'still-here');
  const next = await reserve(active.project, 'new');
  await upload(next, { 'index.html': 'new' });
  await db.AppDataSource.query("CREATE TRIGGER fail_activate BEFORE UPDATE ON build_releases WHEN NEW.isCurrent = 1 BEGIN SELECT RAISE(ABORT,'injected'); END");
  try {
    await finalize(next).expect(500);
    await live(active.project, 'still-here');
  } finally {
    await db.AppDataSource.query('DROP TRIGGER fail_activate');
  }
  await finalize(next).expect(200);
  await live(active.project, 'new');
  await finalize(active).expect(200).expect(res => expect(res.body.data.status).toBe('uploaded'));
  await live(active.project, 'new');
});
