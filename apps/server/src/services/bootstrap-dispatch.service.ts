import { getGithubOwner, getBootstrapRepository, GITHUB_INTEGRATION_DISABLED_MESSAGE } from '../config/github';
import { releaseService } from './release.service';
import { isReservedPreviewLabel } from '../utils/project';
import { ReleaseStateConflictError } from '../config/release-state';
import {
  DispatchCorrelationError,
  DispatchTaskPersistenceError,
  validateWorkflowDispatchRunDetails,
} from '../utils/github-workflow';
import type { WorkflowDispatchRunDetails } from '../utils/github-workflow';
import { ciTaskService, type CiTaskView } from './ci-task.service';

type BootstrapTemplate = 'react-ts' | 'vue-ts' | 'slidev';

type DispatchBootstrapInput = {
  project: string;
  displayName: string;
  description?: string | null;
  template: BootstrapTemplate;
  visibility?: 'private' | 'public';
};

type BootstrapDispatchServiceOptions = {
  githubRequestTimeoutMs?: number;
};

type DispatchProjectBuildResult = {
  project: string;
  repositoryUrl: string;
  workflowUrl: string;
  workflowRunId: number | string;
  task: CiTaskView;
};

type DeleteProjectRepositoryResult = {
  project: string;
  repositoryDeleted: boolean;
  repositoryUrl: string;
};

function BOOTSTRAP_OWNER(): string {
  const owner = getGithubOwner();
  if (!owner) throw new Error(GITHUB_INTEGRATION_DISABLED_MESSAGE);
  return owner;
}
function BOOTSTRAP_REPO(): string {
  return getBootstrapRepository();
}
const BOOTSTRAP_WORKFLOW_ID = 'bootstrap-project.yml';
const BOOTSTRAP_REF = 'main';
const PROJECT_DEPLOY_WORKFLOW_ID = 'deploy.yml';
function CENTRAL_RELEASE_REPO(): string {
  const configured = process.env.MOFU_CENTRAL_RELEASE_REPO?.trim().toLowerCase();
  if (!configured) return 'mofu';
  return configured.includes('/') ? configured.split('/')[1] || 'mofu' : configured;
}
const CENTRAL_RELEASE_WORKFLOW_ID = 'release-project.yml';
const CENTRAL_BUILD_CONFIG_PATH = '.mofu-build.json';
const DEFAULT_GITHUB_REQUEST_TIMEOUT_MS = 10_000;

type ProjectBuildDispatchTarget = {
  repository: string;
  workflowId: string;
  body: {
    ref: typeof BOOTSTRAP_REF;
    inputs?: {
      project: string;
      source_sha: string;
    };
  };
};

type GithubCommitResponse = {
  sha?: unknown;
};

type GithubContentsFileResponse = {
  type?: unknown;
  path?: unknown;
  size?: unknown;
};

class GitHubResponseError extends Error {
  constructor(message: string, readonly statusCode: number) {
    super(message);
    this.name = 'GitHubResponseError';
  }
}

function requireGithubToken() {
  const token = process.env.MOFU_BOOTSTRAP_GITHUB_TOKEN?.trim();
  if (!token) {
    throw new Error('缺少 MOFU_BOOTSTRAP_GITHUB_TOKEN');
  }

  return token;
}

function normalizeProject(project: string) {
  const normalized = project.trim().toLowerCase();
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(normalized)) {
    throw new Error('项目名只能包含小写字母、数字和中划线，且长度不能超过 63 个字符');
  }

  return normalized;
}

function compatibleWorkflowRunId(runId: string): number | string {
  const numericRunId = Number(runId);
  return Number.isSafeInteger(numericRunId) ? numericRunId : runId;
}

async function fetchWithTimeout(
  url: string,
  init: RequestInit,
  timeoutMs: number,
): Promise<Response> {
  const controller = new AbortController();
  let timeoutId: ReturnType<typeof setTimeout> | null = null;
  const timeout = new Promise<never>((_resolve, reject) => {
    timeoutId = setTimeout(() => {
      controller.abort();
      reject(new Error('GitHub 请求超时'));
    }, timeoutMs);
  });

  try {
    return await Promise.race([
      fetch(url, { ...init, signal: controller.signal }),
      timeout,
    ]);
  } finally {
    if (timeoutId) clearTimeout(timeoutId);
  }
}

async function githubRequest<T = unknown>(
  url: string,
  init: RequestInit | undefined,
  timeoutMs: number,
): Promise<T | null> {
  const response = await fetchWithTimeout(url, {
    ...init,
    headers: {
      Accept: 'application/vnd.github+json',
      Authorization: `Bearer ${requireGithubToken()}`,
      'User-Agent': 'mofu-api',
      'Content-Type': 'application/json',
      'X-GitHub-Api-Version': '2026-03-10',
      ...(init?.headers || {}),
    },
  }, timeoutMs);

  const payload = await response.json().catch(() => null) as { message?: string } | null;
  if (!response.ok) {
    throw new GitHubResponseError(
      payload?.message || `GitHub 请求失败: ${response.status}`,
      response.status,
    );
  }

  return payload as T | null;
}

