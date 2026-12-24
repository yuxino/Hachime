import type { EntityManager, Repository } from 'typeorm';
import { assertReleaseArtifacts } from './release-integrity';
import { versionLabel } from '../utils/version-label';
import {
  ConditionalRolloutValidationError,
  evaluateConditionalRolloutRules,
  normalizeConditionalRolloutRules,
  type ConditionalRolloutAction,
  type ConditionalRolloutContext,
  type ConditionalRolloutMatch,
  type ConditionalRolloutRules,
  type RolloutDeviceClass,
} from '../config/conditional-rollout';
import { AppDataSource, ensureDataSourceInitialized } from '../config/database';
import { buildDomainUrl, buildVersionDomain, normalizeReleaseProject } from '../config/release';
import { BuildRelease, type BuildReleaseStatus } from '../entities/build-release.entity';
import {
  ProjectReleasePolicy,
  type ProjectBuildMode,
} from '../entities/project-release-policy.entity';
import {
  acquireProjectReleaseLock,
  beginReleaseTransaction,
  withSqliteConnection,
  type ReleaseTransaction,
  getPessimisticWriteLockOption,
  type ProjectReleaseLock,
} from '../utils/project-release-lock';

const MAX_POLICY_REVISION = 0xffff_ffff;
const DEFAULT_RULES: ConditionalRolloutRules = {
  schemaVersion: 1,
  groups: [],
};

type ProjectReleasePolicyStatusCode = 400 | 404 | 409;

export class ProjectReleasePolicyError extends Error {
  constructor(message: string, readonly statusCode: ProjectReleasePolicyStatusCode) {
    super(message);
    this.name = 'ProjectReleasePolicyError';
  }
}

export type ProjectReleaseBuildSummary = {
  id: number;
  project: string;
  version: number;
  previewId: string | null;
  versionLabel: string | null;
  versionUrl: string | null;
  status: BuildReleaseStatus;
  isCurrent: boolean;
  publicUrl: string | null;
  createdAt: Date;
  activatedAt: Date | null;
};

export type ProjectReleasePolicyView = {
  project: string;
  buildMode: ProjectBuildMode;
  enabled: boolean;
  revision: number;
  candidateBuildId: number | null;
  rules: ConditionalRolloutRules;
  stableBuild: ProjectReleaseBuildSummary | null;
  candidateBuild: ProjectReleaseBuildSummary | null;
  createdAt?: Date;
  updatedAt?: Date;
};

export type UpdateProjectReleasePolicyInput = {
  expectedRevision: number;
  buildMode: ProjectBuildMode;
  enabled: boolean;
  candidateBuildId: number | null;
  rules: ConditionalRolloutRules;
};

export type ProjectReleasePolicyRevisionInput = {
  expectedRevision: number;
};

export type EvaluateProjectReleasePolicyInput = Partial<ConditionalRolloutContext>;

export type ProjectReleasePolicyEvaluation = {
  action: ConditionalRolloutAction;
  buildId: number;
  version: number;
  matchedRuleId: string | null;
  matchedGroup: ConditionalRolloutMatch | null;
  explanation: string;
  stableBuild: ProjectReleaseBuildSummary;
  candidateBuild: ProjectReleaseBuildSummary | null;
};

