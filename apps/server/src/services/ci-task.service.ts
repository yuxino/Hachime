import { getGithubOwner, getCentralReleaseRepository } from '../config/github';
import { In } from 'typeorm';
import { AppDataSource, ensureDataSourceInitialized } from '../config/database';
import { getEnvironment } from '../config/env';
import { BuildRelease } from '../entities/build-release.entity';
import {
  type CiTask,
  type CiTaskJob,
  type CiTaskKind,
  type CiTaskStatus,
} from '../models/ci-task';
import {
  CiTaskFileStore,
  type CiTaskRepository,
  type CiTaskUpdate,
} from '../storage/ci-task-file-store';
import {
  acquireProjectReleaseLock,
  type ProjectReleaseLock,
} from '../utils/project-release-lock';

const DEFAULT_CACHE_TTL_MS = 5_000;
const DEFAULT_RECENT_WINDOW_MS = 7 * 24 * 60 * 60 * 1_000;
const DEFAULT_STALE_AFTER_MS = 24 * 60 * 60 * 1_000;
const DEFAULT_GITHUB_REQUEST_TIMEOUT_MS = 10_000;
const MAX_JOB_LOG_BYTES = 1024 * 1024;
const MAX_LIVE_JOB_LOG_CHARS = 20 * 1024;
const DISPATCH_LOCK_TIMEOUT_SECONDS = 45;
const DEFAULT_LIST_LIMIT = 100;
const GITHUB_API_VERSION = '2026-03-10';


type CiTaskServiceOptions = {
  getRepository?: () => Promise<CiTaskRepository>;
  resolveReleaseAssociations?: ReleaseAssociationResolver;
  resolveReleaseForVersion?: ReleaseVersionResolver;
  fetchImpl?: typeof fetch;
  now?: () => Date;
  cacheTtlMs?: number;
  recentWindowMs?: number;
  staleAfterMs?: number;
  githubRequestTimeoutMs?: number;
};

let defaultRepository: CiTaskFileStore | null = null;
let defaultRepositoryInitialization: Promise<void> | null = null;

async function getDefaultRepository(): Promise<CiTaskRepository> {
  if (!defaultRepository) {
    defaultRepository = new CiTaskFileStore(getEnvironment().ciTaskStorePath);
  }
  if (!defaultRepositoryInitialization) {
    defaultRepositoryInitialization = defaultRepository.initialize().catch((error) => {
      defaultRepositoryInitialization = null;
      throw error;
    });
  }
  await defaultRepositoryInitialization;
  return defaultRepository;
}

export type UpsertCiTaskInput = {
  kind: CiTaskKind;
  project: string;
  displayName?: string | null;
  repository: string;
  workflowRunId: string | number;
};

export type CiTaskView = {
  id: number;
  kind: CiTaskKind;
  project: string;
  releaseId: number | null;
  version: number | null;
  displayName: string | null;
  repository: string;
  workflowRunId: string;
  workflowUrl: string;
  status: CiTaskStatus;
  conclusion: string | null;
  createdAt: string;
  runStartedAt: string | null;
  completedAt: string | null;
  jobs: CiTaskJob[];
};

export type CiTaskJobLogView = {
  taskId: number;
  jobId: string;
  available: boolean;
  content: string;
  truncated: boolean;
  fetchedAt: string;
  source: 'github' | 'runner';
};

export type IngestCiTaskLiveLogInput = {
  repository: string;
  workflowRunId: string | number;
  streamId: string;
  sequence: number;
  content: string;
  truncated?: boolean;
};

export type ListCiTasksOptions = {
  project?: string;
  kind?: CiTaskKind;
  version?: number;
  limit?: number;
};

type ReleaseVersionCandidate = Pick<
  CiTask,
  'kind' | 'project' | 'repository' | 'workflowRunId'
>;

type ReleaseAssociation = {
  releaseId: number;
  version: number;
};

type ReleaseVersionRecord = ReleaseAssociation & {
  requestKey: string;
};

type ReleaseAssociationResolver = (
  tasks: readonly ReleaseVersionCandidate[],
) => Promise<Map<string, ReleaseAssociation>>;

type ReleaseVersionResolver = (
  project: string,
  version: number,
) => Promise<ReleaseVersionRecord | null>;

type GitHubRunResponse = {
  status?: unknown;
  conclusion?: unknown;
  run_started_at?: unknown;
  completed_at?: unknown;
  updated_at?: unknown;
};

type GitHubJobsResponse = {
  jobs?: unknown;
};

