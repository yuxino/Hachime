import { getGithubOwner, getCentralReleaseRepository, GITHUB_INTEGRATION_DISABLED_MESSAGE } from '../config/github';
import { mkdir, readFile, rename, writeFile } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { randomUUID } from 'node:crypto';
import { getEnvironment } from '../config/env';
import { ciTaskService, type CiTaskView } from './ci-task.service';
import { releaseService } from './release.service';
import { DispatchCorrelationError, DispatchTaskPersistenceError, validateWorkflowDispatchRunDetails } from '../utils/github-workflow';

import type { GitHubReleaseIdentity as GithubReleaseIdentity } from './github-release-identity.service';

type Binding = Pick<GithubReleaseIdentity, 'repository' | 'repositoryOwner' | 'repositoryId' | 'project' | 'ref' | 'sha' | 'workflowRef' | 'eventName' | 'runId'>;
type Ledger = { version: 1; identity: Binding; state: 'pending' | 'dispatched'; runId?: string; taskId?: number };
type Dependencies = {
  fetchImpl?: typeof fetch;
  storePath?: string;
  githubRequestTimeoutMs?: number;
  ciService?: Pick<typeof ciTaskService, 'withDispatchLock' | 'findActiveTask' | 'upsertTask' | 'getTask'>;
  releaseService?: Pick<typeof releaseService, 'getAllProjects'>;
};
export type GithubReleaseTriggerResult = { state: 'busy'; conclusion: null; workflowUrl: null; workflowRunId: null } | {
  state: CiTaskView['status']; conclusion: string | null; workflowUrl: string; workflowRunId: string;
};
export class GitHubReleaseTriggerError extends Error {
  constructor(message: string, readonly statusCode = 409) { super(message); this.name = 'GitHubReleaseTriggerError'; }
}
function centralRepository(): string {
  const repo = getCentralReleaseRepository();
  if (!repo) throw new GitHubReleaseTriggerError(GITHUB_INTEGRATION_DISABLED_MESSAGE, 409);
  return repo;
}
const keys: (keyof Binding)[] = ['repository', 'repositoryOwner', 'repositoryId', 'project', 'ref', 'sha', 'workflowRef', 'eventName', 'runId'];
const uncertain = () => new DispatchCorrelationError('此次源 Run 已尝试派发，结果不确定；请到 mofu-api Actions 核对，不会重复派发');
function binding(identity: GithubReleaseIdentity): Binding {
  if (!/^[a-z0-9][a-z0-9-]{0,62}$/.test(identity.project) || !/^[1-9]\d*$/.test(identity.repositoryId)
    || !/^[1-9]\d*$/.test(identity.runId) || !/^[0-9a-f]{40}$/.test(identity.sha)
    || identity.repositoryOwner !== getGithubOwner() || identity.repository !== `${getGithubOwner()}/${identity.project}`
    || identity.ref !== 'refs/heads/main') throw new GitHubReleaseTriggerError('源构建身份不合法');
  return Object.fromEntries(keys.map(key => [key, identity[key]])) as Binding;
}
function validMarker(value: Record<string, unknown>) {
  if (value.type !== 'file' || value.path !== '.mofu-build.json' || typeof value.size !== 'number'
    || !Number.isSafeInteger(value.size) || value.size < 1 || value.size > 16384) throw new GitHubReleaseTriggerError('精确提交缺少有效的中央构建配置', 422);
}
export class GithubReleaseTriggerService {
  private readonly ci: NonNullable<Dependencies['ciService']>;
  constructor(private readonly options: Dependencies = {}) { this.ci = options.ciService ?? ciTaskService; }
  private directory() { return this.options.storePath ?? join(dirname(getEnvironment().ciTaskStorePath), 'github-release-requests'); }
  private async save(path: string, ledger: Ledger) {
    await mkdir(dirname(path), { recursive: true, mode: 0o700 });
    const temporary = `${path}.${randomUUID()}.tmp`;
    await writeFile(temporary, JSON.stringify(ledger), { mode: 0o600, flag: 'wx' });
    await rename(temporary, path);
  }
  private async request(path: string, body?: unknown): Promise<Record<string, unknown>> {
    const token = process.env.MOFU_BOOTSTRAP_GITHUB_TOKEN?.trim();
    if (!token) throw new GitHubReleaseTriggerError('缺少中央 GitHub 派发凭据');
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    try {
      return await Promise.race([
        (async () => {
          const response = await (this.options.fetchImpl ?? fetch)(`https://api.github.com/repos/${path}`, {
            method: body === undefined ? 'GET' : 'POST', redirect: 'error', signal: controller.signal,
            headers: { Accept: 'application/vnd.github+json', Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', 'User-Agent': 'mofu-api', 'X-GitHub-Api-Version': '2026-03-10' },
            ...(body === undefined ? {} : { body: JSON.stringify(body) }),
          });
          if (!response.ok) throw new GitHubReleaseTriggerError(`GitHub 请求失败 (${response.status})`);
          const reader = response.body?.getReader();
          if (!reader) throw new GitHubReleaseTriggerError('GitHub 响应为空');
          const chunks: Uint8Array[] = []; let length = 0;
          while (true) {
            const part = await reader.read(); if (part.done) break;
            length += part.value.byteLength;
            if (length > 131072) { await reader.cancel(); throw new GitHubReleaseTriggerError('GitHub 响应过大'); }
            chunks.push(part.value);
          }
          const raw = Buffer.concat(chunks).toString('utf8');
          const value: unknown = JSON.parse(raw);
          if (!value || typeof value !== 'object' || Array.isArray(value)) throw new GitHubReleaseTriggerError('GitHub 响应格式无效');
          return value as Record<string, unknown>;
        })(),
        new Promise<never>((_resolve, reject) => { timer = setTimeout(() => { controller.abort(); reject(new Error('GitHub 请求超时')); }, this.options.githubRequestTimeoutMs ?? 10000); }),
      ]);
    } catch (error) {
      if (error instanceof GitHubReleaseTriggerError) throw error;
      throw new GitHubReleaseTriggerError('GitHub 核对请求失败或超时，请检查 Actions 与服务连接', 502);
    } finally { if (timer) clearTimeout(timer); }
  }
  private async result(path: string, ledger: Ledger): Promise<GithubReleaseTriggerResult> {
    if (ledger.state !== 'dispatched' || !ledger.runId || !/^[1-9]\d*$/.test(ledger.runId)) throw uncertain();
    if (!ledger.taskId) {
      try {
        const task = await this.ci.upsertTask({ kind: 'release', project: ledger.identity.project, repository: centralRepository(), workflowRunId: ledger.runId });
        ledger.taskId = task.id;
        await this.save(path, ledger);
      } catch { throw new DispatchTaskPersistenceError({ workflowRunId: Number(ledger.runId), workflowUrl: `https://github.com/${centralRepository()}/actions/runs/${ledger.runId}` }); }
    }
    const task = await this.ci.getTask(ledger.taskId);
    if (!task || task.repository !== centralRepository() || task.workflowRunId !== ledger.runId || task.project !== ledger.identity.project || task.kind !== 'release') throw new GitHubReleaseTriggerError('中央构建任务身份不一致');
    return { state: task.status, conclusion: task.conclusion, workflowUrl: `https://github.com/${centralRepository()}/actions/runs/${ledger.runId}`, workflowRunId: ledger.runId };
  }
  async trigger(identity: GithubReleaseIdentity, action: 'start' | 'status'): Promise<GithubReleaseTriggerResult> {
    const claimed = binding(identity);
    if (action !== 'start' && action !== 'status') throw new GitHubReleaseTriggerError('不支持的构建操作');
    return this.ci.withDispatchLock(identity.project, 'release', async () => {
      const path = join(this.directory(), `${identity.repositoryId}-${identity.runId}.json`);
      let ledger: Ledger | null = null;
      try {
        ledger = JSON.parse(await readFile(path, 'utf8')) as Ledger;
        if (!ledger || typeof ledger !== 'object' || Array.isArray(ledger)) throw new Error('invalid ledger');
      }
      catch (error) { if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw new GitHubReleaseTriggerError('构建请求记录不可读，停止派发'); }
      if (ledger) {
        if (ledger.version !== 1 || !ledger.identity || keys.some(key => ledger!.identity[key] !== claimed[key])) throw new GitHubReleaseTriggerError('构建请求记录与源身份不一致');
        return this.result(path, ledger);
      }
      if (action === 'status') throw new GitHubReleaseTriggerError('此源 Run 尚无构建请求', 404);
      if (!(await (this.options.releaseService ?? releaseService).getAllProjects()).includes(identity.project)) throw new GitHubReleaseTriggerError('项目未注册');
      const repository = await this.request(identity.repository);
      if (!(typeof repository.id === 'number' && Number.isSafeInteger(repository.id) && repository.id > 0)
        || String(repository.id) !== identity.repositoryId || repository.full_name !== identity.repository || repository.default_branch !== 'main' || repository.fork !== false) throw new GitHubReleaseTriggerError('GitHub 仓库身份或默认分支不一致');
      validMarker(await this.request(`${identity.repository}/contents/.mofu-build.json?ref=${identity.sha}`));
      if (await this.ci.findActiveTask(identity.project, 'release')) return { state: 'busy', conclusion: null, workflowUrl: null, workflowRunId: null };
      ledger = { version: 1, identity: claimed, state: 'pending' };
      await this.save(path, ledger);
      let run;
      try {
        run = validateWorkflowDispatchRunDetails(await this.request(`${centralRepository()}/actions/workflows/release-project.yml/dispatches`, { ref: 'main', inputs: { project: identity.project, source_sha: identity.sha } }), getGithubOwner() ?? '', centralRepository().split('/')[1]);
      } catch { throw uncertain(); }
      ledger.state = 'dispatched'; ledger.runId = String(run.workflowRunId);
      try { await this.save(path, ledger); } catch { throw new DispatchTaskPersistenceError(run); }
      return this.result(path, ledger);
    });
  }
}
export const githubReleaseTriggerService = new GithubReleaseTriggerService();
