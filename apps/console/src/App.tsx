import { formError, locale, useLocale } from './i18n/locale';
import { lazy, Suspense, useCallback, useContext, useEffect, useEffectEvent, useLayoutEffect, useRef, useState } from 'react';
import { useQueries, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  UNSAFE_DataRouterContext,
  matchPath,
  Navigate,
  useLocation,
  useNavigate,
  type NavigateOptions,
} from 'react-router-dom';
import {
  Archive,
  Atom,
  ArrowLeft,
  ArrowUpRight,
  CircleAlert,
  ChevronRight,
  Code2,
  FlaskConical,
  FolderGit,
  FolderKanban,
  Globe,
  Info,
  LockKeyhole,
  Loader2,
  PanelsTopLeft,
  Presentation,
  Plus,
  RefreshCw,
  Search,
  Settings,
  SlidersHorizontal,
  Trash2,
  X,
} from 'lucide-react';
import {
  ApiError,
  activateReleaseBuild,
  addScriptToProject,
  createBootstrapProject,
  createProjectDomainBinding,
  createScriptLibrary,
  deleteProject,
  deleteProjectDomainBinding,
  discardProjectReleaseCandidate,
  dispatchProjectBuild,
  deleteScriptLibrary,
  getCiTask,
  getCiTasks,
  getProjectDomainBindings,
  getReleaseBuildDetail,
  getProjectOverviews,
  getProjectReleasePolicy,
  getProjectRuntimeSettings,
  getProjectScripts,
  getReleaseBuilds,
  getRuntimeConfig,
  getScriptLibrary,
  getScriptProjectStatuses,
  getScriptUsageSummaries,
  promoteProjectReleaseCandidate,
  removeProjectScript,
  RELEASE_PROJECT,
  updateProjectDomainBinding,
  updateProjectReleasePolicy,
  updateProjectRuntimeSettings,
  updateProjectScript,
  updateScriptLibrary,
} from './utils/api';
import { validateHtmlSnippet } from './utils/htmlSnippetValidator';
import { invalidateAdminSession } from './utils/admin-session';
import {
  clearObservedBuildDispatchFeedback,
  getBuildDispatchFeedback,
  getBuildDispatchPollingTimeLeft,
  hasBuildForWorkflowRun,
  hasBuildDispatchPollingTimedOut,
  isBuildDispatchRetryAllowed,
  loadBuildDispatchFeedback,
  saveBuildDispatchFeedback,
} from './utils/build-dispatch';
import type {
  BuildDispatchFeedback,
  BuildDispatchFeedbackByProject,
} from './utils/build-dispatch';
import {
  BOOTSTRAP_DISPATCH_RECOVERY_POLL_INTERVAL_MS,
  getBootstrapDispatchRecoveryPollingDeadline,
  loadBootstrapDispatchRecoveries,
  saveBootstrapDispatchRecoveries,
  upsertBootstrapDispatchRecovery,
} from './utils/bootstrap-dispatch-recovery';
import type { BootstrapDispatchRecovery } from './utils/bootstrap-dispatch-recovery';
import { parseDispatchTaskPersistenceFailure } from './utils/dispatch-task-persistence';
import {
  canReadReleaseArtifactManifest,
  getReleaseArtifactManifest,
} from './utils/release-artifact-manifest';
import { getProjectScriptTarget } from './utils/project-script-target';
import { WorkspaceNavigation, type WorkspaceSection } from './components/workspace/WorkspaceNavigation';
import { ThemeToggle } from './components/ui/ThemeToggle';
import { ProjectReleaseHeaderSummary, ProjectWorkspace } from './features/projects/ProjectWorkspace';
import { activationAction } from './features/projects/release-history';
import { deriveProduction } from './features/projects/release-state';
import { PreviewActions } from './features/projects/PreviewActions';
import { ProjectSubNav, type ProjectPrimaryTab } from './features/projects/ProjectSubNav';
import { RolloutComparisonCard } from './features/rollout/RolloutComparisonCard';
import { AnalyticsSettingsPanel } from './features/settings/AnalyticsSettingsPanel';
import {
  getActiveReleaseCiTask,
  getCiTaskPollingInterval,
  getCiTaskMessage,
  isCiTaskActive,
  normalizeCiTaskState,
  selectCiTasksForTarget,
  upsertCiTask,
} from './features/ci/ci-task';
import type { CiActivityTarget } from './features/ci/ci-task';
import {
  analyzeScriptVariableUsage,
  countProjectsAffectedByDefaultChange,
  summarizeScriptImpact,
} from './features/scripts/script-impact';
import {
  listScriptCategories,
  normalizeScriptCategory,
} from './features/scripts/script-category';
import type {
  DomainBinding,
  BootstrapTemplate,
  CiTask,
  InjectPosition,
  ProjectOverview,
  ProjectAnalyticsConfig,
  ProjectReleasePolicy,
  ProjectScriptConfig,
  ProjectRuntimeSettings,
  ReleaseBuild,
  ScriptLibrary,
  ScriptProjectStatus,
  ScriptVariableDefinition,
  ScriptUsageSummary,
  RolloutPolicyRevisionInput,
  UpdateProjectReleasePolicyInput,
} from './types';
import { PublishDialog } from './features/projects/PublishDialog';
import { ProjectListPage } from './features/projects/ProjectListPage';
import { getProjectLivePage } from './utils/project-preview';
import { parseReleaseRoute, releaseAt, releaseHint, releaseLabel, releaseRoute } from './utils/release-identity';
import { getGitLabRelease } from './utils/gitlab';
import { isProjectOffline, projectNeedsAttention, readProjectListState, sortProjects, type ProjectSort, type ProjectStatusFilter } from './utils/project-list-state';
import { getProjectListReturnPath, getProjectNavigationState } from './utils/project-navigation';
import { useProjectShortcuts } from './components/workspace/useProjectShortcuts';
import { useModalFocus } from './components/ui/useModalFocus';
import { DraftNavigationGuard } from './components/ui/DraftNavigationGuard';
import { RuntimeSettingsEditor } from './features/settings/RuntimeSettingsEditor';
import { gateSettingsOptions } from './features/settings/gate-settings-query';
import { EnvironmentIdentity, ProjectEnvironments } from './features/settings/ProjectEnvironments';
import { DomainBindingsEditor, ProjectInfoEditor, ProjectScriptsSettings } from './features/settings/ProjectSettingsPanels';
import ScriptDefinitionInspector from './features/scripts/ScriptDefinitionInspector';
import ScriptChangeReviewContent from './features/scripts/ScriptChangeReviewContent';
import ScriptDeleteImpact from './features/scripts/ScriptDeleteImpact';
import type { ScriptCodeEditorHandle } from './components/ScriptCodeEditor';
import type { ScriptLibraryFilter } from './features/scripts/ScriptLibraryRail';
import type { ScriptLibrarySort } from './features/scripts/ScriptLibraryTable';
import './index.css';

const AnalyticsWorkspace = lazy(() => import('./features/analytics/AnalyticsWorkspace').then((module) => ({ default: module.AnalyticsWorkspace })));
const ScriptCodeEditor = lazy(() => import('./components/ScriptCodeEditor'));
const ConditionalRolloutPanel = lazy(() => import('./components/ConditionalRolloutPanel'));
const GateBrandPanel = lazy(() => import('./features/settings/GateBrandPanel'));
const CiActivityCenter = lazy(() => import('./features/ci/CiActivityCenter').then((module) => ({
  default: module.CiActivityCenter,
})));
const CiExecutionPanel = lazy(() => import('./features/ci/CiActivityCenter').then((module) => ({
  default: module.CiExecutionPanel,
})));
const ScriptLibraryTable = lazy(() => import('./features/scripts/ScriptLibraryTable'));
const ScriptLibraryRail = lazy(() => import('./features/scripts/ScriptLibraryRail'));
const ScriptRolloutBoard = lazy(() => import('./features/scripts/ScriptRolloutBoard'));
const ScriptWorkspace = lazy(() => import('./features/scripts/ScriptWorkspace'));

let RELEASE_ROOT_DOMAIN: string = import.meta.env.VITE_RELEASE_ROOT_DOMAIN || '';
const GITHUB_ORG: string = import.meta.env.VITE_GITHUB_ORG || '';
const PROJECT_STORAGE_KEY = 'mofu.release.selected-project';
const SCROLL_STATE_STORAGE_KEY = 'mofu.release.scroll-state';
const PROJECTS_PER_PAGE = 10;
const EMPTY_PROJECT_OVERVIEWS: readonly ProjectOverview[] = [];
const EMPTY_CI_TASKS: readonly CiTask[] = [];
const EMPTY_BUILDS: readonly ReleaseBuild[] = [];
const EMPTY_SCRIPT_LIBRARY: readonly ScriptLibrary[] = [];
const EMPTY_PROJECT_SCRIPTS: readonly ProjectScriptConfig[] = [];
const EMPTY_SCRIPT_USAGE_SUMMARIES: readonly ScriptUsageSummary[] = [];

type AppTab = WorkspaceSection;

type SettingsQueryState = {
  isError: boolean;
  isFetching: boolean;
  error: unknown;
  refetch: () => Promise<unknown>;
};

type SettingsLoadFailure = {
  title: string;
  description: string;
  isRetrying: boolean;
  retry: () => void;
};

const CI_ACTIVITY_HISTORY_STATE_KEY = 'mofuCiActivity';
const CI_ACTIVITY_HISTORY_MARKER = 'mofu-ci-activity';

type CiActivityHistoryEntry = {
  marker: typeof CI_ACTIVITY_HISTORY_MARKER;
  target: CiActivityTarget;
};

function isCiActivityTarget(value: unknown): value is CiActivityTarget {
  if (!value || typeof value !== 'object') return false;

  const kind = Reflect.get(value, 'kind');
  if (kind === 'all') return true;

  const project = Reflect.get(value, 'project');
  if (kind === 'project') return typeof project === 'string';

  const version = Reflect.get(value, 'version');
  if (kind === 'version') {
    return typeof project === 'string' && typeof version === 'number';
  }

  return kind === 'run' &&
    typeof Reflect.get(value, 'taskId') === 'number' &&
    typeof project === 'string' &&
    (version === null || typeof version === 'number');
}

function getCiActivityHistoryEntry(state: unknown): CiActivityHistoryEntry | null {
  if (!state || typeof state !== 'object') return null;

  const entry = Reflect.get(state, CI_ACTIVITY_HISTORY_STATE_KEY);
  if (!entry || typeof entry !== 'object') return null;

  const target = Reflect.get(entry, 'target');
  if (
    Reflect.get(entry, 'marker') !== CI_ACTIVITY_HISTORY_MARKER ||
    !isCiActivityTarget(target)
  ) {
    return null;
  }

  return {
    marker: CI_ACTIVITY_HISTORY_MARKER,
    target,
  };
}

function getLocationStateRecord(state: unknown) {
  return state && typeof state === 'object'
    ? state as Record<string, unknown>
    : {};
}

type ScriptEditorMode = 'idle' | 'create' | 'edit';
type ScriptWorkspaceMode = 'content' | 'rollout';

type ScriptEditorDraft = {
  name: string;
  description: string;
  category: string;
  scriptContent: string;
  scriptVariables: ScriptVariableDefinition[];
  defaultInjectPosition: InjectPosition;
  defaultEnabled: boolean;
};

type ProjectDetailsDraft = {
  displayName: string;
  description: string;
};

type DomainBindingDraft = {
  host: string;
};

type BootstrapProjectDraft = {
  project: string;
  displayName: string;
  description: string;
  template: BootstrapTemplate;
};

type ScriptVariableValuesDraft = {
  config: ProjectScriptConfig;
  values: Record<string, string>;
};

type DispatchCorrelationErrorData = {
  errorCode: 'DISPATCH_CORRELATION_UNKNOWN';
  retryable: false;
  dispatchStatus: 'accepted_or_unknown';
};

function isDispatchCorrelationErrorData(value: unknown): value is DispatchCorrelationErrorData {
  if (!value || typeof value !== 'object') return false;
  return Reflect.get(value, 'errorCode') === 'DISPATCH_CORRELATION_UNKNOWN' &&
    Reflect.get(value, 'retryable') === false &&
    Reflect.get(value, 'dispatchStatus') === 'accepted_or_unknown';
}

type PendingScriptNavigation = {
  path: string;
  label: string;
};

function createEmptyScriptDraft(): ScriptEditorDraft {
  return {
    name: '',
    description: '',
    category: '其他',
    scriptContent: '',
    scriptVariables: [],
    defaultInjectPosition: 'head-end',
    defaultEnabled: false,
  };
}

function createEmptyProjectDraft(): ProjectDetailsDraft {
  return {
    displayName: '',
    description: '',
  };
}

function createEmptyDomainBindingDraft(): DomainBindingDraft {
  return {
    host: '',
  };
}

function createEmptyBootstrapProjectDraft(): BootstrapProjectDraft {
  return {
    project: '',
    displayName: '',
    description: '',
    template: 'react-ts',
  };
}

function areScriptVariablesEqual(
  left: ScriptVariableDefinition[],
  right: ScriptVariableDefinition[],
) {
  if (left.length !== right.length) {
    return false;
  }

  return left.every((item, index) => {
    const candidate = right[index];
    return item.key === candidate?.key && item.label === candidate?.label;
  });
}

function getInitialProject() {
  if (typeof window === 'undefined') {
    return RELEASE_PROJECT;
  }

  try { return window.localStorage.getItem(PROJECT_STORAGE_KEY) || RELEASE_PROJECT; } catch { return RELEASE_PROJECT; }
}

function readScrollState() {
  if (typeof window === 'undefined') {
    return {};
  }

  try {
    const raw = window.sessionStorage.getItem(SCROLL_STATE_STORAGE_KEY);
    if (!raw) {
      return {};
    }

    const parsed = JSON.parse(raw) as Record<string, number>;
    return parsed && typeof parsed === 'object' ? parsed : {};
  } catch {
    return {};
  }
}

function writeScrollState(key: string, value: number) {
  if (typeof window === 'undefined') {
    return;
  }

  const current = readScrollState();
  current[key] = value;
  try { window.sessionStorage.setItem(SCROLL_STATE_STORAGE_KEY, JSON.stringify(current)); } catch { /* Keep navigation usable when storage is unavailable. */ }
}

function getQueryErrorMessage(
  queries: Array<{ isError?: boolean; error?: unknown }>,
) {
  const failedQuery = queries.find((query) => query.isError);
  if (!failedQuery) {
    return null;
  }

  return failedQuery.error instanceof Error ? failedQuery.error.message : '加载失败';
}

function createSettingsLoadFailure(
  label: string,
  queries: SettingsQueryState[],
  hasRequiredData: boolean,
): SettingsLoadFailure | null {
  const failedQuery = queries.find((query) => query.isError);
  if (!failedQuery && hasRequiredData) {
    return null;
  }

  return {
    title: `${label}加载失败`,
    description: failedQuery?.error instanceof Error
      ? failedQuery.error.message
      : `${label}接口没有返回有效数据，已停止显示和修改。`,
    isRetrying: queries.some((query) => query.isFetching),
    retry: () => {
      void Promise.allSettled(queries.map((query) => query.refetch()));
    },
  };
}

function useScrollMemory(storageKey: string) {
  const ref = useRef<HTMLDivElement | null>(null);

  useLayoutEffect(() => {
    const element = ref.current;
    if (!element) {
      return;
    }

    const savedValue = readScrollState()[storageKey];
    if (typeof savedValue !== 'number') {
      return;
    }

    const restore = () => {
      element.scrollTop = savedValue;
    };

    restore();
    const frame = window.requestAnimationFrame(restore);
    return () => window.cancelAnimationFrame(frame);
  }, [storageKey]);

  function handleScroll() {
    if (!ref.current) {
      return;
    }

    writeScrollState(storageKey, ref.current.scrollTop);
  }

  return {
    ref,
    onScroll: handleScroll,
  };
}

type AppProps = {
  adminAuthRequired?: boolean;
};

