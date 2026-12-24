import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import request from 'supertest';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

// Exercise the real S3 SDK, gateway, and SQLite state machine. The local
// bucket deliberately accepts a repeated PUT to any still-signed object.
const objects = new Map<string, { bytes: Buffer; etag: string }>();
let revision = 0;
let interrupt = false;
let pauseCleanup = false;
let mutateDuringCopy = false;
let copies = 0;
function put(key: string, bytes: Buffer) {
  const etag = '"' + ++revision + '"';
  objects.set(key, { bytes, etag });
  return etag;
}
const bucket = createServer(async (req, res) => {
  const url = new URL(req.url!, 'http://localhost');
  const keyOf = (path: string) => decodeURIComponent(path).replace(/^\/?sites\//, '');
  const key = keyOf(url.pathname);
  const chunks = [];
  for await (const b of req) chunks.push(b);
  const body = Buffer.concat(chunks);
  res.setHeader('Content-Type', 'application/xml');
  if (url.searchParams.get('list-type') === '2') {
    const items = [...objects].filter(([k]) => k.startsWith(url.searchParams.get('prefix')!));
    return res.end('<ListBucketResult><IsTruncated>false</IsTruncated>' + items.map(
      ([name, file]) => '<Contents><Key>' + name + '</Key><Size>' + file.bytes.length +
        '</Size><ETag>' + file.etag + '</ETag></Contents>',
    ).join('') + '</ListBucketResult>');
  }
  if (req.method === 'POST' && url.searchParams.has('delete')) {
    const keys = [...body.toString().matchAll(/<Key>([^<]+)<\/Key>/g)].map(m => m[1]);
    if (pauseCleanup && keys.some(k => k.startsWith('fe-upload/'))) return res.writeHead(403).end();
    for (const k of keys) objects.delete(k);
    return res.end('<DeleteResult>' + keys.map(k => '<Deleted><Key>' + k + '</Key></Deleted>').join('') + '</DeleteResult>');
  }
  if (req.method === 'PUT') {
    const source = req.headers['x-amz-copy-source'];
    if (typeof source === 'string') {
      copies++;
      const from = keyOf(source);
      if (mutateDuringCopy && from.endsWith('index.html')) put(from, Buffer.from('changed'));
      const original = objects.get(from);
      if (!original || original.etag !== req.headers['x-amz-copy-source-if-match']) return res.writeHead(412).end();
      if (interrupt && from.endsWith('meta.json')) return res.writeHead(403).end();
      return res.end('<CopyObjectResult><ETag>' + put(key, original.bytes) + '</ETag></CopyObjectResult>');
    }
    if (!url.searchParams.has('X-Amz-Signature')) return res.writeHead(403).end();
    return res.setHeader('ETag', put(key, body)).end();
  }
  const item = objects.get(key);
  if (!item) return res.writeHead(404).end();
  res.setHeader('Content-Type', key.endsWith('.html') ? 'text/html' : 'application/json');
  return res.setHeader('ETag', item.etag).end(item.bytes);
});
let dir: string;
let app: import('express').Express;
let db: typeof import('../src/config/database');
const admin = 'Bearer ' + 'a'.repeat(48);
const release = 'Bearer ' + 'r'.repeat(48);
const api = '/api/v1/releases/builds/';
const post = (path: string) => request(app).post(api + path).set('Authorization', release);
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'hachime-cloud-'));
  await new Promise<void>(resolve => bucket.listen(0, '127.0.0.1', resolve));
  const address = bucket.address();
  if (!address || typeof address === 'string') throw new Error('No test port');
  const endpoint = 'http://127.0.0.1:' + address.port;
  for (const [key, value] of Object.entries({
    NODE_ENV: 'test', MOFU_SETUP_ENABLED: 'false', MOFU_DATA_DIR: dir, DB_TYPE: 'sqlite',
    MOFU_INSTANCE_CONFIG_PATH: join(dir, 'instance.json'), SQLITE_PATH: join(dir, 'db.sqlite'),
    MOFU_ADMIN_ORIGIN: 'https://admin.example.org', RELEASE_ROOT_DOMAIN: 'example.org',
    AUTH_GATE_ENABLED: 'false', MOFU_ADMIN_TOKEN: admin.slice(7), MOFU_RELEASE_TOKEN: release.slice(7),
    STORAGE_DRIVER: 's3', OSS_REGION: 'us-east-1', OSS_ENDPOINT: endpoint, OSS_BUCKET: 'sites',
    OSS_ACCESS_KEY_ID: 'fixture-id', OSS_ACCESS_KEY_SECRET: 'fixture-key', RELEASE_PUBLIC_BASE_URL: endpoint + '/sites',
  })) vi.stubEnv(key, value);
  app = (await import('../src/app')).app;
  db = await import('../src/config/database');
}, 20_000);

afterAll(async () => {
  bucket.closeAllConnections();
  await new Promise<void>(resolve => bucket.close(() => resolve()));
  if (db?.AppDataSource.isInitialized) await db.AppDataSource.destroy();
  vi.unstubAllEnvs();
  if (dir) await rm(dir, { recursive: true, force: true });
});

