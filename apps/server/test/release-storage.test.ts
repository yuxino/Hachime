import { createServer } from 'node:http';
import { Readable } from 'node:stream';
import { afterEach, expect, it, vi } from 'vitest';
import type { EntityManager } from 'typeorm';
import type { BuildRelease } from '../src/entities/build-release.entity';
import * as environment from '../src/config/env';
import { ArtifactMismatchError, assertReleaseArtifacts } from '../src/services/release-integrity';
import { storageDriverService } from '../src/services/storage-driver.service';

const oss = vi.hoisted(() => ({ listV2: vi.fn(), getStream: vi.fn(), deleteMulti: vi.fn(), copy: vi.fn() }));
vi.mock('ali-oss', () => ({ default: class { constructor() { return oss; } } }));
afterEach(() => vi.restoreAllMocks());

const prefix = 'fe-build/demo/1/';
const legacy = Buffer.from(JSON.stringify({ project: 'demo', version: 1, files: ['index.html', 'app.js'] }));
const build = {
  project: 'demo', version: 1, ossPrefix: prefix, previewId: 'a'.repeat(24), buildInfo: { fileCount: 2 },
} as BuildRelease;
const manager = { getRepository: () => ({ findOneBy: async () => null }) } as unknown as EntityManager;

function setup(driver: string, endpoint: string) {
  vi.spyOn(environment, 'getEnvironment').mockReturnValue(environment.loadEnvironment({
    NODE_ENV: 'test', DB_TYPE: 'sqlite', STORAGE_DRIVER: driver,
    MOFU_ADMIN_TOKEN: 'test-admin-token', MOFU_RELEASE_TOKEN: 'r'.repeat(40),
    MOFU_ADMIN_ORIGIN: 'https://console.example.com', AUTH_GATE_ENABLED: 'false',
    OSS_REGION: driver === 's3' ? 'us-east-1' : 'oss-cn-hangzhou', OSS_ENDPOINT: endpoint,
    OSS_BUCKET: 'sites', OSS_ACCESS_KEY_ID: 'fixture-id', OSS_ACCESS_KEY_SECRET: 'fixture-key',
    RELEASE_PUBLIC_BASE_URL: 'https://cdn.example.com',
  }));
}

it('uses real S3 pagination, excludes the legacy CLI manifest from fileCount, and checks HTTP 200 partial deletes', async () => {
  const calls: string[] = [];
  const server = createServer((req, res) => {
    const { pathname, searchParams } = new URL(req.url!, 'http://localhost');
    res.setHeader('Content-Type', 'application/xml');
    if (searchParams.get('list-type') === '2' && searchParams.get('prefix') === prefix) {
      const token = searchParams.get('continuation-token');
      calls.push(token || 'first');
      const contents = (name: string, size: number) =>
        '<Contents><Key>' + prefix + name + '</Key><Size>' + size + '</Size></Contents>';
      const body = token === 'second'
        ? '<IsTruncated>false</IsTruncated>' + contents('app.js', 8) + contents('meta.json', legacy.length)
        : '<IsTruncated>true</IsTruncated><NextContinuationToken>second</NextContinuationToken>' + contents('index.html', 40);
      return res.end('<ListBucketResult>' + body + '</ListBucketResult>');
    }
    if (req.method === 'GET' && pathname === '/sites/' + prefix + 'meta.json') {
      calls.push('meta');
      return res.end(legacy);
    }
    if (req.method === 'POST' && searchParams.has('delete')) {
      calls.push('delete');
      return res.end('<DeleteResult><Error><Key>' + prefix + 'app.js</Key><Code>AccessDenied</Code></Error></DeleteResult>');
    }
    res.writeHead(400).end();
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  try {
    const address = server.address();
    if (!address || typeof address === 'string') throw new Error('Missing port');
    setup('s3', 'http://127.0.0.1:' + address.port);
    await assertReleaseArtifacts(build, manager, { fileCount: 2 });
    expect(calls).toEqual(['first', 'second', 'meta']);
    await expect(assertReleaseArtifacts(build, manager, { fileCount: 3 })).rejects.toBeInstanceOf(ArtifactMismatchError);
    await expect(storageDriverService.removeReleasePrefix('demo', 1, prefix)).rejects.toThrow('incomplete');
    expect(calls.at(-1)).toBe('delete');
  } finally {
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});

it('reads OSS pages and accepts old direct uploads with and without a manifest', async () => {
  setup('aliyun-oss', '');
  const entry = { name: prefix + 'index.html', size: 16 };
  const script = { name: prefix + 'app.js', size: 8 };
  oss.listV2.mockResolvedValueOnce({ objects: [entry], isTruncated: true, nextContinuationToken: 'page2' })
    .mockResolvedValueOnce({ objects: [script, { name: prefix + 'meta.json', size: legacy.length }], isTruncated: false })
    .mockResolvedValue({ objects: [entry, script], isTruncated: false });
  oss.getStream.mockResolvedValueOnce({ stream: Readable.from([legacy]) });
  await assertReleaseArtifacts(build, manager);
  expect(oss.listV2.mock.calls[1][0]['continuation-token']).toBe('page2');
  expect(oss.getStream.mock.calls[0][0]).toBe(prefix + 'meta.json');
  await assertReleaseArtifacts(build, manager);
  oss.deleteMulti.mockResolvedValueOnce({ deleted: [entry.name] });
  await expect(storageDriverService.removeReleasePrefix('demo', 1, prefix)).rejects.toThrow('incomplete');
  oss.deleteMulti.mockResolvedValueOnce({ deleted: [entry.name, script.name] });
  await expect(storageDriverService.removeReleasePrefix('demo', 1, prefix)).resolves.toBe(2);
});

it('never deletes an incomplete list or objects outside the specified OSS prefix', async () => {
  setup('aliyun-oss', '');
  oss.deleteMulti.mockReset().mockResolvedValue({ deleted: ['other'] });
  oss.listV2.mockResolvedValueOnce({ objects: [], isTruncated: true })
    .mockResolvedValueOnce({ objects: [{ name: 'fe-build/demo/10/index.html', size: 12 }], isTruncated: false });
  await expect(storageDriverService.removeReleasePrefix('demo', 1, prefix)).rejects.toThrow();
  await expect(storageDriverService.removeReleasePrefix('demo', 1, prefix)).rejects.toThrow();
  expect(oss.deleteMulti).not.toHaveBeenCalled();
});

it('conditions OSS copies on each source ETag and fails when the SDK returns no destination ETag', async () => {
  setup('aliyun-oss', '');
  const tag = '"entry"';
  const id = 'e'.repeat(24);
  const copy = () => storageDriverService.copyStagedRelease('demo', 1, prefix, id, new Map([['index.html', tag]]));
  oss.copy.mockResolvedValueOnce({ data: { etag: '"stored"' } }).mockResolvedValueOnce({ data: null });
  await expect(copy()).resolves.toEqual(new Map([['index.html', '"stored"']]));
  expect(oss.copy).toHaveBeenCalledWith(prefix + 'index.html', 'fe-upload/' + id + '/index.html',
    expect.objectContaining({ headers: { 'If-Match': tag } }));
  await expect(copy()).rejects.toThrow('Missing copy confirmation');
});
