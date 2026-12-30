// @vitest-environment jsdom
import { afterEach, expect, it, vi } from 'vitest';
import { confirmRelease, deployFolder, prepareFolder, UnconfirmedRelease } from './browser-deploy';

function input(path: string, text = 'test') {
  return Object.defineProperty(new File([text], path.split('/').pop()!), 'webkitRelativePath', { value: 'dist/' + path });
}
const folder = () => prepareFolder([input('index.html'), input('assets/main.js'), input('config.json')]);
const ok = (data: unknown) => Response.json({ code: 0, data });

afterEach(() => vi.unstubAllGlobals());

it('keeps site paths, excludes private files and checks the entry before reserving', () => {
  const files = ['index.html', '.env', 'nested/.git/config', 'node_modules/bin', '.well-known/security.txt', 'assets/好.js'];
  const result = prepareFolder(files.map(name => input(name)));
  expect(result).toMatchObject({ name: 'dist', skipped: 3, bytes: 12 });
  expect(result.files.map(f => f.path)).toEqual(['index.html', '.well-known/security.txt', 'assets/好.js']);
  expect(() => prepareFolder([input('src/main.ts')])).toThrow('缺少入口');
  expect(() => prepareFolder([input('index.html'), input('index.html')])).toThrow('重复');
  expect(() => prepareFolder([input('meta.json')])).toThrow('meta.json');
  expect(prepareFolder([input('404.html')], '404.html').files).toHaveLength(1);
  const huge = Object.defineProperty(input('index.html'), 'size', { value: 51 * 1024 * 1024 });
  expect(() => prepareFolder([huge], 'index.html', true)).toThrow('50 MB');
});

function service(mode?: 'failure' | 'lost', previewId?: string) {
  const events: string[] = [];
  const requests = vi.fn(async (url: string, init: RequestInit) => {
    if (init.method === 'PUT') {
      events.push(url);
      return new Response('', { status: mode === 'failure' && url.endsWith('.js') ? 500 : 200 });
    }
    const action = url.split('/').pop()!;
    events.push(action);
    if (action === 'reserve') return ok({ id: 17, version: 3, project: 'demo', status: 'pending', previewId });
    if (action === 'upload-urls') {
      const { files } = JSON.parse(String(init.body));
      return ok({ buildId: 17, urls: files.map(({ path, contentType }: { path: string; contentType: string }) =>
        ({ path, url: 'https://storage.test/' + path, headers: { 'Content-Type': contentType } })) });
    }
    if (action === 'finalize' && mode === 'lost') {
      mode = undefined;
      throw new TypeError('network');
    }
    return ok({ id: 17, version: 3, project: 'demo', status: 'active', isCurrent: true, previewId });
  });
  vi.stubGlobal('fetch', requests);
  return { events, requests };
}

it('only sends the release credential to the API, signs batches and uploads a manifest', async () => {
  const { requests, events } = service();
  const progress = vi.fn();
  const files = [input('index.html'), ...Array.from({ length: 100 }, (_, i) => input('assets/' + i + '.mjs'))];
  await expect(deployFolder('demo', prepareFolder(files), 'release-key', progress)).resolves.toMatchObject({ version: 3 });
  expect(events.filter(e => e === 'upload-urls')).toHaveLength(2);
  expect(events.at(-1)).toBe('finalize');
  expect(events).toContain('https://storage.test/meta.json');
  expect(progress).toHaveBeenLastCalledWith(102, 102);
  for (const [url, init] of requests.mock.calls) {
    expect(init.credentials).toBe('omit');
    expect(init.redirect).toBe('error');
    const headers = new Headers(init.headers);
    expect(headers.get('Authorization')).toBe(init.method === 'PUT' ? null : 'Bearer release-key');
    if (url.endsWith('.mjs')) expect(headers.get('Content-Type')).toBe('application/javascript');
  }
});

it.each([undefined, 'abcdef1234567890abcdef12'])('uses only the public identity for manifest preview %s', async (previewId) => {
  const { requests } = service(undefined, previewId);
  await deployFolder('demo', prepareFolder([input('index.html')]), 'release-key', vi.fn(), 'Dawn');
  const file = requests.mock.calls.find(([url]) => url.endsWith('/meta.json'))![1].body as File;
  const source = await new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsText(file);
  });
  const metadata = JSON.parse(source);
  expect(metadata).toMatchObject({ project: 'demo', files: ['index.html'], ...(previewId ? { previewId } : { version: 3 }) });
  expect(metadata).not.toHaveProperty(previewId ? 'version' : 'previewId');
  expect(metadata.buildInfo).toEqual({ deploySource: 'console' });
  expect(source).not.toMatch(/release-key|Dawn|artifactDir/);
  expect(JSON.parse(String(requests.mock.calls[0][1].body)).buildInfo).toMatchObject({ artifactDir: 'dist', tag: 'Dawn', manifestRequired: true });
});