async function readResponseTextWithLimit(
  response: Response,
  maxBytes: number,
): Promise<{ content: string; truncated: boolean }> {
  if (!response.body) return { content: '', truncated: false };

  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const chunks: string[] = [];
  let bytesRead = 0;
  let truncated = false;

  try {
    while (bytesRead < maxBytes) {
      const { done, value } = await reader.read();
      if (done) break;
      const remaining = maxBytes - bytesRead;
      const accepted = value.byteLength > remaining ? value.subarray(0, remaining) : value;
      chunks.push(decoder.decode(accepted, { stream: true }));
      bytesRead += accepted.byteLength;
      if (accepted.byteLength < value.byteLength) {
        truncated = true;
        break;
      }
    }
    if (bytesRead >= maxBytes && !truncated) {
      const next = await reader.read();
      truncated = !next.done;
    }
  } finally {
    await reader.cancel().catch(() => undefined);
  }

  chunks.push(decoder.decode());
  return { content: chunks.join(''), truncated };
}

function requireGithubToken(): string {
  const token = process.env.MOFU_BOOTSTRAP_GITHUB_TOKEN?.trim();
  if (!token) throw new Error('缺少 MOFU_BOOTSTRAP_GITHUB_TOKEN');
  return token;
}

function normalizeProject(value: unknown): string {
  const project = String(value || '').trim().toLowerCase();
  if (!/^[a-z0-9-]{1,100}$/.test(project)) {
    throw new Error('项目名只能包含小写字母、数字和中划线');
  }
  return project;
}

function normalizeVersion(value: unknown): number {
  const version = Number(value);
  if (!Number.isSafeInteger(version) || version <= 0) {
    throw new Error('版本号必须是正整数');
  }
  return version;
}

function normalizeListLimit(value: unknown): number {
  const limit = Number(value);
  if (!Number.isSafeInteger(limit) || limit <= 0 || limit > DEFAULT_LIST_LIMIT) {
    throw new Error(`CI 任务数量必须是 1-${DEFAULT_LIST_LIMIT} 的整数`);
  }
  return limit;
}

function normalizeRepository(value: unknown): string {
  const repository = String(value || '').trim().toLowerCase();
  if (!/^[a-z0-9_.-]{1,100}\/[a-z0-9_.-]{1,100}$/.test(repository)) {
    throw new Error('GitHub 仓库标识不合法');
  }
  return repository;
}

function normalizeRunId(value: unknown): string {
  let runId: string;
  if (typeof value === 'number') {
    if (!Number.isSafeInteger(value) || value <= 0) throw new Error('GitHub Run ID 不合法');
    runId = String(value);
  } else {
    runId = String(value || '').trim();
  }

  if (!/^\d{1,32}$/.test(runId) || BigInt(runId) <= 0n) {
    throw new Error('GitHub Run ID 不合法');
  }
  return runId.replace(/^0+(?=\d)/, '');
}

function normalizeGithubStatus(value: unknown): CiTaskStatus {
  const status = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (status === 'completed') return 'completed';
  if (status === 'in_progress') return 'in_progress';
  if (['queued', 'requested', 'waiting', 'pending'].includes(status)) return 'queued';
  return 'unknown';
}

function safeString(value: unknown, maxLength: number): string {
  return typeof value === 'string' ? value.trim().slice(0, maxLength) : '';
}

function safeNullableString(value: unknown, maxLength: number): string | null {
  const text = safeString(value, maxLength);
  return text || null;
}

function parseDate(value: unknown): Date | null {
  if (typeof value !== 'string' || !value.trim()) return null;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? null : date;
}

function dateToIso(value: Date | string | null | undefined): string | null {
  if (!value) return null;
  const date = value instanceof Date ? value : new Date(value);
  return Number.isNaN(date.getTime()) ? null : date.toISOString();
}

function workflowUrl(repository: string, runId: string): string {
  return `https://github.com/${repository}/actions/runs/${runId}`;
}

function releaseVersionIdentity(
  task: Pick<CiTask, 'project' | 'repository' | 'workflowRunId'>,
): string {
  return `${task.project}\u0000${task.repository}\u0000${task.workflowRunId}`;
}

function releaseRequestKey(
  task: Pick<CiTask, 'repository' | 'workflowRunId'>,
): string {
  return `github:${task.repository}:${task.workflowRunId}`;
}