function policyError(message: string, statusCode: ProjectReleasePolicyStatusCode): never {
  throw new ProjectReleasePolicyError(message, statusCode);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function requireObject(value: unknown, label: string): Record<string, unknown> {
  if (!isPlainObject(value)) policyError(`${label} 必须是普通对象`, 400);
  return value;
}

function assertExactFields(
  value: Record<string, unknown>,
  fields: readonly string[],
  label: string,
): void {
  const allowed = new Set(fields);
  const unknown = Object.keys(value).filter((field) => !allowed.has(field));
  if (unknown.length > 0) {
    policyError(`${label} 包含未知字段: ${unknown.join(', ')}`, 400);
  }
}

function normalizeProject(value: string): string {
  try {
    return normalizeReleaseProject(value);
  } catch {
    return policyError('项目名格式不合法', 400);
  }
}

function requireRevision(value: unknown, label = 'expectedRevision'): number {
  if (
    !Number.isSafeInteger(value) ||
    Number(value) < 0 ||
    Number(value) > MAX_POLICY_REVISION
  ) {
    policyError(`${label} 必须是有效的非负整数`, 400);
  }
  return Number(value);
}

function requireCandidateBuildId(value: unknown): number | null {
  if (value === null) return null;
  if (!Number.isSafeInteger(value) || Number(value) <= 0) {
    policyError('candidateBuildId 必须是正整数或 null', 400);
  }
  return Number(value);
}

function normalizeRules(value: unknown): ConditionalRolloutRules {
  try {
    return normalizeConditionalRolloutRules(value);
  } catch (error) {
    if (error instanceof ConditionalRolloutValidationError) {
      return policyError(error.message, 400);
    }
    throw error;
  }
}

function normalizeUpdateInput(input: unknown): UpdateProjectReleasePolicyInput {
  const value = requireObject(input, '发布策略');
  assertExactFields(
    value,
    ['expectedRevision', 'buildMode', 'enabled', 'candidateBuildId', 'rules'],
    '发布策略',
  );
  const expectedRevision = requireRevision(value.expectedRevision);
  if (value.buildMode !== 'immediate' && value.buildMode !== 'stage') {
    policyError('buildMode 必须是 immediate 或 stage', 400);
  }
  if (typeof value.enabled !== 'boolean') {
    policyError('enabled 必须是布尔值', 400);
  }

  const candidateBuildId = requireCandidateBuildId(value.candidateBuildId);
  const rules = normalizeRules(value.rules);
  if (value.enabled && value.buildMode !== 'stage') {
    policyError('启用条件灰度前必须使用 stage 构建模式', 400);
  }
  if (value.buildMode === 'immediate' && candidateBuildId !== null) {
    policyError('immediate 构建模式不能保留候选版本', 400);
  }
  if (value.enabled && candidateBuildId === null) {
    policyError('启用条件灰度前必须选择候选版本', 400);
  }
  if (
    value.enabled &&
    !rules.groups.some((group) => group.enabled && group.action === 'candidate')
  ) {
    policyError('启用条件灰度至少需要一个已启用的候选规则组', 400);
  }

  return {
    expectedRevision,
    buildMode: value.buildMode,
    enabled: value.enabled,
    candidateBuildId,
    rules,
  };
}

function normalizeRevisionInput(input: unknown): ProjectReleasePolicyRevisionInput {
  const value = requireObject(input, '策略操作');
  assertExactFields(value, ['expectedRevision'], '策略操作');
  return { expectedRevision: requireRevision(value.expectedRevision) };
}

function requireOptionalString(
  value: unknown,
  fallback: string,
  label: string,
  maxLength: number,
): string {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || value.length > maxLength) {
    policyError(`${label} 必须是长度不超过 ${maxLength} 的字符串`, 400);
  }
  return value;
}

function normalizeContextRecord(
  value: unknown,
  label: string,
): Record<string, string | string[]> {
  if (value === undefined) return {};
  const record = requireObject(value, label);
  const normalized: Record<string, string | string[]> = {};
  for (const [key, entry] of Object.entries(record)) {
    if (!key || key.length > 128 || /[\u0000-\u001f\u007f]/.test(key)) {
      policyError(`${label} 包含无效键名`, 400);
    }
    if (typeof entry === 'string') {
      if (entry.length > 2048) policyError(`${label}.${key} 的值过长`, 400);
      normalized[key] = entry;
      continue;
    }
    if (
      Array.isArray(entry) &&
      entry.length <= 32 &&
      entry.every((item) => typeof item === 'string' && item.length <= 2048)
    ) {
      normalized[key] = [...entry];
      continue;
    }
    policyError(`${label}.${key} 必须是字符串或字符串数组`, 400);
  }
  return normalized;
}