it('waits for pending PUTs before failure cleanup and skips the next group', async () => {
  const { requests, events } = service('failure');
  const handle = requests.getMockImplementation()!;
  const staged = new Set<string>();
  let resume!: () => void;
  const gate = new Promise<void>(resolve => { resume = resolve; });
  let failed!: () => void;
  const rejected = new Promise<void>(resolve => { failed = resolve; });
  requests.mockImplementation(async (url, init) => {
    const response = await handle(url, init);
    if (url.endsWith('/fail')) staged.clear();
    if (init.method === 'PUT') {
      if (!response.ok) failed();
      else {
        if (url.endsWith('/index.html')) await gate;
        staged.add(url);
      }
    }
    return response;
  });
  const files = prepareFolder(['index.html', 'bad.js', 'a.css', 'b.css', 'later.txt'].map(p => input(p)));
  const result = expect(deployFolder('demo', files, 'key', vi.fn())).rejects.toThrow('bad.js');
  await rejected;
  // Let the failed request propagate while index.html remains blocked.
  await new Promise(resolve => setTimeout(resolve, 0));
  const earlyCleanup = events.includes('fail');
  resume();
  await result;
  expect(earlyCleanup).toBe(false);
  expect(events.filter(e => e === 'fail')).toHaveLength(1);
  expect(events).not.toContain('https://storage.test/later.txt');
  expect(events).not.toContain('finalize');
  expect(staged.size).toBe(0);
});

it('reports an incomplete upload without making it current', async () => {
  const { events } = service('failure');
  await expect(deployFolder('demo', folder(), 'key', vi.fn())).rejects.toThrow('assets/main.js');
  expect(events.at(-1)).toBe('fail');
  expect(events).not.toContain('finalize');
});

it('sends the optional release tag with the reservation and validates it before writing', async () => {
  const { requests } = service();
  await expect(deployFolder('demo', folder(), 'key', vi.fn(), 'invalid label')).rejects.toThrow('标签');
  expect(requests).not.toHaveBeenCalled();
  await deployFolder('demo', folder(), 'key', vi.fn(), 'v4.2.0-beta.3');
  expect(JSON.parse(String(requests.mock.calls[0][1].body)).buildInfo.tag).toBe('v4.2.0-beta.3');
});

it('keeps the public release identity when finalization needs to be confirmed again', async () => {
  const { requests } = service('lost');
  const previewId = 'abcdef1234567890abcdef12';
  requests.mockResolvedValueOnce(ok({ id: 17, version: 3, project: 'demo', status: 'pending', previewId }));
  await expect(deployFolder('demo', folder(), 'key', vi.fn(), 'v4.2.0')).rejects.toMatchObject({
    buildId: 17, version: 3, versionLabel: 'v4.2.0', previewId, message: expect.stringContaining('v4.2.0'),
  });
});

it.each(['active', 'uploaded'].flatMap(status =>
  [undefined, null, 0, 1, 'false', 'true', status !== 'active'].map(isCurrent => ({ status, isCurrent })),
))('keeps $status with isCurrent=$isCurrent unconfirmed and retries only finalize', async ({ status, isCurrent }) => {
  const previewId = 'abcdef1234567890abcdef12';
  const { requests, events } = service(undefined, previewId);
  const handle = requests.getMockImplementation()!;
  let attempts = 0;
  requests.mockImplementation(async (url, init) => {
    const response = await handle(url, init);
    if (!url.endsWith('/finalize')) return response;
    attempts++;
    const current = attempts === 1 ? isCurrent : status === 'active';
    return ok({ id: 17, version: 3, project: 'demo', previewId, status, isCurrent: current });
  });
  const pending = await deployFolder('demo', folder(), 'key', vi.fn(), 'Dawn').catch((error: unknown) => error);
  if (!(pending instanceof UnconfirmedRelease)) throw new Error('Expected an unconfirmed release');
  expect(pending).toMatchObject({ buildId: 17, version: 3, previewId, versionLabel: 'Dawn' });
  const before = events.length;
  await expect(confirmRelease(pending.buildId, pending.version, 'key', 3, pending))
    .resolves.toMatchObject({ id: 17, version: 3, previewId, status, isCurrent: status === 'active' });
  expect(events.slice(before)).toEqual(['finalize']);
  expect(events.filter(action => action === 'reserve')).toHaveLength(1);
  expect(events).not.toContain('fail');
});

