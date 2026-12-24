import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { parseArgs, runReleaseWorkflow } from '../src/index.js';

const base = 'https://host.test/api/v1';
const project = base + '/releases/projects/demo';
const live = { id: 42, project: 'demo', version: 3, isCurrent: true, status: 'active' };
const result = (data: unknown) => Response.json({ code: 0, data });
const request = vi.fn<typeof fetch>();
let dir: string;
let statePath: string;

beforeEach(async () => {
  dir = await mkdtemp(path.join(tmpdir(), 'hachime-cli-'));
  statePath = path.join(dir, '.release-build.json');
  vi.spyOn(process, 'cwd').mockReturnValue(dir);
  vi.spyOn(console, 'log').mockImplementation(() => undefined);
  vi.stubEnv('HACHIME_CONFIG_PATH', path.join(dir, 'config.json'));
  vi.stubEnv('HACHIME_API_URL', base);
  vi.stubEnv('HACHIME_ADMIN_TOKEN', 'administrator');
  vi.stubEnv('HACHIME_RELEASE_TOKEN', 'publisher');
  vi.stubGlobal('fetch', request.mockReset());
});

afterEach(async () => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  await rm(dir, { recursive: true, force: true });
});

describe('rollback', () => {
  it('delegates previous activation to the server, guarding the observed stable build', async () => {
    request.mockImplementation(async (url, init) => {
      if (String(url) === project + '/rollout-policy') return result({ stableBuild: live });
      if (init?.method === 'GET') return result({ items: [
        { ...live, id: 99, version: 4, status: 'uploaded', activatedAt: null, isCurrent: false }, live,
      ] });
      return result({ ...live, id: 12, version: 1 });
    });
    await runReleaseWorkflow(['rollback', 'demo']);
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      project + '/rollout-policy', project + '/builds/rollback-previous',
    ]);
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({ expectedCurrentBuildId: live.id });
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('v1'));
  });

  it('keeps an existing rollout intact if the explicit version is already live', async () => {
    request.mockResolvedValueOnce(result(live));
    await runReleaseWorkflow(['rollback', 'demo', 'v3']);
    expect(request).toHaveBeenCalledOnce();
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining('已是线上版本'));
  });

  it.each([404, 409])('never falls back to activating an arbitrary upload after HTTP %i', async status => {
    request.mockResolvedValueOnce(result({ stableBuild: live }))
      .mockResolvedValueOnce(Response.json({ code: status, message: 'cannot switch' }, { status }));
    await expect(runReleaseWorkflow(['rollback', 'demo'])).rejects.toThrow(status === 404 ? /升级/ : /hachime versions demo/);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('does not replay the rollback after losing a response', async () => {
    request.mockResolvedValueOnce(result({ stableBuild: live }))
      .mockRejectedValueOnce(Object.assign(new Error('network lost'), { code: 'ECONNRESET' }));
    await expect(runReleaseWorkflow(['rollback', 'demo'])).rejects.toThrow(/hachime versions demo/);
    expect(request).toHaveBeenCalledTimes(2);
  });

  it('does not send a write without an active build', async () => {
    request.mockResolvedValueOnce(result({ stableBuild: null }));
    await expect(runReleaseWorkflow(['rollback', 'demo'])).rejects.toThrow(/没有线上版本/);
    expect(request).toHaveBeenCalledOnce();
  });
});

it('shows help rather than trying to publish without arguments', () => {
  expect(parseArgs([]).command).toBe('help');
});

it('rejects ambiguous projects and surplus positional arguments', () => {
  expect(() => parseArgs(['rm', '--project', 'demo', 'other', '--force'])).toThrow();
  expect(() => parseArgs(['rollback', 'demo', 'v2', 'v3'])).toThrow();
  expect(() => parseArgs(['deploy', '--dir', 'dist', 'src'])).toThrow();
  expect(() => parseArgs(['pass', '--project', 'a', '-p', 'b', 'off'])).toThrow();
  expect(() => parseArgs(['deploy', 'dist', '--pass', 'ofline'])).toThrow();
});

it('does not publish when a project configuration cannot be parsed', async () => {
  await writeFile(path.join(dir, '.hachime.json'), '{"project":');
  await expect(runReleaseWorkflow(['rm', '--force'])).rejects.toThrow('.hachime.json');
  expect(request).not.toHaveBeenCalled();
});

