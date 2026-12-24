import { createHash } from 'node:crypto';
import { generateKeyPair, exportJWK, SignJWT } from 'jose';
import express from 'express';
import request from 'supertest';
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { idpFetch, loadOidc } from '../src/services/oidc-provider';
import { createOidcGateway } from '../src/routes/oidc';

vi.mock('node:dns/promises', () => ({ resolve4: async () => ['203.0.113.12', '127.0.0.1'] }));
vi.mock('../src/services/gate-brand-settings', () => ({ getGateBrand: async () => null }));
const issuer = 'https://identity.example.org';
const origin = 'https://sora-stg.example.org';
const clientId = 'test-client';
const config = {
  issuer,
  clientId,
  authorizationEndpoint: issuer + '/authorize',
  tokenEndpoint: issuer + '/token',
  jwksUri: issuer + '/keys',
  projects: {
    'sora-stg': { origins: [origin], groups: ['qa'] },
    'sora-pre': { origins: ['https://sora-pre.example.org'] },
  },
};
const secret = 'fixture-only-not-a-real-secret';
const callback = '/__hachime/sso/callback';
let keys: Awaited<ReturnType<typeof generateKeyPair>>, other: typeof keys;
beforeAll(async () => {
  keys = await generateKeyPair('RS256');
  other = await generateKeyPair('RS256');
});
const cookie = (r: request.Response, part: string) =>
  Array.from(r.headers['set-cookie'] as unknown as string[])
    .find((v) => v.startsWith(part + '='))!
    .split(';')[0];

function fixture(mode = 'good') {
  let requested: URL;
  const now = () => Math.floor(Date.now() / 1000);
  const provider = loadOidc(JSON.stringify(config), secret, async (url, opts) => {
    if (mode === 'unavailable') throw new Error('not for the browser');
    if (url === config.jwksUri)
      return Response.json({
        keys: [{ ...(await exportJWK(keys.publicKey)), kid: 'primary', alg: 'RS256', use: 'sig' }],
      });
    expect(url).toBe(config.tokenEndpoint);
    expect(opts.headers.authorization).toMatch(/^Basic /);
    expect(
      decodeURIComponent(Buffer.from(opts.headers.authorization.slice(6), 'base64').toString('utf8')),
    ).toBe(clientId + ':' + secret);
    const form = new URLSearchParams(String(opts.body));
    expect(form.get('grant_type')).toBe('authorization_code');
    expect(form.get('code')).toBe('single-use-code');
    expect(form.get('redirect_uri')).toBe(origin + callback);
    expect(createHash('sha256').update(form.get('code_verifier')!).digest('base64url')).toBe(
      requested.searchParams.get('code_challenge'),
    );
    const token = await new SignJWT({
      iss: mode === 'issuer' ? 'https://other.example.org' : issuer,
      sub: 'test-user',
      aud: mode === 'audience' ? 'other' : clientId,
      iat: now(),
      exp: now() + (mode === 'expired' ? -5 : 180),
      nonce: mode === 'nonce' ? 'wrong' : requested.searchParams.get('nonce'),
      groups: mode === 'groups' ? ['admin'] : mode === 'shape' ? 'qa' : ['qa'],
    })
      .setProtectedHeader({ alg: 'RS256', kid: 'primary' })
      .sign(mode === 'signature' ? other.privateKey : keys.privateKey);
    return Response.json({ token_type: 'bearer', access_token: 'never-return-this', id_token: token });
  })!;
  const app = express();
  app.set('trust proxy', 'loopback');
  const gateway = createOidcGateway(provider);
  app.use(gateway.callbacks);
  app.use(express.urlencoded({ extended: false }));
  let audience = 'current';
  let remapped = false;
  app.use((req, res, next) => {
    res.locals.gatewayTarget = { project: remapped ? 'public' : req.hostname.split('.')[0] };
    res.locals.gatewayAudience = audience;
    next();
  });
  app.use(gateway.guard);
  app.get('*', (_req, res) => res.set('Cache-Control', 'public, max-age=3600').send('protected content'));
  const headers = { Host: new URL(origin).host, 'X-Forwarded-Proto': 'https' };
  const post = (endpoint: string, from = origin) =>
    request(app).post(endpoint).set(headers).set('Origin', from).type('form');
  const read = (session = '', path = '/') => request(app).get(path).set(headers).set('Cookie', session);
  async function begin(returnTo = '/work/42') {
    const start = await post('/__hachime/sso/login').send({ returnTo }).expect(200);
    expect(start.text).not.toContain(secret);
    expect(start.headers['set-cookie'][0]).toContain('SameSite=None');
    const bound = cookie(start, '__Host-hachime_oidc_pending');
    requested = new URL(JSON.parse(start.text.match(/location\.replace\((.+)\)<\/script>/)![1]));
    expect(requested.origin + requested.pathname).toBe(config.authorizationEndpoint);
    for (const [key, value] of Object.entries({
      scope: 'openid',
      response_type: 'code',
      response_mode: 'form_post',
      code_challenge_method: 'S256',
      redirect_uri: origin + callback,
    })) {
      expect(requested.searchParams.get(key)).toBe(value);
    }
    expect(requested.searchParams.get('nonce')).toBeTruthy();
    const state = requested.searchParams.get('state');
    expect(state).toBeTruthy();
    return (input = { state }, binding = bound, from = issuer) =>
      post(callback, from)
        .set('Cookie', binding)
        .send({ code: 'single-use-code', ...input });
  }
  return {
    post,
    read,
    begin,
    remap: () => {
      remapped = true;
    },
    rotate: () => {
      audience = 'new';
    },
  };
}

