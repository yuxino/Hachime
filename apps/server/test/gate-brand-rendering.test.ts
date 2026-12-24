import { runInNewContext } from 'node:vm';
import { crc32, deflateSync } from 'node:zlib';
import { load } from 'cheerio';
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import {
  DEFAULT_GATE_BRAND as plain, gateCsp, normalizeGateBrand, renderBrandedGate,
} from '../src/services/gate-brand';
import routes from '../src/routes';
import { authGateService } from '../src/services/auth-gate.service';
import { getGateBrand } from '../src/services/gate-brand-settings';
import { projectRuntimeConfigService } from '../src/services/project-runtime-config.service';
import { releaseService } from '../src/services/release.service';
import { rolloutRequestService } from '../src/services/rollout-request.service';
import { scriptConfigService } from '../src/services/script-config.service';

const upstream = vi.hoisted(() => vi.fn());
vi.mock('../src/services/gate-brand-settings', () => ({ getGateBrand: vi.fn() }));
vi.mock('../src/utils/managed-release-http', () => ({ fetchManagedRelease: upstream }));
vi.mock('../src/config/database', () => ({ AppDataSource: {}, ensureDataSourceInitialized: vi.fn() }));
vi.mock('../src/config/env', () => ({ getEnvironment: () => ({
  nodeEnv: 'test', analyticsEnabled: true, adminOrigin: 'https://admin.example.com',
  releaseRootDomain: 'example.com', storage: { publicBaseUrl: 'https://storage.example.com' },
  authGate: { enabled: true, password: 'fixture-only', cookieSecret: 'x'.repeat(48) },
}) }));

const prefix = 'data:image/png;base64,';
function chunk(type: string, data: Buffer) {
  const buf = Buffer.alloc(data.length + 12);
  buf.writeUInt32BE(data.length);
  buf.write(type, 4);
  data.copy(buf, 8);
  buf.writeUInt32BE(crc32(buf.subarray(4, -4)), buf.length - 4);
  return buf;
}
function png(width = 1, height = 1, pixels = Buffer.from([0, 10, 20, 30, 255]), extra = Buffer.alloc(0)) {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8;
  ihdr[9] = 6;
  return Buffer.concat([
    Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', ihdr), extra,
    chunk('IDAT', deflateSync(pixels)), chunk('IEND', Buffer.alloc(0)),
  ]);
}
const logo = (image: Buffer) => prefix + image.toString('base64');
const cat = { ...plain, theme: 'cat' as const, layout: 'split' as const, accent: '#5b4bc4', title: '设计组', titleEn: 'Design & review' };
const nonce = 'Q1gJlAsjYMm2tz-2cnXsy8ev';

