import { releaseLabel, releaseAt, releaseHint } from '../../utils/release-identity';
import { locale } from '../../i18n/locale';
import { useState, type ReactNode } from 'react';
import {
  Activity,
  ArrowRight,
  ArrowUpRight,
  Ban,
  BarChart3,
  Check,
  CircleAlert,
  CircleDashed,
  Clock3,
  Code2,
  FlaskConical,
  Loader2,
  PackageOpen,
  RefreshCw,
  RotateCcw,
} from 'lucide-react';
import type {
  CiTask,
  ProjectOverview,
  ProjectRuntimeSettings,
  ReleaseBuild,
  ProjectReleasePolicy,
  RuntimeConfig,
} from '../../types';
import type { BuildDispatchFeedback } from '../../utils/build-dispatch';
import { getGitLabRelease, isGitLabBuild } from '../../utils/gitlab';
import { isProjectOffline } from '../../utils/project-list-state';
import { getProjectPreview, getProjectLivePage, isPrivatePreview } from '../../utils/project-preview';
import { activationAction, uploadLabel } from './release-history';
import { MobileDebug } from './MobileDebug';
import { PreviewActions } from './PreviewActions';
import { isReleaseBuildPublishable } from '../../utils/release-build';
import type { ReleaseArtifactManifest } from '../../utils/release-artifact-manifest';
import { SegmentedControl } from '../../components/ui/SegmentedControl';
import {
  getReleaseCiTaskForVersion,
  getCiTaskMessage,
  getCiTaskStateLabel,
  normalizeCiTaskState,
  selectCiTaskStep,
} from '../ci/ci-task';
import {
  deriveProjectReleaseState,
  type ProjectReleaseState,
  type ProjectReleaseStateKind,
} from './release-state';
import { BuildArtifactPanel } from './BuildArtifactPanel';
import { BuildHistoryBrowser } from './BuildHistoryBrowser';
import { VersionTelemetryPanel } from './VersionTelemetryPanel';
import { StatusBadge } from '../../components/ui/StatusBadge';

export type ProjectWorkspaceContext = {
  routingMode?: ProjectRuntimeSettings['routingMode'] | null;
  accessPolicy?: ProjectRuntimeSettings['accessPolicy'] | null;
  enabledDomainCount?: number | null;
  domainCount?: number | null;
  enabledScriptCount?: number | null;
  scriptCount?: number | null;
  isLoading?: boolean;
  hasError?: boolean;
};

export type ProjectWorkspacePendingAction = 'dispatch' | 'activate' | 'refresh' | null;

export type ProjectReleaseHeaderSummaryProps = {
  releaseStatus?: 'loading' | 'error' | 'ready';
  rolloutPolicy?: ProjectReleasePolicy | null;
  overview: ProjectOverview | null;
  runtime: RuntimeConfig | null;
  builds: readonly ReleaseBuild[];
  buildMode?: ProjectReleasePolicy['buildMode'] | null;
  dispatchFeedback?: BuildDispatchFeedback | null;
  activeReleaseTask?: CiTask | null;
  liveUrl?: string | null;
  context?: ProjectWorkspaceContext;
  onOpenSettings?: () => void;
  className?: string;
};

export type ProjectWorkspaceProps = {
  project: string;
  offline?: boolean;
  overview: ProjectOverview | null;
  runtime: RuntimeConfig | null;
  builds: readonly ReleaseBuild[];
  buildMode?: ProjectReleasePolicy['buildMode'] | null;
  dispatchFeedback?: BuildDispatchFeedback | null;
  activeReleaseTask?: CiTask | null;
  activityTask?: CiTask | null;
  releaseTasks?: readonly CiTask[];
  workflowUrl?: string | null;
  activityPanel?: ReactNode;
  environmentIdentity?: ReactNode;
  artifactManifest?: ReleaseArtifactManifest | null;
  artifactManifestLoading?: boolean;
  artifactManifestError?: string | null;
  selectedVersion?: number | null;
  pendingAction?: ProjectWorkspacePendingAction;
  rolloutPolicy?: ProjectReleasePolicy | null;
  onOpenRollout?: (candidateBuildId?: number) => void;
  analyticsEnabled?: boolean;
  onPublish?: () => void;
  onResumeCleanup?: () => void;
  onDispatchBuild?: () => void;
  onRefresh?: () => void;
  onSelectVersion?: (version: number | null, previewId?: string) => void;
  onActivateVersion?: (build: ReleaseBuild) => void;
  onOpenWorkflow?: (url: string) => void;
  onRefreshArtifactManifest?: () => void;
  onOpenRunCiActivity?: (task: CiTask, opener: HTMLElement) => void;
  formatTimestamp?: (value: string | null | undefined) => string;
  className?: string;
};

const SECONDARY_BUTTON_CLASS = 'inline-flex min-h-11 items-center justify-center gap-2 rounded-lg border border-edge/20 bg-panel px-3 py-2.5 text-sm font-medium text-ink/65 transition hover:border-edge/35 hover:bg-ink/[0.04] hover:text-ink disabled:cursor-not-allowed';
type BuildDetailTab = 'process' | 'artifact' | 'telemetry';

function getActiveRolloutVersion(
  overview: ProjectOverview | null, policy: ProjectReleasePolicy | null, builds: readonly ReleaseBuild[], offline: boolean,
) {
  if (offline) return null;
  if (!policy) return overview?.rolloutEnabled ? overview.rolloutCandidateVersion ?? null : null;
  if (!policy.enabled || policy.candidateBuildId == null) return null;
  return policy.candidateBuild?.id === policy.candidateBuildId
    ? policy.candidateBuild.version : builds.find(build => build.id === policy.candidateBuildId)?.version ?? null;
}

