import { describe, expect, it, vi } from 'vitest';
import type { ReleaseBuild } from '../types';
import {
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
  it('parses the exact version files and builds safe public URLs', () => {
    const manifest = parseReleaseArtifactManifest({
      project: 'mofu',
      version: 126,
      uploadedAt: '2026-08-26T14:40:30.126Z',
      buildInfo: { artifactDir: 'dist' },
      files: ['index.html', 'assets/index.js', 'assets/index.css', 'images/cat 1.png'],
    }, build());

    expect(manifest.outputDirectory).toBe('dist');
    expect(manifest.files.map((file) => file.path)).toEqual([
      'index.html',
      'assets/index.js',
      'assets/index.css',
      'images/cat 1.png',
    ]);
    expect(manifest.files[3]?.url).toBe(
      'https://img.example.com/fe-build/mofu/126/images/cat%201.png',
    );
    expect(manifest.files.map((file) => file.kind)).toEqual([
      'html',
      'javascript',
      'stylesheet',
      'image',
    ]);
  });

  it('rejects a mismatched version and unsafe paths instead of linking them', () => {
    expect(() => parseReleaseArtifactManifest({
      project: 'mofu',
      version: 125,
      files: ['index.html'],
    }, build())).toThrow('产物清单与当前项目版本不匹配');

    expect(() => parseReleaseArtifactManifest({
      project: 'mofu',
      version: 126,
      files: ['../secret.txt'],
    }, build())).toThrow('不安全的文件路径');
  });

  it('fetches public metadata without sending credentials', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      project: 'mofu',
      version: 126,
      files: ['index.html'],
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    await expect(getReleaseArtifactManifest(build())).resolves.toMatchObject({ version: 126 });
    expect(fetchMock).toHaveBeenCalledWith(
      new URL('https://img.example.com/fe-build/mofu/126/meta.json'),
      expect.objectContaining({ credentials: 'omit', cache: 'no-store' }),
    );
    vi.unstubAllGlobals();
  });

  it('distinguishes an unavailable old manifest from invalid metadata', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('', { status: 404 })));

    await expect(getReleaseArtifactManifest(build())).rejects.toMatchObject({
      kind: 'unavailable',
    } satisfies Partial<ReleaseArtifactManifestError>);
    vi.unstubAllGlobals();
  });

  it('uses a friendly error for an unreachable public manifest', async () => {
    vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new TypeError('Failed to fetch')));

    await expect(getReleaseArtifactManifest(build())).rejects.toMatchObject({
      kind: 'unavailable',
      message: '无法连接该版本的产物清单。',
    } satisfies Partial<ReleaseArtifactManifestError>);
    vi.unstubAllGlobals();
  });

  it('rejects manifests that exceed the byte or file-count limits', async () => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response('{}', {
      status: 200,
      headers: { 'Content-Length': String(6 * 1024 * 1024) },
    })));

    await expect(getReleaseArtifactManifest(build())).rejects.toMatchObject({
      kind: 'invalid',
    } satisfies Partial<ReleaseArtifactManifestError>);
    vi.unstubAllGlobals();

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
    vi.unstubAllGlobals();
  });

  it('classifies workers, fonts, data, and unknown resources', () => {
    expect(getReleaseArtifactFileKind('assets/editor.worker.js')).toBe('worker');
    expect(getReleaseArtifactFileKind('assets/font.woff2')).toBe('font');
    expect(getReleaseArtifactFileKind('manifest.webmanifest')).toBe('data');
    expect(getReleaseArtifactFileKind('asset.bin')).toBe('other');
  });
});