describe('gate branding validation', () => {
  it('normalizes a small static PNG and removes ancillary data before storage', () => {
    const metadata = chunk('tEXt', Buffer.from('Comment\x00private metadata'));
    const result = normalizeGateBrand({ ...cat, title: '   设计组  ', accent: '#5B4BC4', logo: logo(png(1, 1, undefined, metadata)) });
    expect(result).toEqual({ ...cat, logo: logo(png()) });
    expect(normalizeGateBrand(result)).toEqual(result);
    expect(normalizeGateBrand({ ...cat, title: '𠀀'.repeat(48), subtitleEn: 'a'.repeat(140) })).toBeTruthy();
    expect(normalizeGateBrand({ ...cat, logo: logo(png(512, 1, Buffer.alloc(2049))) })).toBeTruthy();
  });

  it('rejects invalid PNG chunks, lengths, checksums, dimensions, filters, compressed overflow and animation', () => {
    const broken = png();
    broken[20] ^= 1;
    for (const bad of [
      broken, png().subarray(0, -1), Buffer.concat([png(), Buffer.of(1)]), png(513), png(0),
      png(1, 513), png(1, 1, Buffer.alloc(1)), png(1, 1, Buffer.alloc(65536)),
      png(1, 1, Buffer.of(5, 10, 20, 30, 40)), png(1, 1, undefined, chunk('acTL', Buffer.alloc(8))),
      png(1, 1, undefined, chunk('tEXt', Buffer.alloc(32768))), png(1, 1, undefined, chunk('ABCD', Buffer.alloc(2))),
    ]) expect(() => normalizeGateBrand({ ...cat, logo: logo(bad) })).toThrow(/PNG/);
  });

  it('rejects markup, external resources, CSS, unsafe attributes and oversized localized fields', () => {
    for (const input of [
      null, {}, [], { ...cat, layout: 'free' }, { ...cat, theme: 'html' }, { ...cat, title: null },
      { ...cat, titleEn: '<b>Brand</b>' }, { ...cat, title: '𠀀'.repeat(49) }, { ...cat, subtitle: 'x'.repeat(141) },
      { ...cat, subtitleEn: 'text\ntext' }, { ...cat, title: '\u202eABC' }, { ...cat, accent: '#fff; display:none' },
      { ...cat, script: 'custom' }, { ...cat, styles: {} }, { ...cat, logo: 'https://example.com/logo.png' },
      { ...cat, logo: 'data:image/svg+xml;base64,PHN2Zy8+' }, { ...cat, logo: prefix + 'PHN2Zy8+' },
      { ...cat, logo: logo(png()) + ' ' },
    ]) expect(() => normalizeGateBrand(input)).toThrow();
    expect(() => renderBrandedGate({ ...cat, accent: '#000;clear:both' }, nonce)).toThrow();
    expect(() => gateCsp('bad" nonce')).toThrow();
  });

  it('renders only SVG icons without any icon fonts or emoji in either theme', () => {
    for (const brand of [plain, cat]) {
      const html = renderBrandedGate(brand, nonce);
      const $ = load(html);
      expect(html).not.toMatch(/\p{Extended_Pictographic}/u);
      expect($('.mark svg')).toHaveLength(1);
      expect($('button svg')).toHaveLength(3);
      expect($('script[src],img,link')).toHaveLength(0);
    }
  });

  it('limits the template to a single trusted style and script and localizes each blank field independently', () => {
    const html = renderBrandedGate({ ...cat, titleEn: '', subtitle: 'Q & A', logo: logo(png()) }, nonce);
    const $ = load(html);
    expect($('meta[name=referrer]').attr('content')).toBe('no-referrer');
    expect($('section').hasClass('split')).toBe(true);
    expect($('html').hasClass('cat')).toBe(true);
    expect($('h1 [lang="en"]').text()).toBe('Access verification');
    expect($('header p [lang="zh-CN"]').text()).toBe('Q & A');
    expect($('img').attr('src')).toBe(logo(png()));
    expect($('script,style')).toHaveLength(2);
    expect($('script,style').toArray().every(el => $(el).attr('nonce') === nonce)).toBe(true);
    expect($('[style],script[src],iframe,link')).toHaveLength(0);
    expect(gateCsp(nonce)).toContain("form-action 'none'");
    expect(gateCsp(nonce)).not.toContain('unsafe-inline');
  });
});