export function ProjectReleaseHeaderSummary({
  releaseStatus = 'ready',
  rolloutPolicy = null,
  overview,
  runtime,
  builds,
  dispatchFeedback = null,
  buildMode = null,
  activeReleaseTask = null,
  liveUrl,
  context,
  onOpenSettings,
  className = '',
}: ProjectReleaseHeaderSummaryProps) {
  const summaryClass = `hidden min-h-6 min-w-0 flex-1 items-center gap-3 border-l border-edge/15 pl-4 lg:flex 2xl:min-h-8 ${className}`;
  if (releaseStatus !== 'ready') {
    return (
      <section aria-label="项目发布摘要" className={summaryClass} aria-busy={releaseStatus === 'loading'}>
        {releaseStatus === 'loading' ? (
          <>
            <span className="sr-only" role="status">正在读取…</span>
            <span aria-hidden="true" className="mofu-skeleton h-5 w-20 rounded-md" />
            <span aria-hidden="true" className="mofu-skeleton h-3 w-32 rounded-full" />
            <span aria-hidden="true" className="mofu-skeleton-soft h-3 w-44 rounded-full" />
          </>
        ) : <span role="status" className="truncate text-xs text-warning-text">项目工作台加载失败</span>}
      </section>
    );
  }
  const offline = context?.accessPolicy === 'offline' || !!(overview && isProjectOffline(overview));
  const releaseState = deriveProjectReleaseState({
    activeRolloutVersion: getActiveRolloutVersion(overview, rolloutPolicy, builds, offline),
    overview,
    runtime,
    builds,
    dispatchFeedback,
    buildMode,
    hasActiveReleaseTask: activeReleaseTask != null,
  });
  const productionLabel = releaseState.productionVersion == null ? '未上线' : releaseLabel(releaseAt(releaseState.productionVersion, overview, releaseState.productionBuild ?? runtime));
  const livePage = !offline && overview && releaseState.productionConsistency !== 'conflict'
    ? getProjectLivePage({ ...overview, liveUrl: liveUrl || runtime?.liveUrl || overview.liveUrl }, true) : null;
  const showOffline = offline && releaseState.kind === 'stable';
  const contextSummary = getProjectContextSummary(context, overview?.isEnvironment);

  return (
    <section
      aria-label="项目发布摘要"
      className={summaryClass}
    >
      <div className="flex shrink-0 items-center gap-2.5">
        <span className="text-xs font-medium text-ink/70">{offline ? '保留版本' : '线上'}</span>
        <span className="max-w-32 truncate font-mono text-base font-semibold tabular-nums text-ink" title={productionLabel}>
          {productionLabel}
        </span>
        {livePage && overview?.isEnvironment ? (
          <PreviewActions project={overview.project} version={null} href={livePage.href}
            title="打开环境站点"
            className="hidden max-w-32 truncate text-xs font-medium text-ink/70 transition hover:text-ink 2xl:inline">
            {livePage.domain}
          </PreviewActions>
        ) : livePage ? (
          <a
            href={livePage.href}
            target="_blank"
            rel="noopener"
            // Identify the console origin without sending an admin route or query.
            referrerPolicy="strict-origin"
            className="hidden max-w-32 truncate text-xs font-medium text-ink/70 transition hover:text-ink 2xl:inline"
          >
            {livePage.domain}
          </a>
        ) : null}
      </div>

      <div className="flex min-w-0 items-start gap-2" role="status" aria-live="polite" title={showOffline ? '站点已暂停访问，版本记录仍保留。' : releaseState.description}>
        {showOffline ? <Ban size={14} className="mt-0.5 shrink-0 text-ink-secondary" /> : <ReleaseStateIcon kind={releaseState.kind} />}
        <span className="min-w-0">
          <span className="block truncate text-xs font-medium text-ink">{showOffline ? '已下线' : releaseState.title}</span>
          <span className="hidden truncate text-xs leading-4 text-ink/70 2xl:block">{showOffline ? '可在项目设置里恢复访问。' : releaseState.description}</span>
        </span>
      </div>

      {contextSummary ? (
        onOpenSettings ? (
          <button
            type="button"
            onClick={onOpenSettings}
            title={`${contextSummary} · 打开项目配置`}
            aria-label="打开项目配置"
            className="hidden min-w-0 items-center truncate border-l border-edge/15 pl-3 text-left text-xs text-ink/70 transition hover:text-ink lg:inline-flex"
          >
            {contextSummary}
          </button>
        ) : (
          <span className="hidden min-w-0 truncate border-l border-edge/15 pl-3 text-xs text-ink/70 lg:inline">
            {contextSummary}
          </span>
        )
      ) : null}
    </section>
  );
}

