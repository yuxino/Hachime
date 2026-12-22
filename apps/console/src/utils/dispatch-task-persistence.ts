const DISPATCH_TASK_PERSISTENCE_FAILED = 'DISPATCH_TASK_PERSISTENCE_FAILED';

type DispatchTaskPersistenceFailure = {
  workflowRunId: number;
  workflowUrl: string;
};

const MAX_GITHUB_URL_LENGTH = 2_048;
const EXACT_ACTIONS_RUN_PATH = /^\/[A-Za-z0-9](?:[A-Za-z0-9_.-]{0,99})\/[A-Za-z0-9_.-]+\/actions\/runs\/([1-9]\d*)$/;

export function parseDispatchTaskPersistenceFailure(
  value: unknown,
): DispatchTaskPersistenceFailure | null {
  if (!isRecord(value)) return null;
  if (
    value.errorCode !== DISPATCH_TASK_PERSISTENCE_FAILED ||
    value.retryable !== false ||
    value.dispatchStatus !== 'accepted'
  ) {
    return null;
  }

  const workflowRunId = parseSafeWorkflowRunId(value.workflowRunId);
  if (workflowRunId == null || !isExactGitHubActionsRunUrl(value.workflowUrl, workflowRunId)) {
    return null;
  }

  return {
    workflowRunId,
    workflowUrl: value.workflowUrl,
  };
}

export function isExactGitHubActionsRunUrl(
  value: unknown,
  expectedWorkflowRunId: string | number,
): value is string {
  const expectedRunId = parseSafeWorkflowRunId(String(expectedWorkflowRunId));
  if (
    expectedRunId == null ||
    typeof value !== 'string' ||
    value.length > MAX_GITHUB_URL_LENGTH ||
    !value.startsWith('https://github.com/')
  ) {
    return false;
  }

  try {
    const url = new URL(value);
    if (
      url.origin !== 'https://github.com' ||
      url.username ||
      url.password ||
      url.search ||
      url.hash
    ) {
      return false;
    }

    const match = url.pathname.match(EXACT_ACTIONS_RUN_PATH);
    return match != null && match[1] === String(expectedRunId);
  } catch {
    return false;
  }
}

function parseSafeWorkflowRunId(value: unknown) {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value)) return null;
  const workflowRunId = Number(value);
  return Number.isSafeInteger(workflowRunId) && workflowRunId > 0
    ? workflowRunId
    : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}
