import { createHash } from 'node:crypto';
import type { GitLabContext } from './types.js';

const validId = /^[1-9]\d{0,31}$/;
const validPath = (value: string) => value.length <= 512 && value.split('/').every(
  segment => segment !== '.' && segment !== '..' && /^[\w.-]+$/.test(segment),
);

export function gitLabRepository(env: NodeJS.ProcessEnv): string | null {
  if (env.GITLAB_CI !== 'true') return null;
  const repository = env.CI_PROJECT_PATH || '';
  if (!repository.includes('/') || !validPath(repository)) {
    throw new Error('GitLab CI_PROJECT_PATH 无效，请检查 GitLab 预定义变量，格式应为 group/project。');
  }
  return repository;
}

function serverBase(raw: string): string {
  // Check the raw path first. URL parsing alone normalizes away dot segments.
  const match = /^https?:\/\/[\w.:[\]-]+(?:\/(.*))?$/i.exec(raw);
  const prefix = match?.[1]?.replace(/\/$/, '');
  if (match && !/\s/.test(raw) && (!match[1] || (prefix && validPath(prefix)))) {
    try {
      return new URL(raw).href.replace(/\/$/, '');
    } catch {
      // Never include a potentially credential-bearing input in a diagnostic.
    }
  }
  throw new Error('GitLab CI_SERVER_URL 无效，请使用不含凭据、查询参数或片段的 HTTP(S) 实例地址。');
}

export function collectGitLabContext(env: NodeJS.ProcessEnv = process.env): GitLabContext | null {
  const repository = gitLabRepository(env);
  if (!repository) return null;

  const serverUrl = serverBase(env.CI_SERVER_URL || '');
  const projectId = env.CI_PROJECT_ID || '';
  const pipelineId = env.CI_PIPELINE_ID || '';
  const jobId = env.CI_JOB_ID || null;
  const ref = env.CI_COMMIT_REF_NAME || null;
  const sha = env.CI_COMMIT_SHA?.toLowerCase() || null;
  if (!validId.test(projectId) || !validId.test(pipelineId) || (jobId && !validId.test(jobId))) {
    throw new Error('GitLab 流水线标识无效，请检查 CI_PROJECT_ID、CI_PIPELINE_ID 和 CI_JOB_ID。');
  }
  if (ref && (ref.length > 255 || /[\s\p{Cc}]/u.test(ref))) {
    throw new Error('GitLab CI_COMMIT_REF_NAME 无效，请检查分支或标签名。');
  }
  if (sha && !/^(?:[0-9a-f]{40}|[0-9a-f]{64})$/.test(sha)) {
    throw new Error('GitLab CI_COMMIT_SHA 必须是完整的提交哈希。');
  }

  // CI_REPOSITORY_URL contains a job token. Derive links from allowlisted fields only.
  const projectUrl = serverUrl + '/' + repository;
  return {
    serverUrl, repository, projectId, projectUrl, ref, sha, pipelineId, jobId,
    pipelineUrl: projectUrl + '/-/pipelines/' + pipelineId,
    jobUrl: jobId ? projectUrl + '/-/jobs/' + jobId : null,
  };
}

export function gitLabRequestKey(gitlab: GitLabContext, project: string, env = process.env): string {
  // Retrying a job changes CI_JOB_ID. Its name and parallel index remain stable.
  const identity = [
    gitlab.serverUrl, gitlab.projectId, gitlab.pipelineId, gitlab.ref,
    env.CI_JOB_NAME || '', env.CI_NODE_INDEX || '', project,
  ];
  return 'gitlab:' + createHash('sha256').update(JSON.stringify(identity)).digest('hex');
}