export function ProjectWorkspace({
  project,
  offline: runtimeOffline,
  overview,
  runtime,
  builds,
  dispatchFeedback = null,
  buildMode = null,
  activeReleaseTask = null,
  activityTask = null,
  releaseTasks = [],
  workflowUrl,
  activityPanel,
  environmentIdentity,
  artifactManifest = null,
  artifactManifestLoading = false,
  artifactManifestError = null,
  selectedVersion = null,
  pendingAction = null,
  rolloutPolicy = null,
  onOpenRollout,
  analyticsEnabled = true,
  onPublish,
  onResumeCleanup,
  onDispatchBuild,
  onRefresh,
  onSelectVersion,
  onActivateVersion,
  onOpenWorkflow,
  onRefreshArtifactManifest,
  onOpenRunCiActivity,
  formatTimestamp = defaultFormatTimestamp,
  className = '',
}: ProjectWorkspaceProps) {
  const offline = runtimeOffline || !!(overview && isProjectOffline(overview));
  const [detailChoice, setDetailChoice] = useState<BuildDetailTab | null>(null);
  const [showHistory, setShowHistory] = useState(false);
  const activeRolloutVersion = getActiveRolloutVersion(overview, rolloutPolicy, builds, offline);
  const releaseState = deriveProjectReleaseState({
    activeRolloutVersion,
    overview,
    runtime,
    builds,
    dispatchFeedback,
    buildMode,
    hasActiveReleaseTask: activeReleaseTask != null,
  });
  const productionLabel = releaseState.productionVersion == null ? '未上线' : releaseLabel(releaseAt(releaseState.productionVersion, overview, releaseState.productionBuild ?? runtime));
  const selectedBuild = selectedVersion == null
    ? releaseState.orderedBuilds[0] || releaseState.productionBuild || null
    : releaseState.orderedBuilds.find((build) => build.version === selectedVersion) ?? null;
  const direct = selectedBuild != null && directSourceLabel(selectedBuild) != null;
  const gitLabSelected = isGitLabBuild(selectedBuild);
  const unresolvedActiveTask = activeReleaseTask && !releaseState.orderedBuilds.some((build) => (
    activeReleaseTask.version != null && build.version === activeReleaseTask.version
  ))
    ? activeReleaseTask
    : null;
  const standaloneActivityTask = activityTask && (
    activityTask.version == null || activityTask.version !== selectedBuild?.version
  )
    ? activityTask
    : activityTask == null && selectedVersion == null
      ? unresolvedActiveTask
      : null;
  const selectedBuildCiTask = selectedBuild == null || gitLabSelected
    ? null
    : getReleaseCiTaskForVersion(releaseTasks, project, selectedBuild.version);
  const detailTab = detailChoice === 'telemetry' && analyticsEnabled ? 'telemetry'
    : detailChoice === 'artifact' || (direct && (!selectedBuildCiTask || detailChoice !== 'process')) ? 'artifact' : 'process';
  const resolvedWorkflowUrl = dispatchFeedback?.workflowUrl || workflowUrl;
  const showDispatch = onDispatchBuild && !gitLabSelected && !isGitLabBuild(releaseState.latestDelivery);
  const recentBuilds = releaseState.orderedBuilds;
  const taskCount = releaseState.orderedBuilds.length + (unresolvedActiveTask ? 1 : 0);
  const unresolvedActiveTaskLabel = unresolvedActiveTask?.version == null
    ? '版本分配中'
    : `v${unresolvedActiveTask.version}`;
  const artifactCount = artifactManifest?.files.length ?? getBuildNumber(selectedBuild?.buildInfo, 'fileCount');

  const runNextAction = () => {
    const action = releaseState.nextAction;
    if (action.kind === 'dispatch') {
      onDispatchBuild?.();
      return;
    }
    if (action.kind === 'refresh') {
      onRefresh?.();
      return;
    }
    if (action.kind === 'inspect-version' && action.targetVersion != null) {
      onSelectVersion?.(action.targetVersion);
      return;
    }
    if (action.kind === 'open-workflow' && resolvedWorkflowUrl) {
      onOpenWorkflow?.(resolvedWorkflowUrl);
    }
  };
  const hasNextActionHandler = releaseState.nextAction.kind === 'dispatch'
    ? Boolean(onDispatchBuild)
    : releaseState.nextAction.kind === 'refresh'
      ? Boolean(onRefresh)
      : releaseState.nextAction.kind === 'inspect-version'
        ? Boolean(onSelectVersion)
        : releaseState.nextAction.kind === 'open-workflow'
          ? Boolean(onOpenWorkflow || resolvedWorkflowUrl)
          : false;

  if (releaseState.kind === 'deleting') {
    return (
      <section className="mx-auto mt-8 w-full max-w-lg space-y-5 rounded-xl border border-edge/15 bg-panel px-6 py-6">
        <div role="status" className="flex items-start gap-3">
          <CircleAlert size={20} className="mt-1 shrink-0 text-warning-text" aria-hidden="true" />
          <div>
            <h2 className="font-semibold">{releaseState.title}</h2>
            <p className="mt-1 text-sm text-ink-secondary">{releaseState.description}</p>
          </div>
        </div>
        {onResumeCleanup && <button type="button" className="mofu-btn-ghost min-h-11 px-5 sm:ml-8" onClick={onResumeCleanup}>继续清理</button>}
      </section>
    );
  }

  const candidateBuild = rolloutPolicy?.candidateBuild
    ?? builds.find((item) => item.id === rolloutPolicy?.candidateBuildId)
    ?? null;

  return (
    <section className={`mx-auto flex w-full max-w-[1600px] flex-col px-4 py-3 md:px-6 md:py-4 xl:h-full xl:min-h-0 xl:overflow-hidden ${className}`}>
      {overview?.isEnvironment && environmentIdentity}
      {releaseState.kind === 'out-of-sync' && (
        <p role="alert" className="mb-3 text-sm text-warning-text">{releaseState.description}</p>
      )}
      <div
        aria-label="当前发布态势"
        className="mb-4 flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-2xl border border-edge/10 bg-canvas/75 px-4 py-3 text-xs shadow-[var(--card-shadow)]"
      >
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1.5">
          <span className="inline-flex items-center gap-2 text-ink-secondary">
            <span className={`h-2 w-2 rounded-full ${offline || releaseState.productionVersion == null ? 'bg-ink/25' : 'bg-success'}`} aria-hidden="true" />
            {offline ? '已下线，保留' : '线上'}
            <strong className="max-w-[50vw] truncate rounded-md border border-edge/15 bg-panel px-2 py-0.5 font-mono text-xs font-semibold tabular-nums text-ink" title={productionLabel}>
              {productionLabel}
            </strong>
          </span>
          {offline && <span className="text-ink-secondary">切换版本不会恢复访问。</span>}
          {buildMode ? (
            <StatusBadge tone={buildMode === 'stage' ? 'neutral' : 'warning'}>
              {buildMode === 'stage' ? '候选发布' : '构建后自动上线'}
            </StatusBadge>
          ) : null}
          {activeRolloutVersion != null && candidateBuild ? (
            <StatusBadge tone="solid" dot>
              灰度中 · {releaseLabel(candidateBuild)}
            </StatusBadge>
          ) : candidateBuild ? (
            <StatusBadge tone="neutral">
              已选候选 · {releaseLabel(candidateBuild)}（未开启灰度）
            </StatusBadge>
          ) : null}
        </div>
        <div className="flex flex-wrap items-center gap-2">
        {onPublish && <button className="mofu-btn-primary h-11 px-3 sm:h-9" type="button"
          disabled={pendingAction != null || releaseState.pendingBuilds.length > 0 || releaseState.productionConsistency === 'conflict'} onClick={onPublish}>
          <PackageOpen size={15} />发布新版本
        </button>}
        {onOpenRollout ? (
          <button
            type="button"
            onClick={() => onOpenRollout()}
            className="inline-flex min-h-11 items-center gap-1.5 rounded-lg border border-edge/15 bg-panel px-3 sm:min-h-9 text-xs font-medium text-ink shadow-[var(--card-shadow)] transition hover:border-edge/25 hover:bg-raised/60"
          >
            <FlaskConical className="h-3.5 w-3.5 text-ink-tertiary" />
            {rolloutPolicy?.enabled ? '管理灰度' : '条件灰度'}
            <ArrowRight className="h-3.5 w-3.5 text-ink-tertiary" />
          </button>
        ) : null}
        </div>
      </div>
      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[308px_minmax(0,1fr)] xl:min-h-0 xl:flex-1 xl:items-stretch">
        <aside
          data-testid="project-build-task-list"
          className="overflow-hidden rounded-2xl border border-edge/10 bg-canvas/55 shadow-[var(--card-shadow)] lg:sticky lg:top-[88px] xl:static xl:flex xl:h-full xl:min-h-0 xl:flex-col"
        >
          <header className="flex items-center justify-between gap-3 border-b border-edge/10 bg-panel/70 px-4 py-3.5">
            <div className="flex items-center gap-2">
              <h2 className="text-[13px] font-semibold tracking-tight text-ink">{showHistory ? '完整历史' : '版本时间线'}</h2>
              {!showHistory ? <span className="rounded-md bg-ink/[0.06] px-1.5 py-0.5 font-mono text-[11px] tabular-nums text-ink-tertiary" title="当前已读取的构建任务">{taskCount}</span> : null}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              {releaseState.nextAction.kind !== 'none' && (releaseState.nextAction.kind !== 'dispatch' || showDispatch) ? (
                releaseState.nextAction.kind === 'open-workflow' && resolvedWorkflowUrl && !onOpenWorkflow ? (
                  <a
                    href={resolvedWorkflowUrl}
                    target="_blank"
                    rel="noreferrer"
                    aria-label={releaseState.nextAction.label}
                    title={releaseState.nextAction.label}
                    className="mofu-btn-primary h-9 gap-1.5 px-3 text-xs"
                  >
                    <ArrowUpRight className="h-4 w-4" />
                    <span className="max-w-28 truncate">{releaseState.nextAction.label}</span>
                  </a>
                ) : (
                  <button
                    type="button"
                    onClick={runNextAction}
                    aria-label={releaseState.nextAction.label}
                    title={releaseState.nextAction.label}
                    disabled={
                      !hasNextActionHandler ||
                      pendingAction != null ||
                      (releaseState.nextAction.kind === 'dispatch' && !releaseState.canDispatch)
                    }
                    className="mofu-btn-primary h-9 gap-1.5 px-3 text-xs"
                  >
                    {isNextActionPending(releaseState, pendingAction) ? (
                      <Loader2 className="h-4 w-4 animate-spin" />
                    ) : (
                      <NextActionIcon kind={releaseState.nextAction.kind} />
                    )}
                    <span className="max-w-28 truncate">{releaseState.nextAction.label}</span>
                  </button>
                )
              ) : null}
            </div>
          </header>

          {showHistory ? <BuildHistoryBrowser key={project} offline={offline} project={project} selectedVersion={selectedBuild?.version ?? null} currentVersion={releaseState.productionVersion} currentLabel={productionLabel} activeRolloutVersion={activeRolloutVersion} onSelectVersion={onSelectVersion} onClose={() => setShowHistory(false)} formatTimestamp={formatTimestamp} /> : recentBuilds.length === 0 && !unresolvedActiveTask ? (
            <div className="px-5 py-12 text-center">
              <CircleDashed className="mx-auto h-7 w-7 text-ink/25" />
              <p className="mt-3 text-sm font-medium text-ink/65">暂无构建任务</p>
              <p className="mt-1 text-sm text-ink/70">发起首次构建后会在这里显示。</p>
            </div>
          ) : (
            <ol
              aria-label="构建任务"
              className="no-scrollbar mofu-timeline-list flex min-h-0 snap-x gap-2 overflow-x-auto p-2.5 lg:block lg:max-h-[calc(100vh-250px)] lg:space-y-1 lg:overflow-y-auto xl:max-h-none xl:flex-1"
            >
              {unresolvedActiveTask ? (
                <li className="mofu-timeline-node min-w-[240px] snap-start lg:min-w-0">
                  <button
                    type="button"
                    onClick={(event) => onOpenRunCiActivity?.(unresolvedActiveTask, event.currentTarget)}
                    disabled={!onOpenRunCiActivity}
                    aria-pressed={standaloneActivityTask?.id === unresolvedActiveTask.id}
                    className={`group grid min-h-[70px] w-full grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-3 rounded-xl px-3 py-2.5 text-left transition ${
                      standaloneActivityTask?.id === unresolvedActiveTask.id
                        ? 'bg-ink text-panel shadow-[0_1px_3px_rgb(0_0_0/0.16)]'
                        : 'hover:bg-panel/90'
                    } disabled:cursor-default`}
                  >
                    <Loader2 className={`relative z-10 h-3.5 w-3.5 animate-spin ${
                      standaloneActivityTask?.id === unresolvedActiveTask.id ? 'text-panel' : 'text-warning'
                    }`} />
                    <span className="min-w-0">
                      <span className="font-mono text-sm font-semibold">{unresolvedActiveTaskLabel}</span>
                      <span className={`mt-1 block truncate text-xs ${
                        standaloneActivityTask?.id === unresolvedActiveTask.id ? 'text-panel/80' : 'text-ink-secondary'
                      }`}>
                        {getCiTaskStateLabel(normalizeCiTaskState(unresolvedActiveTask))} · Run #{unresolvedActiveTask.workflowRunId}
                      </span>
                      <span className={`mt-0.5 block truncate text-[11px] ${
                        standaloneActivityTask?.id === unresolvedActiveTask.id ? 'text-panel/70' : 'text-ink-tertiary'
                      }`}>
                        {formatTimestamp(unresolvedActiveTask.createdAt)}
                      </span>
                    </span>
                    <ArrowRight className={`h-3.5 w-3.5 transition group-hover:translate-x-0.5 ${
                      standaloneActivityTask?.id === unresolvedActiveTask.id
                        ? 'text-panel/60'
                        : 'text-ink-tertiary/50 group-hover:text-ink'
                    }`} />
                  </button>
                </li>
              ) : null}
              {recentBuilds.map((build) => {
                const selected = standaloneActivityTask?.version != null
                  ? standaloneActivityTask.version === build.version
                  : standaloneActivityTask == null && selectedBuild?.id === build.id;
                const isProduction = isSameReleaseVersion(build.version, releaseState.productionVersion);
                const gitLab = isGitLabBuild(build);
                const hint = releaseHint(build) ?? (!build.previewId ? getShortCommit(build) : null);
                const ciTask = gitLab ? null : getReleaseCiTaskForVersion(releaseTasks, project, build.version);
                return (
                  <li
                    key={build.id}
                    className="mofu-timeline-node min-w-[240px] snap-start lg:min-w-0"
                  >
                    <button
                      type="button"
                      onClick={() => onSelectVersion?.(build.version)}
                      disabled={!onSelectVersion}
                      aria-pressed={selected}
                      className={`group grid min-h-[70px] w-full grid-cols-[16px_minmax(0,1fr)_auto] items-center gap-3 rounded-xl px-3 py-2.5 text-left transition ${
                        selected ? 'bg-ink text-panel shadow-[0_1px_3px_rgb(0_0_0/0.16)]' : 'hover:bg-panel/90'
                      } disabled:cursor-default`}
                    >
                      <span className="relative z-10 flex h-4 w-4 items-center justify-center">
                        <span className={`h-2.5 w-2.5 rounded-full ring-2 ${
                          selected
                            ? 'bg-panel ring-ink'
                            : isProduction && !offline
                              ? 'bg-success ring-canvas'
                              : `${timelineDotClass(build.status, isProduction)} ring-canvas`
                        }`} />
                      </span>
                      <span className="min-w-0">
                        <span className="flex flex-wrap items-center gap-1.5">
                          <span className="max-w-full truncate font-mono text-sm font-semibold tabular-nums" title={releaseLabel(build)}>{releaseLabel(build)}</span>
                          {gitLab && <span className="text-[11px] opacity-75">GitLab</span>}
                          {isProduction ? (
                            <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${selected ? 'bg-panel/15 text-panel' : offline ? 'bg-ink/10 text-ink-secondary' : 'bg-success/15 text-success-text'}`}>
                              {offline ? '保留' : '线上'}
                            </span>
                          ) : candidateBuild && build.id === candidateBuild.id ? (
                            <span className={`rounded-md px-1.5 py-0.5 text-[10px] font-semibold ${selected ? 'bg-panel/15 text-panel' : 'bg-warning/15 text-warning-text'}`}>
                              {build.version === activeRolloutVersion ? '灰度中' : '候选'}
                            </span>
                          ) : null}
                        </span>
                        <span className={`mt-1 block truncate text-xs ${selected ? 'text-panel/80' : 'text-ink-secondary'}`}>
                          {ciTask
                            ? <>{build.status === 'uploaded' && <>{uploadLabel(build, activeRolloutVersion)} · </>}{getCiTaskStateLabel(normalizeCiTaskState(ciTask))} · Run #{ciTask.workflowRunId}</>
                            : (isProduction && !gitLab && directSourceLabel(build)) || buildStatusLabel(build, isProduction, offline, activeRolloutVersion)}
                        </span>
                        <span className={`mt-0.5 block truncate text-[11px] ${selected ? 'text-panel/70' : 'text-ink-tertiary'}`}>
                          {formatTimestamp(build.createdAt)}{hint ? ` · ${hint}` : ''}
                        </span>
                      </span>
                      <ArrowRight className={`h-3.5 w-3.5 transition group-hover:translate-x-0.5 ${selected ? 'text-panel/60' : 'text-ink-tertiary/50 group-hover:text-ink'}`} />
                    </button>
                  </li>
                );
              })}
            </ol>
          )}
          {!showHistory ? <button type="button" onClick={() => setShowHistory(true)} className="mofu-btn-ghost min-h-11 w-full shrink-0 border-t border-edge/15 px-3 text-sm">查看全部历史 <ArrowRight className="h-4 w-4" /></button> : null}
        </aside>

        <div className="min-w-0 space-y-3 lg:rounded-2xl lg:border lg:border-edge/10 lg:bg-panel lg:p-5 lg:shadow-[var(--card-shadow)] xl:flex xl:h-full xl:min-h-0 xl:flex-col xl:gap-3 xl:space-y-0" data-testid="project-build-detail">
          {standaloneActivityTask ? (
            <>
              <ActiveBuildTaskHeader task={standaloneActivityTask} formatTimestamp={formatTimestamp} />
              <div className="min-h-0 xl:flex-1 xl:overflow-hidden [&>*]:xl:h-full">
                {activityPanel || (
                  <ActiveReleaseProgress task={standaloneActivityTask} onOpenActivity={onOpenRunCiActivity} />
                )}
              </div>
            </>
          ) : selectedBuild ? (
            <>
              <BuildDetailHeader
                project={project}
                offline={offline}
                build={selectedBuild}
                ciTask={selectedBuildCiTask}
                productionVersion={releaseState.productionVersion}
                isRolloutCandidate={Boolean(candidateBuild && selectedBuild.id === candidateBuild.id)}
                activeRolloutVersion={activeRolloutVersion}
                pending={pendingAction === 'activate'}
                detailTab={detailTab}
                artifactCount={artifactCount}
                direct={direct}
                analyticsEnabled={analyticsEnabled}
                onDetailTabChange={setDetailChoice}
                onActivate={releaseState.productionConsistency === 'conflict' ? undefined : onActivateVersion}
                onStageForRollout={onOpenRollout ? (build) => onOpenRollout(build.id) : undefined}
                formatTimestamp={formatTimestamp}
              />

              {detailTab === 'process' ? (
                <div className="min-h-0 xl:flex-1 xl:overflow-hidden [&>*]:xl:h-full">
                  {activityPanel || (activeReleaseTask ? (
                    <ActiveReleaseProgress task={activeReleaseTask} onOpenActivity={onOpenRunCiActivity} />
                  ) : (
                    <BuildProcessEmpty build={selectedBuild} />
                  ))}
                </div>
              ) : detailTab === 'artifact' ? (
                <BuildArtifactPanel
                  key={selectedBuild.id}
                  build={selectedBuild}
                  manifest={artifactManifest}
                  isLoading={artifactManifestLoading}
                  error={artifactManifestError}
                  onRefresh={onRefreshArtifactManifest}
                  formatTimestamp={formatTimestamp}
                  className="xl:min-h-0 xl:flex-1"
                />
              ) : (
                <div className="min-h-0 xl:flex-1 xl:overflow-y-auto">
                  <VersionTelemetryPanel project={project} version={selectedBuild.version} label={releaseLabel(selectedBuild)} />
                </div>
              )}
            </>
          ) : (
            <div className="min-h-0 xl:flex-1 xl:overflow-hidden [&>*]:xl:h-full">
              {activityPanel || (
                <div className="flex min-h-[420px] flex-col items-center justify-center rounded-xl border border-dashed border-edge/20 bg-panel px-6 text-center">
                  <PackageOpen className="h-8 w-8 text-ink/25" />
                  <h2 className="mt-3 text-base font-semibold text-ink">还没有构建详情</h2>
                  <p className="mt-1 text-sm leading-6 text-ink/70">发起构建后，可在这里查看 CI/CD 过程和最终产物。</p>
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </section>
  );
}

function ActiveBuildTaskHeader({
  task,
  formatTimestamp,
}: {
  task: CiTask;
  formatTimestamp: (value: string | null | undefined) => string;
}) {
  const taskState = normalizeCiTaskState(task);
  const buildLabel = task.version == null ? '版本分配中' : `v${task.version}`;
  const stateLabel = taskState === 'in_progress'
    ? '正在构建'
    : taskState === 'queued'
      ? '等待构建'
      : getCiTaskStateLabel(taskState);

  return (
    <section
      aria-label={`${buildLabel} 构建详情`}
      className="shrink-0 overflow-hidden rounded-xl border border-edge/20 bg-panel"
    >
      <div className="flex flex-col gap-4 px-4 py-4 sm:flex-row sm:items-center sm:justify-between md:px-5">
        <div className="flex min-w-0 items-start gap-3">
          <span className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border ${ciTaskToneClass(taskState)}`}>
            {taskState === 'in_progress' ? (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            ) : taskState === 'queued' ? (
              <Clock3 className="h-4 w-4" aria-hidden="true" />
            ) : taskState === 'failure' ? (
              <CircleAlert className="h-4 w-4" aria-hidden="true" />
            ) : ['cancelled', 'skipped', 'stale'].includes(taskState) ? (
              <Ban className="h-4 w-4" aria-hidden="true" />
            ) : taskState === 'unknown' ? (
              <CircleDashed className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Check className="h-4 w-4" aria-hidden="true" />
            )}
          </span>
          <div className="min-w-0">
            <p className="text-xs font-medium text-ink/60">当前构建任务</p>
            <div className="mt-1 flex flex-wrap items-center gap-2">
              <h2 className="text-xl font-semibold tabular-nums text-ink">{buildLabel}</h2>
              <span className={`border px-2 py-1 text-xs font-semibold ${ciTaskToneClass(taskState)}`}>
                {stateLabel}
              </span>
            </div>
            <p className="mt-1.5 text-xs text-ink/70">
              {formatTimestamp(task.createdAt)} · <span className="font-mono">Run #{task.workflowRunId}</span>
            </p>
          </div>
        </div>

        <a
          href={task.workflowUrl}
          target="_blank"
          rel="noreferrer"
          className="mofu-btn-ghost h-10 shrink-0 px-3"
        >
          在 GitHub 查看
          <ArrowUpRight className="h-4 w-4" />
        </a>
      </div>
      <div className="flex items-center gap-2 border-t border-edge/15 px-4 py-2.5 text-sm font-semibold text-ink/70 md:px-5">
        <Activity className="h-4 w-4" />
        构建过程
      </div>
    </section>
  );
}

function ActiveReleaseProgress({
  task,
  onOpenActivity,
}: {
  task: CiTask;
  onOpenActivity?: (task: CiTask, opener: HTMLElement) => void;
}) {
  const taskState = normalizeCiTaskState(task);
  const selected = selectCiTaskStep(task);
  const projectName = task.displayName || task.project;

  return (
    <section
      aria-label={`${projectName} 当前构建进度`}
      className="overflow-hidden rounded-xl border border-edge/20 bg-panel"
    >
      <div className="flex flex-col gap-4 px-4 py-4 sm:flex-row sm:items-center sm:justify-between md:px-5">
        <div className="flex min-w-0 items-start gap-3">
          <span className={`mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-full border ${ciTaskToneClass(taskState)}`}>
            {taskState === 'queued' ? (
              <Clock3 className="h-4 w-4" aria-hidden="true" />
            ) : (
              <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />
            )}
          </span>
          <div className="min-w-0" role="status" aria-live="polite" aria-atomic="true">
            <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
              <p className="text-xs font-medium text-ink/70">Active workflow</p>
              <span className="font-mono text-xs text-ink/70">Run #{task.workflowRunId}</span>
            </div>
            <h3 className="mt-1 text-sm font-semibold leading-5 text-ink">{getCiTaskMessage(task)}</h3>
          </div>
        </div>

        {onOpenActivity ? (
          <button
            type="button"
            onClick={(event) => onOpenActivity(task, event.currentTarget)}
            className={`${SECONDARY_BUTTON_CLASS} w-full shrink-0 sm:w-auto`}
            aria-label={`打开 ${projectName} 完整 CI 活动`}
          >
            完整 CI 活动
            <ArrowRight className="h-4 w-4" />
          </button>
        ) : (
          <a
            href={task.workflowUrl}
            target="_blank"
            rel="noreferrer"
            className={`${SECONDARY_BUTTON_CLASS} w-full shrink-0 sm:w-auto`}
          >
            在 GitHub 查看
            <ArrowUpRight className="h-4 w-4" />
          </a>
        )}
      </div>

      {selected ? (
        <dl className="grid border-t border-edge/15 sm:grid-cols-2 sm:divide-x sm:divide-edge/15">
          <CiProgressItem
            label="当前 Job"
            value={selected.job.name}
            state={normalizeCiTaskState(selected.job)}
          />
          <CiProgressItem
            label="当前 Step"
            value={selected.step.name}
            state={normalizeCiTaskState(selected.step)}
          />
        </dl>
      ) : (
        <p className="border-t border-edge/15 px-4 py-3 text-xs leading-5 text-ink/70 md:px-5">
          GitHub 正在准备 Job 和 Step，Hachime 会自动同步。
        </p>
      )}
    </section>
  );
}

function CiProgressItem({
  label,
  value,
  state,
}: {
  label: string;
  value: string;
  state: ReturnType<typeof normalizeCiTaskState>;
}) {
  return (
    <div className="grid min-w-0 grid-cols-[minmax(0,1fr)_auto] items-center gap-3 px-4 py-3 md:px-5">
      <div className="min-w-0">
        <dt className="text-xs font-medium text-ink/70">{label}</dt>
        <dd className="mt-1 truncate text-sm font-medium text-ink/70" title={value}>{value}</dd>
      </div>
      <span className={`border px-2 py-1 text-xs font-semibold ${ciTaskToneClass(state)}`}>
        {getCiTaskStateLabel(state)}
      </span>
    </div>
  );
}

function ciTaskToneClass(state: ReturnType<typeof normalizeCiTaskState>) {
  if (state === 'failure') return 'border-danger/25 bg-danger/10 text-danger-text';
  if (state === 'queued') return 'border-warning/30 bg-warning/10 text-warning-text';
  if (state === 'in_progress' || state === 'unknown') return 'border-edge/25 bg-ink/[0.06] text-ink';
  return 'border-edge/20 bg-canvas text-ink/80';
}

function BuildDetailHeader({
  project,
  offline,
  build,
  productionVersion,
  isRolloutCandidate = false,
  activeRolloutVersion,
  pending,
  ciTask,
  detailTab,
  analyticsEnabled,
  direct,
  artifactCount,
  onDetailTabChange,
  onActivate,
  onStageForRollout,
  formatTimestamp,
}: {
  project: string;
  offline: boolean;
  build: ReleaseBuild;
  productionVersion: number | null;
  isRolloutCandidate?: boolean;
  activeRolloutVersion: number | null;
  pending: boolean;
  ciTask?: CiTask | null;
  detailTab: BuildDetailTab;
  analyticsEnabled: boolean;
  direct: boolean;
  artifactCount: number | null;
  onDetailTabChange: (value: BuildDetailTab) => void;
  onActivate?: (build: ReleaseBuild) => void;
  onStageForRollout?: (build: ReleaseBuild) => void;
  formatTimestamp: (value: string | null | undefined) => string;
}) {
  const isProduction = isSameReleaseVersion(build.version, productionVersion);
  const canActivate = isReleaseBuildPublishable(build, isProduction);
  const action = activationAction(build, productionVersion, isRolloutCandidate);
  const previewUrl = getProjectPreview({
    currentStatus: build.status, currentVersion: build.version, currentVersionUrl: build.versionUrl ?? null,
  }) ? build.versionUrl : null;
  const gitLab = getGitLabRelease(build);
  const branch = gitLab?.branch || getBuildText(build.buildInfo, ['branch', 'gitBranch']);
  const commit = gitLab?.commit?.slice(0, 7) || getShortCommit(build);
  const actionLabel = isProduction
    ? offline ? '当前保留版本' : '当前线上版本'
    : action.label;

  return (
    <section aria-label={`${releaseLabel(build)} 构建详情`} className="shrink-0 overflow-hidden border-b border-edge/20 bg-panel">
      <div className="flex flex-col gap-3 px-4 py-3 lg:flex-row lg:items-center lg:justify-between md:px-5">
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
            <p className="text-xs font-medium text-ink/60">选中版本</p>
            <span className="hidden h-3 w-px bg-edge/20 sm:block" aria-hidden="true" />
            <h2 className="max-w-full break-all text-xl font-semibold tabular-nums text-ink">{releaseLabel(build)}</h2>
            {releaseHint(build) && <span className="font-mono text-xs text-ink-secondary">{releaseHint(build)}</span>}
            <BuildStatusBadge build={build} isProduction={isProduction} offline={offline} activeRolloutVersion={activeRolloutVersion} />
          </div>
          <div className="mt-1 flex flex-wrap items-center gap-x-2.5 gap-y-0.5 text-xs text-ink/70">
            <span>{formatTimestamp(build.createdAt)}</span>
            {direct && <span>{directSourceLabel(build)}</span>}
            {branch ? <span className="max-w-full truncate" title={branch}>{branch}</span> : null}
            {gitLab?.commitUrl ? (
              <a href={gitLab.commitUrl} target="_blank" rel="noopener noreferrer" title={gitLab.commit ?? undefined}
                className="font-mono underline underline-offset-2 hover:text-ink">{commit}</a>
            ) : commit ? <span className="font-mono">{commit}</span> : null}
            {gitLab?.pipelineUrl ? (
              <a href={gitLab.pipelineUrl} target="_blank" rel="noopener noreferrer" title={gitLab.pipelineUrl}
                className="inline-flex items-center gap-1 font-medium underline underline-offset-2 hover:text-ink">
                流水线 #{gitLab.pipelineId}
                <ArrowUpRight className="h-3.5 w-3.5" aria-hidden="true" />
              </a>
            ) : null}
            {ciTask ? (
              <span className="font-mono">Run #{ciTask.workflowRunId} · {getCiTaskStateLabel(normalizeCiTaskState(ciTask))}</span>
            ) : null}
          </div>
        </div>

        <div className="flex min-w-0 max-w-full flex-wrap items-center gap-2 max-sm:[&>*]:min-h-11 lg:justify-end">
          {previewUrl ? (
            <PreviewActions
              project={project}
              version={build.version}
              versionLabel={releaseLabel(build)}
              manage
              offline={offline}
              href={previewUrl}
              title={isPrivatePreview(previewUrl) ? '仅预览此版本，单次授权打开' : '仅预览此版本'}
              className="mofu-btn-primary h-9 px-3 text-xs max-sm:flex-1"
            >
              预览此版本
              <ArrowUpRight className="h-4 w-4" />
            </PreviewActions>
          ) : null}
          {!offline && !isProduction && <MobileDebug project={project} build={build} className="mofu-btn-ghost h-9 px-3 text-xs" />}
          {canActivate && onStageForRollout ? (
            <button
              type="button"
              onClick={() => onStageForRollout(build)}
              disabled={pending}
              className="mofu-btn-ghost h-9 border border-edge/20 px-3 text-xs"
            >
              <FlaskConical className="h-3.5 w-3.5" />
              {isRolloutCandidate ? (build.version === activeRolloutVersion ? '管理当前灰度' : '继续配置灰度') : '设为灰度候选'}
            </button>
          ) : null}
          <button
            type="button"
            onClick={() => onActivate?.(build)}
            disabled={!canActivate || !onActivate || pending}
            className="mofu-btn-ghost min-h-9 max-w-full !whitespace-normal break-all border border-edge/20 px-3 text-xs max-sm:w-full"
          >
            {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : action.kind === 'rollback' ? <RotateCcw className="h-4 w-4" /> : null}
            {actionLabel}
          </button>
        </div>
      </div>

      {build.failureReason ? (
        <p className="border-t border-danger/15 bg-danger/[0.04] px-4 py-2.5 text-xs leading-5 text-danger-text md:px-5">
          {build.failureReason}
        </p>
      ) : null}

      {(!direct || ciTask || analyticsEnabled) && <div className="border-t border-edge/15 px-3 py-1.5 md:px-4">
        <SegmentedControl<BuildDetailTab>
          aria-label="构建详情视图"
          value={detailTab}
          onChange={onDetailTabChange}
          items={[
            ...(!direct || ciTask ? [{ value: 'process' as const, label: '构建过程', icon: <Activity className="h-4 w-4" /> }] : []),
            { value: 'artifact', label: '构建产物', icon: <PackageOpen className="h-4 w-4" />, count: artifactCount ?? undefined },
            ...(analyticsEnabled ? [{ value: 'telemetry' as const, label: '版本表现', icon: <BarChart3 className="h-4 w-4" /> }] : []),
          ]}
        />
      </div>}
    </section>
  );
}

function BuildProcessEmpty({ build }: { build: ReleaseBuild }) {
  return (
    <section aria-label={`${releaseLabel(build)} 构建过程`} className="flex min-h-[320px] flex-col items-center justify-center rounded-xl border border-dashed border-edge/20 bg-panel px-6 text-center">
      <Activity className="h-7 w-7 text-ink/25" />
      <h2 className="mt-3 text-sm font-semibold text-ink">没有可读取的 CI/CD 过程</h2>
      <p className="mt-1 max-w-md text-sm leading-6 text-ink/70">
        旧版本可能早于 CI 跟踪功能；不会用其他版本的 Run 代替。
      </p>
    </section>
  );
}

function isSameReleaseVersion(
  left: number | string | null | undefined,
  right: number | string | null | undefined,
) {
  if (left == null || right == null) return false;
  const normalizedLeft = Number(left);
  const normalizedRight = Number(right);
  return Number.isFinite(normalizedLeft) &&
    Number.isFinite(normalizedRight) &&
    normalizedLeft === normalizedRight;
}

function BuildStatusBadge({ build, isProduction, offline, activeRolloutVersion }: {
  build: ReleaseBuild; isProduction: boolean; offline: boolean; activeRolloutVersion: number | null;
}) {
  const tone = build.status === 'failed'
    ? 'border-danger/25 bg-danger/10 text-danger-text'
    : build.status === 'pending'
      ? 'border-warning/30 bg-warning/10 text-warning-text'
      : 'border-edge/20 bg-ink/[0.04] text-ink/80';
  return (
    <span className={`inline-flex items-center rounded-full border px-2.5 py-1 text-xs font-semibold ${tone}`}>
      {buildStatusLabel(build, isProduction, offline, activeRolloutVersion)}
    </span>
  );
}

function ReleaseStateIcon({ kind }: { kind: ProjectReleaseStateKind }) {
  if (kind === 'failed' || kind === 'deleting') return <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-danger-text" />;
  if (kind === 'building' || kind === 'awaiting-record') {
    return <Clock3 className="mt-0.5 h-4 w-4 shrink-0 text-warning-text" />;
  }
  if (kind === 'dispatch-uncertain' || kind === 'out-of-sync') {
    return <CircleAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning-text" />;
  }
  if (kind === 'empty') return <CircleDashed className="mt-0.5 h-4 w-4 shrink-0 text-ink/45" />;
  return <Check className="mt-0.5 h-4 w-4 shrink-0 text-ink/55" />;
}

function NextActionIcon({ kind }: { kind: ProjectReleaseState['nextAction']['kind'] }) {
  if (kind === 'refresh') return <RefreshCw className="h-4 w-4" />;
  if (kind === 'inspect-version') return <ArrowRight className="h-4 w-4" />;
  if (kind === 'open-workflow') return <ArrowUpRight className="h-4 w-4" />;
  return <Code2 className="h-4 w-4" />;
}

function timelineDotClass(status: ReleaseBuild['status'], isProduction: boolean) {
  if (status === 'failed') return 'bg-danger';
  if (status === 'pending') return 'bg-warning';
  return isProduction ? 'bg-ink' : 'bg-edge/40';
}

function directSourceLabel(build: ReleaseBuild) {
  if (isGitLabBuild(build)) return 'GitLab CI';
  const source = build.deploySource || build.buildInfo?.deploySource;
  return source === 'console' ? '控制台上传' : source === 'cli' ? 'CLI 发布' : null;
}

function buildStatusLabel(build: ReleaseBuild, isProduction: boolean, offline: boolean, activeRolloutVersion: number | null) {
  if (isProduction) return offline ? '已下线' : '线上';
  if (build.status === 'uploaded') return uploadLabel(build, activeRolloutVersion);
  if (build.status === 'pending') return '构建中';
  if (build.status === 'deleting') return '待清理';
  if (build.status === 'failed') return '失败';
  return '已发布';
}

function isNextActionPending(
  state: ProjectReleaseState,
  pendingAction: ProjectWorkspacePendingAction,
) {
  return (state.nextAction.kind === 'dispatch' && pendingAction === 'dispatch') ||
    (state.nextAction.kind === 'refresh' && pendingAction === 'refresh');
}

function getProjectContextSummary(context?: ProjectWorkspaceContext, isEnvironment = false) {
  if (!context) return null;
  if (context.isLoading) return '项目配置加载中';
  const parts: string[] = [];
  if (context.routingMode) parts.push(`${context.routingMode} 路由`);
  if (isEnvironment) parts.push('私密环境');
  if (context.accessPolicy) parts.push(context.accessPolicy === 'offline' ? '已下线' : context.accessPolicy === 'passcode' ? '口令访问' : '无需口令');
  if (context.domainCount != null) parts.push(`${context.enabledDomainCount ?? context.domainCount}/${context.domainCount} 域名`);
  if (context.scriptCount != null) parts.push(`${context.enabledScriptCount ?? context.scriptCount}/${context.scriptCount} 脚本`);
  if (context.hasError) parts.push('部分配置不可用');
  return parts.join(' · ') || null;
}

function getBuildNumber(buildInfo: Record<string, unknown> | null | undefined, key: string) {
  const value = Number(buildInfo?.[key]);
  return Number.isSafeInteger(value) && value >= 0 ? value : null;
}

function getShortCommit(build: ReleaseBuild) {
  const commit = getBuildText(build.buildInfo, ['commit', 'sha', 'gitCommit']);
  if (!commit) return null;
  return commit.length > 7 ? commit.slice(0, 7) : commit;
}

function getBuildText(
  buildInfo: Record<string, unknown> | null | undefined,
  keys: readonly string[],
) {
  if (!buildInfo) return null;
  for (const key of keys) {
    const value = buildInfo[key];
    if (typeof value === 'string' && value.trim()) return value.trim();
  }
  return null;
}

function defaultFormatTimestamp(value: string | null | undefined) {
  if (!value) return '-';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return value;
  return new Intl.DateTimeFormat(locale(), {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}