describe('project OIDC with a simulated issuer', () => {
  it('uses server-only credentials, a bound form_post transaction, verified ID token and an opaque session', async () => {
    const { post, read, begin } = fixture();
    const gate = await read().set('Accept', 'text/html').expect(401);
    expect(gate.text).toContain('/__hachime/sso/login');
    expect(gate.text).not.toContain('protected content');
    expect(gate.headers['content-security-policy']).toContain("frame-ancestors 'none'");
    await read('', '/app.js').expect(401);
    await read('', '/api/v1/releases/runtime').expect(401);
    await read().set('Host', 'sora.example.org').expect(200);
    await read().set('Host', 'sora-stg.other.org').expect(403);
    await post('/__hachime/sso/login', 'https://other.example.org').send({}).expect(403);
    const finish = await begin();
    await finish({ state: 'other' }).expect(403);
    await finish(undefined, '').expect(403);
    await finish(undefined, undefined, 'https://other.example.org').expect(403);
    const result = await finish().expect(303);
    expect(result.headers.location).toBe(origin + '/work/42');
    expect(JSON.stringify(result.headers)).not.toMatch(/single-use-code|never-return-this|test-user/);
    await finish().expect(403);
    const session = cookie(result, '__Host-hachime_oidc');
    const page = await read(session).expect(200);
    expect(page.headers['cache-control']).toContain('no-store');
    await read(session).set('Host', 'sora-pre.example.org').expect(401);
    await read(session).set('Origin', 'https://sora.example.org').expect(403);
    await post('/__hachime/sso/logout', 'https://other.example.org')
      .set('Cookie', session)
      .send({})
      .expect(403);
    await post('/__hachime/sso/logout').set('Cookie', session).send({}).expect(303);
    await read(session).expect(401);
  });
  it.each(['signature', 'issuer', 'audience', 'nonce', 'expired', 'groups', 'shape', 'unavailable'])(
    'fails closed for %s',
    async (mode) => {
      const { begin, read } = fixture(mode);
      const finish = await begin();
      const result = await finish();
      expect(result.status).toBe(['groups', 'shape'].includes(mode) ? 403 : 503);
      expect(result.text).not.toMatch(/single-use-code|never-return-this|not for the browser|test-user/);
      expect(result.headers.location).toBeUndefined();
      await read().expect(401);
    },
  );
  it('never redirects off-site and expires the local session with the ID token', async () => {
    const { begin, read, rotate } = fixture();
    const finish = await begin('//other.example.org/bad');
    const result = await finish().expect(303);
    expect(result.headers.location).toBe(origin + '/');
    const value = cookie(result, '__Host-hachime_oidc');
    await read(value).expect(200);
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 181000);
    try {
      await read(value).expect(401);
    } finally {
      now.mockRestore();
    }
    rotate();
    await read(value).expect(401);
  });
  it('expires unfinished sign-ins and rejects private or mixed DNS answers before connection', async () => {
    await expect(
      idpFetch(issuer + '/keys', { body: undefined, headers: {}, method: 'GET', redirect: 'manual' }),
    ).rejects.toThrow('Invalid identity provider address');
    const { begin } = fixture();
    const finish = await begin();
    const clock = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 301000);
    try {
      await finish().expect(403);
    } finally {
      clock.mockRestore();
    }
  });
  it('does not silently unprotect a registered HTTPS origin after a domain reassignment', async () => {
    const { remap, read } = fixture();
    remap();
    await read().expect(403);
    await read().set('Host', 'SORA-STG.EXAMPLE.ORG:443').expect(403);
  });

  it('invalidates an existing browser session on gateway restart with unchanged policy', async () => {
    const before = fixture();
    const login = await before.begin();
    const session = cookie(await login().expect(303), '__Host-hachime_oidc');
    await before.read(session).expect(200);
    const after = fixture();
    await after.read(session).expect(401);
  });
  it('rejects unsafe providers, empty group policies and implicit activation', () => {
    for (const patch of [
      { issuer: 'http://localhost' },
      { tokenEndpoint: 'https://elsewhere.example.org/token' },
      { jwksUri: 'https://127.0.0.1/keys' },
      { projects: { sora: { origins: [origin], groups: [] } } },
      { projects: { sora: { origins: [origin + '/redirect'] } } },
    ]) {
      expect(() => loadOidc(JSON.stringify({ ...config, ...patch }), secret)).toThrow('HACHIME_OIDC_CONFIG');
    }
    expect(() => loadOidc(JSON.stringify(config), '')).toThrow('HACHIME_OIDC_CONFIG');
  });
});