async function resolveReleaseAssociationsFromDatabase(
  tasks: readonly ReleaseVersionCandidate[],
): Promise<Map<string, ReleaseAssociation>> {
  const candidates = tasks.filter((task) => task.kind === 'release');
  if (candidates.length === 0) return new Map();

  await ensureDataSourceInitialized();
  const repository = AppDataSource.getRepository(BuildRelease);
  const releases: Array<Pick<BuildRelease, 'id' | 'project' | 'version' | 'requestKey'>> = [];
  const candidatesByProject = new Map<string, ReleaseVersionCandidate[]>();
  for (const candidate of candidates) {
    const projectCandidates = candidatesByProject.get(candidate.project) ?? [];
    projectCandidates.push(candidate);
    candidatesByProject.set(candidate.project, projectCandidates);
  }
  for (const [project, projectCandidates] of candidatesByProject) {
    const requestKeys = [...new Set(projectCandidates.map(releaseRequestKey))];
    for (let index = 0; index < requestKeys.length; index += 100) {
      releases.push(...await repository.find({
        select: {
          id: true,
          project: true,
          version: true,
          requestKey: true,
        },
        where: {
          project,
          requestKey: In(requestKeys.slice(index, index + 100)),
        },
      }));
    }
  }

  const releasesByIdentity = new Map(releases.flatMap((release) => (
    release.requestKey
      ? [[`${release.project}\u0000${release.requestKey}`, {
        releaseId: release.id,
        version: release.version,
      }] as const]
      : []
  )));
  return new Map(candidates.flatMap((task) => {
    const association = releasesByIdentity.get(`${task.project}\u0000${releaseRequestKey(task)}`);
    return association == null
      ? []
      : [[releaseVersionIdentity(task), association] as const];
  }));
}

async function resolveReleaseForVersionFromDatabase(
  project: string,
  version: number,
): Promise<ReleaseVersionRecord | null> {
  await ensureDataSourceInitialized();
  const release = await AppDataSource.getRepository(BuildRelease).findOne({
    select: {
      id: true,
      version: true,
      requestKey: true,
    },
    where: { project, version },
  });
  if (!release?.requestKey) return null;
  return {
    releaseId: release.id,
    version: release.version,
    requestKey: release.requestKey,
  };
}

function safeJobUrl(
  value: unknown,
  repository: string,
  runId: string,
  jobId: string,
): string {
  const fallback = workflowUrl(repository, runId);
  if (typeof value !== 'string') return fallback;
  try {
    const url = new URL(value);
    const expectedPath = `/${repository}/actions/runs/${runId}/job/${jobId}`;
    if (
      url.origin !== 'https://github.com' ||
      url.pathname !== expectedPath ||
      url.username ||
      url.password
    ) {
      return fallback;
    }
    url.search = '';
    url.hash = '';
    url.username = '';
    url.password = '';
    return url.toString();
  } catch {
    return fallback;
  }
}

function normalizeJobs(value: unknown, repository: string, runId: string): CiTaskJob[] {
  if (!Array.isArray(value)) return [];
  return value.slice(0, 100).flatMap((rawJob) => {
    if (!rawJob || typeof rawJob !== 'object') return [];
    const job = rawJob as Record<string, unknown>;
    let id: string;
    try {
      id = normalizeRunId(job.id);
    } catch {
      return [];
    }

    const rawSteps = Array.isArray(job.steps) ? job.steps : [];
    const steps = rawSteps.slice(0, 200).flatMap((rawStep) => {
      if (!rawStep || typeof rawStep !== 'object') return [];
      const step = rawStep as Record<string, unknown>;
      const number = Number(step.number);
      if (!Number.isSafeInteger(number) || number < 0) return [];
      return [{
        number,
        name: safeString(step.name, 200) || `Step ${number}`,
        status: safeString(step.status, 50) || 'unknown',
        conclusion: safeNullableString(step.conclusion, 50),
        startedAt: dateToIso(parseDate(step.started_at)),
        completedAt: dateToIso(parseDate(step.completed_at)),
      }];
    });

    return [{
      id,
      name: safeString(job.name, 200) || 'GitHub Actions job',
      status: safeString(job.status, 50) || 'unknown',
      conclusion: safeNullableString(job.conclusion, 50),
      htmlUrl: safeJobUrl(job.html_url, repository, runId, id),
      steps,
    }];
  });
}

function isLiveTask(task: Pick<CiTask, 'status' | 'conclusion'>): boolean {
  return task.status !== 'completed' && task.conclusion !== 'stale';
}

function hasTerminalJobsSnapshot(
  jobs: CiTaskJob[],
  confirmedEmptySnapshot: boolean,
): boolean {
  if (jobs.length === 0) return confirmedEmptySnapshot;
  return jobs.every((job) => (
    job.status.trim().toLowerCase() === 'completed' &&
    job.conclusion !== null &&
    job.steps.every((step) => step.status.trim().toLowerCase() === 'completed')
  ));
}