function normalizeEvaluationInput(input: unknown): ConditionalRolloutContext {
  const value = requireObject(input, '评估上下文');
  assertExactFields(
    value,
    ['query', 'cookies', 'headers', 'path', 'domain', 'ip', 'device', 'bucket'],
    '评估上下文',
  );
  if (value.bucket !== undefined && (!Number.isInteger(value.bucket) || Number(value.bucket) < 0 || Number(value.bucket) > 99)) {
    policyError('模拟分组编号必须是 0 到 99 的整数', 400);
  }
  const device = value.device ?? 'desktop';
  if (!['mobile', 'tablet', 'desktop', 'bot'].includes(String(device))) {
    policyError('device 必须是 mobile、tablet、desktop 或 bot', 400);
  }

  return {
    query: normalizeContextRecord(value.query, 'query'),
    cookies: normalizeContextRecord(value.cookies, 'cookies'),
    headers: normalizeContextRecord(value.headers, 'headers'),
    path: requireOptionalString(value.path, '/', 'path', 2048),
    domain: requireOptionalString(value.domain, '', 'domain', 253),
    ip: requireOptionalString(value.ip, '', 'ip', 64),
    device: device as RolloutDeviceClass,
    ...(typeof value.bucket === 'number' ? { bucket: value.bucket } : {}),
  };
}

function normalizePresentationStatus(release: BuildRelease): BuildReleaseStatus {
  return release.status === 'active' && !release.isCurrent ? 'uploaded' : release.status;
}

function summarizeBuild(release: BuildRelease | null): ProjectReleaseBuildSummary | null {
  if (!release) return null;
  return {
    id: release.id,
    project: release.project,
    version: release.version,
    previewId: release.previewId,
    versionLabel: versionLabel(release.previewId, release.buildInfo),
    versionUrl: release.previewId
      ? buildDomainUrl(buildVersionDomain(release.project, release.version, release.previewId)) : null,
    status: normalizePresentationStatus(release),
    isCurrent: release.isCurrent,
    publicUrl: release.publicUrl,
    createdAt: release.createdAt,
    activatedAt: release.activatedAt,
  };
}

function buildPolicyView(
  project: string,
  policy: ProjectReleasePolicy | null,
  stableBuild: BuildRelease | null,
  candidateBuild: BuildRelease | null,
): ProjectReleasePolicyView {
  const rules = policy ? normalizeRules(policy.rules) : { ...DEFAULT_RULES, groups: [] };
  return {
    project,
    buildMode: policy?.buildMode ?? 'immediate',
    enabled: policy?.enabled ?? false,
    revision: policy?.revision ?? 0,
    candidateBuildId: policy?.candidateBuildId ?? null,
    rules,
    stableBuild: summarizeBuild(stableBuild),
    candidateBuild: summarizeBuild(candidateBuild),
    ...(policy?.createdAt ? { createdAt: policy.createdAt } : {}),
    ...(policy?.updatedAt ? { updatedAt: policy.updatedAt } : {}),
  };
}

function isPublishableCandidate(release: BuildRelease): boolean {
  return !release.isCurrent && (
    release.status === 'uploaded' || release.status === 'active'
  );
}

function assertExpectedRevision(
  policy: ProjectReleasePolicy | null,
  expectedRevision: number,
): void {
  if ((policy?.revision ?? 0) !== expectedRevision) {
    policyError('发布策略已被其他请求更新，请刷新后重试', 409);
  }
}

function incrementRevision(policy: ProjectReleasePolicy): void {
  if (policy.revision >= MAX_POLICY_REVISION) {
    policyError('发布策略 revision 已达到上限，无法继续更新', 409);
  }
  policy.revision += 1;
}