async function upload(project: string, text: string) {
  const reserve = await post('reserve').send({ project, requestKey: 'cloud-test:' + project + ':' + text }).expect(200);
  const { id, ossPrefix, previewId } = reserve.body.data;
  const batch = await post(id + '/upload-urls').send({ files: [{ path: 'index.html' }, { path: 'meta.json' }] }).expect(200);
  const [entry, metadata] = batch.body.data.urls;
  expect(entry.objectKey).toBe(ossPrefix + 'index.html');
  const overwrite = (body: string) => fetch(entry.url, { method: 'PUT', body });
  expect((await overwrite(text)).ok).toBe(true);
  const manifest = JSON.stringify({ project, previewId, files: ['index.html'] });
  expect((await fetch(metadata.url, { method: 'PUT', body: manifest })).ok).toBe(true);
  const confirm = () => post(id + '/finalize').send({ buildInfo: { fileCount: 1, stagedUpload: false } });
  return { id, ossPrefix, previewId, entry, overwrite, confirm };
}
const content = (prefix: string) => objects.get(prefix + 'index.html')?.bytes.toString();
const remove = (project: string) => request(app).delete('/api/v1/releases/projects/' + project).set('Authorization', admin);

it('keeps published files and later reactivations immutable across PUT replay and project name reuse', async () => {
  const first = await upload('cloud-site', 'original');
  await first.confirm().expect(200);
  expect((await first.overwrite('late')).ok).toBe(true);
  await first.confirm().expect(200);
  expect(content(first.ossPrefix)).toBe('original');
  expect(new URL(first.entry.url).pathname).toBe('/sites/fe-upload/' + first.previewId + '/index.html');
  expect(copies).toBe(2);
  const second = await upload('cloud-site', 'second');
  await second.confirm().expect(200);
  await first.overwrite('after-second');
  await request(app).post('/api/v1/releases/projects/cloud-site/builds/rollback-previous')
    .set('Authorization', admin).send({ expectedCurrentBuildId: second.id }).expect(200);
  expect(content(first.ossPrefix)).toBe('original');
  expect(copies).toBe(4);
  await post(first.id + '/upload-urls').send({ files: [{ path: 'index.html' }] }).expect(409);
  await remove('cloud-site').expect(200);
  expect(content('fe-upload/' + first.previewId + '/')).toBeUndefined();
  const next = await upload('cloud-site', 'new');
  expect(next.ossPrefix).toBe(first.ossPrefix);
  expect(next.previewId).not.toBe(first.previewId);
  await first.overwrite('older');
  await next.confirm().expect(200);
  expect(content(next.ossPrefix)).toBe('new');
  expect(content('fe-upload/' + next.previewId + '/')).toBeUndefined();
});

it('rejects missing, mutated or partially copied staging, fences retry and keeps the prior site live', async () => {
  const active = await upload('copy-test', 'stable');
  await active.confirm().expect(200);
  const next = await upload('copy-test', 'next');
  const staging = 'fe-upload/' + next.previewId + '/';
  const manifest = objects.get(staging + 'meta.json')!;
  objects.delete(staging + 'meta.json');
  await next.confirm().expect(409).expect(r => expect(r.body.data.reason).toBe('artifact_mismatch'));
  objects.set(staging + 'meta.json', manifest);
  objects.delete(staging + 'index.html');
  put(next.ossPrefix + 'index.html', Buffer.from('stale'));
  await next.confirm().expect(409);
  await next.overwrite('new');
  try {
    mutateDuringCopy = true;
    await next.confirm().expect(409);
    mutateDuringCopy = false;
    await next.overwrite('new');
    interrupt = true;
    await next.confirm().expect(409);
    expect(content(next.ossPrefix)).toBeUndefined();
    const { releaseService } = await import('../src/services/release.service');
    expect((await releaseService.getCurrentBuild('copy-test'))?.id).toBe(active.id);
    expect(content(active.ossPrefix)).toBe('stable');
    interrupt = false;
    pauseCleanup = true;
    const results = await Promise.all([next.confirm(), next.confirm()]);
    expect(results.map(r => r.status)).toEqual([200, 200]);
    expect(content(next.ossPrefix)).toBe('new');
    await next.overwrite('late');
    await next.confirm().expect(200);
    expect(content(next.ossPrefix)).toBe('new');
  } finally {
    mutateDuringCopy = interrupt = pauseCleanup = false;
  }
  await remove('copy-test').expect(200);
  expect(content(staging)).toBeUndefined();
});

it('cleans canceled uploads on failure and retries cleanup without replacing a failed decision', async () => {
  const canceled = await upload('canceled', 'discarded');
  const stage = 'fe-upload/' + canceled.previewId + '/';
  const fail = () => post(canceled.id + '/fail').send({ failureReason: 'canceled', buildInfo: { stagedUpload: false } });
  await fail().expect(200);
  expect(content(stage)).toBeUndefined();
  await canceled.overwrite('late');
  await fail().expect(200);
  expect(content(stage)).toBeUndefined();
  await canceled.confirm().expect(409);
  expect(content(canceled.ossPrefix)).toBeUndefined();
});

it('serializes a late failure against in-progress copying and keeps the confirmed version', async () => {
  const build = await upload('cloud-conflict', 'keep');
  const { storageDriverService } = await import('../src/services/storage-driver.service');
  const realCopy = storageDriverService.copyStagedRelease.bind(storageDriverService);
  let resume!: () => void;
  let start!: () => void;
  const started = new Promise<void>(ok => { start = ok; });
  const wait = new Promise<void>(ok => { resume = ok; });
  const copy = vi.spyOn(storageDriverService, 'copyStagedRelease').mockImplementationOnce(async (...args) => {
    start();
    await wait;
    return realCopy(...args);
  });
  try {
    const confirm = build.confirm().then(r => r.status);
    await started;
    const fail = post(build.id + '/fail').send({ failureReason: 'late failure' }).then(r => r.status);
    await new Promise(resolve => setTimeout(resolve, 60));
    resume();
    expect(await Promise.all([confirm, fail])).toEqual([200, 409]);
    expect(content(build.ossPrefix)).toBe('keep');
  } finally {
    resume();
    copy.mockRestore();
  }
});
