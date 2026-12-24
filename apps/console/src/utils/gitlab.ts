import type { ReleaseBuild } from '../types';

type Source = Pick<ReleaseBuild, 'deploySource' | 'buildInfo'>;

export function isGitLabBuild(build?: Source | null) {
  // Older servers can classify the CLI transport as the source of a GitLab release.
  return build?.deploySource === 'gitlab' || build?.buildInfo?.deploySource === 'gitlab';
}

function validPath(path: string) {
  return path.split('/').every((part) =>
    /^[a-z0-9_.-]+$/i.test(part) && part !== '.' && part !== '..',
  );
}

function projectLink(info: Record<string, unknown>) {
  const { serverUrl, repository, projectUrl } = info;
  if (typeof serverUrl !== 'string' || typeof repository !== 'string' ||
      repository.length > 512 || !repository.includes('/') || !validPath(repository)) return null;
  try {
    const server = new URL(serverUrl);
    if (!['http:', 'https:'].includes(server.protocol) || server.username || server.password) return null;
    const prefix = server.pathname.slice(1).replace(/\/$/, '');
    if (prefix && !validPath(prefix)) return null;
    const base = server.origin + (prefix ? '/' + prefix : '');
    // Compare with the supplied value before URL normalization can hide traversal or credentials.
    if (serverUrl !== base && serverUrl !== base + '/') return null;
    const expected = base + '/' + repository;
    return projectUrl == null || projectUrl === expected ? expected : null;
  } catch {
    return null;
  }
}

export function getGitLabRelease(build?: Source | null) {
  if (!isGitLabBuild(build)) return null;
  const raw = build?.buildInfo?.gitlab;
  const info = raw && typeof raw === 'object' ? raw as Record<string, unknown> : {};
  const projectUrl = projectLink(info);
  const pipelineId = typeof info.pipelineId === 'string' && /^[1-9]\d{0,31}$/.test(info.pipelineId)
    ? info.pipelineId : null;
  const expected = projectUrl && pipelineId ? projectUrl + '/-/pipelines/' + pipelineId : null;
  const commit = build?.buildInfo?.gitCommit ?? info.sha;
  const branch = build?.buildInfo?.gitBranch ?? info.ref;
  return {
    projectUrl,
    pipelineId,
    pipelineUrl: info.pipelineUrl == null || info.pipelineUrl === expected ? expected : null,
    branch: typeof branch === 'string' ? branch : null,
    commit: typeof commit === 'string' ? commit : null,
    commitUrl: projectUrl && typeof commit === 'string' && /^(?:[a-f0-9]{40}|[a-f0-9]{64})$/i.test(commit)
      ? projectUrl + '/-/commit/' + commit : null,
  };
}