async function mapWithConcurrency<T, R>(
  items: readonly T[],
  concurrency: number,
  mapper: (item: T) => Promise<R>,
): Promise<R[]> {
  const results = new Array<R>(items.length);
  let nextIndex = 0;
  async function worker() {
    while (nextIndex < items.length) {
      const index = nextIndex;
      nextIndex += 1;
      results[index] = await mapper(items[index]);
    }
  }
  await Promise.all(
    Array.from({ length: Math.min(Math.max(1, concurrency), items.length) }, () => worker()),
  );
  return results;
}

export class CiTaskService {
  private readonly getRepositoryImpl: () => Promise<CiTaskRepository>;
  private readonly resolveReleaseAssociations: ReleaseAssociationResolver;
  private readonly resolveReleaseForVersion: ReleaseVersionResolver;
  private readonly fetchImpl: typeof fetch;
  private readonly now: () => Date;
  private readonly cacheTtlMs: number;
  private readonly recentWindowMs: number;
  private readonly staleAfterMs: number;
  private readonly githubRequestTimeoutMs: number;
  private readonly refreshCache = new Map<number, { expiresAt: number; task: CiTaskView }>();
  private readonly pendingRefreshes = new Map<number, Promise<CiTaskView>>();
  private readonly liveJobLogs = new Map<
    number,
    Omit<CiTaskJobLogView, 'jobId'> & { streamId: string; sequence: number }
  >();

  constructor(options: CiTaskServiceOptions = {}) {
    this.getRepositoryImpl = options.getRepository || getDefaultRepository;
    this.resolveReleaseAssociations = options.resolveReleaseAssociations ||
      resolveReleaseAssociationsFromDatabase;
    this.resolveReleaseForVersion = options.resolveReleaseForVersion ||
      resolveReleaseForVersionFromDatabase;
    this.fetchImpl = options.fetchImpl || fetch;
    this.now = options.now || (() => new Date());
    this.cacheTtlMs = options.cacheTtlMs ?? DEFAULT_CACHE_TTL_MS;
    this.recentWindowMs = options.recentWindowMs ?? DEFAULT_RECENT_WINDOW_MS;
    this.staleAfterMs = options.staleAfterMs ?? DEFAULT_STALE_AFTER_MS;
    this.githubRequestTimeoutMs = Math.max(
      1,
      options.githubRequestTimeoutMs ?? DEFAULT_GITHUB_REQUEST_TIMEOUT_MS,
    );
  }

  async initialize(): Promise<void> {
    await this.getRepositoryImpl();
  }

  async upsertTask(input: UpsertCiTaskInput): Promise<CiTaskView> {
    const repository = await this.getRepositoryImpl();
    const project = normalizeProject(input.project);
    const githubRepository = normalizeRepository(input.repository);
    const runId = normalizeRunId(input.workflowRunId);
    const identity = {
      provider: 'github' as const,
      repository: githubRepository,
      workflowRunId: runId,
    };
    const existing = await repository.findOneBy(identity);
    if (existing) {
      if (existing.kind !== input.kind || existing.project !== project) {
        throw new Error('该 GitHub Run 已关联到其他 CI 任务');
      }
      const displayName = safeNullableString(input.displayName, 200);
      const saved = await repository.update(
        existing.id,
        displayName === null ? {} : { displayName },
      );
      this.refreshCache.delete(saved.id);
      return this.toView(saved);
    }

    const entity = repository.create({
      ...identity,
      kind: input.kind,
      project,
      displayName: safeNullableString(input.displayName, 200),
      workflowUrl: workflowUrl(githubRepository, runId),
      status: 'queued',
      conclusion: null,
      jobs: [],
      providerUpdatedAt: null,
      runStartedAt: null,
      completedAt: null,
    });

    try {
      const saved = await repository.save(entity);
      if (saved.kind !== input.kind || saved.project !== project) {
        throw new Error('该 GitHub Run 已关联到其他 CI 任务');
      }
      this.refreshCache.delete(saved.id);
      return this.toView(saved);
    } catch (error) {
      // Dispatch and reserve can observe the same run concurrently. The unique provider identity
      // makes the write idempotent; on a duplicate race, return the winner without resetting it.
      const winner = await repository.findOneBy(identity);
      if (!winner) throw error;
      if (winner.kind !== input.kind || winner.project !== project) {
        throw new Error('该 GitHub Run 已关联到其他 CI 任务');
      }
      return this.toView(winner);
    }
  }