it('confirms the same version after losing the finalize response', async () => {
  const { events } = service('lost');
  await expect(deployFolder('demo', folder(), 'key', vi.fn())).rejects.toBeInstanceOf(UnconfirmedRelease);
  await expect(confirmRelease(17, 3, 'key', 3)).resolves.toMatchObject({ id: 17, version: 3 });
  expect(events.slice(-2)).toEqual(['finalize', 'finalize']);
  expect(events.filter(e => e === 'reserve')).toHaveLength(1);
  expect(events).not.toContain('fail');
});

it('uses the same request key after losing a reservation response', async () => {
  const { requests, events } = service();
  requests.mockRejectedValueOnce(new TypeError('network'));
  await expect(deployFolder('demo', folder(), 'key', vi.fn())).resolves.toMatchObject({ id: 17 });
  const reserves = requests.mock.calls.filter(([url]) => url.endsWith('/reserve'));
  expect(reserves).toHaveLength(2);
  expect(JSON.parse(String(reserves[0][1].body)).requestKey).toBe(JSON.parse(String(reserves[1][1].body)).requestKey);
  expect(events.filter(e => e === 'finalize')).toHaveLength(1);
});

it('fails before any upload if the server reserved a different project', async () => {
  const { requests, events } = service();
  requests.mockResolvedValueOnce(ok({ id: 11, project: 'different', version: 1, status: 'pending' }));
  await expect(deployFolder('demo', folder(), 'key', vi.fn())).rejects.toThrow('预留');
  expect(events).toEqual([]);
});

it('requires a staged, privately addressable reservation and never falls back on older gateways', async () => {
  const { requests } = service();
  const files = folder();
  const base = { id: 17, version: 3, project: 'demo', status: 'pending' };
  const preview = () => deployFolder('demo', files, 'key', vi.fn(), '', true);
  requests.mockResolvedValueOnce(new Response('', { status: 404 }))
    .mockResolvedValueOnce(ok({ ...base, activationModeSnapshot: 'stage' }))
    .mockResolvedValueOnce(ok({ ...base, activationModeSnapshot: 'immediate', previewId: 'a'.repeat(24) }));
  await expect(preview()).rejects.toThrow('升级网关');
  await expect(preview()).rejects.toThrow('仅预览');
  await expect(preview()).rejects.toThrow('仅预览');
  expect(requests.mock.calls.map(([url]) => url.split('/').pop())).toEqual(Array(3).fill('reserve-preview'));
  const keys = () => requests.mock.calls.filter(([url]) => url.includes('/reserve')).map(([, init]) => JSON.parse(String(init.body)).requestKey);
  expect(new Set(keys()).size).toBe(1);
  await deployFolder('demo', files, 'key', vi.fn());
  expect(new Set(keys()).size).toBe(2);
});

it('reconfirms a one-off preview without reserving a live build or uploading twice', async () => {
  const previewId = 'ab'.repeat(12);
  const staged = { id: 17, version: 3, project: 'demo', previewId, activationModeSnapshot: 'stage' };
  const { requests, events } = service('lost', previewId);
  requests.mockRejectedValueOnce(new TypeError('network')).mockResolvedValueOnce(ok({ ...staged, status: 'pending' }));
  await expect(deployFolder('demo', folder(), 'key', vi.fn(), '', true)).rejects.toBeInstanceOf(UnconfirmedRelease);
  requests.mockResolvedValueOnce(ok({ ...staged, status: 'uploaded', isCurrent: false }));
  await expect(confirmRelease(17, 3, 'key', 3, { previewId })).resolves.toMatchObject({ status: 'uploaded' });
  expect(requests.mock.calls.slice(0, 2).map(([url]) => url.split('/').pop())).toEqual(['reserve-preview', 'reserve-preview']);
  expect(requests.mock.calls[0][1].body).toEqual(requests.mock.calls[1][1].body);
  expect(events.filter(e => e === 'upload-urls')).toHaveLength(1);
  expect(events).not.toContain('reserve');
});

it('preserves the version ID and shows an actionable message on auth failure during re-confirmation', async () => {
  const { requests } = service();
  requests.mockResolvedValueOnce(Response.json({ code: 401 }, { status: 401 }));
  await expect(confirmRelease(17, 3, 'bad', 3)).rejects.toMatchObject({
    version: 3, buildId: 17, message: expect.stringContaining('发布密钥'),
  });
});

