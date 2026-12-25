import { activationHistory, uploadLabel } from './release-history';
import { releaseLabel, releaseAt } from '../../utils/release-identity';
import type { ProjectOverview, ReleaseBuild, ProjectReleasePolicy, RuntimeConfig } from '../../types';
import {
  hasBuildForWorkflowRun,
  type BuildDispatchFeedback,
} from '../../utils/build-dispatch';

export type ProjectReleaseStateKind =
  | 'empty'
  | 'awaiting-record'
  | 'dispatch-uncertain'
  | 'deleting'
  | 'building'
  | 'failed'
  | 'ready'
  | 'stable'
  | 'out-of-sync';

type ProjectReleaseActionKind =
  | 'dispatch'
  | 'open-workflow'
  | 'inspect-version'
  | 'refresh'
  | 'none';

type ProductionConsistency = 'synced' | 'inferred' | 'missing' | 'conflict';

type ProjectReleaseAction = {
  kind: ProjectReleaseActionKind;
  label: string;
  description: string;
  targetVersion: number | null;
};

export type ProjectReleaseState = {
  kind: ProjectReleaseStateKind;
  title: string;
  description: string;
  productionVersion: number | null;
  productionBuild: ReleaseBuild | null;
  productionConsistency: ProductionConsistency;
  latestDelivery: ReleaseBuild | null;
  pendingBuilds: readonly ReleaseBuild[];
  orderedBuilds: readonly ReleaseBuild[];
  productionProtected: boolean;
  canDispatch: boolean;
  nextAction: ProjectReleaseAction;
};

export type ProjectReleaseStateInput = {
  overview: Pick<
    ProjectOverview,
    'currentVersion' | 'currentPreviewId' | 'currentVersionLabel' | 'currentStatus' | 'lastBuildVersion' | 'lastBuildStatus' | 'lastBuildAt'
  > | null;
  runtime: Pick<RuntimeConfig, 'version' | 'status'> | null;
  builds: readonly ReleaseBuild[];
  activeRolloutVersion?: number | null;
  dispatchFeedback?: BuildDispatchFeedback | null;
  hasActiveReleaseTask?: boolean;
  buildMode?: ProjectReleasePolicy['buildMode'] | null;
};

