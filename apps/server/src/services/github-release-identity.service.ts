import { getGithubOwner, getGithubReleaseOidcAudience } from '../config/github';
import { createRemoteJWKSet, jwtVerify, type JWTVerifyGetKey } from 'jose';

export const GITHUB_RELEASE_OIDC_ISSUER = 'https://token.actions.githubusercontent.com';
export const GITHUB_RELEASE_OIDC_AUDIENCE: string = getGithubReleaseOidcAudience();

const MAX_TOKEN_AGE_SECONDS = 600;
function owner(): string {
  return getGithubOwner() ?? '';
}
const mainRef = 'refs/heads/main';

export type GitHubReleaseIdentity = {
  repository: string;
  repositoryOwner: string;
  repositoryId: string;
  project: string;
  ref: 'refs/heads/main';
  sha: string;
  workflowRef: string;
  eventName: 'push' | 'workflow_dispatch';
  runId: string;
  runAttempt: string;
  issuedAt: number;
  expiresAt: number;
};

export class GitHubReleaseIdentityError extends Error {
  readonly statusCode = 401;
  constructor() {
    // Never echo the bearer token, claims, key URL or verifier diagnostics to the caller.
    super('GitHub release identity is invalid or expired');
    this.name = 'GitHubReleaseIdentityError';
  }
}

export class GitHubReleaseIdentityUnavailableError extends Error {
  readonly statusCode = 503;
  constructor() {
    super('GitHub release identity verification is temporarily unavailable');
    this.name = 'GitHubReleaseIdentityUnavailableError';
  }
}

type Options = { jwks?: JWTVerifyGetKey; now?: () => Date };
const positiveId = (value: unknown): value is string => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);

/** Authenticates the GitHub job only. Repository registration and SHA policy are checked separately. */
export class GitHubReleaseIdentityService {
  private readonly jwks: JWTVerifyGetKey;
  private readonly now: () => Date;

  constructor(options: Options = {}) {
    // The endpoint is fixed; no token-supplied jku/x5u or request input controls outbound fetches.
    const resolveKey = options.jwks ?? createRemoteJWKSet(new URL(`${GITHUB_RELEASE_OIDC_ISSUER}/.well-known/jwks`), {
      timeoutDuration: 5000,
      cooldownDuration: 30_000,
      cacheMaxAge: 600_000,
    });
    this.jwks = async (...args) => {
      try {
        return await resolveKey(...args);
      } catch (error) {
        // Unknown keys are invalid credentials; transport/key-set failures are outages.
        // Preserve jose's multiple-key iterator so it can try matching signing keys.
        if (error instanceof Error && 'code' in error &&
          ['ERR_JWKS_NO_MATCHING_KEY', 'ERR_JWKS_MULTIPLE_MATCHING_KEYS', 'ERR_JOSE_NOT_SUPPORTED'].includes(String(error.code))) {
          throw error;
        }
        throw new GitHubReleaseIdentityUnavailableError();
      }
    };
    this.now = options.now ?? (() => new Date());
  }

  async verify(token: string): Promise<GitHubReleaseIdentity> {
    try {
      if (typeof token !== 'string' || token.length > 16_384 || token.length < 1) throw new Error();
      const currentDate = this.now();
      const { payload } = await jwtVerify(token, this.jwks, {
        issuer: GITHUB_RELEASE_OIDC_ISSUER,
        audience: getGithubReleaseOidcAudience(),
        algorithms: ['RS256'],
        requiredClaims: ['iss', 'aud', 'iat', 'nbf', 'exp'],
        maxTokenAge: MAX_TOKEN_AGE_SECONDS,
        clockTolerance: 0,
        currentDate,
      });
      const repository = payload.repository;
      const project = typeof repository === 'string' ? repository.slice(owner().length + 1) : '';
      if (
        payload.aud !== getGithubReleaseOidcAudience() ||
        payload.repository_owner !== owner() ||
        repository !== `${owner()}/${project}` || !/^[a-z0-9][a-z0-9-]{0,62}$/.test(project) ||
        payload.ref !== mainRef ||
        typeof payload.event_name !== 'string' || !['push', 'workflow_dispatch'].includes(payload.event_name) ||
        (payload.workflow_ref !== `${repository}/.github/workflows/hachime-release.yml@${mainRef}` &&
          payload.workflow_ref !== `${repository}/.github/workflows/mofu-release.yml@${mainRef}`) ||
        typeof payload.sha !== 'string' || !/^[0-9a-f]{40}$/.test(payload.sha) ||
        !positiveId(payload.repository_id) || !positiveId(payload.run_id) || !positiveId(payload.run_attempt) ||
        !Number.isSafeInteger(payload.iat) || !Number.isSafeInteger(payload.nbf) || !Number.isSafeInteger(payload.exp) ||
        payload.exp! <= payload.iat! || payload.exp! - payload.iat! > MAX_TOKEN_AGE_SECONDS ||
        payload.nbf! > payload.exp!
      ) throw new Error();
      return {
        repository: repository as string,
        repositoryOwner: owner(),
        repositoryId: payload.repository_id,
        project,
        ref: mainRef,
        sha: payload.sha,
        workflowRef: payload.workflow_ref as string,
        eventName: payload.event_name as GitHubReleaseIdentity['eventName'],
        runId: payload.run_id,
        runAttempt: payload.run_attempt,
        issuedAt: payload.iat!,
        expiresAt: payload.exp!,
      };
    } catch (error) {
      if (error instanceof GitHubReleaseIdentityUnavailableError) throw error;
      throw new GitHubReleaseIdentityError();
    }
  }
}

export const githubReleaseIdentityService = new GitHubReleaseIdentityService();
