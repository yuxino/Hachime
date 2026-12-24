// End-to-end check of the built packages. Only loopback and a disposable data directory are used.
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { access, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { get } from 'node:http';
import { createRequire } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { promisify } from 'node:util';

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
  const site = (subdomain, path = '/', expected = 200) => new Promise((resolve, reject) => {
    const req = get(origin + path, { headers: { Host: subdomain + '.localhost' } }, res => {
      let body = '';
      res.setEncoding('utf8');
      res.on('data', chunk => { body += chunk; });
      res.on('error', reject);
      res.on('end', () => {
        if (res.statusCode !== expected) reject(new Error(subdomain + path + ' returned ' + res.statusCode));
        else resolve(body);
      });
    });
    req.on('error', reject);
    req.setTimeout(5000, () => req.destroy(new Error('Gateway timeout')));
  });

  await mkdir('dist');
  await writeFile('dist/.env', 'excluded');
  await writeFile('dist/config.json', JSON.stringify({ message: '你好'.repeat(20000) }));
  for (const version of [1, 2]) {
    await writeFile('dist/index.html', '<!doctype html><html><body>Version ' + version + '</body></html>');
    await writeFile('dist/app.js', 'window.version = ' + version);
    const output = await cli('deploy', 'dist', '--project', 'demo');
    assert.ok(output.includes('demo-v' + version + '.localhost:'));
    assert.ok((await site('demo', '/deep/link')).includes('Version ' + version));
    assert.equal(await site('demo', '/app.js'), 'window.version = ' + version);
    assert.equal(await site('demo', '/config.json'), await readFile('dist/config.json', 'utf8'));
    const manifest = JSON.parse(await readFile('releases/fe-build/demo/' + version + '/meta.json', 'utf8'));
    assert.ok(!manifest.files.includes('.env'));
  }

  assert.match(await cli('ls'), /demo\.localhost/);
  assert.match(await cli('versions', 'demo'), /demo-v1\.localhost/);
  const policyUrl = api + '/releases/projects/demo/rollout-policy';
  const admin = { Authorization: 'Bearer ' + data.adminToken, 'Content-Type': 'application/json' };
  const policy = (await (await fetch(policyUrl, { headers: admin })).json()).data;
  const update = await fetch(policyUrl, {
    method: 'PUT', headers: admin,
    body: JSON.stringify({ expectedRevision: policy.revision, buildMode: 'stage', enabled: false, candidateBuildId: null, rules: policy.rules }),
  });
  assert.equal(update.status, 200);
  await writeFile('dist/index.html', '<!doctype html><html><body>Unpublished</body></html>');
  await cli('deploy', 'dist', '--project', 'demo');
  assert.match(await site('demo-v3'), /Unpublished/);
  assert.match(await site('demo'), /Version 2/);
  await cli('rollback', 'demo');
  assert.match(await site('demo'), /Version 1/);
  assert.match(await site('demo-v2'), /Version 2/);
  const history = await fetch(api + '/releases/projects/overview', { headers: { Authorization: 'Bearer ' + data.adminToken } });
  const [project] = (await history.json()).data;
  assert.equal(project.currentVersion, 1);
  assert.equal(project.lastBuildVersion, 3);
  assert.equal(project.lastBuildActivatedAt, null);
  await cli('rollback', 'demo', 'v2');
  assert.match(await site('demo'), /Version 2/);
  assert.match(await site('demo-v3'), /Unpublished/);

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
  assert.match(await cli('ls'), /docs-site\s+v1\s+gitlab/);
  assert.match(await cli('versions', 'docs-site'), /gitlab/);
  await cli('pass', 'demo', 'offline');
  await site('demo', '/', 503);
  console.log('Smoke test passed: setup, CLI deploy, assets, history, rollback, deep links, GitLab retries and offline policy.');
} finally {
  server?.closeAllConnections();
  server?.close();
  if (db?.AppDataSource.isInitialized) await db.AppDataSource.destroy();
  process.chdir(workdir);
  await rm(dir, { recursive: true, force: true });
}
