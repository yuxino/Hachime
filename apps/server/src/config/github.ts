// Optional GitHub integration settings. Nothing is enabled unless the operator
// configures an owner, so a fresh self-hosted instance never talks to GitHub.
const OWNER_PATTERN = /^[a-z0-9](?:[a-z0-9-]{0,38})$/;
const REPO_PATTERN = /^[a-z0-9._-]{1,100}$/;

function readOwner(): string | null {
  const value = process.env.MOFU_GITHUB_OWNER?.trim().toLowerCase();
  return value && OWNER_PATTERN.test(value) ? value : null;
}

function readRepo(name: string, fallback: string): string {
  const value = process.env[name]?.trim().toLowerCase();
  return value && REPO_PATTERN.test(value) ? value : fallback;
}

export function getGithubOwner(): string | null {
  return readOwner();
}

export function isGithubIntegrationEnabled(): boolean {
  return readOwner() !== null;
}

export function getBootstrapRepository(): string {
  return readRepo('MOFU_BOOTSTRAP_REPO', 'mofu-bootstrap');
}

/** Central repository that hosts the shared release workflow, as owner/repo, or null when disabled. */
export function getCentralReleaseRepository(): string | null {
  const owner = readOwner();
  if (!owner) return null;
  const configured = process.env.MOFU_CENTRAL_RELEASE_REPO?.trim().toLowerCase();
  if (configured && configured.includes('/')) {
    const [configuredOwner, repo, ...rest] = configured.split('/');
    if (!rest.length && configuredOwner === owner && REPO_PATTERN.test(repo)) return configured;
  }
  return owner + '/' + readRepo('MOFU_CENTRAL_RELEASE_REPO', 'mofu');
}

/** OIDC audience expected from GitHub Actions release workflows. */
export function getGithubReleaseOidcAudience(): string {
  const configured = process.env.MOFU_GITHUB_RELEASE_OIDC_AUDIENCE?.trim();
  if (configured) return configured;
  const origin = process.env.MOFU_ADMIN_ORIGIN?.trim().replace(/\/+$/, '');
  return origin ? origin + '/github-release' : 'mofu-github-release';
}

export const GITHUB_INTEGRATION_DISABLED_MESSAGE = '未启用 GitHub Bootstrap：请先配置 MOFU_GITHUB_OWNER';
