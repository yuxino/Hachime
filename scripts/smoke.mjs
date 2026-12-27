// End-to-end check of the built packages. Only loopback and a disposable data directory are used.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { get, request } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';
import { checkMobileDebug } from './smoke-debug.mjs';

const root = resolve(import.meta.dirname, '..');
const require = createRequire(import.meta.url);
const cliPath = join(root, 'packages/cli/dist/cli.js');
const web = join(root, 'apps/console/dist');
const execute = promisify(execFile);
await Promise.all([cliPath, join(web, 'index.html'), join(root, 'apps/server/dist/app.js')].map(file => access(file)))
  .catch(() => { throw new Error('Run npm run build before npm run test:smoke.'); });

const dir = await mkdtemp(join(tmpdir(), 'hachime-smoke-'));
const setup = randomUUID();
const workdir = process.cwd();
let server, db;
try {
  // Do not inherit an operator's database, storage configuration, CLI login or GitHub credentials.
  const base = { PATH: process.env.PATH, HOME: dir, USERPROFILE: dir, HACHIME_CONFIG_PATH: join(dir, 'login.json') };
  if (process.env.SystemRoot) base.SystemRoot = process.env.SystemRoot;
  process.env = {
    ...base, NODE_ENV: 'production', HACHIME_DATA_DIR: dir, HACHIME_SETUP_TOKEN: setup,
    HACHIME_SETUP_ENABLED: 'true', HACHIME_CONSOLE_DIST_DIR: web,
  };
  process.chdir(dir);
  const { app } = require('../apps/server/dist/app.js');
  db = require('../apps/server/dist/config/database.js');
  server = app.listen(0, '127.0.0.1');
  await once(server, 'listening');
  const origin = 'http://127.0.0.1:' + server.address().port;
  const api = origin + '/api/v1';
  const result = await fetch(api + '/setup/complete', {
    method: 'POST', headers: { 'X-Setup-Token': setup, 'Content-Type': 'application/json' },
    body: JSON.stringify({ adminOrigin: origin }),
  });
  assert.equal(result.status, 200);
  const { data } = await result.json();
  assert.equal(data.databaseType, 'sqlite');
  assert.equal(data.storageDriver, 'local');

  const cli = async (...args) => (await execute(process.execPath, [cliPath, ...args], {
    cwd: dir, timeout: 30_000, env: { ...base, HACHIME_API_BASE_URL: api,
      HACHIME_ADMIN_TOKEN: data.adminToken, HACHIME_RELEASE_TOKEN: data.releaseToken },
  })).stdout;
  // Keep all connections on loopback, including requests to generated wildcard hosts.
  const gateway = (host, path, { method = 'GET', headers = {}, payload } = {}) => new Promise((resolve, reject) => {
    const req = request(origin + path, { method, headers: { Host: host, ...headers } }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('error', reject);
      res.on('end', () => resolve({ status: res.statusCode, headers: res.headers, body }));
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('Gateway timeout')));
    req.end(payload);
  });
  const site = async (subdomain, path = '/', expected = 200, cookie = '') => {
    const result = await gateway(subdomain + '.localhost', path, { headers: { Cookie: cookie } });
    assert.equal(result.status, expected, subdomain + path + ' returned ' + result.status);
    return result.body;
  };
  const exchange = (access, token = access.hash.slice(1)) => gateway(access.host, access.pathname, {
    method: 'POST', headers: { Origin: access.origin, 'Content-Type': 'application/json' },
    payload: JSON.stringify({ token }),
  });

  await mkdir('dist');
  // A 2 × 2 solid-color AVIF. Check the HTTP metadata and the unmodified file independently.
  const avif = Buffer.from('AAAAIGZ0eXBhdmlmAAAAAGF2aWZtaWYxbWlhZk1BMUIAAADrbWV0YQAAAAAAAAAhaGRscgAAAAAAAAAAcGljdAAAAAAAAAAAAAAAAAAAAAAOcGl0bQAAAAAAAQAAAB5pbG9jAAAAAEQAAAEAAQAAAAEAAAETAAAAGwAAAChpaW5mAAAAAAABAAAAGmluZmUCAAAAAAEAAGF2MDFDb2xvcgAAAABqaXBycAAAAEtpcGNvAAAAFGlzcGUAAAAAAAAAAgAAAAIAAAAQcGl4aQAAAAADCAgIAAAADGF2MUOBAAwAAAAAE2NvbHJuY2x4AAEADQAGgAAAABdpcG1hAAAAAAAAAAEAAQQBAoMEAAAAI21kYXQSAAoFGAA2BCAyEBGAAABAAGjTBp+EfHJRfQo=', 'base64');
  await writeFile('dist/cover.AVIF', avif);
  await writeFile('dist/.env', 'excluded');
  await writeFile('dist/config.json', JSON.stringify({ message: '你好'.repeat(20000) }));
  for (const version of [1, 2]) {
    await writeFile('dist/index.html', '<!doctype html><html><body>Version ' + version + '</body></html>');
    await writeFile('dist/app.js', 'window.version = ' + version);
    const output = await cli('deploy', 'dist', '--project', 'demo');
    assert.match(output,/pv-[a-f0-9]{24}\.localhost:/);
    await site('demo-v'+version,'/',404);
    assert.ok((await site('demo', '/deep/link')).includes('Version ' + version));
    assert.equal(await site('demo', '/app.js'), 'window.version = ' + version);
    const picture = await new Promise((resolve, reject) => {
      get(origin + '/cover.AVIF', { headers: { Host: 'demo.localhost' }, signal: AbortSignal.timeout(5000) }, res => {
        const chunks = [];
        res.on('data', buf => chunks.push(buf));
        res.on('error', reject);
        res.on('end', () => resolve({ status: res.statusCode, type: res.headers['content-type'], body: Buffer.concat(chunks) }));
      }).on('error', reject);
    });
    assert.equal(picture.status, 200);
    assert.deepEqual(picture.body, avif);
    assert.equal(picture.type, 'image/avif');
    assert.equal(await site('demo', '/config.json'), await readFile('dist/config.json', 'utf8'));
    const manifest = JSON.parse(await readFile('releases/fe-build/demo/' + version + '/meta.json', 'utf8'));
    assert.ok(!manifest.files.includes('.env'));
  }

  assert.match(await cli('ls'), /demo\.localhost/);
  assert.match(await cli('versions', 'demo'), /pv-[a-f0-9]{24}\.localhost/);
  const policyUrl = api + '/releases/projects/demo/rollout-policy';
  const admin = { Authorization: 'Bearer ' + data.adminToken, 'Content-Type': 'application/json' };
  const first = JSON.parse(await readFile('releases/fe-build/demo/1/meta.json', 'utf8'));
  assert.deepEqual(Object.keys(first.buildInfo).sort(), ['createdAt', 'deploySource']);
  const inspection = await fetch(api + '/releases/projects/demo/builds/version/' + first.previewId + '/manifest', { headers: admin });
  assert.equal(inspection.status, 200);
  const listing = (await inspection.json()).data;
  assert.deepEqual(listing.files, first.files);
  assert.equal(listing.buildInfo, undefined);
  assert.equal(listing.previewId, first.previewId);
  async function checkWebm(host, cookie = '') {
    for (const [path, type] of [['/clip.WEBM', 'video/webm'], ['/voice.weba', 'audio/webm']]) {
      const read = (Range, method) => gateway(host, path, { method, headers: { Cookie: cookie, Range } });
      const head = await read('bytes=1-2', 'HEAD');
      assert.equal(head.status, 200);
      assert.equal(head.headers['content-type'], type);
      assert.equal(head.headers['accept-ranges'], 'bytes');
      assert.equal(head.headers['content-length'], '10');
      for (const [range, span, bytes] of [['2-4', '2-4', '234'], ['8-', '8-9', '89'], ['-3', '7-9', '789']]) {
        const result = await read('bytes=' + range);
        assert.equal(result.status, 206);
        assert.equal(result.headers['content-type'], type);
        assert.equal(result.headers['content-range'], 'bytes ' + span + '/10');
        assert.equal(result.headers['content-length'], String(bytes.length));
        assert.equal(result.body, bytes);
        if (cookie) assert.match(result.headers['cache-control'], /no-store/);
      }
      const outside = await read('bytes=10-');
      assert.equal(outside.status, 416);
      assert.equal(outside.headers['content-range'], 'bytes */10');
      assert.equal(outside.body, '');
    }
  }
  async function preview(version, project = 'demo') {
    const issue = await fetch(api+'/admin/previews',{method:'POST', headers:admin, body:JSON.stringify({project,version,mode:'private'})});
    assert.equal(issue.status,200);
    const access = new URL((await issue.json()).data.url);
    const host = access.hostname.split('.')[0];
    assert.match(host,/^pv-[0-9a-f]{24}$/);
    await site(host,'/',404);
    const result = await exchange(access);
    assert.equal(result.status, 204);
    const cookie = result.headers['set-cookie'][0].split(';')[0];
    if (project === 'review' && version === 1) {
      const denied = await gateway(access.host, '/clip.WEBM', { headers: { Range: 'bytes=1-2' } });
      assert.equal(denied.status, 404);
      assert.equal(denied.headers['content-range'], undefined);
      await checkWebm(access.host, cookie);
    }
    return site(host,'/',200,cookie);
  }
  // Preview a first draft, promote the same files, then keep normal auto-publish.
  // Known bytes make incorrect range offsets visible without a codec dependency.
  await writeFile('dist/clip.WEBM', '0123456789');
  await writeFile('dist/voice.weba', '0123456789');
  const draft = (...flags) => cli('deploy', 'dist', '--project', 'review', ...flags);
  assert.match(await draft('--preview'), /候选版本已就绪/);
  await site('review', '/', 404);
  assert.match(await preview(1, 'review'), /Version 2/);
  const reviewUrl = api + '/releases/projects/review/builds';
  const [build] = (await (await fetch(reviewUrl, { headers: admin })).json()).data;
  const promote = await fetch(reviewUrl + '/' + build.id + '/activate', {
    method: 'POST', headers: admin, body: JSON.stringify({ expectedCurrentBuildId: null, expectedRevision: 0 }),
  });
  assert.equal(promote.status, 200);
  assert.match(await site('review'), /Version 2/);
  await checkWebm('review.localhost');
  await writeFile('dist/index.html', '<!doctype html><html><body>Next draft</body></html>');
  await draft('--preview');
  assert.match(await preview(2, 'review'), /Next draft/);
  assert.match(await site('review'), /Version 2/);
  await draft();
  assert.match(await site('review'), /Next draft/);

  const policy = (await (await fetch(policyUrl, { headers: admin })).json()).data;
  const update = await fetch(policyUrl, {
    method: 'PUT', headers: admin,
    body: JSON.stringify({ expectedRevision: policy.revision, buildMode: 'stage', enabled: false, candidateBuildId: null, rules: policy.rules }),
  });
  assert.equal(update.status, 200);
  const stagedHtml = '<!doctype html><html><head><script src="/app.js"></script></head><body>Unpublished</body></html>';
  await writeFile('dist/index.html', stagedHtml);
  await cli('deploy', 'dist', '--project', 'demo');
  assert.match(await preview(3), /Unpublished/);
  assert.match(await site('demo'), /Version 2/);
  await cli('rollback', 'demo');
  assert.match(await site('demo'), /Version 1/);
  assert.match(await preview(2), /Version 2/);
  const history = await fetch(api + '/releases/projects/overview', { headers: { Authorization: 'Bearer ' + data.adminToken } });
  const project = (await history.json()).data.find(item => item.project === 'demo');
  assert.equal(project.currentVersion, 1);
  assert.equal(project.lastBuildVersion, 3);
  assert.equal(project.lastBuildActivatedAt, null);
  await cli('rollback', 'demo', 'v2');
  assert.match(await site('demo'), /Version 2/);
  assert.match(await preview(3), /Unpublished/);

  // A missing chunk must block both starting a rollout and promoting a
  // previously verified candidate. Never mutate traffic on a failed check.
  const candidateInfo = await fetch(api + '/releases/projects/demo/builds/version/3', { headers: admin });
  assert.equal(candidateInfo.status, 200);
  const candidate = (await candidateInfo.json()).data;
  const staged = (await (await fetch(policyUrl, { headers: admin })).json()).data;
  const rollout = {
    buildMode: 'stage', enabled: true, candidateBuildId: candidate.id, expectedRevision: staged.revision,
    rules: { schemaVersion: 1, groups: [{
      id: 'stable', name: 'stable', enabled: true, action: 'stable', match: 'all',
      conditions: [{source: 'path', operator: 'equals', value: '/stable'}],
    }, {
      id: 'canary', name: 'canary', enabled: true, action: 'candidate', match: 'all',
      conditions: [{source: 'path', operator: 'equals', value: '/canary'}],
    }, {
      id: 'review', name: 'review', enabled: true, action: 'candidate', match: 'all',
      conditions: [{source: 'percentage', percent: 10}],
    }] },
  };
  const mutate = (suffix, method, payload) => fetch(policyUrl + suffix, {
    method, headers: admin, body: JSON.stringify(payload),
  });
  const chunk = 'releases/fe-build/demo/3/app.js';
  const contents = await readFile(chunk);
  await rm(chunk);
  assert.equal((await mutate('', 'PUT', rollout)).status, 409);
  assert.match(await site('demo'), /Version 2/);
  await writeFile(chunk, contents);
  const started = await mutate('', 'PUT', rollout);
  assert.equal(started.status, 200);
  const enabled = (await started.json()).data;
  const confirm = { expectedRevision: enabled.revision };
  assert.equal((await mutate('', 'PUT', rollout)).status, 409);
  await rm(chunk);
  const rejected = await mutate('/promote', 'POST', confirm);
  assert.equal(rejected.status, 409);
  assert.equal((await rejected.json()).data?.reason, 'artifact_mismatch');
  const unchanged = (await (await fetch(policyUrl, { headers: admin })).json()).data;
  assert.equal(unchanged.revision, enabled.revision);
  assert.equal(unchanged.stableBuild.version, 2);
  assert.equal(unchanged.candidateBuild.id, candidate.id);
  await writeFile(chunk, contents);
  const checkAfterSwitch = await checkMobileDebug({ api, admin, releaseToken: data.releaseToken, candidate, gateway, exchange });
  const race = await Promise.all([mutate('/promote', 'POST', confirm), mutate('/promote', 'POST', confirm)]);
  assert.deepEqual(race.map(result => result.status).sort(), [200,409]);
  await checkAfterSwitch(/Unpublished/);
  await cli('rollback', 'demo', 'v2');
  await checkAfterSwitch(/Version 2/);
  assert.equal(await readFile('releases/fe-build/demo/3/index.html', 'utf8'), stagedHtml);
  assert.deepEqual(await readFile(chunk), contents);

  const deep = new URL('/projects/demo/versions/1', origin);
  const html = await (await fetch(deep)).text();
  const assets = [...html.matchAll(/(?:src|href)="([^"]+\.(?:js|css))"/g)];
  assert.ok(assets.length >= 2);
  for (const [, href] of assets) {
    const url = new URL(href, deep);
    assert.equal(url.origin, origin);
    const asset = await fetch(url);
    assert.equal(asset.status, 200);
    assert.match(asset.headers.get('content-type'), /javascript|css/);
    await asset.body.cancel();
  }

  // A self-managed GitLab runner publishes with the release token alone. No GitLab network access.
  const gitlabCommit = 'ab12'.repeat(16);
  const gitlabDeploy = jobId => execute(process.execPath, [cliPath, 'deploy', 'dist'], {
    cwd: dir, timeout: 30_000, env: {
      ...base, HACHIME_API_BASE_URL: api, HACHIME_RELEASE_TOKEN: data.releaseToken,
      CI: 'true', GITLAB_CI: 'true', CI_SERVER_URL: 'https://gitlab.example.com:8443/scm',
      CI_PROJECT_ID: '42', CI_PROJECT_PATH: 'team/platform/docs-site', CI_PIPELINE_ID: '321',
      CI_COMMIT_REF_NAME: 'main', CI_COMMIT_SHA: gitlabCommit, CI_JOB_NAME: 'publish',
      CI_JOB_ID: jobId, CI_REPOSITORY_URL: 'https://gitlab-ci-token:private-placeholder@gitlab.example.com',
    },
  });
  await writeFile('dist/index.html', '<!doctype html><html><body>GitLab build</body></html>');
  await gitlabDeploy('7001');
  await writeFile('dist/index.html', '<!doctype html><html><body>Retry</body></html>');
  await gitlabDeploy('7002');
  assert.match(await site('docs-site'), /GitLab build/);
  const buildsEndpoint = api + '/releases/projects/docs-site/builds';
  const builds = await fetch(buildsEndpoint, { headers: admin });
  assert.equal(builds.status, 200);
  const { data: versions } = await builds.json();
  assert.equal(versions.length, 1);
  assert.equal(versions[0].deploySource, 'gitlab');
  const info = versions[0].buildInfo;
  assert.equal(info.deploySource, 'gitlab');
  assert.equal(info.gitCommit, gitlabCommit);
  assert.equal(info.gitlab.pipelineUrl, 'https://gitlab.example.com:8443/scm/team/platform/docs-site/-/pipelines/321');
  assert.equal(info.gitlab.jobId, '7001');
  assert.doesNotMatch(JSON.stringify(info), /private-placeholder/);
  assert.doesNotMatch(await readFile('releases/fe-build/docs-site/1/meta.json', 'utf8'), /gitlab\.example|private-placeholder/);
  const filtered = await fetch(buildsEndpoint + '?pagination=cursor&query=' + gitlabCommit, { headers: admin });
  assert.equal(filtered.status, 200);
  const { data: page } = await filtered.json();
  assert.equal(page.items.length, 1);
  assert.equal(page.items[0].deploySource, 'gitlab');
  assert.match(await cli('ls'), /docs-site[^\n]*pv-[a-f0-9]{10}[^\n]*gitlab/);
  assert.match(await cli('versions', 'docs-site'), /gitlab/);
  await cli('pass', 'demo', 'offline');
  await site('demo', '/', 503);
  console.log('Smoke test passed: setup, CLI deploy, one-off previews and promotion, mobile debug isolation, assets, history, rollback, canary integrity and concurrent promotion, deep links, GitLab retries and offline policy.');
} finally {
  server?.closeAllConnections();
  server?.close();
  if (db?.AppDataSource.isInitialized) await db.AppDataSource.destroy();
  process.chdir(workdir);
  await rm(dir, { recursive: true, force: true });
}
