import { beforeAll, describe, expect, it, vi } from 'vitest';
import { createLocalJWKSet, exportJWK, generateKeyPair, SignJWT, type JWTPayload, type KeyLike } from 'jose';
import { GitHubReleaseIdentityError, GitHubReleaseIdentityUnavailableError, GitHubReleaseIdentityService, GITHUB_RELEASE_OIDC_AUDIENCE, GITHUB_RELEASE_OIDC_ISSUER } from '../src/services/github-release-identity.service';

const time = 1_800_000_000;
const claims = (): JWTPayload => ({
  iss: GITHUB_RELEASE_OIDC_ISSUER, aud: GITHUB_RELEASE_OIDC_AUDIENCE,
  iat: time, nbf: time, exp: time + 300,
  repository_owner: 'acme-labs', repository: 'acme-labs/lumen-web', repository_id: '1234',
  ref: 'refs/heads/main', sha: 'a'.repeat(40), event_name: 'push',
  workflow_ref: 'acme-labs/lumen-web/.github/workflows/hachime-release.yml@refs/heads/main',
  run_id: '123456789', run_attempt: '1',
});
let key: KeyLike;
let otherKey: KeyLike;
let service: GitHubReleaseIdentityService;
beforeAll(async () => {
  const pair = await generateKeyPair('RS256');
  key = pair.privateKey;
  otherKey = (await generateKeyPair('RS256')).privateKey;
  const jwk = await exportJWK(pair.publicKey);
  service = new GitHubReleaseIdentityService({ jwks: createLocalJWKSet({ keys: [{ ...jwk, kid: 'test-key', alg: 'RS256', use: 'sig' }] }), now: () => new Date(time * 1000) });
});
const sign = (payload: JWTPayload, signingKey = key, algorithm = 'RS256') => new SignJWT(payload).setProtectedHeader({ alg: algorithm, kid: 'test-key' }).sign(signingKey);

describe('GitHub release job identity', () => {
  it.each(['push', 'workflow_dispatch'])('authenticates a real signed %s token against injected JWKS', async eventName => {
    const result = await service.verify(await sign({ ...claims(), event_name: eventName }));
    expect(result).toEqual({ repository: 'acme-labs/lumen-web', repositoryOwner: 'acme-labs', repositoryId: '1234', project: 'lumen-web', ref: 'refs/heads/main', sha: 'a'.repeat(40), workflowRef: claims().workflow_ref, eventName, runId: '123456789', runAttempt: '1', issuedAt: time, expiresAt: time + 300 });
  });
  it.each([
    ['issuer', { iss: 'https://attacker.example' }],
    ['audience', { aud: 'wrong-service' }],
    ['extra audiences', { aud: [GITHUB_RELEASE_OIDC_AUDIENCE, 'other'] }],
    ['fork owner', { repository_owner: 'attacker' }],
    ['fork repo', { repository: 'attacker/lumen-web' }],
    ['malformed repo', { repository: 'acme-labs/lumen-web/extra' }],
    ['non-main', { ref: 'refs/heads/dev' }],
    ['tag', { ref: 'refs/tags/main' }],
    ['array event', { event_name: ['push'] }],
    ['PR', { event_name: 'pull_request' }],
    ['PR target', { event_name: 'pull_request_target' }],
    ['different workflow', { workflow_ref: 'acme-labs/lumen-web/.github/workflows/deploy.yml@refs/heads/main' }],
    ['different workflow repo', { workflow_ref: 'acme-labs/other/.github/workflows/hachime-release.yml@refs/heads/main' }],
    ['workflow branch', { workflow_ref: 'acme-labs/lumen-web/.github/workflows/hachime-release.yml@refs/heads/dev' }],
    ['short SHA', { sha: 'abc' }],
    ['invalid SHA', { sha: 'g'.repeat(40) }],
    ['numeric repository ID', { repository_id: 1234 }],
    ['zero ID', { repository_id: '0' }],
    ['invalid run ID', { run_id: '../1' }],
    ['invalid attempt', { run_attempt: '0' }],
    ['expired', { iat: time - 400, nbf: time - 400, exp: time - 1 }],
    ['future issued', { iat: time + 1 }],
    ['not active yet', { nbf: time + 1 }],
    ['old issued', { iat: time - 601, nbf: time - 601, exp: time + 1 }],
    ['overlong lifetime', { exp: time + 601 }],
    ['fractional timestamp', { iat: time - 0.5 }],
  ])('rejects %s', async (_name, patch) => {
    await expect(service.verify(await sign({ ...claims(), ...patch }))).rejects.toBeInstanceOf(GitHubReleaseIdentityError);
  });
  it.each(['iss', 'aud', 'iat', 'nbf', 'exp', 'repository', 'repository_owner', 'repository_id', 'ref', 'sha', 'workflow_ref', 'event_name', 'run_id', 'run_attempt'])('rejects a missing %s claim', async name => {
    const payload = claims(); delete payload[name];
    await expect(service.verify(await sign(payload))).rejects.toBeInstanceOf(GitHubReleaseIdentityError);
  });
  it('rejects a different signing key and a correctly signed but forbidden algorithm', async () => {
    await expect(service.verify(await sign(claims(), otherKey))).rejects.toBeInstanceOf(GitHubReleaseIdentityError);
    await expect(service.verify(await sign(claims(), key, 'RS512'))).rejects.toBeInstanceOf(GitHubReleaseIdentityError);
  });
  it('still rejects an unknown signing key as invalid credentials', async () => {
    const token = await new SignJWT(claims()).setProtectedHeader({ alg: 'RS256', kid: 'unknown' }).sign(key);
    await expect(service.verify(token)).rejects.toBeInstanceOf(GitHubReleaseIdentityError);
  });
  it('rejects unsigned, corrupted and oversized tokens without leaking them', async () => {
    for (const token of ['secret-bearer', 'e30.e30.', 'x'.repeat(16_385)]) {
      await expect(service.verify(token)).rejects.toMatchObject({ statusCode: 401, message: 'GitHub release identity is invalid or expired' });
    }
  });
  it('reports JWKS outages separately without exposing transport details', async () => {
    const resolver = vi.fn().mockRejectedValue(new Error('private transport details'));
    const failing = new GitHubReleaseIdentityService({ jwks: resolver, now: () => new Date(time * 1000) });
    await expect(failing.verify(await sign(claims()))).rejects.toMatchObject({ statusCode: 503, message: 'GitHub release identity verification is temporarily unavailable' });
    await expect(failing.verify(await sign(claims()))).rejects.toBeInstanceOf(GitHubReleaseIdentityUnavailableError);
  });
});