export function deriveProjectReleaseState({
  overview,
  runtime,
  builds,
  activeRolloutVersion,
  dispatchFeedback = null,
  hasActiveReleaseTask = false,
  buildMode = null,
}: ProjectReleaseStateInput): ProjectReleaseState {
  const orderedBuilds = [...builds].sort(compareBuildsNewestFirst);
  const pendingBuilds = orderedBuilds.filter((build) => build.status === 'pending');
  const mode = (!hasActiveReleaseTask && pendingBuilds.length ? pendingBuilds[0].activationModeSnapshot : null) ?? buildMode;
  const outcome = mode === 'stage'
    ? '构建成功后生成候选版本，检查后需单独上线。'
    : mode === 'immediate'
      ? '构建成功后会自动上线。'
      : '发布策略尚未确认，请先核对发布设置；暂不能确定是否自动上线。';
  const production = deriveProduction(overview, runtime, orderedBuilds);
  const productionLabel = production.version == null ? '' : releaseLabel(releaseAt(production.version, overview, production.build));
  const latestDelivery = deriveLatestDelivery(orderedBuilds);
  const observedDispatch = dispatchFeedback?.workflowRunId != null
    ? hasBuildForWorkflowRun(orderedBuilds, dispatchFeedback.workflowRunId)
    : false;
  const unresolvedDispatch = dispatchFeedback != null && !observedDispatch;

  if (overview?.lastBuildStatus === 'deleting' || builds.some(build => build.status === 'deleting')) {
    return createState({
      kind: 'deleting',
      title: '待清理',
      description: '站点已停止服务，请重试删除以完成清理。',
      production: { version: null, build: null, consistency: 'missing' },
      latestDelivery, pendingBuilds: [], orderedBuilds, productionProtected: false, canDispatch: false,
      nextAction: { kind: 'none', label: '', description: '', targetVersion: null },
    });
  }

  if (hasActiveReleaseTask) {
    return createState({
      kind: 'building',
      title: '构建任务正在执行',
      description: production.version == null
        ? `GitHub Actions 正在执行首个版本构建。${outcome}`
        : `线上仍为 ${productionLabel}。${outcome}`,
      production,
      latestDelivery,
      pendingBuilds,
      orderedBuilds,
      productionProtected: production.version != null,
      canDispatch: false,
      nextAction: {
        kind: 'dispatch',
        label: '正在执行',
        description: '当前项目已有构建任务在 GitHub Actions 执行。',
        targetVersion: null,
      },
    });
  }

  if (production.consistency === 'conflict') {
    return createState({
      kind: 'out-of-sync',
      title: '生产状态待同步',
      description: '版本列表与线上运行信息不一致，刷新确认后再执行发布操作。',
      production,
      latestDelivery,
      pendingBuilds,
      orderedBuilds,
      productionProtected: false,
      canDispatch: false,
      nextAction: {
        kind: 'refresh',
        label: '刷新生产状态',
        description: '重新读取线上版本和版本记录。',
        targetVersion: null,
      },
    });
  }

  if (pendingBuilds.length > 0) {
    const pending = pendingBuilds[0];
    return createState({
      kind: 'building',
      title: pendingBuilds.length === 1
        ? `版本 ${releaseLabel(pending)} 构建中`
        : `${pendingBuilds.length} 个版本正在构建`,
      description: production.version == null
        ? `首个版本正在生成。${outcome}`
        : `线上仍为 ${productionLabel}。${outcome}`,
      production,
      latestDelivery: pending,
      pendingBuilds,
      orderedBuilds,
      productionProtected: production.version != null,
      canDispatch: false,
      nextAction: unresolvedDispatch
        ? {
            kind: 'open-workflow',
            label: '查看构建进度',
            description: '前往流水线确认当前任务。',
            targetVersion: pending.version,
          }
        : {
            kind: 'refresh',
            label: '刷新构建状态',
            description: '检查构建是否已完成。',
            targetVersion: pending.version,
          },
    });
  }

  if (unresolvedDispatch) {
    if (dispatchFeedback.trackingPersistenceFailed) {
      return createState({
        kind: 'dispatch-uncertain',
        title: 'GitHub 已启动构建',
        description: 'Hachime 未能保存这次运行的跟踪记录。请勿重复发起，可前往 GitHub 查看实际进度。',
        production,
        latestDelivery,
        pendingBuilds,
        orderedBuilds,
        productionProtected: production.version != null,
        canDispatch: false,
        nextAction: {
          kind: 'open-workflow',
          label: '在 GitHub 查看',
          description: '打开已启动的 GitHub Actions Run。',
          targetVersion: null,
        },
      });
    }

    const uncertain = dispatchFeedback.timedOut || dispatchFeedback.correlationUnknown;
    return createState({
      kind: uncertain ? 'dispatch-uncertain' : 'awaiting-record',
      title: uncertain ? '构建状态尚未确认' : '正在创建版本记录',
      description: uncertain
        ? '流水线可能仍在队列中；这不是构建失败，请先确认后再重试。'
        : 'GitHub 已接收任务，正在等待对应版本记录出现。',
      production,
      latestDelivery,
      pendingBuilds,
      orderedBuilds,
      productionProtected: production.version != null,
      canDispatch: false,
      nextAction: {
        kind: 'open-workflow',
        label: uncertain ? '打开流水线确认' : '查看流水线',
        description: '确认远端任务的真实执行状态。',
        targetVersion: null,
      },
    });
  }

  if (latestDelivery?.status === 'failed') {
    const productionProtected = production.version != null &&
      production.version !== latestDelivery.version;
    return createState({
      kind: 'failed',
      title: `版本 ${releaseLabel(latestDelivery)} 构建失败`,
      description: productionProtected
        ? `线上仍为 ${productionLabel}，本次失败没有影响生产内容。`
        : '当前没有可确认的线上版本，请先查看失败原因。',
      production,
      latestDelivery,
      pendingBuilds,
      orderedBuilds,
      productionProtected,
      canDispatch: true,
      nextAction: {
        kind: 'inspect-version',
        label: '查看失败详情',
        description: '检查失败原因和对应流水线。',
        targetVersion: latestDelivery.version,
      },
    });
  }

  if (
    latestDelivery?.status === 'uploaded' && activationHistory(latestDelivery) !== 'previous' &&
    latestDelivery.version !== production.version
  ) {
    return createState({
      kind: 'ready',
      title: `版本 ${releaseLabel(latestDelivery)} · ${uploadLabel(latestDelivery, activeRolloutVersion)}`,
      description: production.version == null
        ? '当前没有线上版本。上线前请先检查构建与预览。'
        : `线上仍为 ${productionLabel}，检查预览后再决定是否切换。`,
      production,
      latestDelivery,
      pendingBuilds,
      orderedBuilds,
      productionProtected: production.version != null,
      canDispatch: true,
      nextAction: {
        kind: 'inspect-version',
        label: `检查 ${releaseLabel(latestDelivery)}`,
        description: '预览并比较目标版本与当前生产版本。',
        targetVersion: latestDelivery.version,
      },
    });
  }

  if (production.version != null) {
    return createState({
      kind: 'stable',
      title: '线上运行正常',
      description: `可以开始下一次构建。${outcome}`,
      production,
      latestDelivery,
      pendingBuilds,
      orderedBuilds,
      productionProtected: false,
      canDispatch: true,
      nextAction: {
        kind: 'dispatch',
        label: '构建新版本',
        description: outcome,
        targetVersion: null,
      },
    });
  }

  return createState({
    kind: 'empty',
    title: '还没有线上版本',
    description: orderedBuilds.length > 0
      ? '现有版本都不能作为生产版本，请检查记录后重新构建。'
      : `从第一次构建开始。${outcome}`,
    production,
    latestDelivery,
    pendingBuilds,
    orderedBuilds,
    productionProtected: false,
    canDispatch: true,
    nextAction: {
      kind: 'dispatch',
      label: '构建首个版本',
      description: outcome,
      targetVersion: null,
    },
  });
}