function isConcurrentMutationError(error: unknown): boolean {
  if (!error || typeof error !== 'object') return false;
  const candidate = error as {
    code?: unknown;
    errno?: unknown;
    driverError?: { code?: unknown; errno?: unknown };
  };
  const code = String(candidate.code || candidate.driverError?.code || '');
  const errno = Number(candidate.errno || candidate.driverError?.errno || 0);
  return ['ER_DUP_ENTRY', 'ER_LOCK_DEADLOCK', 'ER_LOCK_WAIT_TIMEOUT'].includes(code) ||
    [1062, 1205, 1213].includes(errno);
}

async function findStableBuild(
  repository: Repository<BuildRelease>,
  project: string,
  lock = false,
): Promise<BuildRelease | null> {
  return repository.findOne({
    where: { project, isCurrent: true },
    order: { version: 'DESC' },
    ...(lock ? getPessimisticWriteLockOption(repository.manager) : {}),
  });
}

async function findCandidateBuild(
  repository: Repository<BuildRelease>,
  candidateBuildId: number | null,
  project: string,
): Promise<BuildRelease | null> {
  if (candidateBuildId === null) return null;
  return repository.findOne({ where: { id: candidateBuildId, project } });
}

async function lockCandidateBuild(
  repository: Repository<BuildRelease>,
  candidateBuildId: number,
  project: string,
): Promise<BuildRelease> {
  const candidate = await repository.findOne({
    where: { id: candidateBuildId },
    ...getPessimisticWriteLockOption(repository.manager),
  });
  if (!candidate) policyError('候选版本不存在', 404);
  if (candidate.project !== project) policyError('候选版本不属于当前项目', 400);
  if (!isPublishableCandidate(candidate)) {
    policyError('候选版本必须是当前项目中尚未上线的可发布版本', 409);
  }
  return candidate;
}

export class ProjectReleasePolicyService {
  // Mutating callers must acquire the project advisory lock before using this row lock. The
  // advisory lock supplies the missing-row mutex that SQL isolation levels cannot guarantee.
  async lockProjectPolicy(
    project: string,
    manager: EntityManager,
  ): Promise<ProjectReleasePolicy | null> {
    return manager.getRepository(ProjectReleasePolicy).findOne({
      where: { project: normalizeProject(project) },
      ...getPessimisticWriteLockOption(manager),
    });
  }

  async getBuildMode(
    project: string,
    manager?: EntityManager,
  ): Promise<ProjectBuildMode> {
    const normalizedProject = normalizeProject(project);
    const repository = manager
      ? manager.getRepository(ProjectReleasePolicy)
      : (await ensureDataSourceInitialized()).getRepository(ProjectReleasePolicy);
    const policy = await repository.findOne({
      where: { project: normalizedProject },
      select: { buildMode: true },
    });
    const buildMode = policy?.buildMode ?? 'immediate';
    if (buildMode !== 'immediate' && buildMode !== 'stage') {
      throw new Error(`项目 ${normalizedProject} 的构建模式无效`);
    }

    return buildMode;
  }

  async withTransaction<T>(operation: (manager: EntityManager) => Promise<T>): Promise<T> {
    await ensureDataSourceInitialized();
    return withSqliteConnection(AppDataSource, () => AppDataSource.transaction(operation));
  }

  async getProjectPolicy(project: string): Promise<ProjectReleasePolicyView> {
    const normalizedProject = normalizeProject(project);
    return this.withTransaction(async (manager) => {
      const policy = await manager.getRepository(ProjectReleasePolicy).findOne({
        where: { project: normalizedProject },
      });
      const releases = manager.getRepository(BuildRelease);
      const stableBuild = await findStableBuild(releases, normalizedProject);
      const candidateBuild = await findCandidateBuild(
        releases,
        policy?.candidateBuildId ?? null,
        normalizedProject,
      );
      return buildPolicyView(normalizedProject, policy, stableBuild, candidateBuild);
    });
  }