  async upsertReleaseFromBuildInfo(
    projectInput: string,
    buildInfo?: Record<string, unknown>,
  ): Promise<CiTaskView | null> {
    if (buildInfo?.deploySource === 'gitlab') return null;
    const github = buildInfo?.github;
    if (!github || typeof github !== 'object') return null;
    const value = github as Record<string, unknown>;

    let project: string;
    let repository: string;
    let runId: string;
    try {
      project = normalizeProject(projectInput);
      repository = normalizeRepository(value.repository);
      runId = normalizeRunId(value.runId);
    } catch {
      return null;
    }
    const projectRepository = `${getGithubOwner() ?? ''}/${project}`;
    const isProjectRun = repository === projectRepository;
    const isCentralRun = repository === getCentralReleaseRepository() &&
      buildInfo?.sourceRepository === projectRepository;
    if (!isProjectRun && !isCentralRun) return null;
    const expectedUrl = workflowUrl(repository, runId);
    if (value.runUrl != null && value.runUrl !== expectedUrl) return null;
    return this.upsertTask({
      kind: 'release',
      project,
      repository,
      workflowRunId: runId,
    });
  }

  async withDispatchLock<T>(
    projectInput: string,
    kind: CiTaskKind,
    operation: () => Promise<T>,
  ): Promise<T> {
    const project = normalizeProject(projectInput);
    await ensureDataSourceInitialized();
    const queryRunner = AppDataSource.createQueryRunner();
    await queryRunner.connect();
    let projectLock: ProjectReleaseLock | null = null;

    try {
      // Reuse the existing project-wide release mutex. It is intentionally stronger than a
      // project/kind mutex: bootstrap/build dispatch and release reservation cannot race for the
      // same project, while `kind` remains explicit at the call site and active-task lookup.
      void kind;
      projectLock = await acquireProjectReleaseLock(
        queryRunner,
        project,
        DISPATCH_LOCK_TIMEOUT_SECONDS,
      );
      return await operation();
    } finally {
      await projectLock?.release();
      await queryRunner.release();
    }
  }

  async findActiveTask(
    projectInput: string,
    kind: CiTaskKind,
  ): Promise<CiTaskView | null> {
    const project = normalizeProject(projectInput);
    const repository = await this.getRepositoryImpl();
    const rows = await repository.find();
    const candidates = rows.filter((candidate) => (
      candidate.project === project &&
      candidate.kind === kind &&
      isLiveTask(candidate)
    )).sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
      .slice(0, DEFAULT_LIST_LIMIT);
    for (const task of candidates) {
      // Dispatch idempotency must not trust a short-lived list/detail cache: a task can complete
      // inside that cache window and should immediately stop blocking a new explicit build.
      const refreshed = await this.refreshTask(task, true);
      if (isLiveTask(refreshed)) return refreshed;
    }
    return null;
  }