it('preserves a pending confirmation until the original build identity and final state are verified', async () => {
  const state = {
    apiBaseUrl: base, project: 'demo', phase: 'finalize-attempted',
    reservedBuild: { ...live, status: 'pending', isCurrent: false },
    buildInfo: { project: 'demo' }, finalizePayload: { buildInfo: { fileCount: 1 } },
  };
  await writeFile(statePath, JSON.stringify(state));
  for (const bad of [null, { ...live, id: 41 }, { ...live, version: 1 }, { ...live, project: 'other' }, { ...live, status: 'failed' }]) {
    request.mockResolvedValueOnce(result(bad));
    await expect(runReleaseWorkflow(['deploy', 'dist', '--project', 'demo'])).rejects.toThrow('.release-build.json');
    expect(JSON.parse(await readFile(statePath, 'utf8'))).toEqual(state);
  }
  request.mockResolvedValueOnce(result(live));
  await runReleaseWorkflow(['deploy', 'dist', '--project', 'demo']);
  await expect(readFile(statePath)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(request.mock.calls.every(([url]) => url === base + '/releases/builds/42/finalize')).toBe(true);
});

it('keeps damaged recovery metadata visible instead of opening another build', async () => {
  for (const raw of ['', '{"project":', 'null', JSON.stringify({ reservedBuild: { project: 'demo' } })]) {
    await writeFile(statePath, raw);
    await expect(runReleaseWorkflow(['deploy', '--project', 'demo'])).rejects.toThrow('.release-build.json');
    expect(await readFile(statePath, 'utf8')).toBe(raw);
  }
  expect(request).not.toHaveBeenCalled();
});

it.each([401, 403])('explains which credential is required for HTTP %i', async status => {
  request.mockResolvedValueOnce(Response.json({ code: status, message: 'Unauthorized' }, { status }));
  await expect(runReleaseWorkflow(['ls'])).rejects.toThrow(/管理员密钥.*hachime login/);
  expect(request).toHaveBeenCalledOnce();
});

it('does not confuse a delayed HTTP success page with an API response', async () => {
  request.mockResolvedValueOnce(new Response('<html>login</html>'));
  await expect(runReleaseWorkflow(['ls'])).rejects.toThrow(/--api.*\/api\/v1/);
});

describe('upload consistency', () => {
  const reservation = {
    ...live, status: 'pending', isCurrent: false, ossPrefix: 'fe-build/demo/3/',
    publicUrl: 'https://cdn.test/fe-build/demo/3/', ossRegion: 'local', ossBucket: 'local',
  };
  type Put = (path: string) => Promise<Response>;
  async function setup(overrides: object, put: Put, labels: { previewId?: string; versionUrl?: string } = {}) {
    for (const key of ['OSS_ACCESS_KEY_ID', 'OSS_ACCESS_KEY_SECRET', 'OSS_REGION', 'OSS_BUCKET']) vi.stubEnv(key, '');
    await mkdir(path.join(dir, 'dist'));
    await writeFile(path.join(dir, 'dist', 'index.html'), '<p>Hi!</p>');
    const events: string[] = [];
    request.mockImplementation(async (url, init) => {
      const pathname = new URL(String(url)).pathname;
      events.push(pathname);
      if (pathname.endsWith('/reserve')) return result({ ...reservation, ...labels });
      if (pathname.endsWith('/readyz')) return new Response('ok');
      if (pathname.endsWith('/upload-urls')) {
        const { files } = JSON.parse(String(init?.body)) as { files: { path: string }[] };
        return result({
          buildId: live.id, project: live.project, version: live.version, ossPrefix: reservation.ossPrefix,
          urls: files.map(({ path }) => ({
            path, objectKey: reservation.ossPrefix + path,
            url: 'https://cdn.test/' + path, headers: { 'Content-Type': 'text/plain' },
          })), ...overrides,
        });
      }
      if (init?.method === 'PUT') return put(pathname);
      if (pathname.endsWith('/fail')) return result(null);
      if (pathname.endsWith('/finalize')) return result({ ...live, ...labels });
      throw new Error('Unexpected URL ' + pathname);
    });
    return events;
  }

  it.each(['cli', 'github'] as const)('deploys from %s with a label and keeps private metadata out of public output', async (deploySource) => {
    vi.stubEnv('GITLAB_CI', '');
    vi.stubEnv('GITHUB_REPOSITORY', deploySource === 'github' ? 'fixture/private-repo' : '');
    vi.stubEnv('GITHUB_RUN_ID', deploySource === 'github' ? '8123' : '');
    vi.stubEnv('HACHIME_GIT_TAG', 'spring-27');
    const previewId = 'a7b3c41234eabbcdeff12345';
    const events = await setup({}, async () => new Response(null, { status: 200 }), {
      previewId, versionUrl: 'https://pv-' + previewId + '.test',
    });
    await runReleaseWorkflow(['deploy', 'dist', '--project', 'demo']);
    const output = vi.mocked(console.log).mock.calls.flat().join('\n');
    expect(output).toContain('spring-27 · pv-a7b3c41234');
    expect(output).toContain('预览地址需要授权');
    expect(output).not.toMatch(/fe-build|\/builds\/42\/|demo v3|#42/);
    expect(events.join(' ')).not.toContain('/admin/previews');
    const meta = request.mock.calls.find(([url]) => String(url).endsWith('/meta.json'))!;
    const payload = JSON.parse(new TextDecoder().decode(meta[1]?.body as Uint8Array));
    expect(payload.previewId).toBe(previewId);
    expect(payload.buildInfo).toEqual({ deploySource, createdAt: expect.any(String) });
    expect(JSON.stringify(payload)).not.toContain('fixture/private-repo');
    expect(JSON.stringify(payload)).not.toContain('spring-27');
    expect(payload).not.toHaveProperty('version');
    expect(payload).not.toHaveProperty('ossPrefix');
    const reserve = request.mock.calls.find(([url]) => String(url).endsWith('/reserve'))!;
    expect(JSON.parse(String(reserve[1]?.body)).buildInfo.gitTag).toBe('spring-27');
  });

  it('refuses to silently deploy a build project source root when dist is missing', async () => {
    await writeFile(path.join(dir, 'index.html'), 'source');
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { build: 'vite build' } }));
    await expect(runReleaseWorkflow(['deploy', '--project', 'demo'])).rejects.toThrow(/--build.*--dir/);
    expect(request).not.toHaveBeenCalled();
  });

  it('publishes only the generated dist on the first --build even when the source root contains index.html', async () => {
    const put = vi.fn(async () => new Response());
    await setup({}, put);
    await rm(path.join(dir, 'dist'), { recursive: true });
    await writeFile(path.join(dir, 'index.html'), 'source');
    await writeFile(path.join(dir, 'src.ts'), 'source code');
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { build: 'node build.cjs' } }));
    await writeFile(path.join(dir, 'build.cjs'),
      "const fs = require('node:fs'); fs.mkdirSync('dist'); fs.writeFileSync('dist/index.html', 'bundled');");
    await runReleaseWorkflow(['deploy', '--build', '--project', 'demo']);
    expect(put).toHaveBeenCalledTimes(2);
    const uploaded = request.mock.calls.filter(([, init]) => init?.method === 'PUT');
    expect(uploaded.map(([url]) => String(url)).sort()).toEqual(['https://cdn.test/index.html', 'https://cdn.test/meta.json']);
    expect(Buffer.from(uploaded.find(([url]) => String(url).endsWith('/index.html'))?.[1]?.body as Uint8Array).toString()).toBe('bundled');
  });

  it.each([{ buildId: 43 }, { project: 'other' }, { version: 99 }, { ossPrefix: 'fe-build/demo/4/' }])(
    'rejects signed URLs for a different reservation %j before sending any files', async overrides => {
      const put = vi.fn(async () => new Response());
      const events = await setup(overrides, put);
      await expect(runReleaseWorkflow(['deploy', 'dist', '--project', 'demo'])).rejects.toThrow(/上传.*不匹配/);
      expect(put).not.toHaveBeenCalled();
      expect(events.at(-1)).toContain('/42/fail');
    },
  );

  it('waits for in-flight uploads before marking a build as failed', async () => {
    const events = await setup({}, async pathname => {
      if (pathname.endsWith('.html')) return new Response('', { status: 400 });
      await new Promise(resolve => setTimeout(resolve, 25));
      events.push('finished');
      return new Response();
    });
    await expect(runReleaseWorkflow(['deploy', 'dist', '--project', 'demo'])).rejects.toThrow('index.html');
    expect(events.at(-2)).toBe('finished');
    expect(events.at(-1)).toContain('/42/fail');
  });

  it('signs the next batch just in time and omits hidden working files except .well-known', async () => {
    let uploaded = 0;
    const events = await setup({}, async () => { uploaded++; return new Response(); });
    await Promise.all(Array.from({ length: 200 }, (_, i) => writeFile(path.join(dir, 'dist', i + '.txt'), '')));
    for (const folder of ['.temp', '.well-known']) {
      await mkdir(path.join(dir, 'dist', folder));
      await writeFile(path.join(dir, 'dist', folder, 'demo'), '');
    }
    await runReleaseWorkflow(['deploy', 'dist', '--project', 'demo']);
    expect(uploaded).toBe(203);
    expect(events).toContain('/.well-known/demo');
    expect(events).not.toContain('/.temp/demo');
    const batches = events.flatMap((event, i) => event.endsWith('/upload-urls') ? [i] : []);
    expect(batches.length).toBeGreaterThan(1);
    expect(batches[1]).toBeGreaterThan(batches[0] + 1);
  });
});