type DerivedProduction = {
  version: number | null;
  build: ReleaseBuild | null;
  consistency: ProductionConsistency;
};

export function deriveProduction(
  overview: ProjectReleaseStateInput['overview'],
  runtime: ProjectReleaseStateInput['runtime'],
  builds: readonly ReleaseBuild[],
): DerivedProduction {
  const markedCurrentVersions = builds
    .filter((build) => build.isCurrent)
    .map((build) => build.version);
  const explicitVersions = [
    overview?.currentVersion ?? null,
    runtime?.version ?? null,
    ...markedCurrentVersions,
  ].filter((version): version is number => version != null);
  const uniqueVersions = [...new Set(explicitVersions)];
  const overviewStatusConflict = overview?.currentVersion != null &&
    overview.currentStatus != null &&
    overview.currentStatus !== 'active';
  const runtimeStatusConflict = runtime?.version != null &&
    runtime.status != null &&
    runtime.status !== 'active';

  if (
    uniqueVersions.length > 1 ||
    markedCurrentVersions.length > 1 ||
    overviewStatusConflict ||
    runtimeStatusConflict
  ) {
    const preferredVersion = overview?.currentVersion ?? runtime?.version ?? markedCurrentVersions[0] ?? null;
    return {
      version: preferredVersion,
      build: preferredVersion == null
        ? null
        : builds.find((build) => build.version === preferredVersion) ?? null,
      consistency: 'conflict',
    };
  }

  const version = uniqueVersions[0] ?? null;
  if (version == null) {
    return { version: null, build: null, consistency: 'missing' };
  }

  const build = builds.find((item) => item.version === version) ?? null;
  if (build && build.status !== 'active') {
    return { version, build, consistency: 'conflict' };
  }
  const hasMultipleSources = explicitVersions.length >= 2;
  const allSourcesAgree = explicitVersions.every((item) => item === version);

  return {
    version,
    build,
    consistency: build && hasMultipleSources && allSourcesAgree ? 'synced' : 'inferred',
  };
}

function deriveLatestDelivery(builds: readonly ReleaseBuild[]) {
  return builds[0] ?? null;
}

function compareBuildsNewestFirst(left: ReleaseBuild, right: ReleaseBuild) {
  const leftTime = Date.parse(left.createdAt);
  const rightTime = Date.parse(right.createdAt);
  const normalizedLeftTime = Number.isNaN(leftTime) ? 0 : leftTime;
  const normalizedRightTime = Number.isNaN(rightTime) ? 0 : rightTime;

  return normalizedRightTime - normalizedLeftTime ||
    right.version - left.version ||
    right.id - left.id;
}

function createState(input: {
  kind: ProjectReleaseStateKind;
  title: string;
  description: string;
  production: DerivedProduction;
  latestDelivery: ReleaseBuild | null;
  pendingBuilds: readonly ReleaseBuild[];
  orderedBuilds: readonly ReleaseBuild[];
  productionProtected: boolean;
  canDispatch: boolean;
  nextAction: ProjectReleaseAction;
}): ProjectReleaseState {
  return {
    kind: input.kind,
    title: input.title,
    description: input.description,
    productionVersion: input.production.version,
    productionBuild: input.production.build,
    productionConsistency: input.production.consistency,
    latestDelivery: input.latestDelivery,
    pendingBuilds: input.pendingBuilds,
    orderedBuilds: input.orderedBuilds,
    productionProtected: input.productionProtected,
    canDispatch: input.canDispatch,
    nextAction: input.nextAction,
  };
}