  async listTasks(options: ListCiTasksOptions = {}): Promise<CiTaskView[]> {
    const project = options.project == null ? null : normalizeProject(options.project);
    const kind = options.kind ?? null;
    if (kind !== null && kind !== 'bootstrap' && kind !== 'release') {
      throw new Error('CI 任务类型不合法');
    }
    const version = options.version == null ? null : normalizeVersion(options.version);
    const limit = options.limit == null ? DEFAULT_LIST_LIMIT : normalizeListLimit(options.limit);
    if (version !== null && project === null) {
      throw new Error('按版本读取 CI 活动时必须提供项目');
    }
    if (version !== null && kind === 'bootstrap') {
      throw new Error('项目创建任务没有发布版本');
    }
    const repository = await this.getRepositoryImpl();
    const cutoff = new Date(this.now().getTime() - this.recentWindowMs);
    const rows = await repository.find();
    const newestFirst = (left: CiTask, right: CiTask) => (
      right.createdAt.getTime() - left.createdAt.getTime()
    );
    const activeFirst = (left: CiTask, right: CiTask) => (
      Number(isLiveTask(right)) - Number(isLiveTask(left)) || newestFirst(left, right)
    );
    if (project !== null) {
      const projectRows = rows.filter((task) => (
        task.project === project &&
        (kind === null || task.kind === kind)
      ));
      if (version !== null) {
        const release = await this.resolveReleaseForVersion(project, version);
        if (!release) return [];
        const scopedRows = projectRows.filter((task) => (
          task.kind === 'release' && releaseRequestKey(task) === release.requestKey
        )).sort(activeFirst).slice(0, limit);
        const associations = new Map(scopedRows.map((task) => [
          releaseVersionIdentity(task),
          { releaseId: release.releaseId, version: release.version },
        ]));
        const views = await mapWithConcurrency(scopedRows, 3, (task) => (
          isLiveTask(task) ? this.refreshTask(task) : Promise.resolve(this.toView(task))
        ));
        return views.map((view) => this.withReleaseAssociation(view, associations));
      }
      const scopedRows = projectRows.sort(activeFirst).slice(0, limit);
      const associations = await this.resolveTaskAssociations(scopedRows);
      const views = await mapWithConcurrency(scopedRows, 3, (task) => (
        isLiveTask(task) ? this.refreshTask(task) : Promise.resolve(this.toView(task))
      ));
      return views.map((view) => this.withReleaseAssociation(view, associations));
    }
    const eligibleRows = kind === null ? rows : rows.filter((task) => task.kind === kind);
    const activeRows = eligibleRows.filter(isLiveTask)
      .sort(newestFirst)
      .slice(0, limit);
    const recentRows = eligibleRows.filter((task) => (
      !isLiveTask(task) && task.createdAt.getTime() >= cutoff.getTime()
    ))
      .sort(newestFirst)
      .slice(0, limit);
    const selected = Array.from(
      new Map([...activeRows, ...recentRows].map((task) => [task.id, task])).values(),
    ).sort(activeFirst).filter((task) => (
      isLiveTask(task) || task.createdAt.getTime() >= cutoff.getTime()
    )).slice(0, limit);
    const associations = await this.resolveTaskAssociations(selected);
    const views = await mapWithConcurrency(selected, 3, (task) => (
      isLiveTask(task) ? this.refreshTask(task) : Promise.resolve(this.toView(task))
    ));
    return views.map((view) => this.withReleaseAssociation(view, associations));
  }

  async getTask(id: number): Promise<CiTaskView | null> {
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    const repository = await this.getRepositoryImpl();
    const task = await repository.findOneBy({ id });
    if (!task) return null;
    const associations = await this.resolveTaskAssociations([task]);
    const view = isLiveTask(task) ? await this.refreshTask(task) : this.toView(task);
    return this.withReleaseAssociation(view, associations);
  }

  async getJobLogs(id: number, jobIdInput: string): Promise<CiTaskJobLogView | null> {
    if (!Number.isSafeInteger(id) || id <= 0) return null;
    let jobId: string;
    try {
      jobId = normalizeRunId(jobIdInput);
    } catch {
      return null;
    }

    const repository = await this.getRepositoryImpl();
    const task = await repository.findOneBy({ id });
    if (!task || !task.jobs.some((job) => job.id === jobId)) return null;

    try {
      const githubLogs = await this.githubJobLogsRequest(task.repository, jobId, id);
      if (githubLogs.available) return githubLogs;
      return this.liveJobLogView(id, jobId) ?? githubLogs;
    } catch (error) {
      const liveLogs = this.liveJobLogView(id, jobId);
      if (liveLogs) return liveLogs;
      throw error;
    }
  }

  async ingestLiveJobLog(input: IngestCiTaskLiveLogInput): Promise<CiTaskJobLogView | null> {
    const repositoryName = normalizeRepository(input.repository);
    const workflowRunId = normalizeRunId(input.workflowRunId);
    const streamId = safeString(input.streamId, 200);
    if (!/^[a-z0-9_.:-]{1,200}$/i.test(streamId)) {
      throw new Error('实时日志流标识不合法');
    }
    if (!Number.isSafeInteger(input.sequence) || input.sequence <= 0) {
      throw new Error('实时日志序号不合法');
    }
    if (typeof input.content !== 'string' || input.content.length > MAX_LIVE_JOB_LOG_CHARS) {
      throw new Error(`实时日志内容不能超过 ${MAX_LIVE_JOB_LOG_CHARS} 个字符`);
    }

    const repository = await this.getRepositoryImpl();
    const task = await repository.findOneBy({
      provider: 'github',
      repository: repositoryName,
      workflowRunId,
    });
    if (!task) return null;

    const existing = this.liveJobLogs.get(task.id);
    if (
      existing &&
      existing.streamId === streamId &&
      existing.sequence >= input.sequence
    ) {
      return this.liveJobLogView(task.id, '');
    }
    const view = {
      taskId: task.id,
      available: true,
      content: input.content.replace(/\r\n?/g, '\n'),
      truncated: Boolean(input.truncated),
      fetchedAt: this.now().toISOString(),
      source: 'runner' as const,
      streamId,
      sequence: input.sequence,
    };
    this.liveJobLogs.set(task.id, view);
    return this.liveJobLogView(task.id, '');
  }