// Exercise the actual generated client script with deterministic DOM, transport
// and navigation stubs. Neither a browser login nor a live identity provider is used.
function runClient(auth: 'password' | 'sso' = 'password', query = '') {
  const $ = load(renderBrandedGate(cat, nonce, auth));
  const nodes = new Map<string, any>();
  $('[id]').each((_i, el) => {
    const node = {
      value: '', type: $(el).attr('type'), textContent: $(el).text(),
      children: $(el).children().toArray().map(child => ({ textContent: $(child).text() })),
      listeners: {} as Record<string, (...args: any[]) => unknown>,
      addEventListener(key: string, fn: (...args: any[]) => unknown) { this.listeners[key] = fn; },
      setAttribute: vi.fn(), focus: vi.fn(), select: vi.fn(), prepend: vi.fn(),
      firstElementChild: { cloneNode: () => ({}) },
    };
    nodes.set($(el).attr('id')!, node);
  });
  const location = {
    origin: 'https://site.example.com', pathname: '/work/draft', search: query, hash: '#draft',
    href: 'https://site.example.com/work/draft' + query + '#draft', replace: vi.fn(), reload: vi.fn(),
  };
  const fetch = vi.fn();
  runInNewContext($('script').text(), {
    navigator: { language: 'en-GB' }, location, localStorage: { getItem: vi.fn(), setItem: vi.fn() },
    document: { getElementById: (id: string) => nodes.get(id), documentElement: {} },
    fetch, URLSearchParams, URL, AbortController, setTimeout, clearTimeout,
  });
  return { $, nodes, location, fetch, submit: () => nodes.get('gate').listeners.submit({ preventDefault: vi.fn() }) };
}
const ok = (data: object) => ({ ok: true, status: 200, json: async () => ({ code: 0, data }) });

describe('gate interactions', () => {
  it('switches language on the same page and localizes validation and rate-limit errors', async () => {
    const { nodes, fetch, submit } = runClient();
    await submit();
    expect(nodes.get('status').textContent).toBe('Enter your passcode.');
    expect(fetch).not.toHaveBeenCalled();
    nodes.get('password').value = 'demo';
    fetch.mockResolvedValueOnce({ ok: false, status: 401 });
    await submit();
    expect(nodes.get('status').textContent).toContain('Incorrect passcode');
    nodes.get('lang').listeners.click();
    expect(nodes.get('status').textContent).toContain('口令不正确');
    fetch.mockResolvedValueOnce({ ok: false, status: 429 });
    await submit();
    expect(nodes.get('status').textContent).toContain('尝试次数过多');
    expect(nodes.get('submit').disabled).toBe(false);
  });

  it('requires a confirmed server session, never sends the URL and rejects off-origin navigation', async () => {
    const { nodes, fetch, location, submit } = runClient('password', '?redirect=https://other.example.com/private');
    nodes.get('password').value = 'demo';
    fetch.mockResolvedValueOnce(ok({ granted: true })).mockResolvedValueOnce({ status: 401 });
    await submit();
    expect(nodes.get('status').textContent).toContain('Allow cookies');
    expect(location.reload).not.toHaveBeenCalled();
    fetch.mockResolvedValueOnce(ok({ granted: true })).mockResolvedValueOnce(ok({ authenticated: true }));
    await submit();
    expect(fetch.mock.calls.map(([url]) => url)).toEqual([
      '/api/v1/auth/verify', '/api/v1/auth/session', '/api/v1/auth/verify', '/api/v1/auth/session',
    ]);
    expect(fetch.mock.calls[0][1]).toMatchObject({
      method: 'POST', body: JSON.stringify({ password: 'demo' }), cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer',
    });
    expect(location.replace).not.toHaveBeenCalled();
    expect(location.reload).toHaveBeenCalledOnce();
    expect(nodes.get('password').value).toBe('');
  });

  it('retains explicit same-origin redirects only after confirmation', async () => {
    const { fetch, location, nodes, submit } = runClient('password', '?redirect=%2Fsettings');
    nodes.get('password').value = 'demo';
    fetch.mockResolvedValueOnce(ok({ granted: true })).mockResolvedValueOnce(ok({ authenticated: true }));
    await submit();
    expect(location.replace).toHaveBeenCalledWith('https://site.example.com/settings');
  });

  it('offers only the same-origin POST and returns to the path without a query or fragment in SSO mode', () => {
    const { $, nodes, fetch } = runClient('sso', '?private=ignored');
    expect($('meta[name=referrer]').attr('content')).toBe('same-origin');
    expect($('form')).toHaveLength(1);
    expect($('form').attr('method')).toBe('post');
    expect($('form').attr('action')).toBe('/__hachime/sso/login');
    expect($('form button[type=submit]')).toHaveLength(1);
    expect($('input[type=password]')).toHaveLength(0);
    expect($('input[name=returnTo]').attr('type')).toBe('hidden');
    expect(nodes.get('returnTo').value).toBe('/work/draft');
    expect($('script').text()).not.toContain('/auth/verify');
    expect(gateCsp(nonce, 'sso')).toContain("form-action 'self'");
    expect(fetch).not.toHaveBeenCalled();
  });
});