it('does not send a partial batch when the storage service returns duplicate paths', async () => {
  const { requests, events } = service();
  const signed = { path: 'index.html', url: 'https://storage.test/index.html', headers: {} };
  requests.mockResolvedValueOnce(ok({ id: 17, version: 3, project: 'demo', status: 'pending' }))
    .mockResolvedValueOnce(ok({ buildId: 17, urls: [signed, signed] }));
  await expect(deployFolder('demo', folder(), 'key', vi.fn())).rejects.toThrow('上传地址');
  expect(events).toEqual(['fail']);
});

it('distinguishes an incomplete artifact from a transient storage failure', async () => {
  const { requests } = service();
  requests.mockResolvedValueOnce(Response.json({ code: 409, data: { reason: 'artifact_mismatch' } }, { status: 409 }));
  await expect(confirmRelease(17, 3, 'key', 3)).rejects.toThrow('重新选择');
  requests.mockResolvedValueOnce(Response.json({ code: 409, data: null }, { status: 409 }));
  await expect(confirmRelease(17, 3, 'key', 3)).rejects.toBeInstanceOf(UnconfirmedRelease);
  expect(requests).toHaveBeenCalledTimes(2);
});

it('fills only missing or generic WebM types and preserves explicit audio metadata', async () => {
  const { requests } = service();
  const typed = (name: string, value: string) => Object.defineProperty(input(name), 'type', { value });
  const folder = prepareFolder([
    input('index.html'), input('movie.WEBM'), typed('mic.weba', 'application/octet-stream'),
    typed('clip.webm', 'binary/octet-stream; charset=binary'), typed('speech.webm', 'audio/webm; codecs=opus'),
    input('movie.webm.part'),
  ]);
  await deployFolder('demo', folder, 'release-key', vi.fn());
  const batch = requests.mock.calls.find(([url]) => url.endsWith('/upload-urls'))!;
  expect(JSON.parse(String(batch[1].body)).files.slice(1, -1).map((file: {contentType: string}) => file.contentType))
    .toEqual(['video/webm', 'audio/webm', 'video/webm', 'audio/webm; codecs=opus', 'application/octet-stream']);
});

it('sends the AVIF type when a browser omits it or provides a generic binary type', async () => {
  const { requests } = service();
  const binary = Object.defineProperty(input('cover.AVIF'), 'type', { value: 'application/octet-stream' });
  const legacy = Object.defineProperty(input('still.avif'), 'type', { value: 'binary/octet-stream' });
  const sequence = Object.defineProperty(input('movie.avif'), 'type', { value: 'image/avif-sequence' });
  const folder = prepareFolder([input('index.html'), input('assets/hero.avif'), binary, legacy, sequence, input('clip.avif.part')]);
  await deployFolder('demo', folder, 'release-key', vi.fn());
  const uploads = requests.mock.calls.filter(([, init]) => init.method === 'PUT');
  const type = (name: string) => new Headers(uploads.find(([url]) => url.endsWith('/' + name))?.[1].headers).get('Content-Type');
  expect(type('assets/hero.avif')).toBe('image/avif');
  expect(type('cover.AVIF')).toBe('image/avif');
  expect(type('still.avif')).toBe('image/avif');
  expect(type('movie.avif')).toBe('image/avif-sequence');
  expect(type('clip.avif.part')).toBe('application/octet-stream');
});

it.each([
  ['index.html', false],
  ['app/home.html', true],
] as const)('rejects an empty %s before any request', async (entry, local) => {
  const { requests } = service();
  const files = prepareFolder([
    input('app.js'), input(entry, ''),
  ], entry, local);
  expect(files.indexFile).toBe(entry);
  await expect(deployFolder('demo', files, 'key', vi.fn())).rejects.toThrow(
    entry + ' 是空文件，请重新构建并更换目录。',
  );
  expect(requests).not.toHaveBeenCalled();
});

it('uploads a zero-byte asset alongside a nonempty custom entry', async () => {
  const { requests, events } = service();
  const files = prepareFolder([input('app/home.html'), input('empty.txt', '')], 'app/home.html');
  await deployFolder('demo', files, 'key', vi.fn());
  const asset = requests.mock.calls.find(([url]) => url.endsWith('/empty.txt'));
  expect(asset?.[1]).toMatchObject({ method: 'PUT', body: { size: 0 } });
  expect(events.at(-1)).toBe('finalize');
});