  private liveJobLogView(taskId: number, jobId: string): CiTaskJobLogView | null {
    const logs = this.liveJobLogs.get(taskId);
    if (!logs) return null;
    const { streamId: _streamId, sequence: _sequence, ...view } = logs;
    return { ...view, jobId };
  }

  private async resolveTaskAssociations(
    tasks: readonly CiTask[],
  ): Promise<Map<string, ReleaseAssociation>> {
    const candidates = tasks.filter((task) => task.kind === 'release');
    if (candidates.length === 0) return new Map();
    try {
      return await this.resolveReleaseAssociations(candidates);
    } catch {
      // Version enrichment is observational. Keep CI progress available if the release table is
      // temporarily unavailable. Exact version queries fail closed to an empty result because
      // they cannot prove an association.
      return new Map();
    }
  }

  private withReleaseAssociation(
    view: CiTaskView,
    associations: ReadonlyMap<string, ReleaseAssociation>,
  ): CiTaskView {
    const association = view.kind === 'release'
      ? associations.get(releaseVersionIdentity(view))
      : null;
    return {
      ...view,
      releaseId: association?.releaseId ?? null,
      version: association?.version ?? null,
    };
  }

  private async refreshTask(task: CiTask, force = false): Promise<CiTaskView> {
    if (!force) {
      const cached = this.refreshCache.get(task.id);
      if (cached && cached.expiresAt > this.now().getTime()) return cached.task;
    }

    const pending = this.pendingRefreshes.get(task.id);
    if (pending) return pending;

    const refresh = this.refreshTaskUncached(task).finally(() => {
      this.pendingRefreshes.delete(task.id);
    });
    this.pendingRefreshes.set(task.id, refresh);
    return refresh;
  }

  private async latestStoredTaskView(fallback: CiTask): Promise<CiTaskView> {
    try {
      const repository = await this.getRepositoryImpl();
      const latest = await repository.findOneBy({ id: fallback.id });
      return this.toView(latest ?? fallback);
    } catch {
      // A storage outage must still preserve the snapshot that was readable before refresh.
      return this.toView(fallback);
    }
  }

  private async refreshTaskUncached(task: CiTask): Promise<CiTaskView> {
    let view: CiTaskView;
    try {
      // The public contract deliberately has no invented failure state. If GitHub never provides
      // a terminal result (lost credentials, deleted run, or a wedged workflow), stop polling
      // after one day and expose an honest unknown/stale snapshot instead of an eternal activity.
      if (this.now().getTime() - task.createdAt.getTime() >= this.staleAfterMs) {
        const staleTask: CiTaskUpdate = {
          status: 'unknown',
          conclusion: 'stale',
          completedAt: null,
        };
        const repository = await this.getRepositoryImpl();
        view = this.toView(await repository.update(task.id, staleTask));
        this.refreshCache.set(task.id, {
          expiresAt: this.now().getTime() + Math.max(0, this.cacheTtlMs),
          task: view,
        });
        return view;
      }

      const run = await this.githubRequest<GitHubRunResponse>(
        `/repos/${task.repository}/actions/runs/${task.workflowRunId}`,
      );
      const providerUpdatedAt = parseDate(run.updated_at);
      if (
        providerUpdatedAt &&
        task.providerUpdatedAt &&
        providerUpdatedAt.getTime() < task.providerUpdatedAt.getTime()
      ) {
        view = await this.latestStoredTaskView(task);
      } else {
        const jobsResponse = await this.githubRequest<GitHubJobsResponse>(
          `/repos/${task.repository}/actions/runs/${task.workflowRunId}/jobs?filter=latest&per_page=100`,
        );
        const providerStatus = normalizeGithubStatus(run.status);
        const jobs = normalizeJobs(jobsResponse.jobs, task.repository, task.workflowRunId);
        const confirmedEmptySnapshot = Boolean(
          jobs.length === 0 &&
          providerUpdatedAt &&
          task.providerUpdatedAt &&
          providerUpdatedAt.getTime() === task.providerUpdatedAt.getTime(),
        );
        // GitHub's Run endpoint can become terminal shortly before the Jobs endpoint catches up.
        // Keep the durable task refreshable until every returned Job/Step has also converged. A
        // cancelled/skipped Run may legitimately create no Jobs, so an unchanged second provider
        // snapshot confirms that empty result without accepting the first potentially-lagging read.
        const status = providerStatus === 'completed' && !hasTerminalJobsSnapshot(
          jobs,
          confirmedEmptySnapshot,
        )
          ? 'in_progress'
          : providerStatus;
        const runStartedAt = parseDate(run.run_started_at) || task.runStartedAt;
        const completionCandidate = parseDate(run.completed_at) || providerUpdatedAt;
        const refreshedTask: CiTaskUpdate = {
          status,
          conclusion: status === 'completed'
            ? safeNullableString(run.conclusion, 50)
            : null,
          providerUpdatedAt: providerUpdatedAt || task.providerUpdatedAt,
          runStartedAt,
          completedAt: status === 'completed'
            ? (completionCandidate || task.completedAt || this.now())
            : null,
          jobs,
        };
        const repository = await this.getRepositoryImpl();
        view = this.toView(await repository.update(task.id, refreshedTask));
      }
    } catch {
      // GitHub status is observational. Transient API/rate-limit/auth failures must preserve the
      // durable last-known state and must never turn into a false CI failure or expose a token.
      // Registration may have changed metadata while the provider request was in flight.
      view = await this.latestStoredTaskView(task);
    }

    this.refreshCache.set(task.id, {
      expiresAt: this.now().getTime() + Math.max(0, this.cacheTtlMs),
      task: view,
    });
    return view;
  }