async function getGithubRepository(project: string, timeoutMs: number) {
  const response = await fetchWithTimeout(
    `https://api.github.com/repos/${BOOTSTRAP_OWNER()}/${project}`,
    {
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${requireGithubToken()}`,
        'User-Agent': 'mofu-api',
      },
    },
    timeoutMs,
  );

  if (response.status === 404) {
    return null;
  }

  const payload = await response.json().catch(() => null) as { name?: string; full_name?: string; message?: string } | null;
  if (!response.ok) {
    throw new Error(payload?.message || `GitHub 请求失败: ${response.status}`);
  }

  return payload;
}

function validateGithubCommitSha(payload: GithubCommitResponse | null): string {
  const sha = typeof payload?.sha === 'string' ? payload.sha.trim().toLowerCase() : '';
  if (!/^[0-9a-f]{40}$/.test(sha)) {
    throw new Error('GitHub 返回的 main commit SHA 不合法');
  }
  return sha;
}

function validateCentralBuildMarker(payload: GithubContentsFileResponse | null): void {
  const size = payload?.size;
  if (
    payload?.type !== 'file' ||
    payload.path !== CENTRAL_BUILD_CONFIG_PATH ||
    typeof size !== 'number' ||
    !Number.isSafeInteger(size) ||
    size <= 0 ||
    size > 16 * 1024
  ) {
    throw new Error('GitHub 返回了无效的中央构建配置文件');
  }
}

async function resolveProjectBuildDispatchTarget(
  project: string,
  timeoutMs: number,
): Promise<ProjectBuildDispatchTarget> {
  const commit = await githubRequest<GithubCommitResponse>(
    `https://api.github.com/repos/${BOOTSTRAP_OWNER()}/${project}/commits/${BOOTSTRAP_REF}`,
    undefined,
    timeoutMs,
  );
  const sourceSha = validateGithubCommitSha(commit);

  try {
    const marker = await githubRequest<GithubContentsFileResponse>(
      `https://api.github.com/repos/${BOOTSTRAP_OWNER()}/${project}/contents/${CENTRAL_BUILD_CONFIG_PATH}?ref=${encodeURIComponent(sourceSha)}`,
      undefined,
      timeoutMs,
    );
    validateCentralBuildMarker(marker);
  } catch (error) {
    if (error instanceof GitHubResponseError && error.statusCode === 404) {
      return {
        repository: project,
        workflowId: PROJECT_DEPLOY_WORKFLOW_ID,
        body: { ref: BOOTSTRAP_REF },
      };
    }
    throw error;
  }

  return {
    repository: CENTRAL_RELEASE_REPO(),
    workflowId: CENTRAL_RELEASE_WORKFLOW_ID,
    body: {
      ref: BOOTSTRAP_REF,
      inputs: {
        project,
        source_sha: sourceSha,
      },
    },
  };
}

export class BootstrapDispatchService {
  private readonly githubRequestTimeoutMs: number;

  constructor(options: BootstrapDispatchServiceOptions = {}) {
    this.githubRequestTimeoutMs = Math.max(
      1,
      options.githubRequestTimeoutMs ?? DEFAULT_GITHUB_REQUEST_TIMEOUT_MS,
    );
  }

  async dispatchProjectCreation(input: DispatchBootstrapInput) {
    const project = normalizeProject(input.project);
    if (isReservedPreviewLabel(project)) {
      throw new ReleaseStateConflictError('项目名与版本预览的保留域名冲突');
    }
    const displayName = input.displayName.trim() || project;
    const description = input.description?.trim() || '';
    const visibility = input.visibility === 'public' ? 'public' : 'private';

    return ciTaskService.withDispatchLock(project, 'bootstrap', async () => {
      // A running bootstrap can already have created the repository. Reuse it before the legacy
      // existence checks so reconnects/new sessions recover the exact in-flight workflow.
      const activeTask = await ciTaskService.findActiveTask(project, 'bootstrap');
      if (activeTask) {
        return {
          project,
          displayName: activeTask.displayName || displayName,
          description: description || null,
          template: input.template,
          visibility,
          repositoryUrl: `https://github.com/${BOOTSTRAP_OWNER()}/${project}`,
          workflowUrl: activeTask.workflowUrl,
          workflowRunId: compatibleWorkflowRunId(activeTask.workflowRunId),
          task: activeTask,
        };
      }

      const existingProjects = await releaseService.getAllProjects();
      if (existingProjects.includes(project)) {
        throw new Error('项目已存在，不能重复创建');
      }

      const existingRepository = await getGithubRepository(project, this.githubRequestTimeoutMs);
      if (existingRepository) {
        throw new Error(`GitHub 仓库 ${BOOTSTRAP_OWNER()}/${project} 已存在，不能重复创建`);
      }

      let dispatchResponse: WorkflowDispatchRunDetails | null;
      try {
        dispatchResponse = await githubRequest<WorkflowDispatchRunDetails>(
          `https://api.github.com/repos/${BOOTSTRAP_OWNER()}/${BOOTSTRAP_REPO()}/actions/workflows/${BOOTSTRAP_WORKFLOW_ID}/dispatches`,
          {
            method: 'POST',
            body: JSON.stringify({
              ref: BOOTSTRAP_REF,
              inputs: {
                project,
                display_name: displayName,
                description,
                template: input.template,
                visibility,
                owner: BOOTSTRAP_OWNER(),
              },
            }),
          },
          this.githubRequestTimeoutMs,
        );
      } catch (error) {
        if (error instanceof GitHubResponseError) throw error;
        throw new DispatchCorrelationError(
          'GitHub 项目创建派发请求连接中断，是否已接收无法确认；请先到 Actions 检查，不要直接重试',
        );
      }
      const runDetails = validateWorkflowDispatchRunDetails(
        dispatchResponse,
        BOOTSTRAP_OWNER(),
        BOOTSTRAP_REPO(),
      );
      let task: CiTaskView;
      try {
        task = await ciTaskService.upsertTask({
          kind: 'bootstrap',
          project,
          displayName,
          repository: `${BOOTSTRAP_OWNER()}/${BOOTSTRAP_REPO()}`,
          workflowRunId: runDetails.workflowRunId,
        });
      } catch {
        throw new DispatchTaskPersistenceError(runDetails);
      }

      return {
        project,
        displayName,
        description: description || null,
        template: input.template,
        visibility,
        repositoryUrl: `https://github.com/${BOOTSTRAP_OWNER()}/${project}`,
        workflowUrl: runDetails.workflowUrl,
        workflowRunId: runDetails.workflowRunId,
        task,
      };
    });
  }

  async dispatchProjectBuild(projectInput: string): Promise<DispatchProjectBuildResult> {
    const project = normalizeProject(projectInput);

    return ciTaskService.withDispatchLock(project, 'release', async () => {
      const activeTask = await ciTaskService.findActiveTask(project, 'release');
      if (activeTask) {
        return {
          project,
          repositoryUrl: `https://github.com/${BOOTSTRAP_OWNER()}/${project}`,
          workflowUrl: activeTask.workflowUrl,
          workflowRunId: compatibleWorkflowRunId(activeTask.workflowRunId),
          task: activeTask,
        };
      }

      const existingProjects = await releaseService.getAllProjects();
      if (!existingProjects.includes(project)) {
        throw new Error('项目不存在，不能发起构建');
      }

      const dispatchTarget = await resolveProjectBuildDispatchTarget(
        project,
        this.githubRequestTimeoutMs,
      );

      let dispatchResponse: WorkflowDispatchRunDetails | null;
      try {
        dispatchResponse = await githubRequest<WorkflowDispatchRunDetails>(
          `https://api.github.com/repos/${BOOTSTRAP_OWNER()}/${dispatchTarget.repository}/actions/workflows/${dispatchTarget.workflowId}/dispatches`,
          {
            method: 'POST',
            body: JSON.stringify(dispatchTarget.body),
          },
          this.githubRequestTimeoutMs,
        );
      } catch (error) {
        if (error instanceof GitHubResponseError) {
          throw error;
        }
        throw new DispatchCorrelationError('GitHub 构建派发请求连接中断，是否已接收无法确认；请先到 Actions 检查，不要直接重试');
      }
      const runDetails = validateWorkflowDispatchRunDetails(
        dispatchResponse,
        BOOTSTRAP_OWNER(),
        dispatchTarget.repository,
      );
      let task: CiTaskView;
      try {
        task = await ciTaskService.upsertTask({
          kind: 'release',
          project,
          repository: `${BOOTSTRAP_OWNER()}/${dispatchTarget.repository}`,
          workflowRunId: runDetails.workflowRunId,
        });
      } catch {
        throw new DispatchTaskPersistenceError(runDetails);
      }

      return {
        project,
        repositoryUrl: `https://github.com/${BOOTSTRAP_OWNER()}/${project}`,
        ...runDetails,
        task,
      };
    });
  }

  async deleteProjectRepository(projectInput: string): Promise<DeleteProjectRepositoryResult> {
    const project = normalizeProject(projectInput);
    const repositoryUrl = `https://github.com/${BOOTSTRAP_OWNER()}/${project}`;

    const response = await fetch(`https://api.github.com/repos/${BOOTSTRAP_OWNER()}/${project}`, {
      method: 'DELETE',
      redirect: 'error',
      headers: {
        Accept: 'application/vnd.github+json',
        Authorization: `Bearer ${requireGithubToken()}`,
        'User-Agent': 'mofu-api',
      },
    });

    if (response.status === 404) {
      return {
        project,
        repositoryDeleted: false,
        repositoryUrl,
      };
    }

    if (!response.ok) {
      const payload = await response.json().catch(() => null) as { message?: string } | null;
      throw new Error(payload?.message || `GitHub 请求失败: ${response.status}`);
    }

    return {
      project,
      repositoryDeleted: true,
      repositoryUrl,
    };
  }
}

export const bootstrapDispatchService = new BootstrapDispatchService();