describe('server gate selection', () => {
  function loadGate() {
    const app = express();
    app.use((_req, res, next) => { res.locals.gatewayTarget = { project: 'sora' }; next(); });
    app.use(routes);
    return request(app).get('/draft?private=keep-this-out-of-the-html').set('Host', 'sora.example.com').set('Accept', 'text/html');
  }

  beforeEach(() => {
    vi.restoreAllMocks();
    upstream.mockReset();
    vi.mocked(getGateBrand).mockReset();
    vi.spyOn(authGateService, 'hasAuthCookie').mockReturnValue(false);
    vi.spyOn(projectRuntimeConfigService, 'getResolvedConfig').mockImplementation(async project => ({
      routingMode: 'history', indexFile: 'index.html', assetPrefixes: [],
      accessPolicy: project === 'auth' ? 'public' : 'passcode',
      displayName: null, description: null,
    }));
    vi.spyOn(rolloutRequestService, 'select');
    vi.spyOn(scriptConfigService, 'getEnabledProjectScripts').mockResolvedValue([]);
    vi.spyOn(releaseService, 'getRuntimeConfig').mockResolvedValue({
      project: 'auth', version: 1, indexUrl: 'https://storage.example.com/auth/index.html',
    } as never);
  });

  it('uses a project override before a legacy auth app and binds a unique CSP to each response', async () => {
    vi.mocked(getGateBrand).mockResolvedValue(cat);
    const first = await loadGate().expect(401);
    const second = await loadGate().expect(401);
    expect(getGateBrand).toHaveBeenCalledWith('sora');
    expect(releaseService.getRuntimeConfig).not.toHaveBeenCalled();
    expect(rolloutRequestService.select).not.toHaveBeenCalled();
    expect(upstream).not.toHaveBeenCalled();
    const token = load(first.text)('script').attr('nonce')!;
    expect(token).toMatch(/^[a-zA-Z0-9_-]{24}$/);
    expect(first.headers['content-security-policy']).toEqual(gateCsp(token));
    expect(second.headers['content-security-policy']).not.toEqual(first.headers['content-security-policy']);
    expect(first.headers['cache-control']).toContain('no-store');
    expect(first.headers['x-robots-tag']).toContain('noindex');
    expect(first.headers['referrer-policy']).toBe('no-referrer');
    expect(first.text).toContain('设计组');
    expect(first.text).not.toMatch(/mofu-analytics|keep-this-out-of-the-html|fixture-only|storage\.example/);
  });

  it('retains the legacy auth app only when settings explicitly return null', async () => {
    vi.mocked(getGateBrand).mockResolvedValue(null);
    upstream.mockResolvedValue({ data: '<html><body>Legacy login</body></html>' });
    const custom = await loadGate().expect(401);
    expect(custom.text).toContain('Legacy login');
    expect(custom.text).toContain('mofu:authRedirect');
    expect(custom.text).not.toContain('mofu-analytics');
    expect(custom.headers['content-security-policy']).toBeUndefined();
    vi.mocked(getGateBrand).mockRejectedValue(new Error('unavailable'));
    const fallback = await loadGate().expect(401);
    expect(fallback.text).toContain('Access verification');
    expect(fallback.text).not.toContain('Legacy login');
    expect(upstream).toHaveBeenCalledTimes(1);
  });
});
