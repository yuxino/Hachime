import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReleaseBuild } from '../types';
import {
  canReadReleaseArtifactManifest,
  getReleaseArtifactFileKind,
  getReleaseArtifactManifest,
  parseReleaseArtifactManifest,
  ReleaseArtifactManifestError,
} from './release-artifact-manifest';

function build(overrides: Partial<ReleaseBuild> = {}): ReleaseBuild {
  return {
    id: 126,
    project: 'mofu',
    version: 126,
    status: 'active',
    publicUrl: 'https://img.example.com/fe-build/mofu/126/',
    createdAt: '2026-08-26T14:39:51.084Z',
    activatedAt: '2026-08-26T14:59:13.000Z',
    isCurrent: true,
    ...overrides,
  };
}

describe('release artifact manifest', () => {
  afterEach(() => vi.unstubAllGlobals());

  it('links legacy files only through the matching preview host', () => {
    const manifest = parseReleaseArtifactManifest({
      project: 'mofu',
      version: 126,
      uploadedAt: '2026-08-26T14:40:30.126Z',
      buildInfo: { artifactDir: 'untrusted' },
      files: ['index.html', 'assets/index.js', 'assets/index.css', 'images/cat 1.png'],
    }, build({ versionUrl: 'https://mofu-v126.example.com', buildInfo: { artifactDir: 'dist' } }));

    expect(manifest.outputDirectory).toBe('dist');
    expect(manifest.files.map((file) => file.path)).toEqual([
      'index.html',
      'assets/index.js',
      'assets/index.css',
      'images/cat 1.png',
    ]);
    expect(manifest.files[3]?.url).toBe(
      'https://mofu-v126.example.com/images/cat%201.png',
    );
    expect(manifest.files.map((file) => file.kind)).toEqual([
      'html',
      'javascript',
      'stylesheet',
      'image',
    ]);
  });

  it('never links an unrelated host, a raw directory or a ticket URL', () => {
    const metadata = { project: 'mofu', version: 126, files: ['index.html'] };
    for (const versionUrl of [
      'https://other-v126.example.com', 'https://mofu-v125.example.com',
      'https://img.example.com/fe-build/mofu/126/', 'https://mofu-v126.example.com/#secret',
      'https://user:invalid@mofu-v126.example.com', 'https://pv-' + 'a'.repeat(24) + '.example.com',
    ]) {
      expect(parseReleaseArtifactManifest(metadata, build({ versionUrl })).files[0]?.url).toBeUndefined();
    }
  });

  it('rejects a mismatched version and unsafe paths instead of linking them', () => {
    expect(() => parseReleaseArtifactManifest({
      project: 'mofu',
      version: 125,
      files: ['index.html'],
    }, build())).toThrow('产物清单与当前项目版本不匹配');

    for (const path of ['../secret.txt', 'https://host/file', '/file', 'asset?path', 'asset#id', 'a\\b', 'a/./b']) {
      expect(() => parseReleaseArtifactManifest({
        project: 'mofu', version: 126, files: [path],
      }, build())).toThrow('不安全的文件路径');
    }
  });

  it('loads a single-file staged build only through the authenticated same-origin API', async () => {
    const previewId = 'bf431bc7150123456789abcd';
    const candidate = build({ previewId, status: 'uploaded', isCurrent: false, publicUrl: null, versionUrl: 'https://pv-' + previewId + '.example.com' });
    expect(canReadReleaseArtifactManifest(candidate)).toBe(true);
    vi.stubGlobal('window', { sessionStorage: { getItem: () => 'admin-example' } });
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ code: 0, data: {
      project: 'mofu', previewId, files: ['index.html'],
    } }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await getReleaseArtifactManifest(candidate);
    expect(result.version).toBe(126);
    expect(result.files).toEqual([{ path: 'index.html', kind: 'html' }]);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      '/api/v1/releases/projects/mofu/builds/version/' + previewId + '/manifest',
      expect.objectContaining({ mode: 'same-origin', redirect: 'error', cache: 'no-store' }),
    );
    expect(fetchMock.mock.calls[0][1].headers.get('Authorization')).toBe('Bearer admin-example');
  });

  it('keeps numeric releases readable without ever using their raw storage address', async () => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ code: 0, data: {
      project: 'mofu', version: 126, files: ['index.html'],
    } }));
    vi.stubGlobal('fetch', fetchMock);
    const result = await getReleaseArtifactManifest(build());
    expect(result.files[0]?.url).toBeUndefined();
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/v1/releases/projects/mofu/builds/version/126/manifest']);
  });

  it('checks every supplied identifier, including a backfilled build reading its old manifest', () => {
    const candidate = build({ previewId: 'a'.repeat(24) });
    const metadata = { project: 'mofu', files: ['index.html'] };
    expect(parseReleaseArtifactManifest({ ...metadata, version: 126 }, candidate).version).toBe(126);
    for (const identity of [
      {}, { previewId: 'b'.repeat(24), version: 126 }, { previewId: candidate.previewId, version: 7 },
      { previewId: candidate.previewId, project: 'other' }, { version: '126' }, { version: 126, previewId: null },
    ]) {
      expect(() => parseReleaseArtifactManifest({ ...metadata, ...identity }, candidate)).toThrow('产物清单与当前项目版本不匹配');
    }
  });

  it.each([403, 404, 422, 502])('never retries HTTP %s against raw storage', async (status) => {
    const fetchMock = vi.fn().mockResolvedValue(Response.json({ code: status }, { status }));
    vi.stubGlobal('fetch', fetchMock);
    await expect(getReleaseArtifactManifest(build())).rejects.toMatchObject({ kind: status === 422 ? 'invalid' : 'unavailable' });
    expect(fetchMock.mock.calls.map(([url]) => url)).toEqual(['/api/v1/releases/projects/mofu/builds/version/126/manifest']);
  });

  it('stops a request when leaving the version, without turning cancellation into a load error', async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(() => {
      controller.abort();
      return Promise.resolve(Response.json({ code: 0, data: { project: 'mofu', version: 126, files: [] } }));
    });
    vi.stubGlobal('fetch', fetchMock);
    await expect(getReleaseArtifactManifest(build(), controller.signal)).rejects.toMatchObject({ name: 'AbortError' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('distinguishes an unavailable old manifest from invalid metadata', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 404 })));

    await expect(getReleaseArtifactManifest(build())).rejects.toMatchObject({
      kind: 'unavailable',
      message: '未找到该版本的产物清单。',
    } satisfies Partial<ReleaseArtifactManifestError>);
  });

  it('uses a friendly error for an unreachable manifest API', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    await expect(getReleaseArtifactManifest(build())).rejects.toMatchObject({
      kind: 'unavailable',
      message: '无法连接该版本的产物清单。',
    } satisfies Partial<ReleaseArtifactManifestError>);
  });

  it('rejects manifests that exceed the byte or file-count limits', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', {
      status: 200,
      headers: { 'Content-Length': String(6 * 1024 * 1024) },
    })));

    await expect(getReleaseArtifactManifest(build())).rejects.toMatchObject({
      kind: 'invalid',
    } satisfies Partial<ReleaseArtifactManifestError>);

    expect(() => parseReleaseArtifactManifest({
      project: 'mofu',
      version: 126,
      files: Array.from({ length: 50_001 }, (_, index) => `assets/${index}.js`),
    }, build())).toThrow('文件列表无效');
  });

  it('stops reading an oversized streamed manifest without relying on Content-Length', async () => {
    const chunk = new Uint8Array(1024 * 1024);
    let chunkCount = 0;
    const body = new ReadableStream<Uint8Array>({
      pull(controller) {
        chunkCount += 1;
        controller.enqueue(chunk);
        if (chunkCount === 6) controller.close();
      },
    });
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(body, { status: 200 })));

    await expect(getReleaseArtifactManifest(build())).rejects.toMatchObject({
      kind: 'invalid',
      message: '产物清单超过安全读取上限。',
    } satisfies Partial<ReleaseArtifactManifestError>);
    expect(chunkCount).toBe(6);
  });

  it('classifies workers, fonts, data, and unknown resources', () => {
    expect(getReleaseArtifactFileKind('assets/editor.worker.js')).toBe('worker');
    expect(getReleaseArtifactFileKind('assets/font.woff2')).toBe('font');
    expect(getReleaseArtifactFileKind('manifest.webmanifest')).toBe('data');
    expect(getReleaseArtifactFileKind('asset.bin')).toBe('other');
  });
});