  async updateProjectPolicy(
    project: string,
    input: unknown,
  ): Promise<ProjectReleasePolicyView> {
    const normalizedProject = normalizeProject(project);
    const normalizedInput = normalizeUpdateInput(input);

    return this.runMutation(normalizedProject, async (manager) => {
      const policies = manager.getRepository(ProjectReleasePolicy);
      const releases = manager.getRepository(BuildRelease);
      const existingPolicy = await this.lockProjectPolicy(normalizedProject, manager);
      assertExpectedRevision(existingPolicy, normalizedInput.expectedRevision);

      const candidateBuild = normalizedInput.candidateBuildId === null
        ? null
        : await lockCandidateBuild(
            releases,
            normalizedInput.candidateBuildId,
            normalizedProject,
          );
      const stableBuild = normalizedInput.enabled
        ? await findStableBuild(releases, normalizedProject, true)
        : await findStableBuild(releases, normalizedProject);
      if (normalizedInput.enabled && (!stableBuild || stableBuild.status !== 'active')) {
        policyError('启用条件灰度前必须存在可用的线上稳定版本', 409);
      }

      if (normalizedInput.enabled && candidateBuild) {
        await assertReleaseArtifacts(candidateBuild, manager);
      }
      const policy = existingPolicy || policies.create({
        project: normalizedProject,
        revision: 0,
      });
      policy.buildMode = normalizedInput.buildMode;
      policy.enabled = normalizedInput.enabled;
      policy.candidateBuildId = normalizedInput.candidateBuildId;
      policy.rules = normalizedInput.rules;
      incrementRevision(policy);
      const savedPolicy = await policies.save(policy);

      return buildPolicyView(
        normalizedProject,
        savedPolicy,
        stableBuild,
        candidateBuild,
      );
    });
  }

  async promoteCandidate(
    project: string,
    input: unknown,
  ): Promise<ProjectReleasePolicyView> {
    const normalizedProject = normalizeProject(project);
    const { expectedRevision } = normalizeRevisionInput(input);

    return this.runMutation(normalizedProject, async (manager) => {
      const policies = manager.getRepository(ProjectReleasePolicy);
      const releases = manager.getRepository(BuildRelease);
      const policy = await this.lockProjectPolicy(normalizedProject, manager);
      if (!policy) policyError('项目尚未保存发布策略', 404);
      assertExpectedRevision(policy, expectedRevision);
      if (policy.candidateBuildId === null) {
        policyError('当前发布策略没有候选版本', 409);
      }

      const candidateBuild = await lockCandidateBuild(
        releases,
        policy.candidateBuildId,
        normalizedProject,
      );
      await findStableBuild(releases, normalizedProject, true);
      await assertReleaseArtifacts(candidateBuild, manager);
      await releases.update(
        { project: normalizedProject, isCurrent: true },
        { isCurrent: false, status: 'uploaded' },
      );
      candidateBuild.status = 'active';
      candidateBuild.isCurrent = true;
      candidateBuild.failureReason = null;
      candidateBuild.activatedAt = new Date();
      const promotedBuild = await releases.save(candidateBuild);

      policy.enabled = false;
      policy.candidateBuildId = null;
      incrementRevision(policy);
      const savedPolicy = await policies.save(policy);
      return buildPolicyView(
        normalizedProject,
        savedPolicy,
        promotedBuild,
        null,
      );
    });
  }

  async discardCandidate(
    project: string,
    input: unknown,
  ): Promise<ProjectReleasePolicyView> {
    const normalizedProject = normalizeProject(project);
    const { expectedRevision } = normalizeRevisionInput(input);

    return this.runMutation(normalizedProject, async (manager) => {
      const policies = manager.getRepository(ProjectReleasePolicy);
      const releases = manager.getRepository(BuildRelease);
      const policy = await this.lockProjectPolicy(normalizedProject, manager);
      if (!policy) policyError('项目尚未保存发布策略', 404);
      assertExpectedRevision(policy, expectedRevision);

      policy.enabled = false;
      policy.candidateBuildId = null;
      incrementRevision(policy);
      const savedPolicy = await policies.save(policy);
      const stableBuild = await findStableBuild(releases, normalizedProject);
      return buildPolicyView(normalizedProject, savedPolicy, stableBuild, null);
    });
  }

