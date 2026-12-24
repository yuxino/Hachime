import { isExactGitHubActionsRunUrl } from './dispatch-task-persistence';

export const BUILD_DISPATCH_POLL_TIMEOUT_MS = 45_000;
export const BUILD_DISPATCH_FEEDBACK_STORAGE_KEY = 'mofu.build-dispatch-feedback.v1';

const BUILD_DISPATCH_FEEDBACK_STORAGE_VERSION = 1;
const MAX_STORED_FEEDBACK_LENGTH = 100_000;
const MAX_STORED_PROJECTS = 32;

type SessionStorage = Pick<Storage, 'getItem' | 'setItem' | 'removeItem'>;

export type BuildDispatchFeedback = {
  project: string;
  workflowUrl: string;
  workflowRunId: number | null;
  requestedAt: number;
  timedOut: boolean;
  correlationUnknown: boolean;
  trackingPersistenceFailed?: boolean;
};

export type BuildDispatchFeedbackByProject = Record<string, BuildDispatchFeedback>;

type BuildWithGitHubContext = {
  buildInfo?: Record<string, unknown> | null;
};

export function getBuildDispatchPollingTimeLeft(requestedAt: number, now = Date.now()) {
  return Math.max(0, BUILD_DISPATCH_POLL_TIMEOUT_MS - (now - requestedAt));
}

export function hasBuildDispatchPollingTimedOut(requestedAt: number, now = Date.now()) {
  return getBuildDispatchPollingTimeLeft(requestedAt, now) === 0;
}

export function isBuildDispatchRetryAllowed(feedback: BuildDispatchFeedback) {
  return feedback.trackingPersistenceFailed !== true;
}

export function hasBuildForWorkflowRun(
  builds: ReadonlyArray<BuildWithGitHubContext>,
  workflowRunId: number,
) {
  return builds.some((build) => {
    if (build.buildInfo?.deploySource === 'gitlab') return false;
    const github = build.buildInfo?.github;
    if (!github || typeof github !== 'object') return false;
    const buildRunId = Reflect.get(github, 'runId');
    return (typeof buildRunId === 'string' || typeof buildRunId === 'number') &&
      String(buildRunId) === String(workflowRunId);
  });
}

export function getBuildDispatchFeedback(
  feedbackByProject: BuildDispatchFeedbackByProject,
  project: string,
) {
  return Object.prototype.hasOwnProperty.call(feedbackByProject, project)
    ? feedbackByProject[project] ?? null
    : null;
}

export function clearObservedBuildDispatchFeedback(
  feedbackByProject: BuildDispatchFeedbackByProject,
  project: string,
  builds: ReadonlyArray<BuildWithGitHubContext>,
) {
  const feedback = getBuildDispatchFeedback(feedbackByProject, project);
  if (
    feedback?.workflowRunId == null ||
    !hasBuildForWorkflowRun(builds, feedback.workflowRunId)
  ) {
    return feedbackByProject;
  }

  const remaining = { ...feedbackByProject };
  delete remaining[project];
  return remaining;
}

export function loadBuildDispatchFeedback(
  storage?: SessionStorage,
): BuildDispatchFeedbackByProject {
  const sessionStorage = getSessionStorage(storage);
  if (!sessionStorage) return {};

  try {
    const raw = sessionStorage.getItem(BUILD_DISPATCH_FEEDBACK_STORAGE_KEY);
    if (!raw || raw.length > MAX_STORED_FEEDBACK_LENGTH) return {};

    const payload = JSON.parse(raw) as unknown;
    if (!isRecord(payload) || payload.version !== BUILD_DISPATCH_FEEDBACK_STORAGE_VERSION) {
      return {};
    }

    return normalizeFeedbackByProject(payload.feedbackByProject);
  } catch {
    return {};
  }
}

export function saveBuildDispatchFeedback(
  feedbackByProject: BuildDispatchFeedbackByProject,
  storage?: SessionStorage,
) {
  const sessionStorage = getSessionStorage(storage);
  if (!sessionStorage) return false;

  try {
    const normalized = normalizeFeedbackByProject(feedbackByProject);
    if (Object.keys(normalized).length === 0) {
      sessionStorage.removeItem(BUILD_DISPATCH_FEEDBACK_STORAGE_KEY);
      return true;
    }

    sessionStorage.setItem(BUILD_DISPATCH_FEEDBACK_STORAGE_KEY, JSON.stringify({
      version: BUILD_DISPATCH_FEEDBACK_STORAGE_VERSION,
      feedbackByProject: normalized,
    }));
    return true;
  } catch {
    return false;
  }
}

function getSessionStorage(storage?: SessionStorage): SessionStorage | null {
  if (storage) return storage;
  if (typeof window === 'undefined') return null;

  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

function normalizeFeedbackByProject(value: unknown): BuildDispatchFeedbackByProject {
  if (!isRecord(value)) return {};

  const normalized: BuildDispatchFeedbackByProject = Object.create(null) as BuildDispatchFeedbackByProject;
  for (const [project, feedback] of Object.entries(value).slice(0, MAX_STORED_PROJECTS)) {
    if (!isValidProject(project) || !isBuildDispatchFeedback(feedback, project)) continue;
    Object.defineProperty(normalized, project, {
      configurable: true,
      enumerable: true,
      writable: true,
      value: {
        project: feedback.project,
        workflowUrl: feedback.workflowUrl,
        workflowRunId: feedback.workflowRunId,
        requestedAt: feedback.requestedAt,
        timedOut: feedback.timedOut,
        correlationUnknown: feedback.correlationUnknown,
        ...(feedback.trackingPersistenceFailed === true
          ? { trackingPersistenceFailed: true }
          : {}),
      },
    });
  }
  return normalized;
}

function isBuildDispatchFeedback(value: unknown, project: string): value is BuildDispatchFeedback {
  if (!isRecord(value) || value.project !== project) return false;
  if (!isSafeGitHubUrl(value.workflowUrl)) return false;
  if (!Number.isSafeInteger(value.requestedAt) || Number(value.requestedAt) <= 0) return false;
  if (typeof value.timedOut !== 'boolean' || typeof value.correlationUnknown !== 'boolean') return false;
  if (
    value.trackingPersistenceFailed !== undefined &&
    typeof value.trackingPersistenceFailed !== 'boolean'
  ) {
    return false;
  }

  if (value.correlationUnknown) {
    return value.workflowRunId === null && value.timedOut && !value.trackingPersistenceFailed;
  }

  return typeof value.workflowRunId === 'number' &&
    Number.isSafeInteger(value.workflowRunId) &&
    value.workflowRunId > 0 &&
    isExactGitHubActionsRunUrl(value.workflowUrl, value.workflowRunId);
}

function isValidProject(project: string) {
  return project.length > 0 && project.length <= 100 && /^[A-Za-z0-9._-]+$/.test(project);
}

function isSafeGitHubUrl(value: unknown) {
  if (typeof value !== 'string' || value.length > 2_048) return false;

  try {
    const url = new URL(value);
    return url.origin === 'https://github.com' && !url.username && !url.password;
  } catch {
    return false;
  }
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