  private async githubRequest<T>(path: string): Promise<T> {
    const controller = new AbortController();
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_resolve, reject) => {
      timeoutId = setTimeout(() => {
        controller.abort();
        reject(new Error('GitHub CI 状态请求超时'));
      }, this.githubRequestTimeoutMs);
    });

    try {
      const response = await Promise.race([
        this.fetchImpl(`https://api.github.com${path}`, {
          signal: controller.signal,
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${requireGithubToken()}`,
            'User-Agent': 'mofu-api',
            'X-GitHub-Api-Version': GITHUB_API_VERSION,
          },
        }),
        timeout,
      ]);
      if (!response.ok) {
        throw new Error(`GitHub CI 状态请求失败 (HTTP ${response.status})`);
      }
      return await response.json() as T;
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

  private async githubJobLogsRequest(
    repository: string,
    jobId: string,
    taskId: number,
  ): Promise<CiTaskJobLogView> {
    const controller = new AbortController();
    let timeoutId: ReturnType<typeof setTimeout> | null = null;
    const timeout = new Promise<never>((_resolve, reject) => {
      timeoutId = setTimeout(() => {
        controller.abort();
        reject(new Error('GitHub Job 日志请求超时'));
      }, this.githubRequestTimeoutMs);
    });

    try {
      const response = await Promise.race([
        this.fetchImpl(`https://api.github.com/repos/${repository}/actions/jobs/${jobId}/logs`, {
          signal: controller.signal,
          redirect: 'follow',
          headers: {
            Accept: 'application/vnd.github+json',
            Authorization: `Bearer ${requireGithubToken()}`,
            'User-Agent': 'mofu-api',
            'X-GitHub-Api-Version': GITHUB_API_VERSION,
          },
        }),
        timeout,
      ]);
      if (response.status === 404) {
        return {
          taskId,
          jobId,
          available: false,
          content: '',
          truncated: false,
          fetchedAt: this.now().toISOString(),
          source: 'github',
        };
      }
      if (!response.ok) {
        throw new Error(`GitHub Job 日志请求失败 (HTTP ${response.status})`);
      }

      const log = await readResponseTextWithLimit(response, MAX_JOB_LOG_BYTES);
      return {
        taskId,
        jobId,
        available: true,
        content: log.content.replace(/\r\n?/g, '\n'),
        truncated: log.truncated,
        fetchedAt: this.now().toISOString(),
        source: 'github',
      };
    } finally {
      if (timeoutId) clearTimeout(timeoutId);
    }
  }

  private toView(task: CiTask): CiTaskView {
    return {
      id: task.id,
      kind: task.kind,
      project: task.project,
      releaseId: null,
      version: null,
      displayName: task.displayName,
      repository: task.repository,
      workflowRunId: String(task.workflowRunId),
      workflowUrl: task.workflowUrl,
      status: task.status,
      conclusion: task.conclusion,
      createdAt: dateToIso(task.createdAt) || this.now().toISOString(),
      runStartedAt: dateToIso(task.runStartedAt),
      completedAt: dateToIso(task.completedAt),
      jobs: Array.isArray(task.jobs) ? task.jobs : [],
    };
  }
}

export const ciTaskService = new CiTaskService();
