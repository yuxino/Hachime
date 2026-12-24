import * as oidc from 'openid-client';
import { resolve4 } from 'node:dns/promises';
import { request } from 'node:https';
import { BlockList, isIP } from 'node:net';

type Policy = { origins: string[]; groups?: string[] };
const excluded = new BlockList();
for (const block of [
  '0.0.0.0/8',
  '10.0.0.0/8',
  '100.64.0.0/10',
  '127.0.0.0/8',
  '169.254.0.0/16',
  '172.16.0.0/12',
  '192.0.0.0/24',
  '192.0.2.0/24',
  '192.88.99.0/24',
  '192.168.0.0/16',
  '198.18.0.0/15',
  '198.51.100.0/24',
  '203.0.113.0/24',
  '224.0.0.0/3',
]) {
  const [ip, n] = block.split('/');
  excluded.addSubnet(ip, Number(n));
}

// Only server-configured endpoints are used. Pin the resolved public IPv4
// for this request while retaining hostname verification and SNI for TLS.
export const idpFetch: oidc.CustomFetch = async (url, opts) => {
  const target = new URL(url);
  const ips = await resolve4(target.hostname);
  if (!ips.length || ips.some((ip) => isIP(ip) !== 4 || excluded.check(ip)))
    throw new Error('Invalid identity provider address');
  const input = opts.body == null ? undefined : String(opts.body);
  return new Promise<Response>((resolve, reject) => {
    const req = request(
      {
        hostname: ips[0],
        servername: target.hostname,
        port: 443,
        agent: false,
        path: target.pathname,
        headers: { ...opts.headers, host: target.host },
        method: opts.method,
        signal: opts.signal,
      },
      (res) => {
        const chunks: Buffer[] = [];
        let total = 0;
        res.on('error', reject);
        if (res.statusCode !== 200) {
          res.destroy();
          reject(new Error('IdP request denied'));
          return;
        }
        res.on('data', (bytes: Buffer) => {
          total += bytes.length;
          if (total > 262144) {
            res.destroy();
            reject(new Error('IdP response too large'));
            return;
          }
          chunks.push(bytes);
        });
        res.on('end', () =>
          resolve(
            new Response(new Uint8Array(Buffer.concat(chunks)), {
              headers: { 'content-type': res.headers['content-type'] || 'application/octet-stream' },
            }),
          ),
        );
      },
    );
    req.on('error', reject);
    req.end(input);
  });
};

function endpoint(raw: unknown) {
  if (typeof raw !== 'string') throw new Error();
  const url = new URL(raw);
  if (
    url.protocol !== 'https:' ||
    url.username ||
    url.password ||
    url.search ||
    url.hash ||
    url.port ||
    !/^[a-z0-9.-]+\.[a-z]{2,63}$/.test(url.hostname) ||
    url.hostname.endsWith('.localhost') ||
    (raw !== url.origin && raw !== url.href)
  )
    throw new Error();
  return url;
}

function list(value: unknown): value is string[] {
  return (
    Array.isArray(value) &&
    value.length > 0 &&
    value.length <= 100 &&
    value.every((x) => typeof x === 'string' && x.length > 0 && x.length <= 256 && x.trim() === x)
  );
}

export function loadOidc(
  raw = process.env.HACHIME_OIDC_CONFIG,
  secret = process.env.HACHIME_OIDC_CLIENT_SECRET,
  transport = idpFetch,
) {
  if (raw === undefined && secret === undefined) return null;
  try {
    if (!raw || !secret?.trim()) throw new Error();
    const data = JSON.parse(raw);
    const { issuer, authorizationEndpoint, tokenEndpoint, jwksUri, clientId, projects } = data;
    if (
      Object.keys(data).some(
        (key) =>
          !['issuer', 'authorizationEndpoint', 'tokenEndpoint', 'jwksUri', 'clientId', 'projects'].includes(
            key,
          ),
      ) ||
      !clientId ||
      typeof clientId !== 'string' ||
      clientId.trim() !== clientId ||
      !projects ||
      typeof projects !== 'object' ||
      Array.isArray(projects)
    )
      throw new Error();
    const idpOrigin = endpoint(issuer).origin;
    const endpoints = [authorizationEndpoint, tokenEndpoint, jwksUri];
    if (
      new Set(endpoints).size !== 3 ||
      endpoints.some((url) => endpoint(url).origin !== idpOrigin || new URL(url).href !== url)
    )
      throw new Error();
    const rules = new Map<string, Policy>();
    const registered = new Set<string>();
    for (const [project, policy] of Object.entries(projects as Record<string, Policy>)) {
      if (
        !/^[a-z0-9][a-z0-9-]{0,62}$/.test(project) ||
        !policy ||
        Object.keys(policy).some((k) => !['origins', 'groups'].includes(k)) ||
        !list(policy.origins) ||
        ('groups' in policy && !list(policy.groups))
      )
        throw new Error();
      for (const origin of policy.origins) {
        if (endpoint(origin).origin !== origin || registered.has(origin) || origin === idpOrigin)
          throw new Error();
        registered.add(origin);
      }
      rules.set(project, policy);
    }
    if (!rules.size) throw new Error();
    const config = new oidc.Configuration(
      {
        issuer,
        authorization_endpoint: authorizationEndpoint,
        token_endpoint: tokenEndpoint,
        jwks_uri: jwksUri,
        id_token_signing_alg_values_supported: ['RS256'],
        code_challenge_methods_supported: ['S256'],
      },
      clientId,
      { id_token_signed_response_alg: 'RS256', [oidc.clockTolerance]: 0 },
      oidc.ClientSecretBasic(secret),
    );
    config.timeout = 6;
    config[oidc.customFetch] = (url, options) => {
      if (
        !(
          (url === tokenEndpoint && options.method === 'POST') ||
          (url === jwksUri && options.method === 'GET')
        )
      )
        throw new Error('Unexpected IdP endpoint');
      return transport(url, options);
    };
    // openid-client may otherwise rely on TLS for ID tokens from the token endpoint.
    oidc.enableNonRepudiationChecks(config);
    return { rules, registered, config, idpOrigin, issuer, clientId };
  } catch {
    // Never log the provider configuration, secret or upstream exceptions.
    throw new Error('Invalid HACHIME_OIDC_CONFIG or missing HACHIME_OIDC_CLIENT_SECRET');
  }
}
export type Provider = ReturnType<typeof loadOidc>;