function App({ adminAuthRequired = true }: AppProps) {
  const language = useLocale();
  const location = useLocation();
  const navigate = useNavigate();
  const navigateWorkspace = useCallback((path: string, options?: NavigateOptions) => {
    navigate(path, {
      ...options,
      ...(path.startsWith('/projects/') ? { state: getProjectNavigationState(location) } : {}),
    });
  }, [navigate, location]);
  const queryClient = useQueryClient();
  const [projectContext, setProjectContext] = useState<string>(getInitialProject);
  const dataRouter = useContext(UNSAFE_DataRouterContext);
  const projectListState = readProjectListState(location.pathname === '/projects' ? location.search : '');
  const { query: projectQuery, status: projectStatusFilter, page: projectPage, sort: projectSort } = projectListState;
  const listSearchRef = useRef(location.search);
  useLayoutEffect(() => { listSearchRef.current = location.search; }, [location.search]);
  function updateProjectList(values: Record<string, string>, replace = false) {
    const params = new URLSearchParams(listSearchRef.current);
    Object.entries(values).forEach(([key, value]) => { if (!value || (key === 'page' && value === '1') || (key === 'status' && value === 'all') || (key === 'sort' && value === 'recent')) params.delete(key); else params.set(key, value); });
    listSearchRef.current = params.toString();
    navigate({ pathname: '/projects', search: params.toString() }, { replace });
  }
  const setProjectQuery = (query: string) => updateProjectList({ q: query, page: '1' }, true);
  const setProjectStatusFilter = (status: ProjectStatusFilter) => updateProjectList({ status, page: '1' });
  const setProjectPage = (page: number) => updateProjectList({ page: String(page) });
  const setProjectSort = (sort: ProjectSort) => updateProjectList({ sort, page: '1' });
  const [runtimeDraftDirty, setRuntimeDraftDirty] = useState(false);
  const [gateDraftDirty, setGateDraftDirty] = useState(false);
  const [rolloutDraftDirty, setRolloutDraftDirty] = useState(false);
  const [settingsActionError, setSettingsActionError] = useState<string | null>(null);
  const [copiedDomain, setCopiedDomain] = useState<string | null>(null);
  const [bootstrapFormError, setBootstrapFormError] = useState<string | null>(null);
  const scriptParams = new URLSearchParams(location.search);
  const scriptQuery = isScriptPath(location.pathname) ? scriptParams.get('q') || '' : '';
  const scriptFilter = (['active', 'inactive', 'overridden'].includes(scriptParams.get('filter') || '') ? scriptParams.get('filter') : 'all') as ScriptLibraryFilter;
  const scriptSort: ScriptLibrarySort = scriptParams.get('sort') === 'name' ? 'name' : 'updated';
  function setScriptSearch(values: Record<string, string>) {
    const params = new URLSearchParams(location.search);
    Object.entries(values).forEach(([key, value]) => { if (!value || value === 'all' || value === 'updated') params.delete(key); else params.set(key, value); });
    navigate({ pathname: location.pathname, search: params.toString() }, { replace: true });
  }
  const setScriptQuery = (query: string) => setScriptSearch({ q: query });
  const scriptCodeEditorRef = useRef<ScriptCodeEditorHandle>(null);
  const [scriptEditorSurface, setScriptEditorSurface] = useState<'code' | 'properties'>('code');
  const [scriptRowError, setScriptRowError] = useState<{ project: string; message: string } | null>(null);
  const [projectDraft, setProjectDraft] = useState<ProjectDetailsDraft>(createEmptyProjectDraft());
  const [bootstrapProjectDraft, setBootstrapProjectDraft] = useState<BootstrapProjectDraft>(createEmptyBootstrapProjectDraft());
  const [domainBindingDraft, setDomainBindingDraft] = useState<DomainBindingDraft>(createEmptyDomainBindingDraft());
  const [selectedScriptId, setSelectedScriptId] = useState<number | null>(null);
  const [scriptEditorMode, setScriptEditorMode] = useState<ScriptEditorMode>('idle');
  const [scriptWorkspaceMode, setScriptWorkspaceMode] = useState<ScriptWorkspaceMode>('content');
  const [scriptDraft, setScriptDraft] = useState<ScriptEditorDraft>(createEmptyScriptDraft());
  const [scriptBaseDraft, setScriptBaseDraft] = useState<ScriptEditorDraft>(createEmptyScriptDraft());
  const allowedNavigationPathRef = useRef<string | null>(null);
  const scriptSessionRef = useRef(0);
  const scriptActionRequestRef = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    scriptSessionRef.current += 1;
    scriptActionRequestRef.current = null;
    hydratedScriptKeyRef.current = null;
    setLibraryActionKey(null);
    setScriptActionKey(null);
    setScriptRowError(null);
    setScriptVariableDraft({ key: '', label: '' });
    setScriptVariableValuesDraft(null);
    setIsAddScriptDialogOpen(false);
    setAddScriptPendingId(null);
    setIsScriptChangeReviewOpen(false);
    setIsDeleteScriptDialogOpen(false);
  }, [location.pathname]);
  const [activatingId, setActivatingId] = useState<number | null>(null);
  const [activation, setActivation] = useState<{
    build: ReleaseBuild;
    project: string;
    current: number | null;
    currentId: number | null;
    revision?: number;
    candidate: number | null;
    offline: boolean;
  } | null>(null);
  const activationConfirmBuild = activation?.build ?? null;
  const [scriptActionKey, setScriptActionKey] = useState<string | null>(null);
  const [libraryActionKey, setLibraryActionKey] = useState<string | null>(null);
  const [runtimeActionKey, setRuntimeActionKey] = useState<string | null>(null);
  const [domainActionKey, setDomainActionKey] = useState<string | null>(null);
  const [scriptVariableDraft, setScriptVariableDraft] = useState<ScriptVariableDefinition>({ key: '', label: '' });
  const [scriptVariableValuesDraft, setScriptVariableValuesDraft] = useState<ScriptVariableValuesDraft | null>(null);
  const [pendingScriptNavigation, setPendingScriptNavigation] = useState<PendingScriptNavigation | null>(null);
  const [isBootstrapDialogOpen, setIsBootstrapDialogOpen] = useState(false);
  const [isAddScriptDialogOpen, setIsAddScriptDialogOpen] = useState(false);
  const [isDeleteScriptDialogOpen, setIsDeleteScriptDialogOpen] = useState(false);
  const [isScriptChangeReviewOpen, setIsScriptChangeReviewOpen] = useState(false);
  const [addScriptPendingId, setAddScriptPendingId] = useState<number | null>(null);
  const [bootstrapActionPending, setBootstrapActionPending] = useState(false);
  const [retainedCiActivityTarget, setRetainedCiActivityTarget] = useState<CiActivityTarget>({ kind: 'all' });
  const [isDeleteProjectDialogOpen, setIsDeleteProjectDialogOpen] = useState(false);
  const [deleteProjectDraft, setDeleteProjectDraft] = useState('');
  const [deleteProjectAcknowledged, setDeleteProjectAcknowledged] = useState(false);
  const [deleteProjectRepositoryToo, setDeleteProjectRepositoryToo] = useState(false);
  const [deleteProjectPending, setDeleteProjectPending] = useState(false);
  const [projectBuildPending, setProjectBuildPending] = useState(false);
  const [rolloutActionPending, setRolloutActionPending] = useState(false);
  const [rolloutSelection, setRolloutSelection] = useState<{ project: string; build: ReleaseBuild; consumed: boolean } | null>(null);
  const [isBuildDispatchConfirmOpen, setIsBuildDispatchConfirmOpen] = useState(false);
  const [isBuildDispatchRetryConfirm, setIsBuildDispatchRetryConfirm] = useState(false);
  const [buildDispatchFeedbackByProject, setBuildDispatchFeedbackByProject] =
    useState<BuildDispatchFeedbackByProject>(loadBuildDispatchFeedback);
  const [bootstrapDispatchRecoveries, setBootstrapDispatchRecoveries] =
    useState<BootstrapDispatchRecovery[]>(loadBootstrapDispatchRecoveries);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [scriptSaveError, setScriptSaveError] = useState<string | null>(null);
  const hydratedScriptKeyRef = useRef<string | null>(null);
  const hydratedProjectKeyRef = useRef<string | null>(null);
  const previousVersionBuildStatusRef = useRef<string | null>(null);
  const previousProjectBuildsRef = useRef<{ project: string; builds: readonly ReleaseBuild[] } | null>(null);
  const buildDispatchDialogRef = useRef<HTMLDivElement | null>(null);
  const activationConfirmDialogRef = useRef<HTMLDivElement | null>(null);
  const scriptChangeReviewDialogRef = useRef<HTMLDivElement | null>(null);
  const projectBuildRequestInFlightRef = useRef(false);
  const handledCompletedBootstrapTaskIdsRef = useRef(new Set<number>());
  const ciActivityOpenerRef = useRef<HTMLElement | null>(null);
  const headerSearchRef = useRef<HTMLInputElement | null>(null);
  const projectListScroll = useScrollMemory('projects:list');
  const projectDetailMainScroll = useScrollMemory(`${location.pathname}:project-main`);
  const scriptEditorMainScroll = useScrollMemory(`${location.pathname}:script-editor-main`);
  const ciActivityHistoryEntry = getCiActivityHistoryEntry(location.state);
  const isCiActivityOpen = ciActivityHistoryEntry !== null;
  const ciActivityTarget = ciActivityHistoryEntry?.target ?? retainedCiActivityTarget;
  const openCiActivity = useCallback((
    target: CiActivityTarget,
    opener: HTMLElement | null = null,
  ) => {
    const currentEntry = getCiActivityHistoryEntry(location.state);
    setRetainedCiActivityTarget(target);
    if (opener !== null || currentEntry === null) {
      ciActivityOpenerRef.current = opener;
    }
    navigate(`${location.pathname}${location.search}${location.hash}`, {
      replace: currentEntry !== null,
      state: {
        ...getLocationStateRecord(location.state),
        [CI_ACTIVITY_HISTORY_STATE_KEY]: {
          marker: CI_ACTIVITY_HISTORY_MARKER,
          target,
        } satisfies CiActivityHistoryEntry,
      },
    });
  }, [location.hash, location.pathname, location.search, location.state, navigate]);
  const openAllCiActivity = useCallback((opener: HTMLElement | null = null) => {
    openCiActivity({ kind: 'all' }, opener);
  }, [openCiActivity]);
  const handleCiActivityOpenChange = useCallback((open: boolean) => {
    if (open) {
      openAllCiActivity();
      return;
    }

    if (getCiActivityHistoryEntry(location.state)) {
      navigate(-1);
    }
  }, [location.state, navigate, openAllCiActivity]);

  const projectVersionRouteMatch = matchPath('/projects/:project/versions/:version', location.pathname);
  const projectRolloutRouteMatch = matchPath('/projects/:project/rollout', location.pathname);
  const projectAnalyticsRouteMatch = matchPath('/projects/:project/analytics', location.pathname);
  const projectSettingsSectionRouteMatch = matchPath('/projects/:project/settings/:section', location.pathname);
  const projectSettingsRouteMatch = projectSettingsSectionRouteMatch || matchPath('/projects/:project/settings', location.pathname);
  const projectRouteMatch = projectVersionRouteMatch || projectRolloutRouteMatch || projectAnalyticsRouteMatch || projectSettingsRouteMatch || matchPath('/projects/:project', location.pathname);
  const scriptRouteMatch = matchPath('/scripts/:scriptId', location.pathname);
  const routeProject = projectRouteMatch?.params.project || null;
  const isProjectRollout = Boolean(projectRolloutRouteMatch);
  const isProjectAnalytics = Boolean(projectAnalyticsRouteMatch);
  const isProjectSettings = Boolean(projectSettingsRouteMatch);
  const settingsSectionRaw = projectSettingsSectionRouteMatch?.params.section || 'runtime';
  const settingsSection = ['runtime', 'gate', 'release', 'domains', 'scripts', 'info', 'archive'].includes(settingsSectionRaw)
    ? settingsSectionRaw
    : 'runtime';
  const routeVersionToken = projectVersionRouteMatch?.params.version || null;
  const routeRelease = parseReleaseRoute(routeVersionToken);
  const routeScriptToken = scriptRouteMatch?.params.scriptId || null;
  const isScriptCreateRoute = routeScriptToken === 'new';
  const routeScriptId = routeScriptToken && /^\d+$/.test(routeScriptToken) ? Number(routeScriptToken) : null;
  const hasInvalidScriptRoute = routeScriptToken !== null && !isScriptCreateRoute && routeScriptId === null;
  const hasInvalidVersionRoute = routeVersionToken !== null && routeRelease === null;
  const isAnalyticsView = location.pathname === '/analytics';
  const isProjectsHome = location.pathname === '/projects';
  const isProjectDetail = Boolean(routeProject) && !isProjectSettings && !isProjectRollout && !isProjectAnalytics;
  const isProjectScopedPage = Boolean(routeProject);
  const isVersionDetail = Boolean(routeProject && routeRelease != null);
  const isScriptsView = location.pathname === '/scripts' || scriptRouteMatch !== null;
  const isProjectsView = isProjectsHome || isProjectScopedPage;
  const activeTab: AppTab = isAnalyticsView ? 'analytics' : isScriptsView ? 'scripts' : 'projects';

  const selectedProject = routeProject || projectContext;
  const projectShortcuts = useProjectShortcuts(routeProject || null);
  const settingsScopeRef = useRef(selectedProject);
  const settingsRequestRef = useRef(0);
  useLayoutEffect(() => { settingsScopeRef.current = selectedProject; settingsRequestRef.current += 1; setSettingsActionError(null); setRuntimeActionKey(null); setDomainActionKey(null); }, [selectedProject, settingsSection]);
  const isInlineProjectCiActivity = isProjectDetail &&
    isCiActivityOpen &&
    ciActivityTarget.kind !== 'all' &&
    ciActivityTarget.project === selectedProject;
  const buildDispatchFeedback = getBuildDispatchFeedback(
    buildDispatchFeedbackByProject,
    selectedProject,
  );
  const setBuildDispatchFeedback = useCallback((
    nextValue: BuildDispatchFeedback | null |
      ((current: BuildDispatchFeedback | null) => BuildDispatchFeedback | null),
  ) => {
    setBuildDispatchFeedbackByProject((currentByProject) => {
      const current = getBuildDispatchFeedback(currentByProject, selectedProject);
      const next = typeof nextValue === 'function' ? nextValue(current) : nextValue;
      if (next) {
        return {
          ...currentByProject,
          [selectedProject]: next,
        };
      }
      if (!Object.prototype.hasOwnProperty.call(currentByProject, selectedProject)) {
        return currentByProject;
      }
      const remaining = { ...currentByProject };
      delete remaining[selectedProject];
      return remaining;
    });
  }, [selectedProject]);

  useEffect(() => {
    saveBuildDispatchFeedback(buildDispatchFeedbackByProject);
  }, [buildDispatchFeedbackByProject]);

  useEffect(() => {
    saveBootstrapDispatchRecoveries(bootstrapDispatchRecoveries);
  }, [bootstrapDispatchRecoveries]);

  const [, setInstanceSettingsRevision] = useState(0);
  const [publishTarget, setPublishTarget] = useState<'new' | ProjectOverview | null>(null);
  const [capabilities, setCapabilities] = useState<{
    githubIntegrationEnabled?: boolean; analyticsEnabled?: boolean; authGateEnabled?: boolean; storageDriver?: string; databaseType?: string;
  }>({});
  const [githubOwner, setGithubOwner] = useState<string>(GITHUB_ORG);
  useEffect(() => {
    let active = true;
    fetch((import.meta.env.VITE_API_BASE_URL || '/api/v1') + '/setup/status', { cache: 'no-store' })
      .then(async (res) => (res.ok ? ((await res.json().catch(() => null)) as { code?: number; data?: { releaseRootDomain?: string | null; githubOwner?: string | null; githubIntegrationEnabled?: boolean; analyticsEnabled?: boolean; authGateEnabled?: boolean; storageDriver?: string; databaseType?: string } } | null) : null))
      .then((json) => {
        if (!active || !json || json.code !== 0 || !json.data) return;
        setCapabilities(json.data);
        const domain = typeof json.data.releaseRootDomain === 'string' ? json.data.releaseRootDomain.trim().toLowerCase() : '';
        if (domain && domain !== RELEASE_ROOT_DOMAIN) {
          RELEASE_ROOT_DOMAIN = domain;
          setInstanceSettingsRevision((value) => value + 1);
        }
        if (!GITHUB_ORG && typeof json.data.githubOwner === 'string' && json.data.githubOwner) {
          setGithubOwner(json.data.githubOwner);
        }
      })
      .catch(() => {
        // Instance settings are optional; links fall back to build-time values.
      });
    return () => {
      active = false;
    };
  }, []);
  const [
    projectOverviewsQuery,
    buildsQuery,
    runtimeQuery,
    runtimeSettingsQuery,
    projectDomainBindingsQuery,
    scriptLibraryQuery,
    projectScriptsQuery,
  ] = useQueries({
    queries: [
      {
        queryKey: ['project-overviews'],
        queryFn: getProjectOverviews,
      },
      {
        queryKey: ['project-builds', selectedProject],
        queryFn: () => getReleaseBuilds(selectedProject),
        enabled: isProjectDetail || isProjectRollout || (isProjectSettings && settingsSection === 'release'),
      },
      {
        queryKey: ['project-runtime', selectedProject],
        queryFn: () => getRuntimeConfig(selectedProject),
        enabled: isProjectDetail || isProjectRollout,
      },
      {
        queryKey: ['project-runtime-settings', selectedProject],
        queryFn: () => getProjectRuntimeSettings(selectedProject),
        enabled: isProjectDetail || isProjectRollout || (
          isProjectSettings && (settingsSection === 'runtime' || settingsSection === 'info' || settingsSection === 'scripts')
        ),
      },
      {
        queryKey: ['project-domain-bindings', selectedProject],
        queryFn: () => getProjectDomainBindings(selectedProject),
        enabled: isProjectDetail || (isProjectSettings && settingsSection === 'domains'),
      },
      {
        queryKey: ['script-library'],
        queryFn: getScriptLibrary,
        enabled: isProjectDetail || isScriptsView ||
          (isProjectSettings && settingsSection === 'scripts'),
      },
      {
        queryKey: ['project-scripts', selectedProject],
        queryFn: () => getProjectScripts(selectedProject),
        enabled: isProjectDetail ||
          (isProjectSettings && settingsSection === 'scripts') ||
          (isScriptsView && scriptEditorMode === 'edit'),
      },
    ],
  });

  const selectedBuildDetailQuery = useQuery({
    queryKey: ['project-build-detail', selectedProject, routeRelease],
    queryFn: () => getReleaseBuildDetail(routeRelease!, selectedProject),
    enabled: isVersionDetail,
  });
  const builds = buildsQuery.data ?? EMPTY_BUILDS;
  const fallbackSelectedBuild = routeRelease == null ? null :
    builds.find(build => typeof routeRelease === 'string' ? build.previewId === routeRelease : build.version === routeRelease) ?? null;
  // CI and mutations still use the project's internal numeric version.
  const routeVersion = typeof routeRelease === 'number' ? routeRelease :
    selectedBuildDetailQuery.data?.version ?? fallbackSelectedBuild?.version ?? null;

  const rolloutPolicyQuery = useQuery({
    queryKey: ['project-rollout-policy', selectedProject],
    queryFn: () => getProjectReleasePolicy(selectedProject),
    enabled: isProjectDetail || isProjectRollout || isProjectAnalytics || (isProjectSettings && settingsSection === 'release'),
  });

  const scriptUsageSummariesQuery = useQuery({
    queryKey: ['script-usage-summaries'],
    queryFn: getScriptUsageSummaries,
    enabled: isScriptsView,
  });

  const selectedScriptProjectStatusesQuery = useQuery({
    queryKey: ['script-project-statuses', selectedScriptId],
    queryFn: () => getScriptProjectStatuses(selectedScriptId!),
    enabled: isScriptsView && scriptEditorMode === 'edit' && selectedScriptId != null,
  });

  const ciTasksQuery = useQuery({
    queryKey: ['ci-tasks'],
    queryFn: () => getCiTasks(),
    refetchInterval: (query) => getCiTaskPollingInterval(query.state.data),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    staleTime: 1500,
  });

  const scopedCiTasksQuery = useQuery({
    queryKey: ['ci-tasks', 'scope', ciActivityTarget],
    queryFn: async () => {
      if (ciActivityTarget.kind === 'run') {
        return [await getCiTask(ciActivityTarget.taskId)];
      }
      if (ciActivityTarget.kind === 'version') {
        return getCiTasks({
          project: ciActivityTarget.project,
          kind: 'release',
          version: ciActivityTarget.version,
        });
      }
      if (ciActivityTarget.kind === 'project') {
        return getCiTasks({ project: ciActivityTarget.project });
      }
      return getCiTasks();
    },
    enabled: isCiActivityOpen && ciActivityTarget.kind !== 'all',
    refetchInterval: (query) => getCiTaskPollingInterval(query.state.data),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    staleTime: 1500,
  });

  const selectedVersionCiTasksQuery = useQuery({
    queryKey: ['ci-tasks', 'version', selectedProject, routeVersion],
    queryFn: () => getCiTasks({
      project: selectedProject,
      kind: 'release',
      version: routeVersion!,
    }),
    enabled: isVersionDetail && routeVersion != null,
    refetchInterval: (query) => getCiTaskPollingInterval(query.state.data),
    refetchIntervalInBackground: false,
    refetchOnWindowFocus: true,
    staleTime: 1500,
  });

  const projectOverviews = projectOverviewsQuery.data ?? EMPTY_PROJECT_OVERVIEWS;
  const selectedProjectOverview =
    projectOverviews.find((item) => item.project === selectedProject) || null;
  // Reuse the admin-only appearance query on the access settings screen.
  // Never issue one request per project or infer SSO from a project name.
  const gateSettings = useQuery({
    ...gateSettingsOptions(selectedProject),
    enabled: adminAuthRequired && !!selectedProjectOverview && isProjectSettings && settingsSection === 'runtime',
    select: data => data.sso ?? null,
  });
  const environmentIdentity = selectedProjectOverview?.isEnvironment
    ? <EnvironmentIdentity project={selectedProject} canRead={adminAuthRequired} />
    : null;
  const canRemoveRepository = capabilities.githubIntegrationEnabled === true && Boolean(githubOwner)
    && selectedProjectOverview?.deploySource === 'github' && !selectedProjectOverview.isEnvironment;
  const useDirectPublish = capabilities.githubIntegrationEnabled === false ||
    (selectedProjectOverview?.deploySource != null && selectedProjectOverview.deploySource !== 'github');
  const ciTasks = ciTasksQuery.data ?? EMPTY_CI_TASKS;
  const selectedVersionCiTasks = selectedVersionCiTasksQuery.data ?? EMPTY_CI_TASKS;
  const cachedScopedCiTasks = selectCiTasksForTarget(ciTasks, ciActivityTarget);
  const ciActivityTasks = ciActivityTarget.kind === 'all'
    ? ciTasks
    : scopedCiTasksQuery.data ?? cachedScopedCiTasks;
  const activeSelectedReleaseCiTask = getActiveReleaseCiTask(ciTasks, selectedProject);
  const activeSelectedReleaseCiTaskId = activeSelectedReleaseCiTask?.id ?? null;
  const activeSelectedReleaseCiTaskVersion = activeSelectedReleaseCiTask?.version ?? null;
  const selectedProjectReleaseCiTasks = Array.from(new Map([
    ...ciTasks,
    ...(scopedCiTasksQuery.data ?? EMPTY_CI_TASKS),
    ...selectedVersionCiTasks,
  ].filter((task) => (
    task.kind === 'release' && task.project === selectedProject
  )).map((task) => [task.id, task])).values());
  const automaticProjectCiTarget: CiActivityTarget | null = routeVersion != null
    ? { kind: 'version', project: selectedProject, version: routeVersion,
      versionLabel: releaseLabel(releaseAt(routeVersion, selectedProjectOverview, selectedBuildDetailQuery.data ?? fallbackSelectedBuild)) }
    : activeSelectedReleaseCiTask
      ? {
        kind: 'run',
        taskId: activeSelectedReleaseCiTask.id,
        project: activeSelectedReleaseCiTask.project,
        version: activeSelectedReleaseCiTask.version,
      }
      : null;
  const projectCiPanelTarget = isInlineProjectCiActivity
    ? ciActivityTarget
    : automaticProjectCiTarget;
  const runtime = runtimeQuery.data || null;
  const rolloutPolicy = rolloutPolicyQuery.data || null;
  const confirmedBuildMode = !rolloutPolicyQuery.isError && rolloutPolicy?.project === selectedProject
    ? rolloutPolicy.buildMode : null;
  const runtimeSettings = runtimeSettingsQuery.data || null;
  const projectDomainBindings = projectDomainBindingsQuery.data ?? [];
  const scriptLibrary = scriptLibraryQuery.data ?? EMPTY_SCRIPT_LIBRARY;
  const projectScripts = projectScriptsQuery.data ?? EMPTY_PROJECT_SCRIPTS;
  const scriptCategories = listScriptCategories(scriptLibrary);

  const scriptUsageSummaries = scriptUsageSummariesQuery.data ?? EMPTY_SCRIPT_USAGE_SUMMARIES;
  const selectedScriptProjectStatuses = selectedScriptProjectStatusesQuery.data ?? [];
  const existingProjectNames = projectOverviews.map((item) => item.project);
  const hasPendingProjectBuild = projectOverviews.some((project) => project.lastBuildStatus === 'pending');
  const hasPendingSelectedBuild = builds.some((build) => build.status === 'pending');
  const hasPendingVersionBuild = selectedBuildDetailQuery.data?.status === 'pending';
  const selectedBuildForArtifacts =
    (isVersionDetail ? selectedBuildDetailQuery.data : null) || fallbackSelectedBuild;
  const canReadArtifacts = adminAuthRequired && isVersionDetail && canReadReleaseArtifactManifest(selectedBuildForArtifacts);
  const selectedArtifactManifestQuery = useQuery({
    queryKey: [
      'project-build-artifact-manifest',
      selectedProject,
      selectedBuildForArtifacts?.id,
      selectedBuildForArtifacts?.previewId,
      adminAuthRequired,
    ],
    queryFn: ({ signal }) => getReleaseArtifactManifest(selectedBuildForArtifacts!, signal),
    enabled: canReadArtifacts,
    retry: false,
    staleTime: 60_000,
  });
  const projectDetailLoading =
    buildsQuery.isLoading ||
    runtimeQuery.isLoading ||
    (isVersionDetail && selectedBuildDetailQuery.isLoading && fallbackSelectedBuild == null);
  const defaultLoading = [
    projectOverviewsQuery,
    buildsQuery,
    runtimeQuery,
    runtimeSettingsQuery,
    projectDomainBindingsQuery,
    scriptLibraryQuery,
    projectScriptsQuery,
    scriptUsageSummariesQuery,
    rolloutPolicyQuery,
    ...(isVersionDetail ? [selectedBuildDetailQuery] : []),
  ].some((query) => query.isLoading);
  const loading = isProjectsHome
    ? projectOverviewsQuery.isLoading
    : isProjectDetail
      ? projectDetailLoading
      : isProjectSettings
        ? false
      : isScriptsView
        ? scriptLibraryQuery.isLoading
        : defaultLoading;
  const refreshing = [
    projectOverviewsQuery,
    buildsQuery,
    runtimeQuery,
    runtimeSettingsQuery,
    projectDomainBindingsQuery,
    scriptLibraryQuery,
    projectScriptsQuery,
    scriptUsageSummariesQuery,
    selectedBuildDetailQuery,
    rolloutPolicyQuery,
  ].some((query) => query.isFetching && !query.isLoading);
  const projectsHomeLoadError = getQueryErrorMessage([
    projectOverviewsQuery,
  ]);
  const projectDetailLoadError = getQueryErrorMessage([
    buildsQuery,
    runtimeQuery,
    ...(isVersionDetail && fallbackSelectedBuild == null ? [selectedBuildDetailQuery] : []),
  ]);
  const projectDetailPartialQueries = [
    {
      label: '项目概览',
      isError: projectOverviewsQuery.isError,
      error: projectOverviewsQuery.error,
      refetch: () => projectOverviewsQuery.refetch(),
    },
    {
      label: '项目设置',
      isError: runtimeSettingsQuery.isError,
      error: runtimeSettingsQuery.error,
      refetch: () => runtimeSettingsQuery.refetch(),
    },
    {
      label: '域名',
      isError: projectDomainBindingsQuery.isError,
      error: projectDomainBindingsQuery.error,
      refetch: () => projectDomainBindingsQuery.refetch(),
    },
    {
      label: '脚本库',
      isError: scriptLibraryQuery.isError,
      error: scriptLibraryQuery.error,
      refetch: () => scriptLibraryQuery.refetch(),
    },
    {
      label: '项目脚本',
      isError: projectScriptsQuery.isError,
      error: projectScriptsQuery.error,
      refetch: () => projectScriptsQuery.refetch(),
    },
    {
      label: '版本详情',
      isError: fallbackSelectedBuild != null && selectedBuildDetailQuery.isError,
      error: selectedBuildDetailQuery.error,
      refetch: () => selectedBuildDetailQuery.refetch(),
    },
  ];
  const projectDetailPartialErrors = projectDetailPartialQueries.filter((item) => item.isError);
  const scriptsLoadError = getQueryErrorMessage([scriptLibraryQuery]);
  const ciTasksLoadError = ciTasksQuery.error instanceof Error
    ? ciTasksQuery.error.message
    : ciTasksQuery.isError
      ? 'CI 活动加载失败'
      : null;
  const scopedCiTasksLoadError = scopedCiTasksQuery.error instanceof Error
    ? scopedCiTasksQuery.error.message
    : scopedCiTasksQuery.isError
      ? '当前范围的 CI 活动加载失败'
      : null;
  const selectedVersionCiTasksLoadError = selectedVersionCiTasksQuery.error instanceof Error
    ? selectedVersionCiTasksQuery.error.message
    : selectedVersionCiTasksQuery.isError
      ? '该版本的 CI 执行记录加载失败'
      : null;
  const ciActivityLoadError = ciActivityTarget.kind === 'all'
    ? ciTasksLoadError
    : scopedCiTasksLoadError;
  const projectCiPanelUsesVersionQuery = projectCiPanelTarget?.kind === 'version' &&
    projectCiPanelTarget.project === selectedProject &&
    projectCiPanelTarget.version === routeVersion;
  const projectCiPanelTasks = projectCiPanelUsesVersionQuery
    ? selectedVersionCiTasks
    : isInlineProjectCiActivity
      ? ciActivityTasks
      : activeSelectedReleaseCiTask
        ? [activeSelectedReleaseCiTask]
        : EMPTY_CI_TASKS;
  const projectCiPanelActivityTask = projectCiPanelTarget?.kind === 'run'
    ? projectCiPanelTasks.find((task) => task.id === projectCiPanelTarget.taskId) ?? null
    : null;
  const projectCiPanelIsLoading = projectCiPanelUsesVersionQuery
    ? selectedVersionCiTasksQuery.isLoading
    : isInlineProjectCiActivity && scopedCiTasksQuery.isLoading;
  const projectCiPanelIsRefreshing = projectCiPanelUsesVersionQuery
    ? selectedVersionCiTasksQuery.isFetching && !selectedVersionCiTasksQuery.isLoading
    : isInlineProjectCiActivity && scopedCiTasksQuery.isFetching && !scopedCiTasksQuery.isLoading;
  const projectCiPanelLoadError = projectCiPanelUsesVersionQuery
    ? selectedVersionCiTasksLoadError
    : isInlineProjectCiActivity
      ? scopedCiTasksLoadError
      : null;
  const refetchProjectOverviews = projectOverviewsQuery.refetch;
  const refetchBuilds = buildsQuery.refetch;
  const refetchSelectedBuildDetail = selectedBuildDetailQuery.refetch;
  const refetchCiTasks = ciTasksQuery.refetch;

  useEffect(() => {
    for (const task of ciTasks) {
      if (
        task.kind !== 'bootstrap' ||
        isCiTaskActive(task) ||
        normalizeCiTaskState(task) !== 'success' ||
        handledCompletedBootstrapTaskIdsRef.current.has(task.id)
      ) {
        continue;
      }

      handledCompletedBootstrapTaskIdsRef.current.add(task.id);
      void queryClient.invalidateQueries({ queryKey: ['project-overviews'] });
    }
  }, [ciTasks, queryClient]);

  useEffect(() => {
    setBootstrapDispatchRecoveries((current) => {
      const remaining = current.filter((recovery) => (
        !projectOverviews.some((project) => project.project === recovery.project) &&
        !ciTasks.some((task) => String(task.workflowRunId) === String(recovery.workflowRunId))
      ));
      return remaining.length === current.length ? current : remaining;
    });
  }, [ciTasks, projectOverviews]);

  useEffect(() => {
    const pollingDeadline = getBootstrapDispatchRecoveryPollingDeadline(
      bootstrapDispatchRecoveries,
    );
    if (pollingDeadline == null || pollingDeadline <= Date.now()) return;

    let intervalId: number | null = null;
    let deadlineTimeoutId: number | null = null;

    const stopPolling = () => {
      if (intervalId != null) window.clearInterval(intervalId);
      if (deadlineTimeoutId != null) window.clearTimeout(deadlineTimeoutId);
      intervalId = null;
      deadlineTimeoutId = null;
    };
    const pollRecoveries = () => {
      if (document.visibilityState !== 'visible' || Date.now() >= pollingDeadline) {
        if (Date.now() >= pollingDeadline) stopPolling();
        return;
      }
      void refetchProjectOverviews();
      void refetchCiTasks();
    };
    const startPolling = () => {
      stopPolling();
      const timeLeft = pollingDeadline - Date.now();
      if (document.visibilityState !== 'visible' || timeLeft <= 0) return;
      intervalId = window.setInterval(
        pollRecoveries,
        BOOTSTRAP_DISPATCH_RECOVERY_POLL_INTERVAL_MS,
      );
      deadlineTimeoutId = window.setTimeout(stopPolling, timeLeft);
    };
    const handleVisibilityChange = () => startPolling();

    startPolling();
    document.addEventListener('visibilitychange', handleVisibilityChange);
    return () => {
      document.removeEventListener('visibilitychange', handleVisibilityChange);
      stopPolling();
    };
  }, [bootstrapDispatchRecoveries, refetchCiTasks, refetchProjectOverviews]);

  useEffect(() => {
    if (!hasPendingProjectBuild) {
      return;
    }

    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') {
        return;
      }

      void refetchProjectOverviews();
    }, 5000);

    return () => window.clearInterval(timer);
  }, [hasPendingProjectBuild, refetchProjectOverviews]);

  useEffect(() => {
    if (!isProjectsView || !hasPendingSelectedBuild) {
      return;
    }

    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') {
        return;
      }

      void refetchBuilds();
    }, 3000);

    return () => window.clearInterval(timer);
  }, [hasPendingSelectedBuild, isProjectsView, refetchBuilds]);

  useEffect(() => {
    if (!isBuildDispatchConfirmOpen) return;

    const dialog = buildDispatchDialogRef.current;
    const previouslyFocused = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusableElements = () => Array.from(
      dialog?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ) ?? [],
    );
    (focusableElements()[0] ?? dialog)?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        setIsBuildDispatchConfirmOpen(false);
        setIsBuildDispatchRetryConfirm(false);
        return;
      }

      if (event.key !== 'Tab') return;
      const elements = focusableElements();
      if (elements.length === 0) {
        event.preventDefault();
        dialog?.focus();
        return;
      }

      const first = elements[0];
      const last = elements[elements.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = previousOverflow;
      previouslyFocused?.focus();
    };
  }, [isBuildDispatchConfirmOpen]);

  useEffect(() => {
    if (!isScriptChangeReviewOpen) return;

    const dialog = scriptChangeReviewDialogRef.current;
    const previouslyFocused = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const focusableElements = () => Array.from(
      dialog?.querySelectorAll<HTMLElement>(
        'button:not([disabled]), a[href], input:not([disabled]), select:not([disabled]), textarea:not([disabled]), [tabindex]:not([tabindex="-1"])',
      ) ?? [],
    );
    (focusableElements()[0] ?? dialog)?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        if (libraryActionKey === 'save-script') return;
        event.preventDefault();
        setIsScriptChangeReviewOpen(false);
        return;
      }

      if (event.key !== 'Tab') return;
      const elements = focusableElements();
      if (elements.length === 0) {
        event.preventDefault();
        dialog?.focus();
        return;
      }

      const first = elements[0];
      const last = elements[elements.length - 1];
      if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      previouslyFocused?.focus();
    };
  }, [isScriptChangeReviewOpen, libraryActionKey]);

  useEffect(() => {
    if (!activationConfirmBuild) return;

    const dialog = activationConfirmDialogRef.current;
    const previouslyFocused = document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null;
    const focusableElements = () => Array.from(
      dialog?.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])') ?? [],
    );
    (focusableElements()[0] ?? dialog)?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && activatingId == null) {
        event.preventDefault();
        setActivation(null);
        return;
      }
      if (event.key !== 'Tab') return;
      const elements = focusableElements();
      const first = elements[0];
      const last = elements[elements.length - 1];
      if (!first || !last) {
        event.preventDefault();
        dialog?.focus();
      } else if (event.shiftKey && document.activeElement === first) {
        event.preventDefault();
        last.focus();
      } else if (!event.shiftKey && document.activeElement === last) {
        event.preventDefault();
        first.focus();
      }
    };

    document.addEventListener('keydown', handleKeyDown);
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      previouslyFocused?.focus();
    };
  }, [activationConfirmBuild, activatingId]);

  useEffect(() => {
    if (
      !buildDispatchFeedback ||
      buildDispatchFeedback.project !== selectedProject ||
      buildDispatchFeedback.timedOut ||
      hasPendingSelectedBuild
    ) {
      return;
    }

    const markPollingTimedOut = () => {
      setBuildDispatchFeedback((current) => (
        current?.project === selectedProject &&
        current.requestedAt === buildDispatchFeedback.requestedAt
          ? { ...current, timedOut: true }
          : current
      ));
    };
    const pollingTimeLeft = getBuildDispatchPollingTimeLeft(buildDispatchFeedback.requestedAt);

    if (pollingTimeLeft === 0) {
      markPollingTimedOut();
      return;
    }

    const timer = window.setInterval(() => {
      if (hasBuildDispatchPollingTimedOut(buildDispatchFeedback.requestedAt)) {
        markPollingTimedOut();
        return;
      }

      if (document.visibilityState !== 'visible') {
        return;
      }

      void queryClient.invalidateQueries({ queryKey: ['project-overviews'] });
      void queryClient.invalidateQueries({ queryKey: ['project-builds', selectedProject] });
      void queryClient.invalidateQueries({ queryKey: ['project-runtime', selectedProject] });
      void queryClient.invalidateQueries({ queryKey: ['project-runtime-settings', selectedProject] });
    }, 2000);
    const timeout = window.setTimeout(markPollingTimedOut, pollingTimeLeft);

    return () => {
      window.clearInterval(timer);
      window.clearTimeout(timeout);
    };
  }, [buildDispatchFeedback, hasPendingSelectedBuild, queryClient, selectedProject, setBuildDispatchFeedback]);

  useEffect(() => {
    if (!isProjectDetail || activeSelectedReleaseCiTaskId == null) return;

    const refreshActiveBuild = () => {
      if (document.visibilityState !== 'visible') return;
      void queryClient.invalidateQueries({ queryKey: ['project-overviews'] });
      void queryClient.invalidateQueries({ queryKey: ['project-builds', selectedProject] });
    };
    const timer = window.setInterval(refreshActiveBuild, 2000);

    return () => {
      window.clearInterval(timer);
      refreshActiveBuild();
    };
  }, [
    activeSelectedReleaseCiTaskId,
    activeSelectedReleaseCiTaskVersion,
    isProjectDetail,
    queryClient,
    selectedProject,
  ]);

  useEffect(() => {
    if (
      !buildDispatchFeedback ||
      buildDispatchFeedback.project !== selectedProject ||
      (buildDispatchFeedback.workflowRunId == null ||
        !hasBuildForWorkflowRun(builds, buildDispatchFeedback.workflowRunId))
    ) {
      return;
    }

    setBuildDispatchFeedbackByProject((currentByProject) =>
      clearObservedBuildDispatchFeedback(currentByProject, selectedProject, builds));
  }, [buildDispatchFeedback, builds, selectedProject]);

  useEffect(() => {
    if (!isVersionDetail || !hasPendingVersionBuild) {
      return;
    }

    const timer = window.setInterval(() => {
      if (document.visibilityState !== 'visible') {
        return;
      }

      void refetchSelectedBuildDetail();
    }, 3000);

    return () => window.clearInterval(timer);
  }, [hasPendingVersionBuild, isVersionDetail, refetchSelectedBuildDetail]);

  useEffect(() => {
    const currentStatus = selectedBuildDetailQuery.data?.status ?? null;
    const previousStatus = previousVersionBuildStatusRef.current;

    if (previousStatus === 'pending' && currentStatus && currentStatus !== 'pending') {
      void queryClient.invalidateQueries({ queryKey: ['project-overviews'] });
      void queryClient.invalidateQueries({ queryKey: ['project-builds', selectedProject] });
      void queryClient.invalidateQueries({ queryKey: ['build-history', selectedProject] });
    }

    previousVersionBuildStatusRef.current = currentStatus;
  }, [queryClient, selectedBuildDetailQuery.data?.status, selectedProject]);

  useEffect(() => {
    const currentBuilds = buildsQuery.data;
    if (currentBuilds == null) return;
    const previous = previousProjectBuildsRef.current;
    previousProjectBuildsRef.current = { project: selectedProject, builds: currentBuilds };
    if (!previous || previous.project !== selectedProject) return;

    const previousById = new Map(previous.builds.map(build => [build.id, build]));
    const changed = previous.builds.length !== currentBuilds.length || currentBuilds.some(build => {
      const old = previousById.get(build.id);
      return !old || old.status !== build.status || old.isCurrent !== build.isCurrent;
    });
    if (changed) {
      // Refresh all mounted history filters only when delivery state actually changes.
      void queryClient.invalidateQueries({ queryKey: ['build-history', selectedProject] });
    }
  }, [buildsQuery.data, queryClient, selectedProject]);

  async function refreshProjectData(project = selectedProject) {
    try {
      setError(null);
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['project-overviews'] }),
        queryClient.invalidateQueries({ queryKey: ['project-builds', project] }),
        queryClient.invalidateQueries({ queryKey: ['build-history', project] }),
        queryClient.invalidateQueries({ queryKey: ['project-runtime', project] }),
        queryClient.invalidateQueries({ queryKey: ['project-rollout-policy', project] }),
        queryClient.invalidateQueries({ queryKey: ['project-runtime-settings', project] }),
        queryClient.invalidateQueries({ queryKey: ['gate-brand', project] }),
        queryClient.invalidateQueries({ queryKey: ['project-domain-bindings', project] }),
        queryClient.invalidateQueries({ queryKey: ['script-library'] }),
        queryClient.invalidateQueries({ queryKey: ['script-usage-summaries'] }),
        queryClient.invalidateQueries({ queryKey: ['script-project-statuses'] }),
        queryClient.invalidateQueries({ queryKey: ['project-scripts'] }),
        queryClient.invalidateQueries({ queryKey: ['project-build-detail', project] }),
        queryClient.invalidateQueries({ queryKey: ['ci-tasks'] }),
      ]);
    } catch (err) {
      setError(err instanceof Error ? err.message : '加载失败');
    }
  }

  useEffect(() => {
    if (routeProject && routeProject !== projectContext) {
      setProjectContext(routeProject);
    }
  }, [projectContext, routeProject]);

  useEffect(() => {
    try { window.localStorage.setItem(PROJECT_STORAGE_KEY, projectContext); } catch { /* Selection remains available for this session. */ }
  }, [projectContext]);

  useEffect(() => {
    const handleSearchShortcut = (event: KeyboardEvent) => {
      if (event.key !== '/' || event.metaKey || event.ctrlKey || event.altKey) {
        return;
      }

      const target = event.target;
      if (
        target instanceof HTMLInputElement ||
        target instanceof HTMLTextAreaElement ||
        (target instanceof HTMLElement && target.isContentEditable)
      ) {
        return;
      }

      if (headerSearchRef.current) {
        event.preventDefault();
        headerSearchRef.current.focus();
      }
    };

    window.addEventListener('keydown', handleSearchShortcut);
    return () => window.removeEventListener('keydown', handleSearchShortcut);
  }, []);

  useEffect(() => {
    if (!error) {
      return;
    }

    const timeoutId = window.setTimeout(() => {
      setError((current) => (current === error ? null : current));
    }, 12_000);

    return () => window.clearTimeout(timeoutId);
  }, [error]);

  useEffect(() => {
    if (!notice) {
      return;
    }

    const timeoutId = window.setTimeout(() => {
      setNotice((current) => (current === notice ? null : current));
    }, 4200);

    return () => window.clearTimeout(timeoutId);
  }, [notice]);

  useEffect(() => {
    if (!projectOverviews.length) {
      return;
    }

    const hasSelectedProject = projectOverviews.some((item) => item.project === selectedProject);
    if (hasSelectedProject) {
      return;
    }

    const fallbackProject = projectOverviews[0].project;
    setProjectContext(fallbackProject);

    // Explicit project URLs stay visible so a missing project can be explained.
  }, [navigate, projectOverviews, routeProject, selectedProject]);

  const syncScriptModeFromUrl = useEffectEvent(() => setScriptWorkspaceMode(new URLSearchParams(location.search).get('mode') === 'rollout' ? 'rollout' : 'content'));

  useEffect(() => {
    if (!isScriptsView) {
      return;
    }

    if (isScriptCreateRoute) {
      hydratedScriptKeyRef.current = 'create';
      setScriptEditorMode('create');
      setScriptWorkspaceMode('content');
      setSelectedScriptId(null);
      setScriptDraft(createEmptyScriptDraft());
      setScriptBaseDraft(createEmptyScriptDraft());
      setScriptSaveError(null);
      return;
    }

    if (routeScriptId != null) {
      setScriptEditorMode('edit');
      syncScriptModeFromUrl();
      setScriptEditorSurface('code');
      setSelectedScriptId(routeScriptId);
      return;
    }

    setScriptEditorMode('idle');
    setScriptWorkspaceMode('content');
    setSelectedScriptId(null);
    setScriptSaveError(null);
  }, [isScriptCreateRoute, isScriptsView, routeScriptId]);

  const hydratedScript =
    scriptEditorMode === 'edit' && selectedScriptId != null
      ? scriptLibrary.find((item) => item.id === selectedScriptId) || null
      : null;

  useEffect(() => {
    if (!isScriptsView || scriptEditorMode !== 'edit' || routeScriptId !== selectedScriptId) {
      return;
    }

    if (!selectedScriptId) {
      return;
    }

    if (!hydratedScript) {
      return;
    }

    const nextHydratedKey = `${hydratedScript.id}:${hydratedScript.updatedAt}`;
    if (hydratedScriptKeyRef.current?.startsWith(`${hydratedScript.id}:`)) {
      return;
    }

    hydratedScriptKeyRef.current = nextHydratedKey;
    setScriptSaveError(null);
    const nextDraft = {
      name: hydratedScript.name,
      description: hydratedScript.description || '',
      category: normalizeScriptCategory(hydratedScript.category),
      scriptContent: hydratedScript.scriptContent,
      scriptVariables: hydratedScript.scriptVariables || [],
      defaultInjectPosition: hydratedScript.defaultInjectPosition,
      defaultEnabled: hydratedScript.defaultEnabled,
    };
    setScriptDraft(nextDraft);
    setScriptBaseDraft(nextDraft);
  }, [hydratedScript, isScriptsView, location.pathname, routeScriptId, scriptEditorMode, selectedScriptId]);

  useEffect(() => {
    if (!runtimeSettings) {
      return;
    }

    const serverDisplayName = runtimeSettings.displayName || '';
    const serverDescription = runtimeSettings.description || '';
    const nextHydratedKey = `${selectedProject}:${serverDisplayName}:${serverDescription}`;
    const isProjectSwitch = !hydratedProjectKeyRef.current?.startsWith(`${selectedProject}:`);
    const hasUnsavedProjectMeta =
      normalizeOptionalText(projectDraft.displayName) !== normalizeOptionalText(serverDisplayName) ||
      normalizeOptionalText(projectDraft.description) !== normalizeOptionalText(serverDescription);

    if (!isProjectSwitch && hasUnsavedProjectMeta) {
      return;
    }

    if (hydratedProjectKeyRef.current === nextHydratedKey) {
      return;
    }

    hydratedProjectKeyRef.current = nextHydratedKey;
    setProjectDraft({
      displayName: serverDisplayName,
      description: serverDescription,
    });
  }, [
    projectDraft.description,
    projectDraft.displayName,
    runtimeSettings,
    selectedProject,
  ]);

  async function syncRolloutMutationResult(
    project: string,
    policy: ProjectReleasePolicy,
  ) {
    queryClient.setQueryData(['project-rollout-policy', project], policy);
    await Promise.allSettled([
      queryClient.invalidateQueries({ queryKey: ['project-overviews'] }),
      queryClient.invalidateQueries({ queryKey: ['project-builds', project] }),
      queryClient.invalidateQueries({ queryKey: ['build-history', project] }),
      queryClient.invalidateQueries({ queryKey: ['project-runtime', project] }),
      queryClient.invalidateQueries({ queryKey: ['project-build-detail', project] }),
      queryClient.invalidateQueries({ queryKey: ['analytics-release-comparison', project] }),
    ]);
  }

  async function handleSaveRolloutPolicy(input: UpdateProjectReleasePolicyInput) {
    const project = selectedProject;
    setRolloutActionPending(true);
    try {
      const policy = await updateProjectReleasePolicy(project, input);
      await syncRolloutMutationResult(project, policy);
    } finally {
      setRolloutActionPending(false);
    }
  }

  async function handleSetRolloutEnabled(
    input: RolloutPolicyRevisionInput,
    enabled: boolean,
  ) {
    const project = selectedProject;
    const policy = queryClient.getQueryData<ProjectReleasePolicy>([
      'project-rollout-policy',
      project,
    ]) ?? rolloutPolicy;
    if (!policy || policy.revision !== input.expectedRevision) {
      throw new Error('灰度策略已经变化，请刷新后重试。');
    }

    await handleSaveRolloutPolicy({
      buildMode: policy.buildMode,
      enabled,
      candidateBuildId: policy.candidateBuildId,
      rules: policy.rules,
      expectedRevision: input.expectedRevision,
    });
  }

  async function handlePromoteRolloutCandidate(input: RolloutPolicyRevisionInput) {
    const project = selectedProject;
    setRolloutActionPending(true);
    try {
      const policy = await promoteProjectReleaseCandidate(project, input);
      await syncRolloutMutationResult(project, policy);
    } finally {
      setRolloutActionPending(false);
    }
  }

  async function handleDiscardRolloutCandidate(input: RolloutPolicyRevisionInput) {
    const project = selectedProject;
    setRolloutActionPending(true);
    try {
      const policy = await discardProjectReleaseCandidate(project, input);
      await syncRolloutMutationResult(project, policy);
    } finally {
      setRolloutActionPending(false);
    }
  }

  async function handleActivate(build: ReleaseBuild) {
    try {
      setActivatingId(build.id);
      setError(null);
      const currentPolicy = queryClient.getQueryData<ProjectReleasePolicy>([
        'project-rollout-policy',
        selectedProject,
      ]) ?? rolloutPolicy;
      // Never change the action from direct activation to promotion (or vice
      // versa) if a refresh changed the policy while confirmation was open.
      if (!activation || activationChanged || !currentPolicy || activation.revision !== currentPolicy.revision ||
          activation.currentId !== (currentPolicy.stableBuild?.id ?? null) ||
          activation.candidate !== (currentPolicy?.candidateBuildId ?? null)) {
        setError('发布状态已变化，请重新核对线上版本和灰度设置。');
        return;
      }
      if (currentPolicy?.candidateBuildId === build.id) {
        const policy = await promoteProjectReleaseCandidate(selectedProject, {
          expectedRevision: currentPolicy.revision,
        });
        await syncRolloutMutationResult(selectedProject, policy);
      } else {
        await activateReleaseBuild(build.id, selectedProject, {
          expectedCurrentBuildId: activation.currentId, expectedRevision: currentPolicy.revision,
        });
        await refreshProjectData(selectedProject);
      }
    } catch (err) {
      if (err instanceof ApiError && err.status === 409) await refreshProjectData(selectedProject);
      setError(err instanceof Error ? err.message : '发布版本失败');
    } finally {
      setActivatingId(null);
    }
  }

  function handleSelectProject(project: string) {
    setProjectContext(project);
    navigateWorkspace(`/projects/${project}`);
  }

  async function handleCreateBootstrapProject() {
    const project = bootstrapProjectDraft.project.trim().toLowerCase();
    const displayName = bootstrapProjectDraft.displayName.trim() || project;

    if (!project) {
      setBootstrapFormError('请输入项目名');
      return;
    }

    if (!/^[a-z0-9-]+$/.test(project)) {
      setBootstrapFormError('项目名只能包含小写字母、数字和中划线');
      return;
    }

    if (
      existingProjectNames.includes(project) ||
      ciTasks.some((task) => task.kind === 'bootstrap' && task.project === project && isCiTaskActive(task)) ||
      bootstrapDispatchRecoveries.some((recovery) => recovery.project === project)
    ) {
      setBootstrapFormError(bootstrapDispatchRecoveries.some((recovery) => recovery.project === project)
        ? 'GitHub 已启动该项目创建，请勿重复提交。请从项目列表打开对应 Run。'
        : '项目已存在，不能重复创建');
      return;
    }

    try {
      setBootstrapFormError(null);
      setBootstrapActionPending(true);
      const result = await createBootstrapProject({
        project,
        displayName,
        description: normalizeOptionalText(bootstrapProjectDraft.description),
        template: bootstrapProjectDraft.template,
        visibility: 'private',
      });
      if (result.task) {
        queryClient.setQueryData<CiTask[]>(['ci-tasks'], (current) => upsertCiTask(current, result.task!));
      }
      setBootstrapProjectDraft(createEmptyBootstrapProjectDraft());
      setIsBootstrapDialogOpen(false);
      openCiActivity(result.task
        ? {
          kind: 'run',
          taskId: result.task.id,
          project: result.task.project,
          version: result.task.version,
        }
        : { kind: 'project', project });
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['ci-tasks'] }),
        queryClient.invalidateQueries({ queryKey: ['project-overviews'] }),
      ]);
    } catch (err) {
      const persistenceFailure = err instanceof ApiError
        ? parseDispatchTaskPersistenceFailure(err.data)
        : null;
      if (persistenceFailure) {
        setBootstrapDispatchRecoveries((current) => upsertBootstrapDispatchRecovery(current, {
          project,
          displayName,
          workflowRunId: persistenceFailure.workflowRunId,
          workflowUrl: persistenceFailure.workflowUrl,
          recordedAt: Date.now(),
        }));
        setBootstrapProjectDraft(createEmptyBootstrapProjectDraft());
        setIsBootstrapDialogOpen(false);
        setBootstrapFormError(null);
        return;
      }
      setBootstrapFormError(err instanceof Error ? err.message : '创建项目任务提交失败');
    } finally {
      setBootstrapActionPending(false);
    }
  }

  async function handleProjectDetailsSave() {
    if (
      !runtimeSettings ||
      hydratedProjectKeyRef.current?.startsWith(`${selectedProject}:`) !== true
    ) {
      setSettingsActionError('项目信息尚未成功加载，已停止保存。');
      return;
    }

    const targetProject = selectedProject;
    const requestId = ++settingsRequestRef.current;
    const isCurrent = () => settingsScopeRef.current === targetProject && settingsRequestRef.current === requestId;
    try {
      setSettingsActionError(null);
      setRuntimeActionKey('save-project-details');
      const saved = await updateProjectRuntimeSettings(targetProject, {
        displayName: normalizeOptionalText(projectDraft.displayName),
        description: normalizeOptionalText(projectDraft.description),
      });
      queryClient.setQueryData(['project-runtime-settings', targetProject], saved);
      if (isCurrent()) setProjectDraft({ displayName: saved.displayName || '', description: saved.description || '' });
      await queryClient.invalidateQueries({ queryKey: ['project-overviews'] });
      if (isCurrent()) setNotice('项目信息已保存');
    } catch (err) {
      if (isCurrent()) setSettingsActionError(err instanceof Error ? err.message : '更新项目信息失败');
    } finally {
      if (isCurrent()) setRuntimeActionKey(null);
    }
  }

  async function handleRuntimeSettingsSave(draft: Pick<ProjectRuntimeSettings, 'routingMode' | 'indexFile' | 'assetPrefixes' | 'accessPolicy'>) {
    if (!runtimeSettings) throw new Error('运行设置尚未成功加载，已停止保存。');
    const targetProject = selectedProject;
    const requestId = ++settingsRequestRef.current;
    setRuntimeActionKey('save-runtime');
    try {
      const saved = await updateProjectRuntimeSettings(targetProject, draft);
      queryClient.setQueryData(['project-runtime-settings', targetProject], saved);
      await Promise.all([queryClient.invalidateQueries({ queryKey: ['project-overviews'] }), queryClient.invalidateQueries({ queryKey: ['project-runtime', targetProject] })]);
    } finally { if (settingsRequestRef.current === requestId) setRuntimeActionKey(null); }
  }

  async function handleAnalyticsConfigSave(analyticsConfig: ProjectAnalyticsConfig) {
    const targetProject = selectedProject;
    const requestId = ++settingsRequestRef.current;
    setRuntimeActionKey('save-analytics-config');
    try {
      const saved = await updateProjectRuntimeSettings(targetProject, { analyticsConfig });
      queryClient.setQueryData(['project-runtime-settings', targetProject], saved);
    } finally { if (settingsRequestRef.current === requestId) setRuntimeActionKey(null); }
  }

  async function handleCopyDomain(value: string) {
    try { await navigator.clipboard.writeText(value); setCopiedDomain(value); setNotice('域名已复制'); }
    catch { setSettingsActionError(`复制失败，请手动选择域名：${value}`); }
  }

  async function handleCreateDomainBinding() {
    const host = domainBindingDraft.host.trim().toLowerCase();
    if (!/^(?=.{1,253}$)(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/.test(host)) {
      setSettingsActionError('请输入有效域名，不包含协议、端口或路径');
      return;
    }

    const targetProject = selectedProject;
    const requestId = ++settingsRequestRef.current;
    const isCurrent = () => settingsScopeRef.current === targetProject && settingsRequestRef.current === requestId;
    try {
      setSettingsActionError(null);
      setDomainActionKey('create-domain-binding');
      await createProjectDomainBinding(targetProject, { host, enabled: true });
      if (isCurrent()) setDomainBindingDraft(createEmptyDomainBindingDraft());
      await queryClient.invalidateQueries({ queryKey: ['project-domain-bindings', targetProject] });
    } catch (err) {
      if (isCurrent()) setSettingsActionError(err instanceof Error ? err.message : '新增域名绑定失败');
    } finally {
      if (isCurrent()) setDomainActionKey(null);
    }
  }

  async function handleToggleDomainBinding(binding: DomainBinding) {
    const targetProject = selectedProject;
    const requestId = ++settingsRequestRef.current;
    const isCurrent = () => settingsScopeRef.current === targetProject && settingsRequestRef.current === requestId;
    try {
      setSettingsActionError(null);
      setDomainActionKey(`toggle-domain-binding-${binding.id}`);
      await updateProjectDomainBinding(targetProject, binding.id, {
        enabled: !binding.enabled,
      });
      await queryClient.invalidateQueries({ queryKey: ['project-domain-bindings', targetProject] });
    } catch (err) {
      if (isCurrent()) setSettingsActionError(err instanceof Error ? err.message : '更新域名绑定失败');
    } finally {
      if (isCurrent()) setDomainActionKey(null);
    }
  }

  async function handleDeleteDomainBinding(binding: DomainBinding) {
    const targetProject = selectedProject;
    const requestId = ++settingsRequestRef.current;
    const isCurrent = () => settingsScopeRef.current === targetProject && settingsRequestRef.current === requestId;
    try {
      setSettingsActionError(null);
      setDomainActionKey(`delete-domain-binding-${binding.id}`);
      await deleteProjectDomainBinding(targetProject, binding.id);
      await queryClient.invalidateQueries({ queryKey: ['project-domain-bindings', targetProject] });
    } catch (err) {
      if (isCurrent()) setSettingsActionError(err instanceof Error ? err.message : '删除域名绑定失败');
    } finally {
      if (isCurrent()) setDomainActionKey(null);
    }
  }

  function openDeleteProjectDialog() {
    setError(null);
    setDeleteProjectDraft('');
    setDeleteProjectAcknowledged(false);
    setDeleteProjectRepositoryToo(false);
    setIsDeleteProjectDialogOpen(true);
  }

  async function handleDeleteProject() {
    if (deleteProjectDraft.trim() !== selectedProject) {
      setError(`请输入项目名 ${selectedProject} 以确认删除`);
      return;
    }

    if (!deleteProjectAcknowledged) {
      setError('请先确认你知道删除后不能恢复');
      return;
    }

    try {
      setDeleteProjectPending(true);
      setError(null);
      const result = await deleteProject(selectedProject, {
        deleteRepository: canRemoveRepository && deleteProjectRepositoryToo,
        expectedRepository: canRemoveRepository && deleteProjectRepositoryToo ? `${githubOwner}/${selectedProject}` : undefined,
      });
      setIsDeleteProjectDialogOpen(false);
      setDeleteProjectDraft('');
      setProjectContext(RELEASE_PROJECT);
      allowedNavigationPathRef.current = '/projects';
      navigate('/projects');
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: ['project-overviews'] }),
        queryClient.invalidateQueries({ queryKey: ['script-library'] }),
        queryClient.invalidateQueries({ queryKey: ['script-usage-summaries'] }),
        queryClient.invalidateQueries({ queryKey: ['script-project-statuses'] }),
      ]);
      setNotice(
        result.repositoryDeleted
          ? `项目 ${selectedProject} 和 GitHub 仓库都已删除`
          : `项目 ${selectedProject} 已删除`,
      );
    } catch (err) {
      setError(err instanceof Error ? err.message : '删除项目失败');
      // Deletion may already have taken the project offline before storage cleanup failed.
      await Promise.allSettled([
        queryClient.invalidateQueries({ queryKey: ['project-overviews'] }),
        queryClient.invalidateQueries({ queryKey: ['project-builds', selectedProject] }),
      ]);
    } finally {
      setDeleteProjectPending(false);
    }
  }

  async function handleDispatchProjectBuild(options?: { allowTimedOutRetry?: boolean }) {
    if (activeSelectedReleaseCiTask) {
      setError(null);
      setNotice(`${selectedProject} 已有构建任务正在执行，已显示 CI 执行记录。`);
      openCiActivity({
        kind: 'run',
        taskId: activeSelectedReleaseCiTask.id,
        project: activeSelectedReleaseCiTask.project,
        version: activeSelectedReleaseCiTask.version,
      });
      return;
    }
    if (projectBuildRequestInFlightRef.current) return;

    const matchingFeedback = buildDispatchFeedback?.project === selectedProject
      ? buildDispatchFeedback
      : null;
    const newBuildAlreadyObserved = matchingFeedback?.workflowRunId != null
      ? hasBuildForWorkflowRun(builds, matchingFeedback.workflowRunId)
      : false;
    const unresolvedDispatch = matchingFeedback != null && !newBuildAlreadyObserved;
    const allowedTimedOutRetry = Boolean(
      options?.allowTimedOutRetry &&
      matchingFeedback?.timedOut &&
      !matchingFeedback.correlationUnknown &&
      isBuildDispatchRetryAllowed(matchingFeedback) &&
      unresolvedDispatch,
    );

    if (
      projectBuildPending ||
      hasPendingSelectedBuild ||
      (unresolvedDispatch && !allowedTimedOutRetry) ||
      (options?.allowTimedOutRetry && !allowedTimedOutRetry)
    ) {
      setNotice('构建状态已经变化，请刷新确认后再试。');
      void refreshProjectData(selectedProject);
      return;
    }

    try {
      projectBuildRequestInFlightRef.current = true;
      setProjectBuildPending(true);
      setError(null);
      const currentPolicy = queryClient.getQueryData<ProjectReleasePolicy>([
        'project-rollout-policy',
        selectedProject,
      ]) ?? rolloutPolicy;
      const result = await dispatchProjectBuild(selectedProject);
      if (result.task) {
        queryClient.setQueryData<CiTask[]>(['ci-tasks'], (current) => upsertCiTask(current, result.task!));
      }
      openCiActivity(result.task
        ? {
          kind: 'run',
          taskId: result.task.id,
          project: result.task.project,
          version: result.task.version,
        }
        : { kind: 'project', project: selectedProject });
      void queryClient.invalidateQueries({ queryKey: ['ci-tasks'] });
      setBuildDispatchFeedback({
        project: result.project,
        workflowUrl: result.workflowUrl,
        workflowRunId: result.workflowRunId,
        requestedAt: Date.now(),
        timedOut: false,
        correlationUnknown: false,
      });
      setNotice(!rolloutPolicyQuery.isError && currentPolicy?.project === selectedProject && currentPolicy.buildMode === 'stage'
        ? `已发起 ${result.project} 的构建，完成后会成为候选版本，检查后需单独上线`
        : !rolloutPolicyQuery.isError && currentPolicy?.project === selectedProject && currentPolicy.buildMode === 'immediate'
          ? `已发起 ${result.project} 的构建，完成后会按兼容模式自动上线`
          : `已发起 ${result.project} 的构建；发布策略尚未确认，请核对发布设置`);
      void refreshProjectData(selectedProject);
    } catch (err) {
      const persistenceFailure = err instanceof ApiError
        ? parseDispatchTaskPersistenceFailure(err.data)
        : null;
      if (persistenceFailure) {
        setBuildDispatchFeedback({
          project: selectedProject,
          workflowUrl: persistenceFailure.workflowUrl,
          workflowRunId: persistenceFailure.workflowRunId,
          requestedAt: Date.now(),
          timedOut: false,
          correlationUnknown: false,
          trackingPersistenceFailed: true,
        });
        setError(null);
        setNotice('GitHub 已启动构建，但 Hachime 未能保存跟踪记录。请勿重复发起。');
        void refreshProjectData(selectedProject);
        return;
      }
      if (err instanceof ApiError && (err.outcomeUnknown || isDispatchCorrelationErrorData(err.data))) {
        setBuildDispatchFeedback({
          project: selectedProject,
          workflowUrl: buildRepositoryActionsUrl(selectedProject) || 'https://github.com',
          workflowRunId: null,
          requestedAt: Date.now(),
          timedOut: true,
          correlationUnknown: true,
        });
      }
      setError(err instanceof Error ? err.message : '发起构建失败');
    } finally {
      projectBuildRequestInFlightRef.current = false;
      setProjectBuildPending(false);
    }
  }

  function beginScriptAction(key: string) {
    if (scriptActionRequestRef.current !== null) return null;
    const request = Symbol(key);
    scriptActionRequestRef.current = request;
    setScriptActionKey(key);
    return {
      isCurrent: () => scriptActionRequestRef.current === request,
      finish: () => {
        if (scriptActionRequestRef.current !== request) return;
        scriptActionRequestRef.current = null;
        setScriptActionKey(null);
      },
    };
  }

  function refreshScriptProjectData(scriptId: number, project: string) {
    // A completed mutation still refreshes its own data after navigation, without
    // clearing another page's error or changing its pending action.
    return Promise.all([
      queryClient.invalidateQueries({ queryKey: ['project-overviews'] }),
      queryClient.invalidateQueries({ queryKey: ['project-runtime', project] }),
      queryClient.invalidateQueries({ queryKey: ['project-scripts', project] }),
      queryClient.invalidateQueries({ queryKey: ['script-project-statuses', scriptId] }),
      queryClient.invalidateQueries({ queryKey: ['script-usage-summaries'] }),
    ]);
  }

  async function handleToggleScript(config: ProjectScriptConfig) {
    const action = beginScriptAction(`toggle-${config.id ?? config.script.id}`);
    if (!action) return;
    try {
      const targetProject = getProjectScriptTarget(config);
      setError(null);
      const nextEnabled = !config.enabled;
      if (config.id === null) {
        await addScriptToProject(config.script.id, targetProject, {
          enabled: nextEnabled,
        });
      } else if (nextEnabled === config.defaultEnabled && !config.customInjectPosition && !config.variableValues) {
        await removeProjectScript(config.id, targetProject);
      } else {
        await updateProjectScript(config.id, targetProject, { enabled: nextEnabled });
      }
      await refreshScriptProjectData(config.script.id, targetProject);
    } catch (err) {
      if (action.isCurrent()) setError(err instanceof Error ? err.message : '更新脚本状态失败');
    } finally {
      action.finish();
    }
  }

  async function handleAddScriptToProject(scriptId: number) {
    const action = beginScriptAction(`attach-${scriptId}`);
    if (!action) return;
    const targetProject = selectedProject;
    try {
      setAddScriptPendingId(scriptId);
      setError(null);
      await addScriptToProject(scriptId, targetProject);
      await refreshScriptProjectData(scriptId, targetProject);
      if (action.isCurrent()) setIsAddScriptDialogOpen(false);
    } catch (err) {
      if (action.isCurrent()) setError(err instanceof Error ? err.message : '添加脚本失败');
    } finally {
      if (action.isCurrent()) setAddScriptPendingId(null);
      action.finish();
    }
  }

  async function handleToggleScriptProjectStatus(status: ScriptProjectStatus) {
    if (!selectedScriptId) {
      return;
    }

    const action = beginScriptAction(`quick-toggle-${status.project}`);
    if (!action) return;
    try {
      setScriptRowError(null);
      const nextEnabled = !status.effectiveEnabled;

      if (status.localConfigId == null) {
        await addScriptToProject(selectedScriptId, status.project, {
          enabled: nextEnabled,
        });
      } else if (nextEnabled === status.defaultEnabled && !status.customInjectPosition && !status.hasVariableValues) {
        await removeProjectScript(status.localConfigId, status.project);
      } else {
        await updateProjectScript(status.localConfigId, status.project, {
          enabled: nextEnabled,
        });
      }

      await refreshScriptProjectData(selectedScriptId, status.project);
    } catch (err) {
      if (action.isCurrent()) setScriptRowError({ project: status.project, message: err instanceof Error ? err.message : '更新脚本项目状态失败' });
    } finally {
      action.finish();
    }
  }

  async function handleUpdateScriptProjectPosition(
    status: ScriptProjectStatus,
    customInjectPosition: InjectPosition | null,
  ) {
    if (!selectedScriptId) {
      return;
    }

    const action = beginScriptAction(`position-${status.project}`);
    if (!action) return;
    try {
      setScriptRowError(null);

      if (status.localConfigId == null) {
        if (customInjectPosition == null) {
          return;
        }

        await addScriptToProject(selectedScriptId, status.project, {
          enabled: status.effectiveEnabled,
          customInjectPosition,
          variableValues: status.localVariableValues,
        });
      } else if (
        customInjectPosition == null &&
        status.effectiveEnabled === status.defaultEnabled &&
        !status.hasVariableValues
      ) {
        await removeProjectScript(status.localConfigId, status.project);
      } else {
        await updateProjectScript(status.localConfigId, status.project, {
          customInjectPosition,
        });
      }

      await refreshScriptProjectData(selectedScriptId, status.project);
    } catch (err) {
      if (action.isCurrent()) setScriptRowError({ project: status.project, message: err instanceof Error ? err.message : '更新项目注入位置失败' });
    } finally {
      action.finish();
    }
  }

  async function handleRestoreScriptProjectInheritance(status: ScriptProjectStatus) {
    if (!selectedScriptId || status.localConfigId == null) {
      return;
    }

    const action = beginScriptAction(`inherit-${status.project}`);
    if (!action) return;
    try {
      setScriptRowError(null);
      await removeProjectScript(status.localConfigId, status.project);
      await refreshScriptProjectData(selectedScriptId, status.project);
    } catch (err) {
      if (action.isCurrent()) setScriptRowError({ project: status.project, message: err instanceof Error ? err.message : '恢复继承失败' });
    } finally {
      action.finish();
    }
  }

  function navigateWithScriptGuard(path: string, label: string) {
    if (path === location.pathname) {
      return;
    }

    if (!dataRouter && hasUnsavedDraft) {
      setPendingScriptNavigation({ path, label });
      return;
    }

    navigateWorkspace(path);
  }

  function handleSelectScript(script: ScriptLibrary) {
    navigateWithScriptGuard(`/scripts/${script.id}`, `切换到 ${script.name}`);
  }

  function handleCreateScriptDraft() {
    navigateWithScriptGuard('/scripts/new', '新建脚本');
  }

  function handleAddScriptVariable() {
    const key = scriptVariableDraft.key.trim();
    const label = scriptVariableDraft.label.trim();

    if (!key) {
      setError('变量名不能为空');
      return;
    }

    if (!/^[a-zA-Z_][a-zA-Z0-9_]*$/.test(key)) {
      setError('变量名只能使用字母、数字和下划线，且不能以数字开头');
      return;
    }

    if (scriptDraft.scriptVariables.some((item) => item.key === key)) {
      setError('变量名重复');
      return;
    }

    setError(null);
    setScriptDraft((current) => ({
      ...current,
      scriptVariables: [...current.scriptVariables, { key, label: label || key }],
    }));
    setScriptVariableDraft({ key: '', label: '' });
  }

  function handleRemoveScriptVariable(key: string) {
    setScriptDraft((current) => ({
      ...current,
      scriptVariables: current.scriptVariables.filter((item) => item.key !== key),
    }));
  }

  function handleInsertScriptVariable(key: string) {
    setScriptEditorSurface('code');
    requestAnimationFrame(() => scriptCodeEditorRef.current?.insertVariable(key));
  }

  function handleRevealScriptVariable(key: string) {
    setScriptEditorSurface('code');
    requestAnimationFrame(() => scriptCodeEditorRef.current?.revealVariable(key));
  }

  function handleOpenScriptVariableValues(config: ProjectScriptConfig) {
    const nextValues: Record<string, string> = {};
    for (const variable of config.script.scriptVariables || []) {
      nextValues[variable.key] = config.variableValues?.[variable.key] || '';
    }

    setScriptVariableValuesDraft({
      config,
      values: nextValues,
    });
  }

  function handleOpenScriptVariableValuesFromStatus(status: ScriptProjectStatus) {
    if (!selectedScriptId || !hydratedScript) {
      return;
    }

    const fallbackProjectConfig =
      status.project === selectedProject
        ? projectScripts.find((item) => item.script.id === selectedScriptId) || null
        : null;

    const nextValues: Record<string, string> = {};
    for (const variable of hydratedScript.scriptVariables || []) {
      nextValues[variable.key] =
        status.localVariableValues?.[variable.key] ||
        fallbackProjectConfig?.variableValues?.[variable.key] ||
        '';
    }

    setScriptVariableValuesDraft({
      config: {
        id: status.localConfigId ?? fallbackProjectConfig?.id ?? null,
        project: status.project,
        scriptId: selectedScriptId,
        enabled: status.effectiveEnabled,
        defaultEnabled: status.defaultEnabled,
        customInjectPosition: status.customInjectPosition,
        variableValues: status.localVariableValues || fallbackProjectConfig?.variableValues || null,
        script: hydratedScript,
        source: status.inherited && !fallbackProjectConfig ? 'global' : 'project',
        inherited: status.inherited && !fallbackProjectConfig,
        createdAt: fallbackProjectConfig?.createdAt || '',
        updatedAt: fallbackProjectConfig?.updatedAt || '',
      },
      values: nextValues,
    });
  }

  async function handleSaveScriptVariableValues() {
    if (!scriptVariableValuesDraft) {
      return;
    }

    const { config, values } = scriptVariableValuesDraft;
    const action = beginScriptAction(`variables-${config.id ?? config.script.id}`);
    if (!action) return;
    const normalizedValues = Object.fromEntries(
      Object.entries(values)
        .map(([key, value]) => [key, value.trim()])
        .filter(([, value]) => value),
    );

    const canDeleteConfig =
      config.id != null &&
      config.enabled === config.defaultEnabled &&
      !config.customInjectPosition &&
      Object.keys(normalizedValues).length === 0;

    try {
      setError(null);
      const targetProject = getProjectScriptTarget(config);

      if (config.id == null) {
        if (Object.keys(normalizedValues).length === 0) {
          setScriptVariableValuesDraft(null);
          return;
        }

        await addScriptToProject(config.script.id, targetProject, {
          enabled: config.enabled,
          variableValues: normalizedValues,
        });
      } else if (canDeleteConfig) {
        await removeProjectScript(config.id, targetProject);
      } else {
        await updateProjectScript(config.id, targetProject, {
          variableValues: normalizedValues,
        });
      }

      if (action.isCurrent()) setScriptVariableValuesDraft(null);
      await refreshScriptProjectData(config.script.id, targetProject);
    } catch (err) {
      if (action.isCurrent()) setError(err instanceof Error ? err.message : '保存脚本变量失败');
    } finally {
      action.finish();
    }
  }

  function handleReviewScriptChanges() {
    if (!scriptDraft.name.trim()) {
      setError(null);
      setScriptSaveError('脚本名称不能为空');
      return;
    }

    const htmlValidation = validateHtmlSnippet(scriptDraft.scriptContent);
    if (!htmlValidation.valid) {
      setError(null);
      setScriptSaveError(htmlValidation.error);
      return;
    }

    if (!scriptDraftDirty) {
      setNotice('当前没有需要应用的脚本更改');
      return;
    }

    setScriptSaveError(null);
    setIsScriptChangeReviewOpen(true);
  }

  async function handleSaveScriptLibrary() {
    if (!scriptDraft.name.trim()) {
      setError(null);
      setScriptSaveError('脚本名称不能为空');
      return;
    }

    const htmlValidation = validateHtmlSnippet(scriptDraft.scriptContent);
    if (!htmlValidation.valid) {
      setError(null);
      setScriptSaveError(htmlValidation.error);
      return;
    }

    const session = scriptSessionRef.current;
    const isCurrent = () => scriptSessionRef.current === session;
    try {
      setError(null);
      setScriptSaveError(null);
      setLibraryActionKey('save-script');
      const payload = {
        name: scriptDraft.name.trim(),
        description: normalizeOptionalText(scriptDraft.description),
        category: normalizeScriptCategory(scriptDraft.category),
        scriptContent: scriptDraft.scriptContent.trim(),
        scriptVariables: scriptDraft.scriptVariables,
        defaultInjectPosition: scriptDraft.defaultInjectPosition,
        defaultEnabled: scriptEditorMode === 'create' ? false : scriptDraft.defaultEnabled,
      };

      const savedScript =
        scriptEditorMode === 'create'
          ? await createScriptLibrary(payload)
          : await updateScriptLibrary(selectedScriptId!, payload);

      const nextPath = pendingScriptNavigation?.path || `/scripts/${savedScript.id}`;
      const savedDraft = { name: savedScript.name, description: savedScript.description || '', category: normalizeScriptCategory(savedScript.category), scriptContent: savedScript.scriptContent, scriptVariables: savedScript.scriptVariables || [], defaultInjectPosition: savedScript.defaultInjectPosition, defaultEnabled: savedScript.defaultEnabled };
      queryClient.setQueryData<ScriptLibrary[]>(['script-library'], current => [...(current || []).filter(script => script.id !== savedScript.id), savedScript]);
      if (!isCurrent()) { await Promise.all([queryClient.invalidateQueries({ queryKey: ['script-usage-summaries'] }), queryClient.invalidateQueries({ queryKey: ['project-scripts'] }), queryClient.invalidateQueries({ queryKey: ['script-project-statuses', savedScript.id] })]); return; }
      hydratedScriptKeyRef.current = `${savedScript.id}:${savedScript.updatedAt}`;
      setScriptDraft(savedDraft);
      setScriptBaseDraft(savedDraft);
      setIsScriptChangeReviewOpen(false);
      setPendingScriptNavigation(null);
      allowedNavigationPathRef.current = nextPath.split('?')[0];
      navigate(nextPath);
      await Promise.all([queryClient.invalidateQueries({ queryKey: ['script-project-statuses', savedScript.id] }), queryClient.invalidateQueries({ queryKey: ['script-usage-summaries'] }), queryClient.invalidateQueries({ queryKey: ['project-scripts'] })]);
    } catch (err) {
      if (!isCurrent()) return;
      setError(null);
      setScriptSaveError(err instanceof Error ? err.message : '保存脚本失败');
    } finally {
      if (isCurrent()) setLibraryActionKey(null);
    }
  }

  async function handleDeleteScriptLibrary() {
    if (!selectedScriptId) {
      return;
    }

    const session = scriptSessionRef.current;
    const isCurrent = () => scriptSessionRef.current === session;
    try {
      setError(null);
      setLibraryActionKey('delete-script');
      await deleteScriptLibrary(selectedScriptId);
      queryClient.setQueryData<ScriptLibrary[]>(['script-library'], current => (current || []).filter(script => script.id !== selectedScriptId));
      if (!isCurrent()) { await Promise.all([queryClient.invalidateQueries({ queryKey: ['script-usage-summaries'] }), queryClient.invalidateQueries({ queryKey: ['project-scripts'] }), queryClient.invalidateQueries({ queryKey: ['script-project-statuses', selectedScriptId] })]); return; }
      setIsDeleteScriptDialogOpen(false);
      setScriptDraft(createEmptyScriptDraft());
      setScriptBaseDraft(createEmptyScriptDraft());
      allowedNavigationPathRef.current = '/scripts';
      navigate('/scripts');
      await refreshProjectData(selectedProject);
    } catch (err) {
      if (isCurrent()) setError(err instanceof Error ? err.message : '删除脚本失败');
    } finally {
      if (isCurrent()) setLibraryActionKey(null);
    }
  }

  function handleDiscardScriptChangesAndContinue() {
    if (!pendingScriptNavigation) {
      return;
    }

    hydratedScriptKeyRef.current = null;
    const nextPath = pendingScriptNavigation.path;
    discardWorkspaceDrafts();
    setPendingScriptNavigation(null);
    navigateWorkspace(nextPath);
  }

  const selectedBuildDetail =
    (isVersionDetail ? selectedBuildDetailQuery.data : null) ||
    fallbackSelectedBuild;
  const projectWorkspaceBuilds =
    selectedBuildDetail && !builds.some((build) => build.id === selectedBuildDetail.id)
      ? [...builds, selectedBuildDetail]
      : builds;
  const productionProjectVersion =
    runtime?.version ??
    selectedProjectOverview?.currentVersion ??
    projectWorkspaceBuilds.find((build) => build.isCurrent)?.version ??
    null;
  const activeProjectBuildVersion = activeSelectedReleaseCiTaskVersion;
  const hasUnresolvedActiveReleaseTask = activeSelectedReleaseCiTask != null &&
    activeSelectedReleaseCiTaskVersion == null;
  const defaultProjectVersion = activeProjectBuildVersion ??
    selectNewestReleaseVersion(projectWorkspaceBuilds) ??
    productionProjectVersion;
  const identityFor = (version: number) => releaseAt(version, selectedProjectOverview,
    projectWorkspaceBuilds.find(build => build.version === version) ?? runtime);
  const defaultRelease = defaultProjectVersion == null ? null : releaseRoute(identityFor(defaultProjectVersion));
  // The timeline can render before the default version route enables its manifest query.
  const awaitingManifestRoute = isProjectDetail && !isVersionDetail && adminAuthRequired && !hasUnresolvedActiveReleaseTask &&
    canReadReleaseArtifactManifest(projectWorkspaceBuilds.find(build => build.version === defaultProjectVersion));
  const productionLabel = productionProjectVersion == null ? '—' : releaseLabel(identityFor(productionProjectVersion));

  useEffect(() => {
    if (
      !isProjectDetail ||
      isVersionDetail ||
      hasInvalidVersionRoute ||
      buildsQuery.isError ||
      buildsQuery.isLoading ||
      buildsQuery.isFetching ||
      projectOverviewsQuery.isLoading ||
      projectOverviewsQuery.isFetching ||
      runtimeQuery.isLoading ||
      runtimeQuery.isFetching ||
      ciTasksQuery.isLoading ||
      ciTasksQuery.isFetching ||
      hasUnresolvedActiveReleaseTask ||
      defaultRelease == null
    ) {
      return;
    }

    navigateWorkspace(`/projects/${selectedProject}/versions/${defaultRelease}`, { replace: true });
  }, [
    buildsQuery.isFetching,
    buildsQuery.isError,
    buildsQuery.isLoading,
    ciTasksQuery.isFetching,
    defaultRelease,
    hasInvalidVersionRoute,
    hasUnresolvedActiveReleaseTask,
    ciTasksQuery.isLoading,
    isProjectDetail,
    isVersionDetail,
    navigateWorkspace,
    projectOverviewsQuery.isFetching,
    projectOverviewsQuery.isLoading,
    runtimeQuery.isFetching,
    runtimeQuery.isLoading,
    selectedProject,
  ]);
  const currentBuild =
    builds.find((item) => item.version === selectedProjectOverview?.currentVersion) ||
    builds.find((item) => item.isCurrent) ||
    null;
  const enabledScriptCount = projectScripts.filter((item) => item.enabled).length;
  const liveDomain =
    runtime?.liveDomain || selectedProjectOverview?.liveDomain || buildProjectDomain(selectedProject);
  const projectOffline = (!!selectedProjectOverview && isProjectOffline(selectedProjectOverview)) || runtimeSettings?.accessPolicy === 'offline';
  const livePage = selectedProjectOverview
    ? getProjectLivePage({
      ...selectedProjectOverview,
      liveUrl: runtime?.liveUrl || selectedProjectOverview.liveUrl || buildDomainUrl(liveDomain),
    }, true) : null;
  const liveUrl = projectOffline ? null : livePage?.href ?? null;
  const currentVersion =
    currentBuild?.version ?? selectedProjectOverview?.currentVersion ?? null;
  const currentLabel = currentVersion == null ? '—' : releaseLabel(identityFor(currentVersion));
  const rolloutCandidate = rolloutPolicy?.candidateBuild ?? builds.find(b => b.id === rolloutPolicy?.candidateBuildId);
  const previousSelection = rolloutSelection?.project === selectedProject ? rolloutSelection : null;
  const rolloutBuilds = previousSelection && !builds.some(build => build.id === previousSelection.build.id)
    ? [...builds, previousSelection.build] : builds;
  const rolloutCandidateVersion = rolloutCandidate?.version ?? selectedProjectOverview?.rolloutCandidateVersion;
  const rolloutCandidateLabel = rolloutCandidateVersion == null ? undefined :
    releaseLabel(releaseAt(rolloutCandidateVersion, selectedProjectOverview, rolloutCandidate));
  const activationChanged = !!activation && (
    !isProjectDetail || activation.project !== selectedProject || activation.current !== currentVersion ||
    !rolloutPolicy || rolloutPolicy.project !== selectedProject || rolloutPolicyQuery.isError ||
    activation.currentId !== (rolloutPolicy.stableBuild?.id ?? null) ||
    activation.current !== (rolloutPolicy.stableBuild?.version ?? null) ||
    activation.revision !== rolloutPolicy?.revision || activation.candidate !== (rolloutPolicy?.candidateBuildId ?? null) ||
    activation.offline !== projectOffline || deriveProduction(selectedProjectOverview, runtime, builds).consistency === 'conflict'
  );
  const targetAction = activation && activationAction(
    activation.build, activation.current, activation.candidate === activation.build.id,
  );
  const repositoryBuild = selectedBuildDetail ?? currentBuild ?? runtime ?? builds[0];
  const gitLabRelease = getGitLabRelease(repositoryBuild ?? selectedProjectOverview);
  const projectRepositoryUrl = gitLabRelease
    ? gitLabRelease.projectUrl
    : buildProjectRepositoryUrl(selectedProject, repositoryBuild?.buildInfo);
  const projectActionsUrl = gitLabRelease ? null : buildRepositoryActionsUrl(selectedProject, repositoryBuild?.buildInfo);
  const projectWorkspaceContext = {
    routingMode: runtimeSettings?.routingMode ?? selectedProjectOverview?.routingMode,
    accessPolicy: runtimeSettings?.accessPolicy ?? selectedProjectOverview?.accessPolicy,
    enabledDomainCount: projectDomainBindings.filter((binding) => binding.enabled).length + 1,
    domainCount: projectDomainBindings.length + 1,
    enabledScriptCount,
    scriptCount: projectScripts.length,
    isLoading:
      runtimeSettingsQuery.isLoading ||
      projectDomainBindingsQuery.isLoading ||
      projectScriptsQuery.isLoading,
    hasError: projectDetailPartialErrors.length > 0,
  };
  const editorModelPath =
    scriptEditorMode === 'edit' && selectedScriptId
      ? `script-${selectedScriptId}.html`
      : 'script-draft.html';
  const editorModelKey =
    scriptEditorMode === 'edit' && hydratedScript
      ? `${editorModelPath}:${hydratedScript.updatedAt}`
      : `${editorModelPath}:draft`;
  const normalizedProjectQuery = projectQuery.trim().toLowerCase();
  const normalizedScriptQuery = scriptQuery.trim().toLowerCase();
  const bootstrapTasksByProject = new Map<string, CiTask>();
  [...ciTasks]
    .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))
    .forEach((task) => {
      const state = normalizeCiTaskState(task);
      const shouldKeepPlaceholder = isCiTaskActive(task) ||
        state === 'failure' ||
        state === 'cancelled' ||
        state === 'stale';
      if (
        task.kind === 'bootstrap' &&
        shouldKeepPlaceholder &&
        !existingProjectNames.includes(task.project) &&
        !bootstrapTasksByProject.has(task.project)
      ) {
        bootstrapTasksByProject.set(task.project, task);
      }
    });
  const bootstrapProjectTasks = [...bootstrapTasksByProject.values()];
  const unresolvedBootstrapDispatchRecoveries = bootstrapDispatchRecoveries.filter((recovery) => (
    !existingProjectNames.includes(recovery.project) &&
    !ciTasks.some((task) => String(task.workflowRunId) === String(recovery.workflowRunId))
  ));
  const visibleBootstrapProjectTasks = bootstrapProjectTasks.filter((task) => {
    const state = normalizeCiTaskState(task);
    const needsAttention = state === 'failure' || state === 'cancelled' || state === 'stale';
    if (projectStatusFilter === 'healthy' || projectStatusFilter === 'offline') return false;
    if (projectStatusFilter === 'attention' && !needsAttention) return false;
    if (!normalizedProjectQuery) return true;
    return [task.project, task.displayName || '']
      .join(' ')
      .toLowerCase()
      .includes(normalizedProjectQuery);
  });
  const visibleBootstrapDispatchRecoveries = unresolvedBootstrapDispatchRecoveries.filter((recovery) => {
    if (projectStatusFilter === 'healthy' || projectStatusFilter === 'offline') return false;
    if (!normalizedProjectQuery) return true;
    return [recovery.project, recovery.displayName]
      .join(' ')
      .toLowerCase()
      .includes(normalizedProjectQuery);
  });
  const projectDraftHydratedForSelectedProject =
    hydratedProjectKeyRef.current?.startsWith(`${selectedProject}:`) === true;
  const projectDisplayName =
    (projectDraftHydratedForSelectedProject
      ? normalizeOptionalText(projectDraft.displayName)
      : null) ||
    selectedProjectOverview?.displayName ||
    selectedProject;
  const projectMetaDirty =
    runtimeSettings != null &&
    projectDraftHydratedForSelectedProject &&
    (
      normalizeOptionalText(projectDraft.displayName) !== runtimeSettings.displayName ||
      normalizeOptionalText(projectDraft.description) !== runtimeSettings.description
    );
  const hasUnresolvedBuildDispatch =
    buildDispatchFeedback?.project === selectedProject &&
    !hasPendingSelectedBuild;
  const hasObservedBuildAfterDispatch = buildDispatchFeedback?.project === selectedProject
    && buildDispatchFeedback.workflowRunId != null
    ? hasBuildForWorkflowRun(builds, buildDispatchFeedback.workflowRunId)
    : false;
  const hasBuildPollingTimedOut =
    buildDispatchFeedback?.project === selectedProject &&
    buildDispatchFeedback.timedOut &&
    !hasPendingSelectedBuild;
  const filteredProjectOverviews = sortProjects(projectOverviews.filter((project) => {
    const offline = isProjectOffline(project);
    if (projectStatusFilter === 'offline' && !offline) {
      return false;
    }

    if (projectStatusFilter === 'healthy' && (offline || projectNeedsAttention(project))) {
      return false;
    }

    if (projectStatusFilter === 'attention' && !projectNeedsAttention(project)) {
      return false;
    }

    if (!normalizedProjectQuery) {
      return true;
    }

    return [project.project, project.displayName || '', project.description || '', project.liveDomain || '', project.liveUrl || '']
      .join(' ')
      .toLowerCase()
      .includes(normalizedProjectQuery);
  }), projectSort);
  const totalProjectPages = Math.max(1, Math.ceil(filteredProjectOverviews.length / PROJECTS_PER_PAGE));
  const offlineProjects = projectOverviews.filter(isProjectOffline);
  const attentionProjects = projectOverviews.filter(projectNeedsAttention);
  const bootstrapAttentionCount = bootstrapProjectTasks.filter((task) => {
    const state = normalizeCiTaskState(task);
    return state === 'failure' || state === 'cancelled' || state === 'stale';
  }).length;
  const offlineProjectCount = offlineProjects.length;
  const attentionProjectCount = attentionProjects.length + bootstrapAttentionCount +
    unresolvedBootstrapDispatchRecoveries.length;
  const healthyProjectCount = Math.max(0, projectOverviews.length - attentionProjects.length - offlineProjectCount);
  const totalProjectCount = projectOverviews.length + bootstrapProjectTasks.length +
    unresolvedBootstrapDispatchRecoveries.length;
  const paginatedProjectOverviews = filteredProjectOverviews.slice(
    (projectPage - 1) * PROJECTS_PER_PAGE,
    projectPage * PROJECTS_PER_PAGE,
  );
  const filteredScriptLibrary = scriptLibrary.filter((script) => {
    if (!normalizedScriptQuery) {
      return true;
    }

    return [script.name, script.description || '', script.defaultInjectPosition]
      .join(' ')
      .toLowerCase()
      .includes(normalizedScriptQuery);
  });
  const scriptImpact = summarizeScriptImpact(
    selectedScriptProjectStatuses,
    hydratedScript?.scriptVariables || [],
  );
  const scriptVariableUsage = analyzeScriptVariableUsage(
    scriptDraft.scriptContent,
    scriptDraft.scriptVariables,
  );
  const scriptRolloutLoadError = selectedScriptProjectStatusesQuery.isError
    ? selectedScriptProjectStatusesQuery.error instanceof Error
      ? selectedScriptProjectStatusesQuery.error.message
      : '项目投放状态加载失败'
    : null;
  const baseScriptDraft = scriptBaseDraft;
  const scriptDraftDirty =
    scriptDraft.name !== baseScriptDraft.name ||
    scriptDraft.description !== baseScriptDraft.description ||
    scriptDraft.category !== baseScriptDraft.category ||
    scriptDraft.scriptContent !== baseScriptDraft.scriptContent ||
    scriptDraft.defaultInjectPosition !== baseScriptDraft.defaultInjectPosition ||
    scriptDraft.defaultEnabled !== baseScriptDraft.defaultEnabled ||
    !areScriptVariablesEqual(scriptDraft.scriptVariables, baseScriptDraft.scriptVariables);
  const defaultRuleAffectedProjectCount =
    scriptDraft.defaultEnabled !== baseScriptDraft.defaultEnabled
      ? countProjectsAffectedByDefaultChange(selectedScriptProjectStatuses, scriptDraft.defaultEnabled)
      : 0;
  const activeScriptSaveError =
    scriptEditorMode === 'idle' || libraryActionKey === 'save-script' ? null : scriptSaveError;
  useEffect(() => {
    if (isProjectsHome && projectOverviewsQuery.isSuccess && projectPage > totalProjectPages) {
      const params = new URLSearchParams(location.search);
      params.set('page', String(totalProjectPages));
      navigate({ pathname: '/projects', search: params.toString() }, { replace: true });
    }
  }, [isProjectsHome, projectOverviewsQuery.isSuccess, projectPage, totalProjectPages, location.search, navigate]);

  const hasUnsavedDraft = (isScriptsView && scriptEditorMode !== 'idle' && scriptDraftDirty) ||
    rolloutDraftDirty || gateDraftDirty || scriptVariableValuesDraft != null ||
    (isBootstrapDialogOpen && !!(bootstrapProjectDraft.project.trim() || bootstrapProjectDraft.displayName.trim() || bootstrapProjectDraft.description.trim())) ||
    (isProjectSettings && ((settingsSection === 'info' && projectMetaDirty) || (settingsSection === 'runtime' && runtimeDraftDirty) || (settingsSection === 'domains' && !!domainBindingDraft.host.trim())));
  function discardWorkspaceDrafts() {
    setScriptDraft(baseScriptDraft);
    setProjectDraft({ displayName: runtimeSettings?.displayName || '', description: runtimeSettings?.description || '' });
    setDomainBindingDraft(createEmptyDomainBindingDraft());
    setRuntimeDraftDirty(false);
    setGateDraftDirty(false);
    setRolloutDraftDirty(false);
    setScriptVariableValuesDraft(null);
    setIsScriptChangeReviewOpen(false);
    setIsDeleteScriptDialogOpen(false);
    setIsBootstrapDialogOpen(false);
  }


  useEffect(() => {
    const isDialogOpen =
      scriptVariableValuesDraft != null ||
      pendingScriptNavigation != null ||
      isBuildDispatchConfirmOpen ||
      activationConfirmBuild != null ||
      isBootstrapDialogOpen ||
      isAddScriptDialogOpen ||
      isDeleteScriptDialogOpen ||
      isScriptChangeReviewOpen ||
      isDeleteProjectDialogOpen;
    if (!isDialogOpen) {
      return;
    }

    const previousOverflow = document.body.style.overflow;
    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key !== 'Escape') {
        return;
      }

      if (isDeleteProjectDialogOpen) {
        if (!deleteProjectPending) { setError(null); setIsDeleteProjectDialogOpen(false); }
        return;
      }

      if (isAddScriptDialogOpen) {
        if (addScriptPendingId == null) setIsAddScriptDialogOpen(false);
        return;
      }

      if (isDeleteScriptDialogOpen) {
        if (libraryActionKey !== 'delete-script') setIsDeleteScriptDialogOpen(false);
        return;
      }

      if (isScriptChangeReviewOpen) {
        if (libraryActionKey !== 'save-script') setIsScriptChangeReviewOpen(false);
        return;
      }

      if (isBootstrapDialogOpen) {
        if (!bootstrapActionPending) setIsBootstrapDialogOpen(false);
        return;
      }

      if (activationConfirmBuild != null) {
        if (activatingId == null) setActivation(null);
        return;
      }

      if (isBuildDispatchConfirmOpen) {
        if (!projectBuildPending) {
          setIsBuildDispatchConfirmOpen(false);
          setIsBuildDispatchRetryConfirm(false);
        }
        return;
      }

      if (pendingScriptNavigation != null) {
        if (libraryActionKey !== 'save-script' && libraryActionKey !== 'save-attach-script') {
          setPendingScriptNavigation(null);
        }
        return;
      }

      if (scriptVariableValuesDraft != null) {
        if (scriptActionKey?.startsWith('variables-')) return;
        setScriptVariableValuesDraft(null);
        return;
      }

    };

    document.body.style.overflow = 'hidden';
    window.addEventListener('keydown', handleKeyDown);

    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [
    activationConfirmBuild,
    activatingId,
    addScriptPendingId,
    bootstrapActionPending,
    deleteProjectPending,
    isAddScriptDialogOpen,
    isBootstrapDialogOpen,
    isBuildDispatchConfirmOpen,
    isDeleteProjectDialogOpen,
    isDeleteScriptDialogOpen,
    isScriptChangeReviewOpen,
    libraryActionKey,
    pendingScriptNavigation,
    projectBuildPending,
    scriptVariableValuesDraft,
    scriptActionKey,
  ]);

  useModalFocus(scriptVariableValuesDraft ? 'script-parameters' : pendingScriptNavigation ? 'leave-draft' : isDeleteProjectDialogOpen ? 'delete-project' : isDeleteScriptDialogOpen ? 'delete-script' : isBootstrapDialogOpen ? 'bootstrap' : isAddScriptDialogOpen ? 'attach-script' : '');

  const handleScriptSaveShortcut = useEffectEvent(() => {
    if (
      scriptWorkspaceMode === 'content' &&
      scriptVariableValuesDraft == null &&
      pendingScriptNavigation == null &&
      !isDeleteScriptDialogOpen &&
      !isScriptChangeReviewOpen &&
      libraryActionKey !== 'save-script' &&
      libraryActionKey !== 'save-attach-script' &&
      scriptDraftDirty
    ) {
      handleReviewScriptChanges();
    }
  });

  useEffect(() => {
    if (scriptEditorMode === 'idle') {
      return;
    }

    const handleKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') {
        event.preventDefault();
        handleScriptSaveShortcut();
      }
    };

    window.addEventListener('keydown', handleKeyDown);

    return () => {
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [scriptEditorMode]);


  if (location.pathname === '/') {
    return <Navigate to="/projects" replace />;
  }

  const missingProject = routeProject && projectOverviewsQuery.isSuccess && !projectOverviews.some(project => project.project === routeProject);
  const missingScript = routeScriptId != null && scriptLibraryQuery.isSuccess && !scriptLibrary.some(script => script.id === routeScriptId);
  const missingVersion = isVersionDetail && selectedBuildDetailQuery.error instanceof ApiError && selectedBuildDetailQuery.error.status === 404;
  const routeError = hasInvalidScriptRoute ? '脚本地址无效' : hasInvalidVersionRoute ? '版本地址无效' : missingProject ? '项目不存在或已删除' : missingScript ? '脚本不存在或已删除' : missingVersion ? '这个版本不存在或已删除' : isProjectSettings && settingsSectionRaw !== settingsSection ? '设置页面不存在' : !isProjectsView && !isScriptsView && !isAnalyticsView ? '页面不存在' : null;

  const headerSearchValue = activeTab === 'projects' ? projectQuery : scriptQuery;
  const headerSearchName = activeTab === 'projects' ? 'project-search' : 'script-search';
  const headerSearchPlaceholder = activeTab === 'projects' ? '搜索项目名称、标识或说明' : '搜索脚本';
  const pageTitle = isAnalyticsView ? '访问统计' : isProjectsHome
    ? '项目工作台'
    : isProjectSettings
      ? '项目设置'
      : isProjectDetail || isProjectRollout || isProjectAnalytics
        ? projectDisplayName
        : scriptEditorMode === 'create'
          ? '新建脚本'
          : scriptEditorMode === 'edit'
            ? scriptDraft.name || hydratedScript?.name || '编辑脚本'
            : '脚本库';

  const settingsNavItems = [
    { id: 'runtime', label: '访问与运行', icon: <SlidersHorizontal className="h-4 w-4" /> },
    { id: 'gate', label: '门禁外观', icon: <LockKeyhole className="h-4 w-4" /> },
    { id: 'release', label: '发布策略', icon: <FlaskConical className="h-4 w-4" /> },
    { id: 'domains', label: '域名', icon: <Globe className="h-4 w-4" /> },
    { id: 'scripts', label: '脚本', icon: <Code2 className="h-4 w-4" /> },
    { id: 'info', label: '项目信息', icon: <Info className="h-4 w-4" /> },
    { id: 'archive', label: '删除项目', icon: <Archive className="h-4 w-4" /> },
  ];
  const settingsIsLoading = settingsSection === 'runtime' || settingsSection === 'info'
    ? runtimeSettingsQuery.isLoading
    : settingsSection === 'release'
      ? buildsQuery.isLoading || rolloutPolicyQuery.isLoading
      : settingsSection === 'domains'
        ? projectDomainBindingsQuery.isLoading
        : settingsSection === 'scripts'
          ? scriptLibraryQuery.isLoading || projectScriptsQuery.isLoading
          : false;
  const settingsLoadFailure = settingsIsLoading
    ? null
    : settingsSection === 'runtime'
      ? createSettingsLoadFailure(
        '访问与运行',
        [runtimeSettingsQuery],
        runtimeSettings != null,
      )
      : settingsSection === 'release'
        ? createSettingsLoadFailure(
          '发布策略',
          [buildsQuery, rolloutPolicyQuery],
          Array.isArray(buildsQuery.data) && rolloutPolicy != null,
        )
        : settingsSection === 'domains'
          ? createSettingsLoadFailure(
            '域名',
            [projectDomainBindingsQuery],
            Array.isArray(projectDomainBindingsQuery.data),
          )
          : settingsSection === 'scripts'
            ? createSettingsLoadFailure(
              '脚本',
              [scriptLibraryQuery, projectScriptsQuery],
              Array.isArray(scriptLibraryQuery.data) && Array.isArray(projectScriptsQuery.data),
            )
            : settingsSection === 'info'
              ? createSettingsLoadFailure(
                '项目信息',
                [runtimeSettingsQuery],
                runtimeSettings != null,
              )
              : null;

  return (
    <div className="mofu-shell min-h-screen bg-chrome text-ink" data-workspace-page={isAnalyticsView ? 'analytics' : undefined}>
      <a href="#workspace-main" className="mofu-skip-link">跳至主要内容</a>
      <div className="relative grid min-h-screen xl:grid-cols-[236px_minmax(0,1fr)]">
        <DraftNavigationGuard dirty={hasUnsavedDraft} onDiscard={discardWorkspaceDrafts} allowedPathRef={allowedNavigationPathRef} />
      <WorkspaceNavigation
          active={activeTab} selectedProject={routeProject} projects={projectOverviews}
          pinnedProjects={projectShortcuts.pinned}
          recentProjects={projectShortcuts.recent}
          scripts={scriptLibrary}
          scriptCount={scriptLibraryQuery.data ? scriptLibrary.length : undefined}
          activeCiCount={ciTasks.filter(isCiTaskActive).length}
          onOpenCiActivity={(opener) => openAllCiActivity(opener)}
          domain={RELEASE_ROOT_DOMAIN}
          mobileVisible={!isScriptsView || scriptEditorMode === 'idle'}
          onNavigate={navigateWithScriptGuard}
          onLock={adminAuthRequired ? () => invalidateAdminSession() : undefined}
        />

        <main id="workspace-main" tabIndex={-1} className="mofu-inset-frame min-w-0 outline-none xl:h-screen">
          <div className="mofu-inset-sheet flex min-h-[100svh] flex-col xl:h-full xl:min-h-0">
            <header className={`mofu-workspace-header safe-area-top ${isAnalyticsView ? 'hidden' : 'sticky top-0'} z-30 border-b border-edge/10 bg-panel/95 px-4 py-3.5 backdrop-blur-sm md:px-8 xl:static xl:bg-panel ${
              isScriptsView && scriptEditorMode !== 'idle' ? 'hidden lg:block' : ''
            }`}>
              <div className="flex min-w-0 items-center gap-3">
                {isProjectScopedPage ? (
                  <button
                    type="button"
                    onClick={() => isProjectSettings
                      ? navigateWorkspace(`/projects/${selectedProject}`)
                      : navigateWithScriptGuard(getProjectListReturnPath(location.state), '返回项目列表')}
                    className="mofu-btn-ghost h-10 w-10 shrink-0 p-0"
                    aria-label={isProjectSettings ? '返回项目' : '返回项目列表'}
                    title={isProjectSettings ? '返回项目' : '返回项目列表'}
                  >
                    <ArrowLeft className="h-4 w-4" />
                  </button>
                ) : (
                  <img src={import.meta.env.BASE_URL + 'avatar.png'} alt="" width={40} height={40} className="h-10 w-10 shrink-0 rounded-xl object-contain xl:hidden" />
                )}

                {isProjectScopedPage ? (
                  <div className="hidden shrink-0 sm:block">
                    <ProjectAvatar
                      project={selectedProject}
                      displayName={projectDisplayName}
                      iconUrl={selectedProjectOverview?.iconUrl}
                      size="sm"
                      label={`${projectDisplayName} 项目图标`}
                    />
                  </div>
                ) : null}

                <div className={`min-w-0 ${isProjectDetail ? 'flex-1 lg:w-[220px] lg:flex-none 2xl:w-[260px]' : 'flex-1'}`}>
                  <div className="flex min-w-0 items-center gap-1.5 whitespace-nowrap text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">
                    <span className={isProjectScopedPage ? 'hidden sm:inline' : ''}>
                      {isAnalyticsView ? '工作区 / ANALYTICS' : activeTab === 'projects' ? '项目' : '脚本库'}
                    </span>
                    {isProjectScopedPage ? <ChevronRight className="hidden h-3 w-3 shrink-0 sm:block" /> : null}
                    {isProjectScopedPage ? <span className="min-w-0 truncate">{selectedProject}</span> : null}
                    {isProjectSettings ? <span className="hidden sm:inline">/ 设置</span> : isProjectRollout ? <span className="hidden sm:inline">/ 灰度</span> : isProjectAnalytics ? <span className="hidden sm:inline">/ 统计</span> : null}
                    {isProjectDetail && productionProjectVersion != null ? (
                      <span className="shrink-0 font-mono normal-case tracking-normal text-ink/45 lg:hidden">
                        · {productionLabel}
                      </span>
                    ) : null}
                  </div>
                  <h1 className="mt-0.5 truncate text-xl font-semibold tracking-tight text-ink md:text-2xl">{pageTitle}</h1>
                </div>

                {isProjectDetail ? (
                  <ProjectReleaseHeaderSummary
                    rolloutPolicy={rolloutPolicy}
                    releaseStatus={projectDetailLoadError ? 'error'
                      : buildsQuery.isLoading || runtimeQuery.isLoading || (projectOverviewsQuery.isLoading && productionProjectVersion == null)
                        ? 'loading' : 'ready'}
                    overview={selectedProjectOverview}
                    runtime={runtime}
                    buildMode={confirmedBuildMode}
                    builds={projectWorkspaceBuilds}
                    dispatchFeedback={buildDispatchFeedback}
                    activeReleaseTask={activeSelectedReleaseCiTask}
                    liveUrl={liveUrl}
                    context={projectWorkspaceContext}
                    onOpenSettings={() => navigateWorkspace(`/projects/${selectedProject}/settings/runtime`)}
                    className="max-w-[760px]"
                  />
                ) : null}

                <div className="flex shrink-0 items-center gap-2">
                  {isCiActivityOpen ? (
                    <Suspense fallback={null}>
                      <CiActivityCenter
                        tasks={ciActivityTasks}
                        triggerTasks={ciTasks}
                        target={ciActivityTarget}
                        open
                        onOpenChange={handleCiActivityOpenChange}
                        onRefresh={() => void (ciActivityTarget.kind === 'all'
                          ? ciTasksQuery.refetch()
                          : scopedCiTasksQuery.refetch())}
                        isLoading={ciActivityTarget.kind === 'all'
                          ? ciTasksQuery.isLoading
                          : scopedCiTasksQuery.isLoading}
                        isRefreshing={ciActivityTarget.kind === 'all'
                          ? ciTasksQuery.isFetching && !ciTasksQuery.isLoading
                          : scopedCiTasksQuery.isFetching && !scopedCiTasksQuery.isLoading}
                        error={ciActivityLoadError}
                        floatingTrigger={isScriptsView && scriptEditorMode !== 'idle'}
                        openerRef={ciActivityOpenerRef}
                        onTriggerOpen={openAllCiActivity}
                        onShowAll={() => openCiActivity({ kind: 'all' })}
                        drawerEnabled={!isInlineProjectCiActivity}
                        showTrigger={false}
                      />
                    </Suspense>
                  ) : null}
                  {isProjectDetail ? (
                    <button
                      type="button"
                      onClick={() => navigateWorkspace(`/projects/${selectedProject}/settings/runtime`)}
                      aria-label="项目设置"
                      title="项目设置"
                      className="mofu-btn-ghost hidden h-10 w-10 shrink-0 p-0 sm:inline-flex"
                    >
                      <Settings className="h-4 w-4" />
                    </button>
                  ) : null}
                  {isProjectDetail && selectedProjectOverview?.isEnvironment && livePage ? (
                    <PreviewActions project={selectedProject} version={null} href={livePage.href} offline={projectOffline} manage
                      title="打开环境站点" aria-label={`打开环境站点 ${projectDisplayName}（新标签页）`} className="mofu-btn-ghost h-10 gap-2 px-3">
                      <Globe className="h-4 w-4" />
                      <span className="hidden lg:inline">打开环境站点</span>
                    </PreviewActions>
                  ) : isProjectDetail && liveUrl ? (
                    <a
                      href={liveUrl}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`访问 ${projectDisplayName} 站点`}
                      className="mofu-btn-ghost h-10 gap-2 px-3"
                    >
                      <Globe className="h-4 w-4" />
                      <span className="hidden lg:inline">访问站点</span>
                    </a>
                  ) : null}
                  {isProjectDetail && projectRepositoryUrl ? (
                    <a
                      href={projectRepositoryUrl}
                      target="_blank"
                      rel="noreferrer"
                      aria-label={`打开 ${projectDisplayName} 仓库`}
                      className="mofu-btn-ghost hidden h-10 gap-2 px-3 sm:inline-flex"
                    >
                      <FolderGit className="h-4 w-4" />
                      <span className="hidden lg:inline">仓库</span>
                    </a>
                  ) : null}
                  {isProjectsHome ? (
                    <button
                      type="button"
                      onClick={() => setPublishTarget('new')}
                      aria-label="新建项目"
                      title="新建项目"
                      className="mofu-btn-primary h-10 px-3.5 sm:px-4"
                    >
                      <Plus className="h-4 w-4" />
                      <span className="hidden sm:inline">新建项目</span>
                    </button>
                  ) : null}
                  {adminAuthRequired ? (
                    <button
                      type="button"
                      onClick={() => invalidateAdminSession()}
                      title="锁定控制台"
                      aria-label="锁定控制台"
                      className="mofu-btn-ghost hidden h-10 w-10 shrink-0 p-0 sm:inline-flex xl:hidden"
                    >
                      <LockKeyhole className="h-4 w-4" />
                    </button>
                  ) : null}
                  <ThemeToggle variant="icon" className="h-10 w-10 xl:hidden" />
                  {!isAnalyticsView ? <button
                    type="button"
                    onClick={() => void refreshProjectData(selectedProject)}
                    disabled={refreshing || loading || settingsIsLoading}
                    title="刷新数据"
                    aria-label="刷新数据"
                    className="mofu-btn-ghost h-10 w-10 shrink-0 p-0"
                  >
                    <RefreshCw className={`h-4 w-4 ${refreshing ? 'animate-spin' : ''}`} />
                  </button> : null}
                </div>
              </div>

              {isProjectScopedPage ? (
                <ProjectSubNav
                  project={selectedProject}
                  active={
                    isProjectRollout || (isProjectSettings && settingsSection === 'release')
                      ? 'rollout'
                      : isProjectAnalytics
                        ? 'analytics'
                        : isProjectSettings
                          ? 'settings'
                          : 'release'
                  }
                  rolloutActive={Boolean(rolloutPolicy?.enabled ?? selectedProjectOverview?.rolloutEnabled)}
                  rolloutCandidateVersion={rolloutCandidateVersion}
                  rolloutCandidateLabel={rolloutCandidateLabel}
                  onSelect={(tab: ProjectPrimaryTab) => {
                    if (tab === 'release') navigateWithScriptGuard(`/projects/${selectedProject}`, '打开发布工作台');
                    else if (tab === 'rollout') navigateWithScriptGuard(`/projects/${selectedProject}/rollout`, '打开灰度发布');
                    else if (tab === 'analytics') navigateWithScriptGuard(`/projects/${selectedProject}/analytics`, '打开项目统计');
                    else navigateWithScriptGuard(`/projects/${selectedProject}/settings/runtime`, '打开项目设置');
                  }}
                />
              ) : null}

              {isProjectsHome && (totalProjectCount > 0 || projectQuery) ? (
                <div className="mt-3 flex items-center gap-3 xl:mt-4">
                  <label className="relative block w-full max-w-xl">
                    <Search className="pointer-events-none absolute left-3.5 top-1/2 h-4 w-4 -translate-y-1/2 text-ink/35" />
                    <input
                      ref={headerSearchRef}
                      type="search"
                      name={headerSearchName}
                      value={headerSearchValue}
                      onChange={(event) => {
                        if (activeTab === 'projects') {
                          setProjectQuery(event.target.value);
                        } else {
                          setScriptQuery(event.target.value);
                        }
                      }}
                      aria-label="搜索项目名称、标识、域名或说明"
                      placeholder={headerSearchPlaceholder}
                      className="w-full rounded-xl border border-edge/15 bg-panel/75 py-2.5 pl-10 pr-10 text-base sm:text-sm text-ink outline-none transition placeholder:text-ink-tertiary hover:border-edge/25 focus:border-accent/55 focus:bg-panel focus:ring-2 focus:ring-accent/15"
                    />
                    {headerSearchValue ? (
                      <button
                        type="button"
                        onClick={() => {
                          if (activeTab === 'projects') setProjectQuery('');
                          else setScriptQuery('');
                        }}
                        className="absolute right-2 top-1/2 flex h-7 w-7 -translate-y-1/2 items-center justify-center rounded-lg text-ink/35 transition hover:bg-ink/[0.06] hover:text-ink"
                        aria-label="清除搜索"
                      >
                        <X className="h-3.5 w-3.5" />
                      </button>
                    ) : (
                      <kbd className="pointer-events-none absolute right-3 top-1/2 hidden -translate-y-1/2 rounded-md border border-edge/15 bg-ink/[0.04] px-1.5 py-0.5 font-mono text-[10px] text-ink/35 md:block">
                        /
                      </kbd>
                    )}
                  </label>
                  <span className="hidden text-xs text-ink/35 md:inline">
                    {isProjectsHome
                      ? `${filteredProjectOverviews.length + visibleBootstrapProjectTasks.length + visibleBootstrapDispatchRecoveries.length} 个项目`
                      : `${filteredScriptLibrary.length} 个脚本`}
                  </span>
                </div>
              ) : null}
            </header>

            <div className="safe-area-bottom min-h-0 flex-1 overflow-visible pb-20 xl:overflow-hidden xl:pb-0">
              {routeError ? <div className="px-4 py-12 md:px-6"><EmptyPanel icon={<CircleAlert className="h-8 w-8 text-ink/30" />} title={routeError} description="请检查地址，或返回列表选择一个可用的项目或脚本。" action={<button type="button" className="mofu-btn-ghost" onClick={() => navigate(isScriptsView ? '/scripts' : '/projects')}>返回{isScriptsView ? '脚本' : '项目'}列表</button>} /></div> : (isAnalyticsView || isProjectAnalytics) && capabilities.analyticsEnabled === false ? (
                <div className="px-6 py-16">
                  <EmptyPanel icon={<PanelsTopLeft className="h-8 w-8 text-ink-tertiary" />}
                    title="尚未启用访问统计"
                    description={capabilities.databaseType === 'sqlite'
                      ? '当前实例使用 SQLite。访问统计需要 MySQL 8 和统计表，站点发布与回滚可正常使用。'
                      : '请先安装统计表，再设置 ANALYTICS_ENABLED=true 并重启服务。'}
                    action={<a href={`https://github.com/yuxino/Hachime/blob/main/docs/deployment${language === 'en' ? '' : '.zh-CN'}.md`} target="_blank" rel="noreferrer" className="mofu-btn-ghost h-10 px-4">查看配置指南 <ArrowUpRight size={15} /></a>}
                  />
                </div>
              ) : isAnalyticsView ? (
                <section className="overflow-visible xl:h-full xl:overflow-y-auto xl:overscroll-y-contain"><Suspense fallback={<p role="status" className="p-8 text-sm text-ink/45">正在打开统计工作台…</p>}><AnalyticsWorkspace onLock={adminAuthRequired ? () => invalidateAdminSession() : undefined} /></Suspense></section>
              ) : loading ? (
                activeTab === 'projects' ? (
                  isProjectDetail ? (
                    <ProjectDetailSkeleton />
                  ) : (
                    <ProjectListSkeleton />
                  )
                ) : (
                  <ScriptCenterSkeleton />
                )
              ) : isProjectsHome ? (
                <section ref={projectListScroll.ref} onScroll={projectListScroll.onScroll} className="h-full overflow-y-auto px-4 py-4 md:px-6 md:py-6">
                  <ProjectListPage projects={paginatedProjectOverviews} counts={{ all: totalProjectCount, healthy: healthyProjectCount, attention: attentionProjectCount, offline: offlineProjectCount }}
                    query={projectQuery} filter={projectStatusFilter} sort={projectSort} page={Math.min(projectPage, totalProjectPages)} totalPages={totalProjectPages} matchedCount={filteredProjectOverviews.length}
                    error={projectsHomeLoadError} pinned={projectShortcuts.pinned} onTogglePin={projectShortcuts.togglePin}
                    onClearFilters={() => updateProjectList({ q: '', page: '1', status: 'all' })}
                    onQueryChange={setProjectQuery} onFilterChange={setProjectStatusFilter} onSortChange={setProjectSort} onPageChange={setProjectPage}
                    onAllAnalytics={() => navigate('/analytics')} onOpen={handleSelectProject} onOpenRollout={(project) => navigateWorkspace(`/projects/${project}/rollout`)} onAnalytics={(project) => navigate(`/analytics?project=${encodeURIComponent(project)}`)}
                    analyticsEnabled={capabilities.analyticsEnabled}
                    allProjects={projectOverviews}
                    onRetry={() => void projectOverviewsQuery.refetch()} onCreate={() => setPublishTarget('new')} repositoryUrl={buildProjectRepositoryUrl}
                    renderAvatar={(project) => <ProjectAvatar project={project.project} displayName={project.displayName} iconUrl={project.iconUrl} size="sm" />}
                    hasPendingProjects={visibleBootstrapDispatchRecoveries.length > 0 || visibleBootstrapProjectTasks.length > 0}
                    pendingProjects={<>
                      {visibleBootstrapDispatchRecoveries.length > 0 ? <section aria-label="跟踪未保存的项目创建" className="mb-5 space-y-3">{visibleBootstrapDispatchRecoveries.map(recovery => <BootstrapDispatchRecoveryCard key={`${recovery.project}:${recovery.workflowRunId}`} recovery={recovery} />)}</section> : null}
                      {visibleBootstrapProjectTasks.length > 0 ? <section aria-label="正在创建的项目" className="mb-5 space-y-3">{visibleBootstrapProjectTasks.map(task => <BootstrapProjectPlaceholder key={task.id} task={task} onOpenActivity={(bootstrapTask, opener) => openCiActivity({ kind: 'run', taskId: bootstrapTask.id, project: bootstrapTask.project, version: bootstrapTask.version }, opener)} />)}</section> : null}
                    </>}
                  />
                </section>
              ) : isProjectRollout ? (
                <section className="flex h-full flex-col overflow-hidden">
                  <div className="min-h-0 flex-1 overflow-y-auto">
                    <div className="mx-auto w-full max-w-[1280px] space-y-5 px-4 py-5 md:px-6 xl:px-8">
                      <header className="flex flex-wrap items-start justify-between gap-3 border-b border-edge/15 pb-4">
                        <div>
                          <h2 className="text-lg font-semibold text-ink">条件灰度发布</h2>
                          <p className="mt-1 text-sm text-ink-secondary">
                            对比两版表现，再决定全量发布或暂停灰度。
                          </p>
                        </div>
                        <button
                          type="button"
                          onClick={() => navigateWorkspace(`/projects/${selectedProject}`)}
                          className="mofu-btn-ghost h-9 px-3 text-xs"
                        >
                          查看全部版本
                        </button>
                      </header>
                      {rolloutPolicyQuery.isLoading ? (
                        <div className="flex items-center gap-3 rounded-xl border border-edge/15 bg-panel px-5 py-8 text-sm text-ink/45" role="status">
                          <Loader2 className="h-4 w-4 animate-spin" />
                          正在加载灰度策略…
                        </div>
                      ) : rolloutPolicyQuery.isError ? (
                        <EmptyPanel
                          icon={<CircleAlert className="h-8 w-8 text-danger-text" />}
                          title="灰度策略加载失败"
                          description={rolloutPolicyQuery.error instanceof Error ? rolloutPolicyQuery.error.message : '请稍后重试。'}
                          action={
                            <button type="button" onClick={() => void rolloutPolicyQuery.refetch()} className="mofu-btn-ghost px-4 py-3">
                              <RefreshCw className="h-4 w-4" />重试
                            </button>
                          }
                        />
                      ) : rolloutPolicy ? (
                        <Suspense
                          fallback={
                            <div className="rounded-xl border border-edge/20 bg-panel px-5 py-8 text-sm text-ink/45" role="status">
                              正在打开灰度发布…
                            </div>
                          }
                        >
                          <ConditionalRolloutPanel
                            key={rolloutPolicy.project}
                            offline={projectOffline}
                            onRefresh={() => void refreshProjectData(selectedProject)}
                            policy={rolloutPolicy}
                            builds={rolloutBuilds}
                            isBusy={rolloutActionPending}
                            preselectedCandidateId={!previousSelection?.consumed ? previousSelection?.build.id : null}
                            onPreselectConsumed={() => setRolloutSelection(selection => selection && ({ ...selection, consumed: true }))}
                            comparisonSlot={
                              selectedProjectOverview?.isEnvironment ? (
                                <p className="text-sm text-ink-secondary">私密环境的访问不计入内置统计。</p>
                              ) : selectedProject.toLowerCase() !== 'mofu' && rolloutPolicy.buildMode === 'stage' ? (
                                <RolloutComparisonCard
                                  project={selectedProject}
                                  rolloutActive={rolloutPolicy.enabled && !projectOffline}
                                  analyticsConfig={runtimeSettings?.analyticsConfig}
                                  stableVersion={rolloutPolicy.stableBuild?.version ?? productionProjectVersion}
                                  stableLabel={rolloutPolicy.stableBuild ? releaseLabel(rolloutPolicy.stableBuild) : productionLabel}
                                  candidateVersion={rolloutCandidate?.version ?? null}
                                  candidateLabel={rolloutCandidateLabel}
                                />
                              ) : null
                            }
                            onDirtyChange={setRolloutDraftDirty}
                            onSave={handleSaveRolloutPolicy}
                            onPause={(input) => handleSetRolloutEnabled(input, false)}
                            onResume={(input) => handleSetRolloutEnabled(input, true)}
                            onPromote={handlePromoteRolloutCandidate}
                            onDiscard={handleDiscardRolloutCandidate}
                          />
                        </Suspense>
                      ) : null}
                    </div>
                  </div>
                </section>
              ) : isProjectAnalytics ? (
                <section className="min-h-0 flex-1 overflow-y-auto">
                  <Suspense fallback={
                    <div className="flex min-h-72 items-center justify-center gap-3 text-sm text-ink/45" role="status">
                      <Loader2 className="h-4 w-4 animate-spin" />正在加载项目访问统计…
                    </div>
                  }>
                    <AnalyticsWorkspace project={selectedProject} onLock={adminAuthRequired ? () => invalidateAdminSession() : undefined} />
                  </Suspense>
                </section>
              ) : isProjectSettings ? (
                <section className="flex h-full flex-col overflow-hidden">
                  <div className="min-h-0 flex-1 overflow-y-auto">
                    <div className="mx-auto w-full max-w-[1540px] px-4 py-5 md:px-6 xl:px-8">
                      <div className="mb-4 flex gap-2 overflow-x-auto pb-1 xl:hidden">
                        {settingsNavItems.map((item) => (
                          <button
                            key={item.id}
                            type="button"
                            onClick={() => navigateWithScriptGuard(`/projects/${selectedProject}/settings/${item.id}`, `打开${item.label}`)}
                            className={`shrink-0 whitespace-nowrap rounded-lg px-3 py-2 text-sm font-medium transition ${
                              settingsSection === item.id
                                ? 'bg-accent/15 text-accent-text'
                                : 'bg-panel text-ink/60 hover:text-ink'
                            }`}
                          >
                            {item.label}
                          </button>
                        ))}
                      </div>

                      <div className="xl:grid xl:grid-cols-[188px_minmax(0,1fr)] xl:items-start xl:gap-5">
                        <nav className="mofu-settings-navigation sticky top-5 hidden xl:block">
                          <ul className="space-y-1">
                            {settingsNavItems.map((item) => (
                              <li key={item.id}>
                                <button
                                  type="button"
                                  onClick={() => navigateWithScriptGuard(`/projects/${selectedProject}/settings/${item.id}`, `打开${item.label}`)}
                                  className={`flex w-full items-center gap-2 rounded-lg px-3 py-2 text-sm font-medium transition ${
                                    settingsSection === item.id
                                      ? 'bg-accent/15 text-accent-text'
                                      : 'text-ink/60 hover:bg-ink/[0.05] hover:text-ink'
                                  }`}
                                >
                                  {item.icon}
                                  {item.label}
                                </button>
                              </li>
                            ))}
                          </ul>
                        </nav>

                        <div className="min-w-0 space-y-5">
                          {settingsIsLoading ? (
                            <div
                              className="flex items-center gap-3 rounded-xl border border-edge/15 bg-panel px-5 py-8 text-sm text-ink/45"
                              role="status"
                            >
                              <Loader2 className="h-4 w-4 animate-spin" />
                              正在加载项目设置…
                            </div>
                          ) : settingsLoadFailure ? (
                            <EmptyPanel
                              icon={<CircleAlert className="h-8 w-8 text-danger-text" />}
                              title={settingsLoadFailure.title}
                              description={settingsLoadFailure.description}
                              action={(
                                <button
                                  type="button"
                                  onClick={settingsLoadFailure.retry}
                                  disabled={settingsLoadFailure.isRetrying}
                                  className="mofu-btn-ghost px-4 py-3"
                                >
                                  <RefreshCw className={`h-4 w-4 ${settingsLoadFailure.isRetrying ? 'animate-spin' : ''}`} />
                                  重试
                                </button>
                              )}
                            />
                          ) : settingsSection === 'runtime' ? (
                            runtimeSettings ? <>
                              {environmentIdentity}
                              <RuntimeSettingsEditor key={selectedProject} settings={runtimeSettings} busy={runtimeActionKey === 'save-runtime'}
                                isEnvironment={selectedProjectOverview?.isEnvironment}
                                sso={adminAuthRequired && !gateSettings.error ? gateSettings.data ?? undefined : undefined}
                                checkingSso={gateSettings.isFetching}
                                retrySso={adminAuthRequired && gateSettings.error ? () => void gateSettings.refetch() : undefined}
                                disablePasscode={capabilities.authGateEnabled === false || ['auth', '404'].includes(selectedProject.toLowerCase())}
                                disableOffline={selectedProject.toLowerCase() === 'mofu'} onDirtyChange={setRuntimeDraftDirty} onSave={handleRuntimeSettingsSave} />
                              {adminAuthRequired && !selectedProjectOverview?.isEnvironment && <ProjectEnvironments project={selectedProject} />}
                            </> : null
                          ) : settingsSection === 'gate' ? (
                            !adminAuthRequired ? <p className="text-sm text-ink-secondary">请先启用管理员认证，再管理门禁外观。</p> :
                            <Suspense fallback={<p role="status" className="text-sm text-ink-secondary">正在加载门禁外观…</p>}>
                              <GateBrandPanel key={selectedProject} project={selectedProject} onDirtyChange={setGateDraftDirty} />
                            </Suspense>
                          ) : settingsSection === 'release' ? (
                            <>
                              <div className="rounded-xl border border-edge/15 bg-panel px-5 py-4">
                                <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-ink/30">Release policy</p>
                                <h2 className="mt-1.5 text-lg font-semibold text-ink">发布策略</h2>
                                <p className="mt-1 text-sm leading-6 text-ink/45">
                                  管理候选版本、访问条件与灰度切换；构建过程和产物仍在项目工作台查看。
                                </p>
                              </div>
                              {rolloutPolicy ? (
                                <Suspense
                                  fallback={(
                                    <div className="rounded-xl border border-edge/20 bg-panel px-5 py-8 text-sm text-ink/45" role="status">
                                      正在打开灰度发布…
                                    </div>
                                  )}
                                >
                                  <ConditionalRolloutPanel
                                    key={rolloutPolicy.project}
                                    offline={projectOffline}
                                    onRefresh={() => void refreshProjectData(selectedProject)}
                                    policy={rolloutPolicy}
                                    onDirtyChange={setRolloutDraftDirty}
                                    builds={builds}
                                    isBusy={rolloutActionPending}
                                    onSave={handleSaveRolloutPolicy}
                                    onPause={(input) => handleSetRolloutEnabled(input, false)}
                                    onResume={(input) => handleSetRolloutEnabled(input, true)}
                                    onPromote={handlePromoteRolloutCandidate}
                                    onDiscard={handleDiscardRolloutCandidate}
                                  />
                                </Suspense>
                              ) : null}
                            </>
                          ) : settingsSection === 'domains' ? (
                            <DomainBindingsEditor domain={buildProjectDomain(selectedProject) || selectedProject} bindings={projectDomainBindings} host={domainBindingDraft.host} actionKey={domainActionKey} error={settingsActionError} copied={copiedDomain} onHostChange={host => { setDomainBindingDraft({ host }); setSettingsActionError(null); }} onCreate={() => void handleCreateDomainBinding()} onToggle={binding => void handleToggleDomainBinding(binding)} onDelete={binding => void handleDeleteDomainBinding(binding)} onCopy={value => void handleCopyDomain(value)} />
                          ) : settingsSection === 'scripts' ? (
                            <>
                              {selectedProject.toLowerCase() !== 'mofu' ? (
                                <AnalyticsSettingsPanel
                                  config={runtimeSettings?.analyticsConfig}
                                  busy={runtimeActionKey === 'save-analytics-config'}
                                  onSave={handleAnalyticsConfigSave}
                                />
                              ) : null}
                              <ProjectScriptsSettings scripts={projectScripts} actionKey={scriptActionKey} onAdd={() => setIsAddScriptDialogOpen(true)} onEdit={config => handleSelectScript(config.script)} onParameters={handleOpenScriptVariableValues} onToggle={config => void handleToggleScript(config)} />
                            </>
                          ) : settingsSection === 'info' ? (
                            runtimeSettings ? <ProjectInfoEditor project={selectedProject} draft={projectDraft} settings={runtimeSettings} dirty={projectMetaDirty} busy={runtimeActionKey === 'save-project-details'} error={settingsActionError} onChange={setProjectDraft} onSave={() => void handleProjectDetailsSave()} onReset={() => { setProjectDraft({ displayName: runtimeSettings.displayName || '', description: runtimeSettings.description || '' }); setSettingsActionError(null); }} /> : null
                          ) : (
                            <>
<div className="rounded-xl border border-danger/20 bg-danger/[0.05] p-5">
                      <h3 className="text-sm font-semibold text-danger-text">永久删除项目</h3>
                      <p className="mt-1 text-sm leading-6 text-ink/50">
                        删除项目会移除版本记录、运行配置、域名绑定和关联的 OSS 资源，且无法恢复。
                      </p>
                      <button
                        type="button"
                        onClick={openDeleteProjectDialog}
                        className="mofu-btn-danger mt-4 min-h-11 px-4"
                      >
                        <Trash2 className="h-4 w-4" />
                        删除项目
                      </button>
                    </div>
                            </>
                          )}
                        </div>
                      </div>
                    </div>
                  </div>
                </section>
              ) : isProjectDetail ? (
                <section
                  ref={projectDetailMainScroll.ref}
                  onScroll={projectDetailMainScroll.onScroll}
                  className="flex min-h-0 flex-col overflow-visible xl:h-full xl:overflow-hidden"
                >
                  {!projectDetailLoadError && projectDetailPartialErrors.length > 0 && (
                    <div role="alert" className="mx-4 mt-3 flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-xl border border-warning/25 bg-warning/10 px-4 py-2.5 md:mx-6">
                      <div className="min-w-0 flex-1 break-words">
                        <p className="text-sm font-medium text-warning-text">{projectDetailPartialErrors.map(item => item.label).join('、')}加载失败</p>
                        <p className="mt-0.5 text-xs leading-5 text-ink-secondary">
                          {projectDetailPartialErrors[0].error instanceof Error ? projectDetailPartialErrors[0].error.message : '已加载的版本仍可查看。'}
                        </p>
                      </div>
                      <button type="button" className="mofu-btn-ghost min-h-10 px-3" disabled={refreshing}
                        onClick={() => { for (const item of projectDetailPartialErrors) void item.refetch(); }}>
                        <RefreshCw size={14} className={refreshing ? 'animate-spin' : ''} />重试失败项
                      </button>
                    </div>
                  )}
                  {projectDetailLoadError ? (
                    <div className="px-4 py-5 md:px-6">
                      <EmptyPanel
                        icon={<FolderKanban className="h-8 w-8 text-ink/25" />}
                        title="项目工作台加载失败"
                        description={projectDetailLoadError}
                        action={
                          <button
                            type="button"
                            onClick={() => void refreshProjectData(selectedProject)}
                            className="mofu-btn-ghost px-4 py-3"
                          >
                            <RefreshCw className="h-4 w-4" />
                            重试
                          </button>
                        }
                      />
                    </div>
                  ) : (
                    <ProjectWorkspace
                      project={selectedProject}
                      environmentIdentity={environmentIdentity}
                      offline={projectOffline}
                      overview={selectedProjectOverview}
                      runtime={runtime}
                      buildMode={confirmedBuildMode}
                      builds={projectWorkspaceBuilds}
                      dispatchFeedback={buildDispatchFeedback}
                      activeReleaseTask={activeSelectedReleaseCiTask}
                      activityTask={projectCiPanelActivityTask}
                      releaseTasks={selectedProjectReleaseCiTasks}
                      workflowUrl={projectActionsUrl}
                      activityPanel={projectCiPanelTarget ? (
                        <Suspense fallback={(
                          <div className="flex min-h-40 items-center justify-center text-sm text-ink/45" role="status">
                            <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                            CI 活动加载中
                          </div>
                        )}>
                          <CiExecutionPanel
                            tasks={projectCiPanelTasks}
                            target={projectCiPanelTarget}
                            onClose={isInlineProjectCiActivity
                              ? () => handleCiActivityOpenChange(false)
                              : undefined}
                            onRefresh={() => void (projectCiPanelUsesVersionQuery
                              ? selectedVersionCiTasksQuery.refetch()
                              : scopedCiTasksQuery.refetch())}
                            isLoading={projectCiPanelIsLoading}
                            isRefreshing={projectCiPanelIsRefreshing}
                            error={projectCiPanelLoadError}
                            embedded
                            className="xl:h-full"
                          />
                        </Suspense>
                      ) : null}
                      artifactManifest={selectedArtifactManifestQuery.data ?? null}
                      artifactManifestLoading={awaitingManifestRoute || selectedArtifactManifestQuery.isLoading}
                      artifactManifestError={!adminAuthRequired
                        ? '请先启用管理员认证，再查看产物清单。'
                        : selectedArtifactManifestQuery.error instanceof Error
                          ? selectedArtifactManifestQuery.error.message
                          : selectedArtifactManifestQuery.isError
                            ? '构建产物清单读取失败'
                            : null}
                      selectedVersion={routeVersion}
                      rolloutPolicy={rolloutPolicy}
                      onOpenRollout={(candidateId) => {
                        const build = projectWorkspaceBuilds.find(item => item.id === candidateId);
                        setRolloutSelection(build ? { project: selectedProject, build, consumed: false } : null);
                        navigateWorkspace(`/projects/${selectedProject}/rollout`);
                      }}
                      pendingAction={
                        projectBuildPending
                          ? 'dispatch'
                          : activatingId != null
                            ? 'activate'
                            : buildsQuery.isFetching
                              ? 'refresh'
                              : null
                      }
                      analyticsEnabled={!selectedProjectOverview?.isEnvironment && capabilities.analyticsEnabled !== false}
                      onResumeCleanup={openDeleteProjectDialog}
                      onPublish={selectedProjectOverview ? () => setPublishTarget(selectedProjectOverview) : undefined}
                      onDispatchBuild={useDirectPublish ? undefined : () => {
                        setIsBuildDispatchRetryConfirm(false);
                        setIsBuildDispatchConfirmOpen(true);
                      }}
                      onRefresh={() => void refreshProjectData(selectedProject)}
                      onSelectVersion={(version, previewId) =>
                        navigateWorkspace(
                          version == null
                            ? `/projects/${selectedProject}`
                            : `/projects/${selectedProject}/versions/${previewId ?? releaseRoute(identityFor(version))}`,
                        )
                      }
                      onActivateVersion={(build) => setActivation({
                        build, project: selectedProject, current: currentVersion, revision: rolloutPolicy?.revision,
                        currentId: rolloutPolicy?.stableBuild?.id ?? null,
                        candidate: rolloutPolicy?.candidateBuildId ?? null, offline: projectOffline,
                      })}
                      onOpenWorkflow={(url) => window.open(url, '_blank', 'noopener,noreferrer')}
                      onRefreshArtifactManifest={canReadArtifacts
                        ? () => void selectedArtifactManifestQuery.refetch()
                        : undefined}
                      onOpenRunCiActivity={(task, opener) => openCiActivity({
                        kind: 'run',
                        taskId: task.id,
                        project: task.project,
                        version: task.version,
                      }, opener)}
                      formatTimestamp={formatDate}
                    />
                  )}
                </section>
              ) : (
                <section className="min-h-0 min-w-0 overflow-visible xl:h-full xl:overflow-hidden">
                  <Suspense fallback={(
                    <div className="flex min-h-[50vh] items-center justify-center text-sm text-ink/45" role="status">
                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                      脚本工作区加载中
                    </div>
                  )}>
                    {scriptEditorMode === 'idle' ? (
                    <ScriptLibraryTable scripts={scriptLibrary} usageSummaries={scriptUsageSummaries} query={scriptQuery} filter={scriptFilter} category={scriptParams.get('category') || ''} sort={scriptSort}
                      loading={scriptLibraryQuery.isLoading} error={scriptsLoadError} usageLoading={scriptUsageSummariesQuery.isLoading}
                      usageError={scriptUsageSummariesQuery.isError ? '脚本使用情况加载失败' : null}
                      onQueryChange={setScriptQuery} onFilterChange={filter => setScriptSearch({ filter })} onCategoryChange={category => setScriptSearch({ category })} onSortChange={sort => setScriptSearch({ sort })}
                      onSelectScript={(script, mode) => navigateWithScriptGuard(`/scripts/${script.id}${mode === 'rollout' ? '?mode=rollout' : ''}`, `打开 ${script.name}`)} onCreateScript={handleCreateScriptDraft}
                      onRetry={() => { void scriptLibraryQuery.refetch(); void scriptUsageSummariesQuery.refetch(); }} />
                  ) : (
                    <ScriptWorkspace
                      key={routeScriptToken}
                      title={scriptEditorMode === 'create' ? '新建脚本' : scriptDraft.name || hydratedScript?.name || '未命名脚本'}
                      description={
                        scriptEditorMode === 'create'
                          ? '新脚本默认关闭，保存定义后再选择项目投放。'
                          : scriptDraft.description || hydratedScript?.description || '共享脚本定义'
                      }
                      mode={scriptWorkspaceMode}
                      editorSurface={scriptEditorSurface}
                      onEditorSurfaceChange={setScriptEditorSurface}
                      impactLoading={selectedScriptProjectStatusesQuery.isLoading}
                      impactError={scriptRolloutLoadError}
                      impact={scriptImpact}
                      dirty={scriptDraftDirty}
                      applying={libraryActionKey === 'save-script'}
                      reviewDisabled={!scriptDraftDirty || scriptWorkspaceMode !== 'content'}
                      onModeChange={setScriptWorkspaceMode}
                      onReviewChanges={handleReviewScriptChanges}
                      onBack={() => navigateWithScriptGuard('/scripts', '返回脚本目录')}
                      directory={
                        <ScriptLibraryRail
                          scripts={scriptLibrary}
                          usageSummaries={scriptUsageSummaries}
                          selectedScriptId={selectedScriptId}
                          dirtyScriptId={scriptDraftDirty ? selectedScriptId : null}
                          query={scriptQuery}
                          loading={scriptLibraryQuery.isLoading}
                          error={scriptsLoadError}
                          onQueryChange={setScriptQuery}
                          onSelectScript={handleSelectScript}
                          onCreateScript={handleCreateScriptDraft}
                          onRetry={() => {
                            void scriptLibraryQuery.refetch();
                            void scriptUsageSummariesQuery.refetch();
                          }}
                        />
                      }
                      content={
                        <div
                          ref={scriptEditorMainScroll.ref}
                          onScroll={scriptEditorMainScroll.onScroll}
                          className="flex h-full min-h-0 flex-col overflow-y-auto bg-canvas"
                        >
                          {activeScriptSaveError ? (
                            <div className="border-b border-danger/25 bg-danger/10 px-4 py-3 text-sm text-danger-text md:px-5" role="alert">
                              <p className="font-semibold">脚本尚未应用</p>
                              <p className="mt-1 leading-6">{activeScriptSaveError}</p>
                            </div>
                          ) : null}

                          {(scriptVariableUsage.undefinedKeys.length > 0 || scriptVariableUsage.unusedKeys.length > 0) ? (
                            <div className="border-b border-warning/25 bg-warning/10 px-4 py-3 text-sm text-warning-text md:px-5">
                              {scriptVariableUsage.undefinedKeys.length > 0 ? (
                                <p>代码中未定义的变量：{scriptVariableUsage.undefinedKeys.join('、')}</p>
                              ) : null}
                              {scriptVariableUsage.unusedKeys.length > 0 ? (
                                <p className={scriptVariableUsage.undefinedKeys.length > 0 ? 'mt-1' : ''}>
                                  尚未在代码中使用：{scriptVariableUsage.unusedKeys.join('、')}
                                </p>
                              ) : null}
                            </div>
                          ) : null}

                          <div className="min-h-[520px] flex-1 p-3 md:p-4">
                            <div className="flex h-full min-h-[500px] flex-col overflow-hidden rounded-lg border border-edge/15 bg-canvas">
                              <div className="flex items-center justify-between border-b border-edge/15 px-3 py-2.5 font-mono text-xs text-ink/35">
                                <span>shared-script.html</span>
                                <span>{scriptDraft.scriptContent.length} chars</span>
                              </div>
                              <div className="min-h-0 flex-1">
                                <Suspense
                                  fallback={
                                    <div className="flex h-full items-center justify-center text-sm text-ink/45">
                                      <Loader2 className="mr-2 h-4 w-4 animate-spin" />
                                      编辑器加载中
                                    </div>
                                  }
                                >
                                  <ScriptCodeEditor
                                    editorRef={scriptCodeEditorRef}
                                    modelKey={editorModelKey}
                                    modelPath={editorModelPath}
                                    value={scriptDraft.scriptContent}
                                    onChange={(value) =>
                                      setScriptDraft((current) => ({ ...current, scriptContent: value }))
                                    }
                                  />
                                </Suspense>
                              </div>
                            </div>
                          </div>

                        </div>
                      }
                      rollout={
                        scriptEditorMode === 'edit' && selectedScriptId ? (
                          <ScriptRolloutBoard
                            statuses={selectedScriptProjectStatuses}
                            variableDefinitions={hydratedScript?.scriptVariables || []}
                            actionError={scriptRowError}
                            draftDefinition={scriptDraftDirty ? { before: baseScriptDraft, after: scriptDraft } : undefined}
                            loading={selectedScriptProjectStatusesQuery.isLoading}
                            error={scriptRolloutLoadError}
                            pendingActionKey={scriptActionKey}
                            onToggleProject={(status) => void handleToggleScriptProjectStatus(status)}
                            onConfigureProject={handleOpenScriptVariableValuesFromStatus}
                            onChangeInjectPosition={(status, position) =>
                              void handleUpdateScriptProjectPosition(status, position)
                            }
                            onRestoreInheritance={(status) =>
                              void handleRestoreScriptProjectInheritance(status)
                            }
                            onRetry={() => void selectedScriptProjectStatusesQuery.refetch()}
                          />
                        ) : (
                          <div className="flex h-full items-center justify-center px-5 text-center">
                            <div className="max-w-sm">
                              <p className="text-sm font-semibold text-ink">先创建共享定义</p>
                              <p className="mt-2 text-sm leading-6 text-ink/45">
                                新脚本会保持默认关闭。保存后再进入投放模式选择项目，不会自动影响线上。
                              </p>
                            </div>
                          </div>
                        )
                      }
                      inspector={
                        scriptWorkspaceMode === 'content' ? (
                          <ScriptDefinitionInspector
                            draft={scriptDraft}
                            defaultRuleAffectedProjectCount={defaultRuleAffectedProjectCount}
                            variableDraft={scriptVariableDraft}
                            variableUsage={scriptVariableUsage}
                            onDraftChange={setScriptDraft}
                            onVariableDraftChange={setScriptVariableDraft}
                            onAddVariable={handleAddScriptVariable}
                            onRemoveVariable={handleRemoveScriptVariable}
                            onInsertVariable={handleInsertScriptVariable}
                            onRevealVariable={handleRevealScriptVariable}
                            categories={scriptCategories}
                            projectStatuses={selectedScriptProjectStatuses}
                            impactLoading={selectedScriptProjectStatusesQuery.isLoading}
                            impactError={scriptRolloutLoadError}
                            creating={scriptEditorMode === 'create'}
                            canDelete={scriptEditorMode === 'edit'}
                            onDelete={() => setIsDeleteScriptDialogOpen(true)}
                          />
                        ) : undefined
                      }
                    />
                    )}
                  </Suspense>
                </section>
              )}
            </div>
          </div>
        </main>
      </div>
      {isScriptChangeReviewOpen ? (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-ink/40 px-4 py-6"
          onClick={() => {
            if (libraryActionKey !== 'save-script') setIsScriptChangeReviewOpen(false);
          }}
        >
          <div
            ref={scriptChangeReviewDialogRef}
            role="dialog"
            tabIndex={-1}
            aria-modal="true"
            aria-labelledby="script-change-review-title"
            aria-describedby="script-change-review-description"
            className="max-h-[90svh] w-full max-w-3xl overflow-y-auto rounded-xl border border-edge/20 bg-raised shadow-[var(--modal-shadow)]"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-edge/15 px-5 py-4">
              <div className="min-w-0">
                <h2 id="script-change-review-title" className="text-lg font-semibold text-ink">检查共享脚本变更</h2>
                <p id="script-change-review-description" className="mt-1 text-sm leading-6 text-ink/45">
                  {scriptEditorMode === 'create'
                    ? '将创建一个默认关闭的共享定义，不会自动在任何项目启用。'
                    : '应用后，正在使用这个脚本的项目会读取新的共享内容。'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsScriptChangeReviewOpen(false)}
                disabled={libraryActionKey === 'save-script'}
                aria-label="关闭变更检查"
                className="mofu-btn-ghost h-11 w-11 shrink-0 p-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-[60svh] overflow-y-auto px-5 py-5">
              <ScriptChangeReviewContent before={baseScriptDraft} after={scriptDraft} statuses={selectedScriptProjectStatuses} loading={scriptEditorMode === 'edit' && selectedScriptProjectStatusesQuery.isLoading} error={scriptEditorMode === 'edit' ? scriptRolloutLoadError : null} onRetry={() => void selectedScriptProjectStatusesQuery.refetch()} />
              {scriptVariableUsage.undefinedKeys.length > 0 ? <p role="alert" className="mt-4 text-sm text-warning-text">代码引用了尚未定义的变量：{scriptVariableUsage.undefinedKeys.join('、')}。请返回补齐后再应用。</p> : null}
            </div>

            <div className="flex justify-end gap-2 border-t border-edge/15 px-5 py-4">
              <button
                type="button"
                onClick={() => setIsScriptChangeReviewOpen(false)}
                disabled={libraryActionKey === 'save-script'}
                className="mofu-btn-ghost h-11 px-4"
              >
                返回编辑
              </button>
              <button
                type="button"
                onClick={() => void handleSaveScriptLibrary()}
                disabled={libraryActionKey === 'save-script' || scriptVariableUsage.undefinedKeys.length > 0}
                className="mofu-btn-primary h-11 px-4"
              >
                {libraryActionKey === 'save-script' ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {libraryActionKey === 'save-script' ? '正在应用' : scriptEditorMode === 'create' ? '创建共享定义' : '应用变更'}
              </button>
            </div>
          </div>
        </div>
      ) : null}

      {scriptVariableValuesDraft ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 px-4 py-8"
          onClick={() => { if (!scriptActionKey?.startsWith('variables-')) setScriptVariableValuesDraft(null); }}
        >
          <div
            role="dialog" aria-modal="true" aria-label="脚本参数"
            className="flex w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-edge/15 bg-panel shadow-[var(--modal-shadow)]"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-edge/15 px-5 py-4">
              <div className="min-w-0">
                <p className="truncate text-lg font-semibold text-ink">脚本参数</p>
                <p className="mt-1 truncate text-sm text-ink/70">
                  {scriptVariableValuesDraft.config.script.name} / {scriptVariableValuesDraft.config.project}
                </p>
              </div>
              <button
                type="button"
                onClick={() => { if (!scriptActionKey?.startsWith('variables-')) setScriptVariableValuesDraft(null); }}
                aria-label="关闭脚本参数"
                className="mofu-icon-button"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 px-5 py-5">
              {scriptVariableValuesDraft.config.script.scriptVariables?.map((variable) => (
                <label key={variable.key} className="block">
                  <span className="mb-2 block text-sm font-medium text-ink">{variable.label}</span>
                  <input
                    disabled={scriptActionKey?.startsWith('variables-')}
                    name={`script-variable-value-${variable.key}`}
                    value={scriptVariableValuesDraft.values[variable.key] || ''}
                    onChange={(event) =>
                      setScriptVariableValuesDraft((current) =>
                        current
                          ? {
                              ...current,
                              values: {
                                ...current.values,
                                [variable.key]: event.target.value,
                              },
                            }
                          : current,
                      )
                    }
                    className="mofu-input"
                    placeholder={`填写 ${variable.label}`}
                  />
                </label>
              ))}
            </div>

            <div className="flex justify-end gap-2 border-t border-edge/15 px-5 py-4">
              <button
                type="button"
                onClick={() => { if (!scriptActionKey?.startsWith('variables-')) setScriptVariableValuesDraft(null); }}
                className="mofu-btn-ghost min-h-11 px-4"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleSaveScriptVariableValues()}
                disabled={scriptActionKey != null}
                className="mofu-btn-primary min-h-11 px-4"
              >
                {scriptActionKey === `variables-${scriptVariableValuesDraft.config.id ?? scriptVariableValuesDraft.config.script.id}` ? '保存中...' : '保存'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {pendingScriptNavigation ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 px-4 py-8"
          onClick={() => setPendingScriptNavigation(null)}
        >
          <div
            role="dialog" aria-modal="true" aria-label="还有未保存的修改"
            className="flex w-full max-w-xl flex-col overflow-hidden rounded-xl border border-edge/15 bg-panel shadow-[var(--modal-shadow)]"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-edge/15 px-5 py-4">
              <div className="min-w-0">
                <p className="truncate text-lg font-semibold text-ink">还有未保存更改</p>
                <p className="mt-1 text-sm leading-6 text-ink/70">
                  你正在编辑这个脚本，现在离开会丢掉刚才的修改。
                </p>
              </div>
              <button
                type="button"
                onClick={() => setPendingScriptNavigation(null)}
                aria-label="关闭未保存更改提示"
                className="mofu-icon-button"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 px-5 py-5">
              <div className="rounded-lg border border-edge/15 bg-raised px-4 py-3">
                <p className="text-xs font-medium text-ink/70">下一步</p>
                <p className="mt-2 text-sm font-medium text-ink">{pendingScriptNavigation.label}</p>
              </div>
              {activeScriptSaveError ? (
                <div className="rounded-lg border border-danger/30 bg-danger/10 px-4 py-3">
                  <p className="text-xs font-medium text-danger-text">上次保存失败</p>
                  <InlineErrorText>{activeScriptSaveError}</InlineErrorText>
                </div>
              ) : null}
            </div>

            <div className="flex flex-wrap justify-end gap-2 border-t border-edge/15 px-5 py-4">
              <button
                type="button"
                onClick={() => setPendingScriptNavigation(null)}
                className="mofu-btn-ghost min-h-11 px-4"
              >
                继续编辑
              </button>
              <button
                type="button"
                onClick={handleDiscardScriptChangesAndContinue}
                className="mofu-btn-ghost min-h-11 px-4"
              >
                放弃更改
              </button>
              <button
                type="button"
                onClick={() => void handleSaveScriptLibrary()}
                disabled={libraryActionKey === 'save-script' || libraryActionKey === 'save-attach-script'}
                className="mofu-btn-primary min-h-11 px-4"
              >
                {libraryActionKey === 'save-script' ? '保存中...' : '保存并继续'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {isDeleteScriptDialogOpen && selectedScriptId ? (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-ink/40 px-4 py-8"
          onClick={() => {
            if (libraryActionKey !== 'delete-script') setIsDeleteScriptDialogOpen(false);
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="delete-script-title"
            aria-describedby="delete-script-description"
            className="max-h-[90svh] w-full max-w-2xl overflow-y-auto rounded-xl border border-edge/15 bg-panel shadow-[var(--modal-shadow)]"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="border-b border-edge/15 px-5 py-4">
              <p id="delete-script-title" className="text-lg font-semibold text-ink">删除脚本</p>
              <p className="mt-1 truncate text-sm text-ink/70">{scriptDraft.name || hydratedScript?.name || `脚本 #${selectedScriptId}`}</p>
            </div>
            <div className="px-5 py-5">
              <ScriptDeleteImpact statuses={selectedScriptProjectStatuses} loading={selectedScriptProjectStatusesQuery.isLoading} error={scriptRolloutLoadError} onRetry={() => void selectedScriptProjectStatusesQuery.refetch()} onOpenRollout={() => { setIsDeleteScriptDialogOpen(false); setScriptWorkspaceMode('rollout'); }} />
              <div className="rounded-xl border border-danger/20 bg-danger/[0.07] px-4 py-3">
                <p id="delete-script-description" className="text-sm leading-6 text-danger-text">
                  删除后无法恢复，所有项目中对这个脚本的引用也会失效。
                </p>
              </div>
              <div className="mt-6 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setIsDeleteScriptDialogOpen(false)}
                  disabled={libraryActionKey === 'delete-script'}
                  className="mofu-btn-ghost h-10 px-4"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => void handleDeleteScriptLibrary()}
                  disabled={libraryActionKey === 'delete-script' || selectedScriptProjectStatusesQuery.isLoading || !!scriptRolloutLoadError}
                  className="mofu-btn-danger h-10 min-w-[104px] px-4"
                >
                  {libraryActionKey === 'delete-script' ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                  {libraryActionKey === 'delete-script' ? '删除中...' : '确认删除'}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
      {isBuildDispatchConfirmOpen ? (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-ink/40 px-4 py-8"
          onClick={() => {
            setIsBuildDispatchConfirmOpen(false);
            setIsBuildDispatchRetryConfirm(false);
          }}
        >
          <div
            ref={buildDispatchDialogRef}
            role="dialog"
            aria-modal="true"
            aria-labelledby="build-dispatch-title"
            aria-describedby="build-dispatch-description"
            tabIndex={-1}
            className="w-full max-w-md overflow-hidden rounded-xl border border-edge/15 bg-panel shadow-[var(--modal-shadow)]"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="border-b border-edge/15 px-5 py-4">
              <p id="build-dispatch-title" className="text-lg font-semibold text-ink">构建新版本</p>
              <p className="mt-1 truncate text-sm text-ink/70">{selectedProject}</p>
            </div>
            <div className="px-5 py-5">
              <p id="build-dispatch-description" className="text-sm leading-6 text-ink/70">
                {confirmedBuildMode === 'stage' ? (
                  <>
                    当前使用候选发布模式。构建完成后会新增一个可预览、可配置灰度的版本，不会自动替换{' '}
                    {currentVersion != null ? <span className="font-semibold text-ink">线上 {currentLabel}</span> : '线上内容'}。
                  </>
                ) : confirmedBuildMode === 'immediate' ? (
                  <>
                    当前仍使用兼容模式。构建成功后会立即替换{' '}
                    {currentVersion != null ? <span className="font-semibold text-ink">线上 {currentLabel}</span> : '线上内容'}；
                    构建失败不会影响生产。要先预览或灰度，请先在项目工作台开启候选发布。
                  </>
                ) : (
                  <>发布策略尚未确认，暂不能确定本次构建是否自动上线。请先核对项目发布设置。</>
                )}
              </p>
              <div className="mt-6 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => {
                    setIsBuildDispatchConfirmOpen(false);
                    setIsBuildDispatchRetryConfirm(false);
                  }}
                  className="mofu-btn-ghost min-h-11 px-4"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const allowTimedOutRetry = isBuildDispatchRetryConfirm;
                    setIsBuildDispatchConfirmOpen(false);
                    setIsBuildDispatchRetryConfirm(false);
                    void handleDispatchProjectBuild({ allowTimedOutRetry });
                  }}
                  disabled={
                    projectBuildPending ||
                    hasPendingSelectedBuild ||
                    (isBuildDispatchRetryConfirm
                      ? !hasBuildPollingTimedOut || hasObservedBuildAfterDispatch
                      : Boolean(hasUnresolvedBuildDispatch))
                  }
                  className="mofu-btn-primary min-h-11 gap-2 px-4"
                >
                  {projectBuildPending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  确认构建
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
      {activationConfirmBuild ? (
        <div
          className="fixed inset-0 z-[60] flex items-center justify-center bg-ink/40 px-4 py-8"
          onClick={() => setActivation(null)}
        >
          <div
            ref={activationConfirmDialogRef}
            role="dialog"
            tabIndex={-1}
            aria-modal="true"
            aria-labelledby="activation-confirm-title"
            aria-describedby="activation-confirm-description"
            className="max-h-[90dvh] w-full max-w-md overflow-y-auto rounded-xl border border-edge/20 bg-raised text-ink shadow-[var(--modal-shadow)]"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="border-b border-edge/15 px-5 py-4">
              <h2 id="activation-confirm-title" className="break-all text-lg font-semibold text-ink">{targetAction?.label}</h2>
              <p className="mt-1 break-all font-mono text-sm text-ink-secondary">
                {activation?.project}{releaseHint(activationConfirmBuild) ? ` · ${releaseHint(activationConfirmBuild)}` : ''}
              </p>
            </div>
            <div className="px-5 py-5">
              <div className="grid grid-cols-[minmax(0,1fr)_auto_minmax(0,1fr)] items-center gap-3 rounded-lg border border-edge/15 bg-panel p-4">
                <div>
                  <p className="text-xs text-ink-secondary">{selectedProjectOverview?.isEnvironment ? '当前环境版本' : '当前生产'}</p>
                  <p className="mt-1 break-all font-mono text-base font-semibold text-ink">{currentLabel}</p>
                </div>
                <ChevronRight className="h-4 w-4 text-ink/60" aria-hidden="true" />
                <div className="text-right">
                  <p className="text-xs text-ink-secondary">目标版本</p>
                  <p className="mt-1 break-all font-mono text-base font-semibold text-ink">{releaseLabel(activationConfirmBuild)}</p>
                </div>
              </div>
              <div id="activation-confirm-description" className="mt-4 space-y-2 text-sm leading-6 text-ink-secondary">
                {activationChanged ? <p role="alert" className="text-warning-text">发布状态已变化，请重新核对线上版本和灰度设置。</p> : <>
                  {selectedProjectOverview?.isEnvironment && <p className="break-all font-medium text-ink">
                    {`仅切换私密环境 ${selectedProject}，生产项目不变。`}
                  </p>}
                  <p>{projectOffline
                    ? '切换版本不会恢复访问。'
                    : '确认后，所有新访问都将使用目标版本。已打开的页面不会强制刷新。'}</p>
                  {rolloutPolicy?.candidateBuildId != null && <p className="text-warning-text">
                    {rolloutPolicy.enabled ? '正在进行的灰度会立即结束，当前候选将被清除。' : '已选的灰度候选将被清除。'}
                  </p>}
                </>}
              </div>
              <div className="mt-6 flex items-center justify-end gap-2">
                <button
                  type="button"
                  onClick={() => setActivation(null)}
                  className="mofu-btn-ghost min-h-11 px-4"
                >
                  取消
                </button>
                <button
                  type="button"
                  onClick={() => {
                    const build = activationConfirmBuild;
                    setActivation(null);
                    void handleActivate(build);
                  }}
                  disabled={activationChanged || activatingId != null}
                  className="mofu-btn-primary min-h-11 px-4"
                >
                  {activatingId === activationConfirmBuild.id ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                  {targetAction?.kind === 'promote'
                    ? '确认全量发布'
                    : targetAction?.kind === 'rollback'
                      ? '确认回滚'
                      : '确认切换'}
                </button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
      {publishTarget && <PublishDialog
        project={publishTarget === 'new' ? undefined : publishTarget}
        projects={projectOverviews}
        local={capabilities.storageDriver === 'local'}
        onClose={() => setPublishTarget(null)}
        onRefresh={project => { void refreshProjectData(project); }}
        onOpen={(project, version, previewId) => {
          setPublishTarget(null);
          navigateWorkspace('/projects/' + project + (version ? '/versions/' + (previewId ?? version) : ''));
        }}
        onBootstrap={publishTarget === 'new' && capabilities.githubIntegrationEnabled ? () => {
          setPublishTarget(null);
          setBootstrapProjectDraft(createEmptyBootstrapProjectDraft());
          setIsBootstrapDialogOpen(true);
        } : undefined}
        onDispatch={publishTarget !== 'new' && capabilities.githubIntegrationEnabled ? () => {
          setPublishTarget(null);
          setIsBuildDispatchRetryConfirm(false);
          setIsBuildDispatchConfirmOpen(true);
        } : undefined}
      />}
      {isBootstrapDialogOpen ? (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-ink/40 px-4 py-8"
          onClick={() => setIsBootstrapDialogOpen(false)}
        >
          <div
            role="dialog" aria-modal="true" aria-label="创建项目"
            className="flex w-full max-w-2xl flex-col overflow-hidden rounded-xl border border-edge/15 bg-panel shadow-[var(--modal-shadow)]"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-edge/15 px-5 py-4">
              <div className="min-w-0">
                <p className="truncate text-lg font-semibold text-ink">新建项目</p>
                <p className="mt-1 text-sm text-ink/70">
                  {githubOwner ? `在 GitHub 组织 ${githubOwner} 下创建仓库，并自动接入发布流程。` : '创建项目并接入发布流程；也可以直接用 hachime deploy 发布本地构建产物。'}
                </p>
              </div>
              <button
                type="button"
                onClick={() => setIsBootstrapDialogOpen(false)}
                aria-label="关闭新建项目"
                className="mofu-icon-button"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
            <div className="space-y-5 px-5 py-5">
              {bootstrapFormError ? <p role="alert" className="text-sm leading-6 text-danger-text">{bootstrapFormError}</p> : null}
              <div className="grid gap-4 md:grid-cols-2">
                <label className="block">
                  <span className="mb-2 block text-sm font-medium text-ink">项目名</span>
                  <input
                    name="bootstrap-project"
                    value={bootstrapProjectDraft.project}
                    onChange={(event) =>
                      setBootstrapProjectDraft((current) => ({
                        ...current,
                        project: event.target.value.toLowerCase().replace(/[^a-z0-9-]/g, ''),
                      }))
                    }
                    placeholder="my-app"
                    className="mofu-input"
                  />
                </label>
                <label className="block">
                  <span className="mb-2 block text-sm font-medium text-ink">显示名</span>
                  <input
                    name="bootstrap-display-name"
                    value={bootstrapProjectDraft.displayName}
                    onChange={(event) =>
                      setBootstrapProjectDraft((current) => ({
                        ...current,
                        displayName: event.target.value,
                      }))
                    }
                    placeholder="My App"
                    className="mofu-input"
                  />
                </label>
              </div>

              <label className="block">
                <span className="mb-2 block text-sm font-medium text-ink">描述</span>
                <textarea
                  name="bootstrap-description"
                  value={bootstrapProjectDraft.description}
                  onChange={(event) =>
                    setBootstrapProjectDraft((current) => ({
                      ...current,
                      description: event.target.value,
                    }))
                  }
                  rows={3}
                  placeholder="可选，作为项目简介和仓库描述"
                  className="mofu-input"
                />
              </label>

              <div className="border-y border-edge/15 py-3 text-xs leading-6 text-ink/55"><p>仓库：<span className="font-mono">{githubOwner || 'GitHub 组织'}/{bootstrapProjectDraft.project.trim().toLowerCase() || '项目标识'}</span></p><p>首次构建完成后提供预览入口；创建进度会保留在项目列表中。</p></div>
              <div className="space-y-3">
                <p className="text-sm font-medium text-ink">模板</p>
                <div className="grid gap-3 md:grid-cols-2">
                  {[
                    {
                      id: 'react-ts' as const,
                      label: 'Vite+ React + TS',
                      icon: <Atom className="h-5 w-5" />,
                    },
                    {
                      id: 'vue-ts' as const,
                      label: 'Vite+ Vue + TS',
                      icon: <PanelsTopLeft className="h-5 w-5" />,
                    },
                    {
                      id: 'slidev' as const,
                      label: 'Slidev',
                      icon: <Presentation className="h-5 w-5" />,
                    },
                  ].map((template) => {
                    const active = bootstrapProjectDraft.template === template.id;
                    return (
                      <button
                        key={template.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() =>
                          setBootstrapProjectDraft((current) => ({
                            ...current,
                            template: template.id,
                          }))
                        }
                        className={`rounded-xl border px-4 py-4 text-left transition ${
                          active
                            ? 'border-ink bg-ink text-panel'
                            : 'border-edge/15 bg-ink/[0.03] text-ink hover:bg-ink/[0.06]'
                        }`}
                      >
                        <div className="flex items-center gap-3">
                          <div
                            className={`flex h-10 w-10 items-center justify-center rounded-lg ${
                              active ? 'bg-panel/10 text-panel' : 'bg-ink/[0.06] text-ink/80'
                            }`}
                          >
                            {template.icon}
                          </div>
                          <div>
                            <p className="text-sm font-semibold">{template.label}</p>
                            <p className={`mt-1 text-xs ${active ? 'text-panel/80' : 'text-ink/70'}`}>
                              {template.id === 'slidev'
                                ? '制作演示文稿，支持网页分享'
                                : template.id === 'react-ts' ? 'React 交互式网页与应用' : 'Vue 交互式网页与应用'}
                            </p>
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>

            <div className="flex flex-wrap justify-end gap-2 border-t border-edge/15 px-5 py-4">
              <button
                type="button"
                onClick={() => setIsBootstrapDialogOpen(false)}
                className="mofu-btn-ghost min-h-11 px-4"
              >
                关闭
              </button>
              <button
                type="button"
                onClick={() => void handleCreateBootstrapProject()}
                disabled={bootstrapActionPending}
                className="mofu-btn-primary min-h-11 px-4"
              >
                {bootstrapActionPending ? '提交中...' : '创建项目'}
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {isAddScriptDialogOpen ? (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-ink/40 px-4 py-6"
          onClick={() => setIsAddScriptDialogOpen(false)}
        >
          <div
            role="dialog" aria-modal="true" aria-label="添加脚本"
            className="flex w-full max-w-xl flex-col overflow-hidden rounded-xl border border-edge/15 bg-panel shadow-[var(--modal-shadow)]"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-edge/15 px-5 py-4">
              <div className="min-w-0">
                <p className="truncate text-lg font-semibold text-ink">添加脚本</p>
                <p className="mt-1 text-sm text-ink/70">从脚本库绑定到 {selectedProject}，绑定后可在此处调整开关与参数。</p>
              </div>
              <button
                type="button"
                onClick={() => setIsAddScriptDialogOpen(false)}
                aria-label="关闭添加脚本"
                className="mofu-icon-button"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-[min(60vh,560px)] space-y-3 overflow-y-auto px-5 py-5">
              {scriptLibrary.filter((item) => !projectScripts.some((cfg) => cfg.script.id === item.id)).length === 0 ? (
                <div className="px-2 py-8 text-center text-sm text-ink/70">
                  脚本库中的脚本都已绑定，或暂无可用的脚本。
                </div>
              ) : (
                scriptLibrary
                  .filter((item) => !projectScripts.some((cfg) => cfg.script.id === item.id))
                  .map((script) => (
                    <div key={script.id} className="rounded-lg border border-edge/15 bg-ink/[0.03] px-4 py-4">
                      <div className="flex items-start justify-between gap-3">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-2">
                            <p className="text-sm font-semibold text-ink">{script.name}</p>
                            <span className="rounded-md bg-ink/[0.06] px-2 py-0.5 text-[11px] font-medium text-ink/50">
                              {normalizeScriptCategory(script.category)}
                            </span>
                          </div>
                          <p className="mt-1 line-clamp-2 text-sm text-ink/45">{script.description || '暂无说明'}</p>
                          {script.scriptVariables?.length ? (
                            <p className="mt-1 text-xs text-ink/30">{script.scriptVariables.length} 参数</p>
                          ) : null}
                        </div>
                        <button
                          type="button"
                          onClick={() => void handleAddScriptToProject(script.id)}
                          disabled={scriptActionKey != null}
                          className="mofu-btn-primary shrink-0 px-3 py-2"
                        >
                          {addScriptPendingId === script.id ? <Loader2 className="h-4 w-4 animate-spin" /> : <Plus className="h-4 w-4" />}
                          绑定
                        </button>
                      </div>
                    </div>
                  ))
              )}
            </div>
          </div>
        </div>
      ) : null}

      {isDeleteProjectDialogOpen ? (
        <div
          className="fixed inset-0 z-[70] flex items-center justify-center bg-ink/40 px-4 py-6"
          onClick={() => {
            if (deleteProjectPending) {
              return;
            }
            setError(null);
            setIsDeleteProjectDialogOpen(false);
          }}
        >
          <div
            role="dialog" aria-modal="true" aria-label="删除项目"
            className="flex max-h-full w-full max-w-xl flex-col overflow-y-auto rounded-xl border border-edge/15 bg-panel shadow-[var(--modal-shadow)]"
            onClick={(event) => event.stopPropagation()}
          >
            <div className="flex items-start justify-between gap-4 border-b border-edge/15 px-5 py-4">
              <div className="min-w-0">
                <p className="truncate text-lg font-semibold text-ink">删除项目</p>
                <p className="mt-1 text-sm text-ink/70">这会删除版本记录、运行配置、额外域名、项目脚本配置和构建文件。</p>
              </div>
              <button
                type="button"
                onClick={() => { setError(null); setIsDeleteProjectDialogOpen(false); }}
                disabled={deleteProjectPending}
                aria-label="关闭删除项目"
                className="mofu-icon-button disabled:opacity-40"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="space-y-4 px-5 py-5">
              {error && <p role="alert" className="text-sm text-danger-text">{error}</p>}
              {!error && selectedProjectOverview?.lastBuildStatus === 'deleting' &&
                <p role="status" className="text-sm text-ink-secondary">站点已停止服务，请重试删除以完成清理。</p>}
              <div className="rounded-lg border border-danger/30 bg-danger/10 px-4 py-4">
                <p className="text-sm leading-6 text-danger-text">
                  删除后不能恢复。脚本库本身不会被删，但当前项目关联的脚本配置会一起移除。
                </p>
              </div>
              <div>
                <p className="mb-2 text-sm font-medium text-ink">输入项目名确认</p>
                <p className="mb-3 text-sm text-ink/70">{selectedProject}</p>
                <input
                  name="delete-project-confirm"
                  value={deleteProjectDraft}
                  onChange={(event) => setDeleteProjectDraft(event.target.value)}
                  className="mofu-input"
                  placeholder={`输入 ${selectedProject}`}
                />
              </div>
              <label className="flex items-start gap-3 rounded-lg border border-edge/15 bg-raised px-4 py-3 text-sm text-ink">
                <input
                  type="checkbox"
                  checked={deleteProjectAcknowledged}
                  onChange={(event) => setDeleteProjectAcknowledged(event.target.checked)}
                  className="mt-1 h-4 w-4 rounded border-edge/25 bg-transparent"
                />
                <span>我知道这会永久删除项目资源和记录，删除后不能恢复。</span>
              </label>
              {canRemoveRepository && <label className="flex items-start gap-3 rounded-lg border border-danger/30 bg-danger/10 px-4 py-3 text-sm text-danger-text">
                <input
                  type="checkbox"
                  checked={deleteProjectRepositoryToo}
                  onChange={(event) => setDeleteProjectRepositoryToo(event.target.checked)}
                  className="mt-1 h-4 w-4 rounded border-danger/40 bg-transparent"
                />
                <span>同时永久删除 GitHub 仓库 {githubOwner || 'GitHub 组织'}/{selectedProject}（独立操作，默认不选）。</span>
              </label>}
            </div>

            <div className="flex justify-end gap-2 border-t border-edge/15 px-5 py-4">
              <button
                type="button"
                onClick={() => { setError(null); setIsDeleteProjectDialogOpen(false); }}
                disabled={deleteProjectPending}
                className="mofu-btn-ghost min-h-11 px-4"
              >
                取消
              </button>
              <button
                type="button"
                onClick={() => void handleDeleteProject()}
                disabled={deleteProjectPending || deleteProjectDraft.trim() !== selectedProject || !deleteProjectAcknowledged}
                className="mofu-btn min-h-11 min-w-[104px] border border-danger bg-danger px-4 text-white hover:bg-danger-strong disabled:cursor-not-allowed"
              >
                {deleteProjectPending ? <Loader2 className="h-4 w-4 animate-spin" /> : <Trash2 className="h-4 w-4" />}
                确认删除
              </button>
            </div>
          </div>
        </div>
      ) : null}
      {notice ? (
        <div className="pointer-events-none fixed inset-x-0 top-4 z-[81] flex justify-center px-4">
          <div className="pointer-events-auto flex w-full max-w-xl items-start gap-3 rounded-lg border border-edge/25 bg-raised px-4 py-3 text-sm text-ink shadow-[var(--toast-shadow)]" role="status" aria-live="polite">
            <div className="min-w-0 flex-1">
              <p className="font-medium">操作完成</p>
              <p className="mt-1 break-words text-ink/65">{notice}</p>
            </div>
            <button
              type="button"
              onClick={() => setNotice(null)}
              className="mofu-btn-ghost h-11 w-11 shrink-0 p-0"
              aria-label="关闭成功提示"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      ) : null}
      {error && !isDeleteProjectDialogOpen ? (
        <div className="pointer-events-none fixed inset-x-0 top-4 z-[80] flex justify-center px-4">
          <div role="alert" className="pointer-events-auto flex w-full max-w-xl items-start gap-3 rounded-xl border border-danger/30 bg-panel px-4 py-3 text-sm text-danger-text shadow-[var(--toast-shadow)]">
            <div className="min-w-0 flex-1">
              <p className="font-medium">操作失败</p>
              <p className="mt-1 break-words">{formError(error)}</p>
            </div>
            <button
              type="button"
              onClick={() => setError(null)}
              className="mofu-btn-danger h-11 w-11 shrink-0 p-0"
              aria-label="关闭错误提示"
            >
              <X className="h-4 w-4" />
            </button>
          </div>
        </div>
      ) : null}
    </div>
  );
}

function ProjectAvatar({
  project,
  displayName,
  iconUrl,
  size = 'md',
  label,
}: {
  project: string;
  displayName?: string | null;
  iconUrl?: string | null;
  size?: 'sm' | 'md' | 'lg';
  label?: string;
}) {
  const [failedIconUrl, setFailedIconUrl] = useState<string | null>(null);
  const dimension = size === 'lg' ? 'h-14 w-14 rounded-xl' : size === 'sm' ? 'h-9 w-9 rounded-lg' : 'h-11 w-11 rounded-lg';
  const fallback = (displayName || project).slice(0, 1).toUpperCase();
  const safeSrc = (() => {
    if (!iconUrl) return null;
    try {
      if (/^https?:\/\//i.test(iconUrl) || (iconUrl.startsWith('/') && !iconUrl.startsWith('//'))) {
        const url = new URL(iconUrl, window.location.origin);
        if (['https:', 'http:'].includes(url.protocol) && !url.username && !url.password) return url.href;
      }
    } catch {
      return null;
    }
    return null;
  })();

  return (
    <div
      role={label ? 'img' : undefined}
      aria-label={label}
      className={`flex shrink-0 items-center justify-center overflow-hidden border border-edge/15 bg-raised ${dimension}`}
    >
      {safeSrc && failedIconUrl !== safeSrc ? (
        <img
          src={safeSrc}
          alt=""
          referrerPolicy="no-referrer"
          className="h-full w-full scale-110 object-cover"
          onError={() => setFailedIconUrl(safeSrc)}
        />
      ) : (
        <span className="text-sm font-semibold text-ink/85">{fallback}</span>
      )}
    </div>
  );
}

function SkeletonLine({
  className = '',
}: {
  className?: string;
}) {
  return <div className={`mofu-skeleton animate-pulse rounded-full ${className}`} />;
}

function ProjectListSkeleton() {
  return (
    <section className="flex h-full flex-col overflow-hidden px-5 py-5">
      <div className="mofu-skeleton-panel min-h-0 flex-1 overflow-y-auto border border-edge/15 bg-panel">
        <div className="border-b border-edge/15 px-5 py-3">
          <div className="flex items-center justify-between gap-4">
            <SkeletonLine className="h-3 w-44" />
            <SkeletonLine className="h-8 w-28 rounded-full" />
          </div>
        </div>
        <div className="space-y-0">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="border-b border-edge/15 px-5 py-4 last:border-b-0">
              <div className="xl:grid xl:grid-cols-[minmax(0,1.8fr)_120px_120px_140px_24px] xl:items-center xl:gap-4">
                <div className="min-w-0">
                  <div className="flex min-w-0 items-center gap-3">
                    <div className="mofu-skeleton h-10 w-10 animate-pulse rounded-xl" />
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-2">
                        <SkeletonLine className="h-4 w-36" />
                        <SkeletonLine className="h-5 w-12 rounded-full" />
                      </div>
                    </div>
                  </div>
                  <div className="mt-3 flex flex-wrap items-center gap-2 xl:hidden">
                    <SkeletonLine className="h-5 w-16 rounded-full" />
                    <SkeletonLine className="h-5 w-14 rounded-full" />
                    <SkeletonLine className="h-5 w-24 rounded-full" />
                  </div>
                </div>

                <div className="mt-3 hidden xl:block xl:mt-0">
                  <SkeletonLine className="h-4 w-14" />
                </div>
                <div className="mt-3 hidden xl:block xl:mt-0">
                  <SkeletonLine className="h-4 w-16" />
                </div>
                <div className="mt-3 hidden xl:block xl:mt-0">
                  <SkeletonLine className="h-4 w-24" />
                </div>
                <div className="mt-3 hidden justify-end xl:mt-0 xl:flex">
                  <SkeletonLine className="h-4 w-4 rounded-none" />
                </div>
              </div>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

function ProjectDetailSkeleton() {
  return (
    <section aria-busy="true" className="mx-auto flex w-full max-w-[1600px] flex-col px-4 py-3 md:px-6 md:py-4 xl:h-full xl:min-h-0 xl:overflow-hidden">
      <div aria-hidden="true" className="mb-4 flex shrink-0 flex-wrap items-center justify-between gap-3 rounded-2xl border border-edge/10 bg-canvas/75 px-4 py-3">
        <SkeletonLine className="h-6 w-44 rounded-md" />
        <div className="flex gap-2">
          <SkeletonLine className="h-11 w-28 rounded-lg sm:h-9" />
          <SkeletonLine className="h-11 w-28 rounded-lg sm:h-9" />
        </div>
      </div>
      <div className="grid min-w-0 items-start gap-4 lg:grid-cols-[308px_minmax(0,1fr)] xl:min-h-0 xl:flex-1 xl:items-stretch">
        <div className="mofu-skeleton-panel overflow-hidden rounded-xl border border-edge/15 bg-panel xl:flex xl:h-full xl:min-h-0 xl:flex-col">
          <div className="flex items-center justify-between gap-3 border-b border-edge/15 px-4 py-3.5">
            <div>
              <SkeletonLine className="h-3 w-24" />
              <SkeletonLine className="mt-2 h-4 w-16" />
            </div>
            <SkeletonLine className="h-9 w-24 rounded-lg" />
          </div>
          <div className="flex min-h-0 snap-x overflow-x-auto lg:block lg:divide-y lg:divide-edge/10 lg:overflow-y-auto xl:flex-1">
            {Array.from({ length: 8 }).map((_, index) => (
              <div key={index} className="min-w-[240px] snap-start border-r border-edge/10 px-4 py-4 last:border-r-0 lg:min-w-0 lg:border-r-0">
                <div className="flex items-start gap-3">
                  <SkeletonLine className="mt-1 h-3 w-3 shrink-0 rounded-full" />
                  <div className="min-w-0 flex-1">
                    <SkeletonLine className="h-4 w-16" />
                    <SkeletonLine className="mt-2 h-3 w-36" />
                    <SkeletonLine className="mt-2 h-3 w-28" />
                  </div>
                </div>
              </div>
            ))}
          </div>
        </div>

        <div className="min-w-0 space-y-4 xl:flex xl:h-full xl:min-h-0 xl:flex-col xl:gap-4 xl:space-y-0">
          <div className="mofu-skeleton-panel shrink-0 overflow-hidden rounded-xl border border-edge/15 bg-panel">
            <div className="flex items-start justify-between gap-4 px-5 py-4">
              <div>
                <SkeletonLine className="h-3 w-24" />
                <SkeletonLine className="mt-3 h-7 w-20" />
                <SkeletonLine className="mt-3 h-3 w-64" />
              </div>
              <div className="hidden gap-2 sm:flex">
                <SkeletonLine className="h-10 w-28 rounded-lg" />
                <SkeletonLine className="h-10 w-32 rounded-lg" />
              </div>
            </div>
            <div className="flex items-center justify-between border-t border-edge/15 px-4 py-2.5">
              <SkeletonLine className="h-9 w-56 rounded-lg" />
              <SkeletonLine className="hidden h-3 w-24 sm:block" />
            </div>
          </div>

          <div className="mofu-skeleton-panel min-h-[420px] overflow-hidden rounded-xl border border-edge/15 bg-panel xl:min-h-0 xl:flex-1">
            <div className="flex items-center justify-between border-b border-edge/15 px-5 py-3">
              <div>
                <SkeletonLine className="h-2.5 w-24" />
                <SkeletonLine className="mt-2 h-4 w-20" />
              </div>
              <SkeletonLine className="h-3 w-16" />
            </div>
            <div className="space-y-3 p-4">
              <SkeletonLine className="h-16 w-full rounded-lg" />
              <SkeletonLine className="h-12 w-full rounded-lg" />
              {Array.from({ length: 6 }).map((_, index) => (
                <SkeletonLine key={index} className="h-9 w-full rounded-md" />
              ))}
            </div>
          </div>
        </div>
      </div>
    </section>
  );
}

function ScriptCenterSkeleton() {
  return (
    <section className="grid h-full min-h-0 overflow-hidden xl:grid-cols-[360px_minmax(0,1fr)]">
      <div className="border-r border-edge/15 p-3">
        <div className="space-y-3">
          {Array.from({ length: 6 }).map((_, index) => (
            <div key={index} className="mofu-skeleton-panel rounded-lg border border-edge/15 px-4 py-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0 flex-1">
                  <SkeletonLine className="h-4 w-28" />
                  <SkeletonLine className="mt-3 h-3 w-40" />
                </div>
                <SkeletonLine className="h-7 w-20 rounded-full" />
              </div>
              <SkeletonLine className="mt-5 h-3 w-24" />
            </div>
          ))}
        </div>
      </div>
      <div className="p-5">
        <div className="grid gap-3 md:grid-cols-2">
          <SkeletonLine className="h-11 w-full rounded-lg" />
          <SkeletonLine className="h-11 w-full rounded-lg" />
        </div>
        <div className="mofu-skeleton-panel mt-5 overflow-hidden rounded-xl border border-edge/15">
          <div className="flex items-center justify-between border-b border-edge/15 px-4 py-3">
            <SkeletonLine className="h-4 w-16" />
            <SkeletonLine className="h-4 w-10" />
          </div>
          <div className="mofu-skeleton-soft h-[560px] animate-pulse" />
        </div>
      </div>
    </section>
  );
}

function EmptyPanel({
  icon,
  title,
  description,
  action,
}: {
  icon: React.ReactNode;
  title: string;
  description: string;
  action?: React.ReactNode;
}) {
  return (
    <div className="flex flex-col items-center justify-center rounded-xl border border-dashed border-edge/20 bg-panel px-6 py-14 text-center">
      {icon}
      <h3 className="mt-4 text-lg font-medium text-ink/85">{title}</h3>
      <p className="mt-2 max-w-md text-sm leading-6 text-ink/50">{description}</p>
      {action ? <div className="mt-6">{action}</div> : null}
    </div>
  );
}

function BootstrapDispatchRecoveryCard({
  recovery,
}: {
  recovery: BootstrapDispatchRecovery;
}) {
  return (
    <article
      className="flex min-h-[220px] flex-col border border-warning/30 bg-panel"
      role="status"
      aria-live="polite"
    >
      <div className="flex items-start gap-3 p-4 md:p-5">
        <span
          className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-warning/25 bg-warning/10 text-warning-text"
          aria-hidden="true"
        >
          <CircleAlert className="h-4 w-4" />
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-base font-semibold text-ink">{recovery.displayName}</h3>
            <span className="inline-flex border border-warning/25 bg-warning/10 px-2 py-0.5 text-[10px] font-semibold text-warning-text">
              跟踪未保存
            </span>
          </div>
          <p className="mt-1 font-mono text-[11px] text-ink/35">{recovery.project}</p>
        </div>
      </div>

      <div className="flex-1 border-y border-warning/20 bg-warning/[0.035] px-4 py-4 md:px-5">
        <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">恢复提示</p>
        <p className="mt-2 text-sm font-medium leading-6 text-ink/70">
          GitHub Actions 已启动，但 Hachime 未能保存这次运行的跟踪记录。请不要重复创建该项目。
        </p>
        <p className="mt-1 font-mono text-xs text-warning-text">Run #{recovery.workflowRunId}</p>
      </div>

      <div className="flex items-center justify-end px-4 py-3 md:px-5">
        <a
          href={recovery.workflowUrl}
          target="_blank"
          rel="noreferrer"
          aria-label={`在 GitHub 查看 ${recovery.displayName} 创建运行 ${recovery.workflowRunId}`}
          className="mofu-btn-primary h-9 px-3"
        >
          在 GitHub 查看 <ArrowUpRight className="h-3.5 w-3.5" />
        </a>
      </div>
    </article>
  );
}

function BootstrapProjectPlaceholder({
  task,
  onOpenActivity,
}: {
  task: CiTask;
  onOpenActivity: (task: CiTask, opener: HTMLElement) => void;
}) {
  const state = normalizeCiTaskState(task);
  const active = isCiTaskActive(task);
  const failed = state === 'failure' || state === 'cancelled';
  const stopped = state === 'stale';
  const displayName = task.displayName || task.project;
  const repositoryUrl = buildCiTaskProjectRepositoryUrl(task);

  return (
    <article
      className={`flex min-h-[220px] flex-col border bg-panel ${
        failed ? 'border-danger/25' : stopped ? 'border-warning/25' : active ? 'border-edge/30' : 'border-edge/20'
      }`}
      role="status"
      aria-live="polite"
    >
      <div className="flex items-start gap-3 p-4 md:p-5">
        <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border ${
          failed
            ? 'border-danger/25 bg-danger/10 text-danger-text'
            : stopped
              ? 'border-warning/25 bg-warning/10 text-warning-text'
              : 'border-edge/20 bg-raised text-ink/65'
        }`} aria-hidden="true">
          {active ? (
            <Loader2 className="h-4 w-4 animate-spin" />
          ) : failed ? (
            <CircleAlert className="h-4 w-4" />
          ) : (
            <RefreshCw className="h-4 w-4" />
          )}
        </span>
        <div className="min-w-0 flex-1">
          <div className="flex flex-wrap items-center gap-2">
            <h3 className="truncate text-base font-semibold text-ink">{displayName}</h3>
            <span className={`inline-flex border px-2 py-0.5 text-[10px] font-semibold ${
              failed
                ? 'border-danger/25 bg-danger/10 text-danger-text'
                : stopped
                  ? 'border-warning/25 bg-warning/10 text-warning-text'
                  : active
                  ? 'border-ink bg-ink text-canvas'
                  : 'border-edge/20 bg-raised text-ink/60'
            }`}>
              {failed ? '创建失败' : stopped ? '停止跟踪' : active ? '正在创建' : '正在同步'}
            </span>
          </div>
          <p className="mt-1 font-mono text-[11px] text-ink/35">{task.project}</p>
        </div>
      </div>

      <div className={`flex-1 border-y px-4 py-4 md:px-5 ${
        failed ? 'border-danger/15 bg-danger/[0.035]' : stopped ? 'border-warning/15 bg-warning/[0.035]' : 'border-edge/15 bg-ink/[0.02]'
      }`}>
        <p className="text-[10px] font-semibold uppercase tracking-[0.16em] text-ink/35">当前进度</p>
        <p className={`mt-2 text-sm font-medium leading-6 ${failed ? 'text-danger-text' : stopped ? 'text-warning-text' : 'text-ink/65'}`}>
          {getCiTaskMessage(task)}
        </p>
        <p className="mt-1 text-xs text-ink/35">Run #{task.workflowRunId}</p>
      </div>

      <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 md:px-5">
        {repositoryUrl ? (
          <a
            href={repositoryUrl}
            target="_blank"
            rel="noreferrer"
            aria-label={`打开 ${displayName} 仓库`}
            className="inline-flex min-h-10 items-center gap-1.5 text-xs font-medium text-ink/45 transition hover:text-ink"
          >
            仓库 <ArrowUpRight className="h-3.5 w-3.5" />
          </a>
        ) : <span />}
        <div className="flex items-center gap-2">
          <a
            href={task.workflowUrl}
            target="_blank"
            rel="noreferrer"
            aria-label={`在 GitHub 查看 ${displayName} 创建进度`}
            className="mofu-btn-ghost h-9 w-9 p-0"
          >
            <ArrowUpRight className="h-4 w-4" />
          </a>
          <button
            type="button"
            onClick={(event) => onOpenActivity(task, event.currentTarget)}
            className="mofu-btn-primary h-9 px-3"
          >
            查看步骤
          </button>
        </div>
      </div>
    </article>
  );
}

function InlineErrorText({
  children,
}: {
  children: React.ReactNode;
}) {
  return (
    <p className="mt-2 max-w-2xl text-xs leading-6 text-danger-text">
      {children}
    </p>
  );
}

function formatDate(value: string | null | undefined) {
  if (!value) {
    return '-';
  }

  return new Intl.DateTimeFormat(locale(), {
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  }).format(new Date(value));
}

function buildProjectDomain(project: string | null | undefined) {
  if (!project || !RELEASE_ROOT_DOMAIN) {
    return null;
  }

  return `${project}.${RELEASE_ROOT_DOMAIN}`;
}

function buildDomainUrl(domain: string | null | undefined) {
  if (!domain) {
    return null;
  }

  return `https://${domain}`;
}

function normalizeRepositoryUrl(value: string | null | undefined) {
  const normalized = normalizeOptionalText(value);
  if (!normalized) {
    return null;
  }

  if (normalized.startsWith('git@github.com:')) {
    return `https://github.com/${normalized.slice('git@github.com:'.length).replace(/\.git$/, '')}`;
  }

  if (normalized.startsWith('git+https://github.com/')) {
    return normalized.replace(/^git\+/, '').replace(/\.git$/, '');
  }

  if (normalized.startsWith('https://github.com/')) {
    return normalized.replace(/\.git$/, '');
  }

  if (/^[^/\s]+\/[^/\s]+$/.test(normalized)) {
    return `https://github.com/${normalized}`;
  }

  return null;
}

function buildDefaultProjectRepositoryUrl(project: string | null | undefined) {
  const normalizedProject = normalizeOptionalText(project);
  if (!normalizedProject || !GITHUB_ORG) {
    return null;
  }

  return `https://github.com/${GITHUB_ORG}/${normalizedProject}`;
}

function buildProjectRepositoryUrl(project: string | null | undefined, buildInfo?: Record<string, unknown> | null) {
  if (buildInfo?.deploySource === 'cli' || buildInfo?.deploySource === 'console') {
    return null;
  }
  const repositoryUrl =
    normalizeRepositoryUrl(
      pickBuildInfoText(buildInfo, ['repositoryUrl', 'repository', 'repo', 'source', 'origin']),
    ) || buildDefaultProjectRepositoryUrl(project);

  return repositoryUrl;
}

function buildCiTaskProjectRepositoryUrl(task: Pick<CiTask, 'kind' | 'project' | 'repository'>) {
  const workflowRepositoryUrl = normalizeRepositoryUrl(task.repository);
  if (task.kind !== 'bootstrap') return workflowRepositoryUrl;

  if (workflowRepositoryUrl) {
    try {
      const [, owner] = new URL(workflowRepositoryUrl).pathname.split('/');
      if (owner) return `https://github.com/${owner}/${task.project}`;
    } catch {
      // Fall back to the configured organization below.
    }
  }

  return buildDefaultProjectRepositoryUrl(task.project);
}

function buildRepositoryActionsUrl(project: string | null | undefined, buildInfo?: Record<string, unknown> | null) {
  const repositoryUrl = buildProjectRepositoryUrl(project, buildInfo);
  if (!repositoryUrl) {
    return null;
  }

  return `${repositoryUrl}/actions`;
}

function normalizeOptionalText(value: string | null | undefined) {
  const normalized = value?.trim();
  return normalized || null;
}

function selectNewestReleaseVersion(builds: readonly ReleaseBuild[]) {
  const newestBuild = [...builds].sort((left, right) => {
    const leftTime = Date.parse(left.createdAt);
    const rightTime = Date.parse(right.createdAt);
    const normalizedLeftTime = Number.isNaN(leftTime) ? 0 : leftTime;
    const normalizedRightTime = Number.isNaN(rightTime) ? 0 : rightTime;
    return normalizedRightTime - normalizedLeftTime ||
      right.version - left.version ||
      right.id - left.id;
  })[0];

  return newestBuild?.version ?? null;
}

function pickBuildInfoText(
  buildInfo: Record<string, unknown> | null | undefined,
  keys: string[],
) {
  if (!buildInfo) {
    return null;
  }

  for (const key of keys) {
    const value = buildInfo[key];
    if (typeof value === 'string' && value.trim()) {
      return value.trim();
    }

    if (typeof value === 'number' && Number.isFinite(value)) {
      return String(value);
    }
  }

  return null;
}

export default App;

function isScriptPath(path: string) { return path === '/scripts' || path.startsWith('/scripts/'); }
