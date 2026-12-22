export type WorkflowDispatchRunDetails = {
  workflow_run_id?: unknown;
  run_url?: unknown;
  html_url?: unknown;
};

const DISPATCH_CORRELATION_ERROR_CODE = 'DISPATCH_CORRELATION_UNKNOWN';

type DispatchErrorDetails = {
  errorCode: string;
  retryable: false;
  dispatchStatus: 'accepted_or_unknown' | 'accepted';
  workflowRunId?: string;
  workflowUrl?: string;
};

export class DispatchCorrelationError extends Error {
  readonly statusCode = 409;
  readonly details: DispatchErrorDetails;

  constructor(
    message = 'GitHub 已接收构建派发，但未返回可关联的 Run ID；请先到 Actions 检查，不要直接重试',
    details: DispatchErrorDetails = {
      errorCode: DISPATCH_CORRELATION_ERROR_CODE,
      retryable: false,
      dispatchStatus: 'accepted_or_unknown',
    },
  ) {
    super(message);
    this.name = 'DispatchCorrelationError';
    this.details = details;
  }
}

export class DispatchTaskPersistenceError extends DispatchCorrelationError {
  constructor(run: { workflowRunId: number; workflowUrl: string }) {
    super(
      'GitHub 已接受派发，但任务进度保存失败；请打开此次 Actions Run 查看状态，不要重新派发',
      {
        errorCode: 'DISPATCH_TASK_PERSISTENCE_FAILED',
        retryable: false,
        dispatchStatus: 'accepted',
        workflowRunId: String(run.workflowRunId),
        workflowUrl: run.workflowUrl,
      },
    );
    this.name = 'DispatchTaskPersistenceError';
  }
}

export function validateWorkflowDispatchRunDetails(
  value: WorkflowDispatchRunDetails | null,
  owner: string,
  project: string,
) {
  const workflowRunId = value?.workflow_run_id;
  if (typeof workflowRunId !== 'number' || !Number.isSafeInteger(workflowRunId) || workflowRunId <= 0) {
    throw new DispatchCorrelationError();
  }

  const expectedUrl = `https://github.com/${owner}/${project}/actions/runs/${workflowRunId}`;
  if (value?.html_url !== expectedUrl) {
    throw new DispatchCorrelationError('GitHub 已接收构建派发，但返回的 Run URL 与当前项目不匹配；请先到 Actions 检查，不要直接重试');
  }

  return {
    workflowRunId,
    workflowUrl: expectedUrl,
  };
}
