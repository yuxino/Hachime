import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HARDENED_ACTION_SHA,
  assertReservedStorageMatches,
  buildFinalizePayload,
  buildHeaders,
  collectGitHubContext,
  createReleaseRequestKey,
  confirmOverwriteReleaseScript,
  ensurePackageScripts,
  isRetryableFetchError,
  runReleaseWorkflow,
  parseArgs,
  renderWorkflowTemplate,
  resolveCliProject,
  resolveOptionalOssConfig,
  resolveOssConfig,
  resolveReleaseApiBaseUrl,
  resolveReleaseToken,
  resolveReadinessUrl,
  resolveProject,
  resolveSourceMetadata,
  validateArtifactOutput,
  validateReservedBuild,
} from '../src/index.js';

const originalEnv = { ...process.env };
const EXPECTED_HARDENED_ACTION_SHA = '4c6d43a8fd6837d9119f78af33a1e864096b448f';
const EXPECTED_HARDENED_ACTION_REFERENCE =
  `uses: yuxino/Hachime/packages/cli@${EXPECTED_HARDENED_ACTION_SHA}`;

afterEach(() => {
  process.env = { ...originalEnv };
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function expectFixedError(action: () => unknown, message: string) {
  let thrown: unknown;
  try {
    action();
  } catch (error) {
    thrown = error;
  }
  expect(thrown).toBeInstanceOf(Error);
  expect((thrown as Error).message).toBe(message);
}

function createBuildInfo() {
  return {
    project: 'mofu',
    artifactDir: 'dist',
    nodeVersion: process.version,
    createdAt: '2026-08-22T00:00:00.000Z',
    gitBranch: 'main',
    gitCommit: 'abc123',
    github: {
      repository: 'acme-labs/mofu',
      sha: 'abc123',
      ref: 'refs/heads/main',
      refName: 'main',
      actor: 'example',
      workflow: 'Deploy to OSS',
      runId: '123',
      runNumber: '1',
      runAttempt: '1',
      runUrl: 'https://github.com/acme-labs/mofu/actions/runs/123',
    },
  };
}

describe('artifact upload headers', () => {
  it.each(['cover.avif', 'images/HERO.AVIF', 'a/雪.AvIf'])('sets the AVIF upload type for %s', filePath => {
    expect(buildHeaders(filePath)).toEqual({
      'Content-Type': 'image/avif',
      'Cache-Control': 'public, max-age=31536000, immutable',
    });
  });

  it('keeps unknown extensions generic', () => {
    expect(buildHeaders('cover.avif.part')['Content-Type']).toBe('application/octet-stream');
  });

  it.each(['sitemap.xml', 'feeds/rss.xml', 'SITEMAP.XML'])(
    'uploads %s as XML while preserving immutable version caching',
    (filePath) => {
      expect(buildHeaders(filePath)).toEqual({
        'Content-Type': 'application/xml',
        'Cache-Control': 'public, max-age=31536000, immutable',
      });
    },
  );

  it.each([
    ['视频/Clip.WEBM', 'video/webm'],
    ['voice/audio.weba', 'audio/webm'],
    ['media/AUDIO.WeBa', 'audio/webm'],
    ['movie.webm.bak', 'application/octet-stream'],
    ['app.webmanifest', 'application/manifest+json'],
  ])('sets the WebM upload type only for a matching extension on %s', (file, type) => {
    expect(buildHeaders(file)['Content-Type']).toBe(type);
  });

  it.each(['voice/voice-demo.m4a', 'media/VOICE.M4A'])(
    'uploads %s with an audio MIME type and immutable version caching',
    (filePath) => {
      expect(buildHeaders(filePath)).toEqual({
        'Content-Type': 'audio/mp4',
        'Cache-Control': 'public, max-age=31536000, immutable',
      });
    },
  );

  it.each(['orbit/orbit-demo-1080p.mp4', 'media/DEMO.MP4'])(
    'uploads %s with a video MIME type and immutable version caching',
    (filePath) => {
      expect(buildHeaders(filePath)).toEqual({
        'Content-Type': 'video/mp4',
        'Cache-Control': 'public, max-age=31536000, immutable',
      });
    },
  );
});

describe('parseArgs', () => {
  it('parses command and flags', () => {
    expect(parseArgs(['release', '--project', 'demo-blog', '--dir', 'out', '--no-index-check'])).toEqual({
      command: 'release',
      project: 'demo-blog',
      dir: 'out',
      noIndexCheck: true,
      force: false,
    });
  });

  it('defaults to release command', () => {
    expect(parseArgs(['--dir', 'dist'])).toEqual({
      command: 'release',
      project: '',
      dir: 'dist',
      noIndexCheck: false,
      force: false,
    });
  });

  it('parses init command and force flag', () => {
    expect(parseArgs(['init', '--dir', 'out', '--force'])).toEqual({
      command: 'init',
      project: '',
      dir: 'out',
      noIndexCheck: false,
      force: true,
    });
  });

  it('parses deploy command and flags', () => {
    expect(parseArgs(['deploy', './dist', '--name', 'ai-demo', '--build', '--pass', 'on'])).toEqual({
      command: 'deploy',
      project: 'ai-demo',
      dir: '',
      noIndexCheck: false,
      force: false,
      build: true,
      pass: 'on',
      positionals: ['./dist'],
    });
  });

  it('throws on unknown command', () => {
    expect(() => parseArgs(['nonexistent-cmd'])).toThrow('未知命令');
  });
});

describe('collectGitHubContext', () => {
  it('builds a run url from env', () => {
    const context = collectGitHubContext({
      GITHUB_REPOSITORY: 'acme-labs/demo-blog',
      GITHUB_SERVER_URL: 'https://github.com',
      GITHUB_RUN_ID: '12345',
      GITHUB_REF_NAME: 'main',
    });

    expect(context.repository).toBe('acme-labs/demo-blog');
    expect(context.runUrl).toBe('https://github.com/acme-labs/demo-blog/actions/runs/12345');
    expect(context.refName).toBe('main');
  });
});

describe('resolveSourceMetadata', () => {
  it('keeps source identity separate from the central GitHub workflow context', () => {
    expect(resolveSourceMetadata({
      MOFU_SOURCE_REPOSITORY: ' acme-labs/whale ',
      MOFU_SOURCE_REF: ' refs/heads/main ',
      MOFU_SOURCE_SHA: 'ABCDEF0123456789ABCDEF0123456789ABCDEF01',
    })).toEqual({
      repository: 'acme-labs/whale',
      ref: 'refs/heads/main',
      sha: 'abcdef0123456789abcdef0123456789abcdef01',
    });
  });

  it('preserves the local Git fallback when no source metadata is provided', () => {
    expect(resolveSourceMetadata({})).toBeNull();
  });

  it('requires the source repository, ref, and sha as one atomic set', () => {
    expectFixedError(
      () => resolveSourceMetadata({
        MOFU_SOURCE_REPOSITORY: 'acme-labs/whale',
        MOFU_SOURCE_REF: 'refs/heads/main',
      }),
      'MOFU_SOURCE_REPOSITORY、MOFU_SOURCE_REF 和 MOFU_SOURCE_SHA 必须同时提供',
    );
  });

  it.each([
    '-owner/project',
    'owner/project/name',
    'owner/..',
    'owner/project.',
  ])('rejects an invalid source repository without echoing it: %s', (repository) => {
    expectFixedError(
      () => resolveSourceMetadata({
        MOFU_SOURCE_REPOSITORY: repository,
        MOFU_SOURCE_REF: 'refs/heads/main',
        MOFU_SOURCE_SHA: 'a'.repeat(40),
      }),
      'MOFU_SOURCE_REPOSITORY 格式不合法',
    );
  });

  it.each([
    'main',
    'refs/pull/1/head',
    'refs/heads/feature..unsafe',
    'refs/heads/.hidden',
    'refs/heads/release.lock',
    'refs/heads/with space',
  ])('rejects an invalid source ref without echoing it: %s', (ref) => {
    expectFixedError(
      () => resolveSourceMetadata({
        MOFU_SOURCE_REPOSITORY: 'acme-labs/whale',
        MOFU_SOURCE_REF: ref,
        MOFU_SOURCE_SHA: 'a'.repeat(40),
      }),
      'MOFU_SOURCE_REF 格式不合法',
    );
  });

  it.each(['abc123', 'g'.repeat(40), 'a'.repeat(41)])(
    'rejects an invalid source sha without echoing it: %s',
    (sha) => {
      expectFixedError(
        () => resolveSourceMetadata({
          MOFU_SOURCE_REPOSITORY: 'acme-labs/whale',
          MOFU_SOURCE_REF: 'refs/heads/main',
          MOFU_SOURCE_SHA: sha,
        }),
        'MOFU_SOURCE_SHA 必须是 40 位十六进制 Git commit SHA',
      );
    },
  );
});

describe('release request idempotency', () => {
  it('uses the stable GitHub run identity when available', () => {
    expect(createReleaseRequestKey(createBuildInfo())).toBe(
      'github:acme-labs/mofu:123',
    );
  });

  it('retries request timeouts reported as AbortError', () => {
    expect(isRetryableFetchError(new DOMException('timed out', 'AbortError'))).toBe(true);
    expect(isRetryableFetchError(new Error('invalid response'))).toBe(false);
  });

  it('falls back to the build timestamp for a manual run', () => {
    const original = createBuildInfo();
    const buildInfo = {
      ...original,
      github: {
        ...original.github,
        repository: null,
        runId: null,
        runAttempt: null,
      },
    };
    expect(createReleaseRequestKey(buildInfo)).toBe(
      'manual:mofu:2026-08-22T00:00:00.000Z',
    );
  });
});

describe('validateArtifactOutput', () => {
  it('throws when files are empty', () => {
    expect(() => validateArtifactOutput([], true)).toThrow('构建结果为空');
  });

  it('throws when index.html is required but missing', () => {
    expect(() => validateArtifactOutput([{ relativePath: 'assets/app.js' }], true)).toThrow(
      '构建结果缺少 index.html',
    );
  });

  it('allows missing index.html when check is disabled', () => {
    expect(() =>
      validateArtifactOutput([{ relativePath: 'assets/app.js' }], false),
    ).not.toThrow();
  });
});

describe('resolveProject', () => {
  it('prefers explicit project', async () => {
    await expect(resolveProject('manual-project')).resolves.toBe('manual-project');
  });

  it('falls back to github repository name', async () => {
    process.env.GITHUB_REPOSITORY = 'acme-labs/mofu';
    await expect(resolveProject('')).resolves.toBe('mofu');
  });

  it('throws when neither explicit project nor github repository is available', async () => {
    process.env.GITHUB_REPOSITORY = '';
    await expect(resolveProject('')).rejects.toThrow('无法推断项目名');
  });
});

describe('resolveReleaseApiBaseUrl', () => {
  it('uses the env override when provided', () => {
    expect(
      resolveReleaseApiBaseUrl({
        ...process.env,
        MOFU_API_BASE_URL: 'https://edge.example.com/api/v1/',
      }),
    ).toBe('https://edge.example.com/api/v1');
  });

  it('asks the user to log in when no API address is configured', () => {
    expect(() =>
      resolveReleaseApiBaseUrl({
        ...process.env,
        MOFU_API_URL: '',
        MOFU_API_BASE_URL: '',
        RELEASE_API_BASE_URL: '',
      }),
    ).toThrow('hachime login');
  });
});

describe('release configuration', () => {
  it('requires a release token', () => {
    expect(() => resolveReleaseToken({})).toThrow('HACHIME_RELEASE_TOKEN');
    expect(resolveReleaseToken({ MOFU_RELEASE_TOKEN: ' release-secret ' })).toBe('release-secret');
    expect(resolveReleaseToken({ HACHIME_RELEASE_TOKEN: ' hachime-secret ' })).toBe('hachime-secret');
  });

  it('requires every OSS credential without source defaults', () => {
    expect(() => resolveOssConfig({})).toThrow('OSS_REGION');
    expect(() =>
      resolveOssConfig({
        OSS_REGION: 'oss-cn-shenzhen',
        OSS_BUCKET: 'release-bucket',
        OSS_ACCESS_KEY_ID: 'access-key',
      }),
    ).toThrow('OSS_ACCESS_KEY_SECRET');
  });

  it('resolves OSS configuration from environment variables', () => {
    expect(
      resolveOssConfig({
        OSS_REGION: ' oss-cn-shenzhen ',
        OSS_BUCKET: ' release-bucket ',
        OSS_ACCESS_KEY_ID: ' access-key ',
        OSS_ACCESS_KEY_SECRET: ' access-secret ',
        OSS_ENDPOINT: ' https://release-bucket.example.com/ ',
        OSS_INTERNAL_ENDPOINT: ' https://internal.example.com/ ',
        OSS_TIMEOUT_MS: '45000',
      }),
    ).toEqual({
      region: 'oss-cn-shenzhen',
      bucket: 'release-bucket',
      accessKeyId: 'access-key',
      accessKeySecret: 'access-secret',
      endpoint: 'https://release-bucket.example.com',
      internalEndpoint: 'https://internal.example.com',
      timeout: 45000,
    });
  });

  it('uses the root API readiness endpoint', () => {
    expect(resolveReadinessUrl('https://mofu-api.example.com/api/v1/')).toBe(
      'https://mofu-api.example.com/readyz',
    );
    expect(resolveReadinessUrl('https://mofu-api.example.com/')).toBe(
      'https://mofu-api.example.com/readyz',
    );
  });
});

describe('reserved storage contract', () => {
  const reservedBuild = {
    id: 1,
    project: 'mofu',
    version: 2,
    ossPrefix: 'fe-build/mofu/2/',
    publicUrl: 'https://cdn.example.com/fe-build/mofu/2/',
    ossBucket: 'release-bucket',
    ossRegion: 'oss-cn-shenzhen',
    ossEndpoint: 'https://oss-cn-shenzhen.aliyuncs.com',
  };

  it('accepts a complete reservation and matching upload target', () => {
    expect(validateReservedBuild(reservedBuild, 'mofu')).toEqual(reservedBuild);
    expect(() => assertReservedStorageMatches(reservedBuild, {
      bucket: 'release-bucket',
      region: 'oss-cn-shenzhen',
      endpoint: 'https://oss-cn-shenzhen.aliyuncs.com',
      internalEndpoint: 'https://oss-cn-shenzhen-internal.aliyuncs.com',
    })).not.toThrow();
  });

  it('rejects incomplete reservations and storage drift before upload', () => {
    expect(() => validateReservedBuild({ ...reservedBuild, ossBucket: undefined }, 'mofu')).toThrow(
      '缺少必要字段',
    );
    expect(() => assertReservedStorageMatches(reservedBuild, {
      bucket: 'different-bucket',
      region: 'oss-cn-shenzhen',
    })).toThrow('配置不一致');
  });

  it('rejects mismatched or untrusted upload endpoints before credentials are used', () => {
    expect(() => assertReservedStorageMatches(reservedBuild, {
      bucket: 'release-bucket',
      region: 'oss-cn-shenzhen',
      endpoint: 'https://oss-cn-hangzhou.aliyuncs.com',
    })).toThrow('当前 Region');
    expect(() => assertReservedStorageMatches(reservedBuild, {
      bucket: 'release-bucket',
      region: 'oss-cn-shenzhen',
      internalEndpoint: 'https://oss-cn-shenzhen-internal.aliyuncs.com.evil.example',
    })).toThrow('当前 Region');
  });
});

describe('release API contract', () => {
  it('keeps central run identity while auditing the explicit source revision', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hachime-release-auth-'));
    const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(
        JSON.stringify({
          code: 0,
          data: {
            id: 1,
            project: 'mofu',
            version: 1,
            ossPrefix: 'fe-build/mofu/1/',
            publicUrl: 'https://cdn.example.com/fe-build/mofu/1/',
            ossBucket: 'release-bucket',
            ossRegion: 'oss-cn-shenzhen',
          },
        }),
        { status: 200, headers: { 'Content-Type': 'application/json' } },
      ),
    );
    vi.stubGlobal('fetch', fetchMock);
    process.env.MOFU_RELEASE_TOKEN = 'release-secret';
    process.env.MOFU_API_BASE_URL = 'https://mofu-api.example.com/api/v1';
    process.env.GITHUB_REPOSITORY = 'acme-labs/mofu-api';
    process.env.GITHUB_RUN_ID = '98765';
    process.env.GITHUB_SHA = 'b'.repeat(40);
    process.env.GITHUB_REF = 'refs/heads/main';
    process.env.MOFU_SOURCE_REPOSITORY = 'acme-labs/mofu';
    process.env.MOFU_SOURCE_REF = 'refs/heads/main';
    process.env.MOFU_SOURCE_SHA = 'a'.repeat(40);

    try {
      await runReleaseWorkflow(['reserve', '--project', 'mofu']);
      const request = fetchMock.mock.calls[0]?.[1] as RequestInit;
      expect(request.headers).toMatchObject({
        Authorization: 'Bearer release-secret',
        'Content-Type': 'application/json',
      });
      expect(JSON.parse(String(request.body))).toMatchObject({
        project: 'mofu',
        requestKey: 'github:acme-labs/mofu-api:98765',
        buildInfo: {
          project: 'mofu',
          gitBranch: 'refs/heads/main',
          gitCommit: 'a'.repeat(40),
          sourceRepository: 'acme-labs/mofu',
          github: {
            repository: 'acme-labs/mofu-api',
            sha: 'b'.repeat(40),
            ref: 'refs/heads/main',
            runId: '98765',
          },
        },
      });
    } finally {
      cwdSpy.mockRestore();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('fails before making a request when the release token is missing', async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    delete process.env.MOFU_RELEASE_TOKEN;
    delete process.env.HACHIME_RELEASE_TOKEN;
    process.env.MOFU_CONFIG_PATH = path.join(os.tmpdir(), 'hachime-missing-config.json');

    await expect(runReleaseWorkflow(['reserve', '--project', 'mofu'])).rejects.toThrow(
      'HACHIME_RELEASE_TOKEN',
    );
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it('rejects invalid source metadata before the API without logging the rejected value', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hachime-release-source-'));
    const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    const logSpy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const fetchMock = vi.fn();
    vi.stubGlobal('fetch', fetchMock);
    process.env.MOFU_RELEASE_TOKEN = 'release-secret';
    process.env.MOFU_SOURCE_REPOSITORY = 'acme-labs/mofu';
    process.env.MOFU_SOURCE_REF = 'refs/heads/main;print-sensitive-value';
    process.env.MOFU_SOURCE_SHA = 'a'.repeat(40);

    try {
      await expect(runReleaseWorkflow(['reserve', '--project', 'mofu'])).rejects.toThrow(
        'MOFU_SOURCE_REF 格式不合法',
      );
      expect(fetchMock).not.toHaveBeenCalled();
      expect(logSpy.mock.calls.flat().join(' ')).not.toContain('print-sensitive-value');
    } finally {
      cwdSpy.mockRestore();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('finalizes with build metadata only', () => {
    const buildInfo = createBuildInfo();
    const payload = buildFinalizePayload(buildInfo, 12);

    expect(payload).toEqual({
      buildInfo: {
        ...buildInfo,
        manifestRequired: true,
        fileCount: 12,
      },
    });
    expect(payload).not.toHaveProperty('ossBucket');
    expect(payload).not.toHaveProperty('ossRegion');
    expect(payload).not.toHaveProperty('ossEndpoint');
    expect(payload).not.toHaveProperty('publicUrl');
  });

  it('keeps release state and reports the real error when fail-pending cannot write back', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hachime-release-fail-'));
    const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    const statePath = path.join(tempDir, '.release-build.json');
    await fs.writeFile(
      statePath,
      JSON.stringify({
        project: 'mofu',
        reservedBuild: {
          id: 1,
          project: 'mofu',
          version: 1,
          ossPrefix: 'fe-build/mofu/1/',
          publicUrl: 'https://cdn.example.com/fe-build/mofu/1/',
        },
        buildInfo: createBuildInfo(),
      }),
      'utf8',
    );
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue(
        new Response(JSON.stringify({ code: 500, message: 'database unavailable' }), {
          status: 500,
          headers: { 'Content-Type': 'application/json' },
        }),
      ),
    );
    process.env.MOFU_RELEASE_TOKEN = 'release-secret';
    process.env.MOFU_API_BASE_URL = 'https://mofu-api.example.com/api/v1';

    try {
      await expect(
        runReleaseWorkflow(['fail-pending', '--project', 'mofu']),
      ).rejects.toThrow('database unavailable');
      await expect(fs.stat(statePath)).resolves.toBeDefined();
    } finally {
      cwdSpy.mockRestore();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('retries finalize instead of marking a possibly successful release as failed', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hachime-release-finalize-'));
    const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    const statePath = path.join(tempDir, '.release-build.json');
    const buildInfo = createBuildInfo();
    await fs.writeFile(
      statePath,
      JSON.stringify({
        project: 'mofu',
        phase: 'finalize-attempted',
        reservedBuild: {
          id: 1,
          project: 'mofu',
          version: 1,
          ossPrefix: 'fe-build/mofu/1/',
          publicUrl: 'https://cdn.example.com/fe-build/mofu/1/',
        },
        buildInfo,
        finalizePayload: buildFinalizePayload(buildInfo, 12),
      }),
      'utf8',
    );
    const fetchMock = vi.fn().mockResolvedValue(
      new Response(JSON.stringify({
        code: 0,
        data: {
          id: 1,
          project: 'mofu',
          version: 1,
          status: 'active',
          isCurrent: true,
        },
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }),
    );
    vi.stubGlobal('fetch', fetchMock);
    process.env.MOFU_RELEASE_TOKEN = 'release-secret';
    process.env.MOFU_API_BASE_URL = 'https://mofu-api.example.com/api/v1';

    try {
      await runReleaseWorkflow(['fail-pending', '--project', 'mofu']);
      expect(fetchMock).toHaveBeenCalledTimes(1);
      expect(fetchMock.mock.calls[0]?.[0]).toContain('/releases/builds/1/finalize');
      expect(fetchMock.mock.calls[0]?.[0]).not.toContain('/fail');
      await expect(fs.stat(statePath)).rejects.toThrow();
    } finally {
      cwdSpy.mockRestore();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('recovers a lost reservation response with the stable GitHub run key before failing it', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hachime-release-recover-'));
    const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    const fetchMock = vi.fn()
      .mockResolvedValueOnce(new Response(JSON.stringify({
        code: 0,
        data: {
          id: 7,
          project: 'mofu',
          version: 3,
          ossPrefix: 'fe-build/mofu/3/',
          publicUrl: 'https://cdn.example.com/fe-build/mofu/3/',
          ossBucket: 'release-bucket',
          ossRegion: 'oss-cn-shenzhen',
        },
      }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }))
      .mockResolvedValueOnce(new Response(JSON.stringify({ code: 0, data: null }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' },
      }));
    vi.stubGlobal('fetch', fetchMock);
    process.env.MOFU_RELEASE_TOKEN = 'release-secret';
    process.env.MOFU_API_BASE_URL = 'https://mofu-api.example.com/api/v1';
    process.env.GITHUB_REPOSITORY = 'acme-labs/mofu';
    process.env.GITHUB_RUN_ID = '123';
    process.env.GITHUB_RUN_ATTEMPT = '2';

    try {
      await runReleaseWorkflow(['fail-pending', '--project', 'mofu']);
      expect(fetchMock).toHaveBeenCalledTimes(2);
      expect(fetchMock.mock.calls[0]?.[0]).toContain('/releases/builds/reserve');
      expect(JSON.parse(String((fetchMock.mock.calls[0]?.[1] as RequestInit).body))).toMatchObject({
        requestKey: 'github:acme-labs/mofu:123',
      });
      expect(fetchMock.mock.calls[1]?.[0]).toContain('/releases/builds/7/fail');
      await expect(fs.stat(path.join(tempDir, '.release-build.json'))).rejects.toThrow();
    } finally {
      cwdSpy.mockRestore();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
});

describe('templates', () => {
  it('renders workflow template with artifact dir', () => {
    const template = renderWorkflowTemplate('out');
    expect(HARDENED_ACTION_SHA).toBe(EXPECTED_HARDENED_ACTION_SHA);
    expect(template.split(EXPECTED_HARDENED_ACTION_REFERENCE)).toHaveLength(4);
    expect(template).toContain('HACHIME_API_BASE_URL: ${{ vars.HACHIME_API_BASE_URL }}');
    expect(template).toContain('permissions:');
    expect(template).toContain('contents: read');
    expect(template).toContain('concurrency:');
    expect(template).toContain('cancel-in-progress: false');
    expect(template).toContain('HACHIME_RELEASE_TOKEN: ${{ secrets.HACHIME_RELEASE_TOKEN || secrets.MOFU_RELEASE_TOKEN }}');
    expect(template).not.toContain('OSS_ACCESS_KEY_ID');
    expect(template).not.toContain('OSS_ACCESS_KEY_SECRET');
    expect(template).toContain('id: reserve');
    expect(template).toContain('command: reserve');
    expect(template).toContain('command: release');
    expect(template).toContain("dir: 'out'");
    expect(template).toContain("MOFU_API_TIMEOUT_MS: '30000'");
    expect(template).toContain("MOFU_API_RETRIES: '5'");
    expect(template).toContain('BUILD_VERSION: ${{ steps.reserve.outputs.version }}');
    expect(template).toContain('BUILD_PUBLIC_BASE_URL: ${{ steps.reserve.outputs.public-url }}');
    expect(template).toContain('command: fail-pending');
    expect(template).toContain("steps.reserve.outcome == 'success'");
    expect(template).toContain("steps.integrity.outcome == 'success'");
    expect(template).toContain('persist-credentials: false');
    expect(template).toContain('HACHIME_BUILD_NODE_VERSION');
    const reserve = template.indexOf('command: reserve');
    const build = template.indexOf('run: npm run build');
    expect(reserve).toBeGreaterThan(template.indexOf('test ! -e .release-build.json'));
    expect(reserve).toBeLessThan(template.indexOf('run: npm ci'));
    expect(template.indexOf('actions/setup-node@')).toBeGreaterThan(reserve);
    expect(template.indexOf('actions/setup-node@')).toBeLessThan(build);
    expect(template.slice(reserve, template.indexOf('id: release'))).not.toMatch(/secrets\.|RELEASE_TOKEN/);
    expect(template.match(/secrets\.HACHIME_RELEASE_TOKEN/g)).toHaveLength(3);
  });

  it('forwards release configuration and explicit source metadata through the action', async () => {
    const manifest = await fs.readFile(path.resolve(process.cwd(), 'action.yml'), 'utf8');

    expect(manifest).not.toContain('uses: actions/setup-node');
    expect(manifest).toContain('npm ci --ignore-scripts --include=dev');
    expect(manifest).toContain('unset HACHIME_RELEASE_TOKEN MOFU_RELEASE_TOKEN');
    expect(manifest).toContain('MOFU_RELEASE_TOKEN: ${{ env.MOFU_RELEASE_TOKEN }}');
    expect(manifest).toContain('MOFU_SOURCE_REPOSITORY: ${{ env.MOFU_SOURCE_REPOSITORY }}');
    expect(manifest).toContain('MOFU_SOURCE_REF: ${{ env.MOFU_SOURCE_REF }}');
    expect(manifest).toContain('MOFU_SOURCE_SHA: ${{ env.MOFU_SOURCE_SHA }}');
    expect(manifest).not.toMatch(/echo[^\n]*MOFU_SOURCE_/);
    expect(manifest).toContain('OSS_ACCESS_KEY_ID: ${{ env.OSS_ACCESS_KEY_ID }}');
    expect(manifest).toContain('state.reservedBuild.publicUrl');
    expect(manifest).not.toContain('https://img.example.cn');
  });
});

describe('init integration', () => {
  it('pins an explicit project across every step and the local release command', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hachime-target-'));
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    try {
      await fs.writeFile(path.join(tempDir, 'package.json'), JSON.stringify({ name: 'wrong-repo', scripts: { build: 'vite build' } }));
      await runReleaseWorkflow(['init', '--project', 'studio-stg', '--dir', 'public/build']);
      const text = await fs.readFile(path.join(tempDir, '.github/workflows/hachime-release.yml'), 'utf8');
      for (const command of ['reserve', 'release', 'fail-pending']) {
        expect(text).toContain(`command: ${command}\n          dir: 'public/build'\n          project: 'studio-stg'`);
      }
      expect(text.match(/project: 'studio-stg'/g)).toHaveLength(3);
      const pkg = JSON.parse(await fs.readFile(path.join(tempDir, 'package.json'), 'utf8'));
      expect(pkg.scripts.release).toBe('npx --no-install hachime deploy --build --dir public/build --project studio-stg');
      expect(log.mock.calls.flat().join(' ')).toContain('studio-stg');
    } finally {
      cwd.mockRestore();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('rejects invalid project names or root paths before touching files', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hachime-safe-init-'));
    const cwd = vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    try {
      for (const project of ['-target', 'a/b', 'b'.repeat(64), 'demo; exit 1', 'demo\n  extra: yes', 'x${{ env.KEY }}']) {
        await expect(runReleaseWorkflow(['init', '--project', project])).rejects.toThrow(/项目/);
      }
      for (const dir of ['.', './', 'nested/../out', '.github', 'docs/.git', 'node_modules']) {
        await expect(runReleaseWorkflow(['init', '--dir', dir])).rejects.toThrow(/相对路径/);
      }
      expect(await fs.readdir(tempDir)).toEqual([]);
      expect(renderWorkflowTemplate('true', '123')).toContain("dir: 'true'\n          project: '123'");
    } finally {
      cwd.mockRestore();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('adds a release script when missing', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hachime-release-init-'));
    const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    await fs.mkdir(path.join(tempDir, '.github', 'workflows'), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, 'package.json'),
      JSON.stringify({
        name: 'demo-app',
        scripts: {
          build: 'vite build',
        },
      }),
      'utf8',
    );

    await runReleaseWorkflow(['init', '--dir', 'out']);

    const packageJson = JSON.parse(
      await fs.readFile(path.join(tempDir, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    const workflow = await fs.readFile(
      path.join(tempDir, '.github', 'workflows', 'hachime-release.yml'),
      'utf8',
    );

    expect(packageJson.scripts.release).toBe('npx --no-install hachime deploy --build --dir out');
    expect(workflow).toContain(EXPECTED_HARDENED_ACTION_REFERENCE);
    expect(workflow).toContain('command: reserve');
    expect(workflow).toContain('command: release');
    await expect(
      fs.stat(path.join(tempDir, '.env.release.example')),
    ).rejects.toBeDefined();

    cwdSpy.mockRestore();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('does not overwrite existing release script by default', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hachime-release-init-'));
    await fs.writeFile(
      path.join(tempDir, 'package.json'),
      JSON.stringify({
        name: 'demo-app',
        scripts: {
          build: 'vite build',
          release: 'custom-release',
        },
      }),
      'utf8',
    );

    await ensurePackageScripts(path.join(tempDir, 'package.json'), 'out');

    const packageJson = JSON.parse(
      await fs.readFile(path.join(tempDir, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };

    expect(packageJson.scripts.release).toBe('custom-release');
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('overwrites existing release script when force is true', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hachime-release-init-'));
    await fs.writeFile(
      path.join(tempDir, 'package.json'),
      JSON.stringify({
        name: 'demo-app',
        scripts: {
          build: 'vite build',
          release: 'custom-release',
        },
      }),
      'utf8',
    );

    await ensurePackageScripts(path.join(tempDir, 'package.json'), 'out', true);

    const packageJson = JSON.parse(
      await fs.readFile(path.join(tempDir, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };

    expect(packageJson.scripts.release).toBe('npx --no-install hachime deploy --build --dir out');
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('adds a minimal release script when build script is missing', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hachime-release-init-'));
    await fs.writeFile(
      path.join(tempDir, 'package.json'),
      JSON.stringify({
        name: 'demo-app',
        scripts: {
          dev: 'vite',
        },
      }),
      'utf8',
    );

    await ensurePackageScripts(path.join(tempDir, 'package.json'), 'public');

    const packageJson = JSON.parse(
      await fs.readFile(path.join(tempDir, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };

    expect(packageJson.scripts.release).toBe('npx --no-install hachime deploy --dir public');
    expect(packageJson.scripts.dev).toBe('vite');
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('does not overwrite existing workflow without force', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hachime-release-init-'));
    const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    await fs.mkdir(path.join(tempDir, '.github', 'workflows'), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, 'package.json'),
      JSON.stringify({
        name: 'demo-app',
        scripts: {
          build: 'vite build',
        },
      }),
      'utf8',
    );
    await fs.writeFile(
      path.join(tempDir, '.github', 'workflows', 'hachime-release.yml'),
      'existing-workflow',
      'utf8',
    );

    await expect(runReleaseWorkflow(['init', '--dir', 'out'])).rejects.toThrow('文件已存在');

    const workflow = await fs.readFile(
      path.join(tempDir, '.github', 'workflows', 'hachime-release.yml'),
      'utf8',
    );
    expect(workflow).toBe('existing-workflow');

    cwdSpy.mockRestore();
    await fs.rm(tempDir, { recursive: true, force: true });
  });

  it('overwrites existing workflow and release script with force', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'hachime-release-init-'));
    const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    await fs.mkdir(path.join(tempDir, '.github', 'workflows'), { recursive: true });
    await fs.writeFile(
      path.join(tempDir, 'package.json'),
      JSON.stringify({
        name: 'demo-app',
        scripts: {
          build: 'vite build',
          release: 'custom-release',
        },
      }),
      'utf8',
    );
    await fs.writeFile(
      path.join(tempDir, '.github', 'workflows', 'hachime-release.yml'),
      'existing-workflow',
      'utf8',
    );

    await runReleaseWorkflow(['init', '--dir', 'out', '--force']);

    const packageJson = JSON.parse(
      await fs.readFile(path.join(tempDir, 'package.json'), 'utf8'),
    ) as { scripts: Record<string, string> };
    const workflow = await fs.readFile(
      path.join(tempDir, '.github', 'workflows', 'hachime-release.yml'),
      'utf8',
    );

    expect(packageJson.scripts.release).toBe('npx --no-install hachime deploy --build --dir out');
    expect(workflow).toContain(EXPECTED_HARDENED_ACTION_REFERENCE);
    expect(workflow).toContain('command: reserve');
    expect(workflow).toContain('command: release');

    cwdSpy.mockRestore();
    await fs.rm(tempDir, { recursive: true, force: true });
  });
});

describe('confirmOverwriteReleaseScript', () => {
  it('returns false when not interactive', async () => {
    const originalStdinTTY = process.stdin.isTTY;
    const originalStdoutTTY = process.stdout.isTTY;
    Object.defineProperty(process.stdin, 'isTTY', { value: false, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: false, configurable: true });

    await expect(confirmOverwriteReleaseScript()).resolves.toBe(false);

    Object.defineProperty(process.stdin, 'isTTY', { value: originalStdinTTY, configurable: true });
    Object.defineProperty(process.stdout, 'isTTY', { value: originalStdoutTTY, configurable: true });
  });
});

describe('mofu CLI presigned upload & management commands', () => {
  it('returns null OSS config when no OSS env vars are set and fails fast on partial OSS config', () => {
    expect(resolveOptionalOssConfig({})).toBeNull();
    expect(() => resolveOptionalOssConfig({ OSS_BUCKET: 'only-bucket' })).toThrow('OSS_REGION');
  });

  it('infers CLI project name from .hachime.json, package.json, or directory name', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mofu-cli-proj-'));
    const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(tempDir);
    delete process.env.GITHUB_REPOSITORY;

    try {
      await fs.writeFile(
        path.join(tempDir, 'package.json'),
        JSON.stringify({ name: '@example/My_AI_Demo' }),
        'utf8',
      );
      await expect(resolveCliProject('')).resolves.toBe('my-ai-demo');

      await fs.writeFile(
        path.join(tempDir, '.hachime.json'),
        JSON.stringify({ project: 'custom-slot' }),
        'utf8',
      );
      await expect(resolveCliProject('')).resolves.toBe('custom-slot');
    } finally {
      cwdSpy.mockRestore();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it.each([
    ['./dist', 'dist'],
    ['./site/dist', path.join('site', 'dist')],
    ['../private-runner/dist', 'dist'],
  ])('deploys %s via presigned URLs without OSS credentials or external parent directories', async (inputDir, label) => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mofu-cli-deploy-'));
    const configPath = path.join(tempDir, 'mofu-config.json');
    const workspace = path.join(tempDir, 'workspace');
    await fs.mkdir(workspace);
    const siteDir = path.resolve(workspace, inputDir);
    await fs.mkdir(path.join(siteDir, 'assets'), { recursive: true });
    await fs.writeFile(path.join(siteDir, 'index.html'), '<h1>Hello AI</h1>', 'utf8');
    await fs.writeFile(path.join(siteDir, 'assets', 'app.js'), 'console.log(1)', 'utf8');

    const cwdSpy = vi.spyOn(process, 'cwd').mockReturnValue(workspace);
    process.env.MOFU_CONFIG_PATH = configPath;
    delete process.env.MOFU_RELEASE_TOKEN;
    delete process.env.OSS_ACCESS_KEY_ID;
    delete process.env.OSS_ACCESS_KEY_SECRET;
    delete process.env.OSS_REGION;
    delete process.env.OSS_BUCKET;
    delete process.env.GITHUB_REPOSITORY;
    delete process.env.GITHUB_RUN_ID;

    await runReleaseWorkflow([
      'login',
      '--api',
      'https://mofu-api.example.com/api/v1',
      '--release-token',
      'rel-token-12345678901234567890123456789012',
      '--admin-token',
      'adm-token-1234567890',
    ]);

    const putCalls: Array<{ url: string; headers: Record<string, string> }> = [];
    const reserveBodies: Array<{ buildInfo?: { deploySource?: string } }> = [];

    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      if (url === 'https://mofu-api.example.com/readyz') {
        return new Response('ok', { status: 200 });
      }
      if (url.endsWith('/releases/builds/reserve')) {
        reserveBodies.push(JSON.parse(String(init?.body || '{}')) as { buildInfo?: { deploySource?: string } });
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              id: 88,
              project: 'ai-artifact',
              version: 1,
              ossPrefix: 'fe-build/ai-artifact/1/',
              publicUrl: 'https://cdn.example.com/fe-build/ai-artifact/1/',
              ossBucket: 'demo-boards',
              ossRegion: 'oss-cn-shenzhen',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/releases/builds/88/upload-urls')) {
        const body = JSON.parse(String(init?.body || '{}')) as {
          files: Array<{ path: string; contentType: string; cacheControl: string }>;
        };
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              buildId: 88,
              project: 'ai-artifact',
              version: 1,
              ossPrefix: 'fe-build/ai-artifact/1/',
              expiresIn: 900,
              urls: body.files.map((f) => ({
                path: f.path,
                objectKey: `fe-build/ai-artifact/1/${f.path}`,
                url: `https://demo-boards.oss-cn-shenzhen.aliyuncs.com/fe-build/ai-artifact/1/${f.path}?sig=ok`,
                headers: {
                  'Content-Type': f.contentType,
                  'Cache-Control': f.cacheControl,
                },
              })),
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.startsWith('https://demo-boards.oss-cn-shenzhen.aliyuncs.com/')) {
        putCalls.push({
          url,
          headers: (init?.headers as Record<string, string>) || {},
        });
        return new Response('', { status: 200 });
      }
      if (url.endsWith('/releases/builds/88/finalize')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              id: 88,
              project: 'ai-artifact',
              version: 1,
              ossPrefix: 'fe-build/ai-artifact/1/',
              status: 'active',
              isCurrent: true,
              liveUrl: 'https://ai-artifact.example.cn',
              versionUrl: 'https://ai-artifact-v1.example.cn',
            },
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/releases/projects/ai-artifact/runtime-settings')) {
        return new Response(JSON.stringify({ code: 0, data: { accessPolicy: 'passcode' } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      throw new Error(`Unexpected fetch URL: ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      await runReleaseWorkflow(['deploy', inputDir, '--project', 'ai-artifact', '--pass', 'on']);
      const endpoints = fetchMock.mock.calls.map(([url]) => String(url));
      expect(endpoints.findIndex(url => url.endsWith('/runtime-settings'))).toBeLessThan(
        endpoints.findIndex(url => url.endsWith('/finalize')),
      );
      expect(reserveBodies[0]?.buildInfo).toMatchObject({ artifactDir: label });
      const finalize = fetchMock.mock.calls.find(([url]) => String(url).endsWith('/finalize'));
      expect(JSON.parse(String(finalize?.[1]?.body)).buildInfo.artifactDir).toBe(label);
      expect(putCalls).toHaveLength(3); // index.html + assets/app.js + meta.json
      expect(reserveBodies[0]?.buildInfo?.deploySource).toBe('cli');
      expect(
        fetchMock.mock.calls.some(([u]) => String(u).endsWith('/releases/projects/ai-artifact/runtime-settings')),
      ).toBe(true);
    } finally {
      cwdSpy.mockRestore();
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });

  it('supports ls, versions, rollback, and rm commands via admin token', async () => {
    const tempDir = await fs.mkdtemp(path.join(os.tmpdir(), 'mofu-cli-admin-'));
    const configPath = path.join(tempDir, 'mofu-config.json');
    process.env.MOFU_CONFIG_PATH = configPath;
    await runReleaseWorkflow([
      'login',
      '--api',
      'https://mofu-api.example.com/api/v1',
      '--admin-token',
      'adm-token-1234567890',
    ]);

    const called: string[] = [];
    const fetchMock = vi.fn(async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      called.push(`${init?.method || 'GET'} ${url}`);
      if (url.endsWith('/releases/projects/overview')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: [{ project: 'ai-demo', currentVersion: 2, deploySource: 'cli', accessPolicy: 'public', liveUrl: 'https://ai-demo.example.cn' }],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.includes('/releases/projects/ai-demo/builds?')) {
        return new Response(
          JSON.stringify({
            code: 0,
            data: [
              { id: 20, version: 2, status: 'active', isCurrent: true, deploySource: 'cli' },
              { id: 19, version: 1, status: 'uploaded', isCurrent: false, deploySource: 'cli' },
            ],
          }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      if (url.endsWith('/releases/projects/ai-demo/rollout-policy')) {
        return Response.json({ code: 0, data: { stableBuild: { id: 20, version: 2, status: 'active', isCurrent: true } } });
      }
      if (url.endsWith('/releases/projects/ai-demo/builds/rollback-previous')) {
        expect(JSON.parse(String(init?.body))).toEqual({ expectedCurrentBuildId: 20 });
        return new Response(JSON.stringify({ code: 0, data: { id: 19, version: 1, status: 'active', isCurrent: true } }), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });
      }
      if (url.endsWith('/releases/projects/ai-demo') && init?.method === 'DELETE') {
        return new Response(
          JSON.stringify({ code: 0, data: { project: 'ai-demo', deletedBuildCount: 2, deletedOssObjectCount: 10 } }),
          { status: 200, headers: { 'Content-Type': 'application/json' } },
        );
      }
      throw new Error(`Unexpected call: ${init?.method} ${url}`);
    });
    vi.stubGlobal('fetch', fetchMock);

    try {
      await runReleaseWorkflow(['ls']);
      await runReleaseWorkflow(['versions', 'ai-demo']);
      await runReleaseWorkflow(['rollback', 'ai-demo']);
      await runReleaseWorkflow(['rm', 'ai-demo', '--force']);

      expect(called).toContain('POST https://mofu-api.example.com/api/v1/releases/projects/ai-demo/builds/rollback-previous');
      expect(called).toContain('DELETE https://mofu-api.example.com/api/v1/releases/projects/ai-demo');
    } finally {
      await fs.rm(tempDir, { recursive: true, force: true });
    }
  });
});
