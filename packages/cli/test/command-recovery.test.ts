import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AccessPolicyFlag } from '../src/types.js';
import { printCliHelp } from '../src/commands.js';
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

it('rejects access flags on commands that cannot apply them', () => {
  for (const command of ['release', 'reserve', 'fail-pending']) {
    expect(() => parseArgs([command, '--pass', 'offline'])).toThrow('--pass');
    expect(() => parseArgs([command, '--passcode'])).toThrow('--pass');
  }
});

it('keeps --preview exclusive to deploy without project-wide side effects', () => {
  expect(parseArgs(['deploy', '--preview', '--build'])).toMatchObject({ preview: true, build: true });
  for (const options of [
    ['release'], ['reserve'], ['fail-pending'], ['rollback', 'demo'],
    ['deploy', '--pass'], ['deploy', '--pass', 'off'], ['deploy', '--passcode'], ['deploy', '--admin-token'],
  ]) expect(() => parseArgs([...options, '--preview'])).toThrow();
  expect(() => parseArgs(['deploy', '--preview', '--pass', 'offline'])).toThrow('--pass');
});

it('does not publish when a project configuration cannot be parsed', async () => {
  await writeFile(path.join(dir, '.hachime.json'), '{"project":');
  await expect(runReleaseWorkflow(['rm', '--force'])).rejects.toThrow('.hachime.json');
  expect(request).not.toHaveBeenCalled();
});