  async evaluateProjectPolicy(
    project: string,
    input: unknown,
  ): Promise<ProjectReleasePolicyEvaluation> {
    const normalizedProject = normalizeProject(project);
    const context = normalizeEvaluationInput(input);

    return this.withTransaction(async (manager) => {
      const policy = await manager.getRepository(ProjectReleasePolicy).findOne({
        where: { project: normalizedProject },
      });
      const releases = manager.getRepository(BuildRelease);
      const stableBuild = await findStableBuild(releases, normalizedProject);
      if (!stableBuild || stableBuild.status !== 'active') {
        policyError('项目当前没有可用的线上稳定版本', 409);
      }
      const candidateBuild = await findCandidateBuild(
        releases,
        policy?.candidateBuildId ?? null,
        normalizedProject,
      );
      let match: ConditionalRolloutMatch | null = null;
      let storedRulesInvalid = false;
      if (policy?.enabled) {
        try {
          match = evaluateConditionalRolloutRules(
            normalizeConditionalRolloutRules(policy.rules),
            context,
          );
        } catch (error) {
          if (error instanceof ConditionalRolloutValidationError) {
            storedRulesInvalid = true;
          } else {
            throw error;
          }
        }
      }
      const candidateAvailable = Boolean(
        candidateBuild && isPublishableCandidate(candidateBuild),
      );
      const useCandidate = match?.action === 'candidate' && candidateAvailable;
      const selectedBuild = useCandidate ? candidateBuild as BuildRelease : stableBuild;
      const action: ConditionalRolloutAction = useCandidate ? 'candidate' : 'stable';

      return {
        action,
        buildId: selectedBuild.id,
        version: selectedBuild.version,
        matchedRuleId: match?.groupId ?? null,
        matchedGroup: match,
        explanation: !policy?.enabled
          ? '条件灰度未启用，使用线上稳定版本'
          : storedRulesInvalid
            ? '已保存的条件灰度规则无效，已回落线上稳定版本'
          : match?.action === 'candidate' && !candidateAvailable
            ? '规则命中候选版本，但候选不可用，已回落线上稳定版本'
            : match
              ? `命中规则组 ${match.groupName}，使用${action === 'candidate' ? '候选' : '线上稳定'}版本`
              : '没有规则命中，使用线上稳定版本',
        stableBuild: summarizeBuild(stableBuild) as ProjectReleaseBuildSummary,
        candidateBuild: summarizeBuild(candidateBuild),
      };
    });
  }

  async invalidateForFullActivation(
    policy: ProjectReleasePolicy | null,
    manager: EntityManager,
  ): Promise<boolean> {
    if (!policy || (!policy.enabled && policy.candidateBuildId === null)) return false;
    policy.enabled = false;
    policy.candidateBuildId = null;
    incrementRevision(policy);
    await manager.getRepository(ProjectReleasePolicy).save(policy);
    return true;
  }

  private async runMutation<T>(
    project: string,
    operation: (manager: EntityManager) => Promise<T>,
  ): Promise<T> {
    await ensureDataSourceInitialized();
    const queryRunner = AppDataSource.createQueryRunner();
    await queryRunner.connect();
    let projectLock: ProjectReleaseLock | null = null;
    let transaction: ReleaseTransaction | undefined;

    try {
      projectLock = await acquireProjectReleaseLock(queryRunner, project);
      transaction = await beginReleaseTransaction(queryRunner);
      const result = await operation(queryRunner.manager);
      await queryRunner.commitTransaction();
      return result;
    } catch (error) {
      await transaction?.rollback();
      if (error instanceof ProjectReleasePolicyError) throw error;
      if (isConcurrentMutationError(error)) {
        return policyError('发布策略同时被其他请求更新，请刷新后重试', 409);
      }
      throw error;
    } finally {
      await transaction?.release();
      await projectLock?.release();
      await queryRunner.release();
    }
  }
}

export const projectReleasePolicyService = new ProjectReleasePolicyService();