it.each(['active', 'uploaded'])('preserves a pending confirmation until the %s receipt is verified', async status => {
  // Version 1 exposes booleans and arrays that Number() would otherwise accept.
  const receipt = { ...live, version: 1, status, isCurrent: status === 'active' };
  const state = {
    apiBaseUrl: base, project: 'demo', phase: 'finalize-attempted',
    reservedBuild: { ...receipt, status: 'pending', isCurrent: false },
    buildInfo: { project: 'demo' }, finalizePayload: { buildInfo: { fileCount: 1 } },
  };
  const saved = JSON.stringify(state);
  await writeFile(statePath, saved);
  const retry = () => runReleaseWorkflow(['deploy', 'dist', '--project', 'demo']);
  const invalid = [
    null, { ...receipt, project: 'other' }, { ...receipt, status: 'failed' },
    ...[undefined, 41, [42]].map(id => ({ ...receipt, id })),
    ...[undefined, 2, [1], true, '01', '1e0'].map(version => ({ ...receipt, version })),
    ...[undefined, null, 0, 1, 'false', 'true', !receipt.isCurrent].map(isCurrent => ({ ...receipt, isCurrent })),
  ];
  for (const bad of invalid) {
    request.mockResolvedValueOnce(result(bad));
    await expect(retry()).rejects.toThrow('.release-build.json');
    expect(await readFile(statePath, 'utf8')).toBe(saved);
  }
  request.mockResolvedValueOnce(result({ ...receipt, id: '42', version: '1' }));
  await retry();
  await expect(readFile(statePath)).rejects.toMatchObject({ code: 'ENOENT' });
  expect(request).toHaveBeenCalledTimes(invalid.length + 1);
  for (const [url, init] of request.mock.calls) {
    expect(url).toBe(base + '/releases/builds/42/finalize');
    expect(JSON.parse(String(init?.body))).toEqual(state.finalizePayload);
  }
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
  async function setup(overrides: object, put: Put, labels: {
    previewId?: string; versionUrl?: string; activationModeSnapshot?: string;
  } = {}) {
    for (const key of ['OSS_ACCESS_KEY_ID', 'OSS_ACCESS_KEY_SECRET', 'OSS_REGION', 'OSS_BUCKET']) vi.stubEnv(key, '');
    await mkdir(path.join(dir, 'dist'));
    await writeFile(path.join(dir, 'dist', 'index.html'), '<p>Hi!</p>');
    const events: string[] = [];
    request.mockImplementation(async (url, init) => {
      const pathname = new URL(String(url)).pathname;
      events.push(pathname);
      if (pathname.endsWith('/reserve') || pathname.endsWith('/reserve-preview')) return result({ ...reservation, ...labels });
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
      if (pathname.endsWith('/finalize')) return result({
        ...live, ...labels, ...(labels.activationModeSnapshot === 'stage' && { status: 'uploaded', isCurrent: false }),
      });
      throw new Error('Unexpected URL ' + pathname);
    });
    return events;
  }

  const previewArgs = ['deploy', 'dist', '--project', 'demo', '--preview'];
  const previewId = 'abc123'.repeat(4);
  const staged = { activationModeSnapshot: 'stage', previewId, versionUrl: 'https://pv-' + previewId + '.test' };

  it('uploads a preview with just the release key and no access grants or project mutations', async () => {
    vi.stubEnv('HACHIME_ADMIN_TOKEN', '');
    const events = await setup({}, async () => new Response(), staged);
    await runReleaseWorkflow(previewArgs);
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).not.toHaveProperty('expectedPreviewId');
    // Both PUTs run concurrently, between signing and confirmation.
    expect([...events.slice(0, 3), ...events.slice(3, 5).sort(), ...events.slice(5)]).toEqual([
      '/api/v1/releases/builds/reserve-preview', '/readyz', '/api/v1/releases/builds/42/upload-urls',
      '/index.html', '/meta.json', '/api/v1/releases/builds/42/finalize',
    ]);
    const logs = vi.mocked(console.log).mock.calls.flat().join('\n');
    expect(logs).toContain('候选版本已就绪');
    expect(logs).toContain(staged.versionUrl);
    expect(logs).toContain('预览地址需要授权');
    expect(logs).not.toMatch(/版本已上线|publisher/);
    await expect(readFile(statePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it.each([
    { activationModeSnapshot: 'immediate' }, { activationModeSnapshot: undefined },
    { previewId: null }, { previewId: 'bad' }, { status: undefined }, { status: 'unexpected' },
  ])('refuses a preview with an invalid reservation %j before uploading', async invalid => {
    await setup({}, async () => new Response());
    request.mockResolvedValueOnce(result({ ...reservation, ...staged, ...invalid }));
    await expect(runReleaseWorkflow(previewArgs)).rejects.toThrow();
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0]).toBe(base + '/releases/builds/reserve-preview');
    await expect(readFile(statePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('never retries a preview as a normal deployment on an older gateway', async () => {
    await setup({}, async () => new Response());
    request.mockResolvedValueOnce(new Response(null, { status: 404 }));
    await expect(runReleaseWorkflow(previewArgs)).rejects.toThrow(/升级网关/);
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0]).toBe(base + '/releases/builds/reserve-preview');
  });

  it.each([
    ['', 'offline'], ['', 'on'], ['offline', 'off'], ['on', ''], ['off', 'on'],
  ])('keeps the original access choice across a lost confirmation (%s to %s)', async (first, changed) => {
    await setup({}, async () => new Response());
    const upload = request.getMockImplementation()!;
    request.mockImplementation(async (url, init) => {
      if (String(url).endsWith('/finalize')) return new Response(null, { status: 503 });
      if (String(url).endsWith('/runtime-settings')) return result({});
      return upload(url, init);
    });
    const deploy = (mode: string) => runReleaseWorkflow(['deploy', 'dist', '--project', 'demo',
      ...(mode ? ['--pass', mode] : [])]);
    await expect(deploy(first)).rejects.toThrow('尚未确认');
    const saved = await readFile(statePath, 'utf8');
    request.mockReset().mockImplementation(async url =>
      result(String(url).endsWith('/finalize') ? { ...live, canGuardAccessByBuild: true } : {}));
    await expect(deploy(changed)).rejects.toThrow('--pass');
    if (first) {
      await expect(runReleaseWorkflow(['release', '--project', 'demo'])).rejects.toThrow('--pass');
    }
    if (first === 'off') {
      await expect(runReleaseWorkflow(['fail-pending', '--project', 'demo'])).rejects.toThrow('--pass');
    }
    expect(request).not.toHaveBeenCalled();
    expect(await readFile(statePath, 'utf8')).toBe(saved);

    await deploy(first);
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      base + '/releases/builds/42/finalize', ...(first === 'off' ? [project + '/runtime-settings'] : []),
    ]);
    await expect(readFile(statePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('retains preview mode after an interrupted confirmation and skips an already uploaded retry', async () => {
    const events = await setup({}, async () => new Response(), staged);
    const handle = request.getMockImplementation()!;
    request.mockImplementation(async (url, init) => String(url).endsWith('/finalize')
      ? new Response(null, { status: 503 }) : handle(url, init));
    await expect(runReleaseWorkflow(previewArgs)).rejects.toThrow('尚未确认');
    const saved = JSON.parse(await readFile(statePath, 'utf8'));
    expect(saved).toMatchObject({ previewOnly: true, phase: 'finalize-attempted', reservedBuild: staged });
    expect(events.filter(url => url.endsWith('reserve-preview'))).toHaveLength(1);
    request.mockReset().mockResolvedValueOnce(result({ ...reservation, ...staged, status: 'uploaded' }));
    await runReleaseWorkflow(previewArgs);
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0]).toBe(base + '/releases/builds/reserve-preview');
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).toMatchObject({
      requestKey: saved.requestKey, expectedPreviewId: staged.previewId,
    });
    await expect(readFile(statePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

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

  it.each([false, true])('passes the correct asset base to npm without deployment or runner credentials (preview: %s)', async preview => {
    await setup({}, async () => new Response(), preview ? staged : {});
    const privateNames = ['HACHIME_RELEASE_TOKEN', 'HACHIME_ADMIN_TOKEN', 'MOFU_RELEASE_TOKEN', 'MOFU_ADMIN_TOKEN',
      'HACHIME_CONFIG_PATH', 'GITHUB_TOKEN', 'CI_JOB_TOKEN', 'AWS_SECRET_ACCESS_KEY', 'NPM_TOKEN', 'VITE_ADMIN_TOKEN',
      'OSS_SECURITY_TOKEN', 'SERVICE_PASSWORD'];
    for (const name of privateNames.slice(5)) vi.stubEnv(name, 'dummy');
    vi.stubEnv('MOFU_RELEASE_TOKEN', 'dummy');
    vi.stubEnv('MOFU_ADMIN_TOKEN', 'dummy');
    vi.stubEnv('VITE_PUBLIC_API', 'https://public.test');
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { build: 'node build.cjs' } }));
    await writeFile(path.join(dir, 'build.cjs'), `
      const { BUILD_VERSION, BUILD_PUBLIC_BASE_URL, RELEASE_PROJECT, VITE_PUBLIC_API } = process.env;
      require('node:fs').writeFileSync('build-observed.json', JSON.stringify({
        BUILD_VERSION, BUILD_PUBLIC_BASE_URL, RELEASE_PROJECT, VITE_PUBLIC_API,
        leaked: ${JSON.stringify(privateNames)}.filter(key => key in process.env),
      }));`);
    await runReleaseWorkflow(['deploy', '--build', '--project', 'demo', ...(preview ? ['--preview'] : [])]);
    expect(JSON.parse(await readFile(path.join(dir, 'build-observed.json'), 'utf8'))).toEqual({
      RELEASE_PROJECT: 'demo', BUILD_VERSION: '3', BUILD_PUBLIC_BASE_URL: preview ? '/' : 'https://cdn.test/fe-build/demo/3',
      VITE_PUBLIC_API: 'https://public.test', leaked: [],
    });
  });

  it('explains when --pass affects the current live project', () => {
    printCliHelp();
    expect(console.log).toHaveBeenCalledWith(expect.stringMatching(/on.*offline.*确认前.*整个项目.*off.*上线后/));
  });

  it.each([false, true])('uploads only generated dist on first --build with a root index.html (preview: %s)', async preview => {
    const put = vi.fn(async () => new Response());
    const events = await setup({}, put, preview ? staged : {});
    await rm(path.join(dir, 'dist'), { recursive: true });
    await writeFile(path.join(dir, 'index.html'), 'source');
    await writeFile(path.join(dir, 'src.ts'), 'source code');
    await writeFile(path.join(dir, 'package.json'), JSON.stringify({ scripts: { build: 'node build.cjs' } }));
    await writeFile(path.join(dir, 'build.cjs'),
      "const fs = require('node:fs'); fs.mkdirSync('dist'); fs.writeFileSync('dist/index.html', 'bundled');");
    await runReleaseWorkflow(['deploy', '--build', '--project', 'demo', ...(preview ? ['--preview'] : [])]);
    expect(events.filter(url => url.includes('/reserve'))).toEqual([
      '/api/v1/releases/builds/' + (preview ? 'reserve-preview' : 'reserve'),
    ]);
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

describe('release recovery on another CLI invocation', () => {
  const reservation = {
    ...live, previewId: '1234'.repeat(6), status: 'pending', isCurrent: false,
    ossPrefix: 'fe-build/demo/3/', publicUrl: 'https://cdn.test/fe-build/demo/3/', ossBucket: 'local', ossRegion: 'local',
  };
  const start = async () => {
    request.mockResolvedValueOnce(result(reservation));
    await runReleaseWorkflow(['reserve', '--project', 'demo']);
    const first = JSON.parse(String(request.mock.calls[0][1]?.body)).requestKey;
    request.mockReset();
    return first;
  };

  it('rechecks an existing reservation before uploading or changing the live access policy', async () => {
    const key = await start();
    request.mockResolvedValueOnce(result({ ...reservation, ...live }));
    await runReleaseWorkflow(['deploy', 'dist', '--project', 'demo', '--pass', 'off']);
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0]).toBe(base + '/releases/builds/reserve');
    expect(JSON.parse(String(request.mock.calls[0][1]?.body)).requestKey).toBe(key);
    expect(JSON.parse(String(request.mock.calls[0][1]?.body))).not.toHaveProperty('expectedPreviewId');
    await expect(readFile(statePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('does not trust a stale reservation with a reused numeric id but different external identity', async () => {
    await start();
    const stale = await readFile(statePath, 'utf8');
    request.mockResolvedValueOnce(result({ ...reservation, previewId: 'abcd'.repeat(6) }));
    await expect(runReleaseWorkflow(['deploy', 'dist', '--project', 'demo'])).rejects.toThrow('不符');
    expect(request).toHaveBeenCalledOnce();
    expect(await readFile(statePath, 'utf8')).toBe(stale);
  });

  const saveConfirmation = async (finalizePass?: AccessPolicyFlag) => {
    await start();
    const old = JSON.parse(await readFile(statePath, 'utf8'));
    await writeFile(statePath, JSON.stringify({ ...old,
      phase: 'finalize-attempted', finalizePass, finalizePayload: { buildInfo: { fileCount: 1 } },
    }));
  };

  it.each(['deploy', 'fail-pending'])('only recovers the saved preview after project deletion via %s', async command => {
    const requestKey = await start();
    const old = JSON.parse(await readFile(statePath, 'utf8'));
    const state = { ...old, previewOnly: true, reservedBuild: { ...reservation, activationModeSnapshot: 'stage' } };
    await writeFile(statePath, JSON.stringify(state));
    request.mockResolvedValueOnce(Response.json({ code: 409, message: '预览已删除' }, { status: 409 }));
    const args = command === 'deploy' ? ['deploy', 'dist', '--preview'] : ['fail-pending'];
    await expect(runReleaseWorkflow([...args, '--project', 'demo'])).rejects.toThrow('409');
    expect(request).toHaveBeenCalledOnce();
    expect(request.mock.calls[0][0]).toBe(base + '/releases/builds/reserve-preview');
    const body = JSON.parse(String(request.mock.calls[0][1]?.body));
    expect(body).toMatchObject({ requestKey, expectedPreviewId: reservation.previewId });
    expect(body.buildInfo).not.toHaveProperty('expectedPreviewId');
    expect(JSON.parse(await readFile(statePath, 'utf8'))).toEqual(state);
  });

  it('keeps preview intent and verifies the original identity when retrying a lost confirmation', async () => {
    await saveConfirmation();
    const args = ['deploy', 'dist', '--project', 'demo'];
    await expect(runReleaseWorkflow([...args, '--preview'])).rejects.toThrow('--preview');
    const staged = { ...reservation, activationModeSnapshot: 'stage' };
    const state = { ...JSON.parse(await readFile(statePath, 'utf8')), previewOnly: true, reservedBuild: staged };
    await writeFile(statePath, JSON.stringify(state));
    await expect(runReleaseWorkflow(args)).rejects.toThrow('--preview');
    expect(request).not.toHaveBeenCalled();

    request.mockResolvedValueOnce(result({ ...staged, previewId: 'abcd'.repeat(6) }));
    await expect(runReleaseWorkflow([...args, '--preview'])).rejects.toThrow('不符');
    expect(JSON.parse(await readFile(statePath, 'utf8'))).toEqual(state);
    request.mockResolvedValueOnce(result(staged)).mockResolvedValueOnce(result({ ...staged, status: 'uploaded' }));
    await runReleaseWorkflow([...args, '--preview']);
    expect(request.mock.calls.map(([url]) => url)).toEqual([
      base + '/releases/builds/reserve-preview', base + '/releases/builds/reserve-preview',
      base + '/releases/builds/42/finalize',
    ]);
    expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toMatchObject({
      requestKey: state.requestKey, expectedPreviewId: staged.previewId,
    });
    expect(JSON.parse(String(request.mock.calls[2][1]?.body))).toEqual(state.finalizePayload);
    await expect(readFile(statePath)).rejects.toMatchObject({ code: 'ENOENT' });
  });

  it('requires explicit policy changes to be separate for legacy confirmation files', async () => {
    await saveConfirmation();
    const saved = await readFile(statePath, 'utf8');
    for (const mode of ['on', 'offline', 'off']) {
      await expect(runReleaseWorkflow(['deploy', 'dist', '--project', 'demo', '--pass', mode]))
        .rejects.toThrow(/旧版.*--pass/);
    }
    expect(request).not.toHaveBeenCalled();
    expect(await readFile(statePath, 'utf8')).toBe(saved);
  });

  it.each(['uploaded', 'legacy', 'current'])('only removes protection on a verified current build (%s)', async scenario => {
    await saveConfirmation('off');
    request.mockResolvedValueOnce(result({
      ...reservation, ...live, canGuardAccessByBuild: scenario !== 'legacy',
      ...(scenario === 'uploaded' ? { status: 'uploaded', isCurrent: false } : {}),
    })).mockResolvedValueOnce(result({ accessPolicy: 'public' }));
    if (scenario === 'legacy') {
      await expect(runReleaseWorkflow(['deploy', 'dist', '--project', 'demo', '--pass', 'off']))
        .rejects.toThrow(/升级|手动/);
    } else {
      await runReleaseWorkflow(['deploy', 'dist', '--project', 'demo', '--pass', 'off']);
    }
    if (scenario === 'current') {
      expect(request.mock.calls[1][0]).toBe(project + '/runtime-settings');
      expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({ accessPolicy: 'public', expectedCurrentBuildId: 42 });
    }
    expect(request.mock.calls).toHaveLength(scenario === 'current' ? 2 : 1);
  });

  it('restores the same reservation for re-upload only after a definite integrity refusal', async () => {
    await saveConfirmation();
    request.mockResolvedValueOnce(Response.json({ code: 409, message: '入口缺失', data: { reason: 'artifact_mismatch' } }, { status: 409 }));
    await expect(runReleaseWorkflow(['deploy', 'dist', '--project', 'demo'])).rejects.toThrow(/入口缺失.*重新上传/);
    const state = JSON.parse(await readFile(statePath, 'utf8'));
    expect(state).toMatchObject({ phase: 'reserved', reservedBuild: reservation });
    expect(state.finalizePayload).toBeUndefined();
    expect(request.mock.calls).toHaveLength(1);
  });
});
