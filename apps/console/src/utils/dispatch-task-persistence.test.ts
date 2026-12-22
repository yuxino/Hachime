import { describe, expect, it } from 'vitest';
import {
  isExactGitHubActionsRunUrl,
  parseDispatchTaskPersistenceFailure,
} from './dispatch-task-persistence';

const failureData = {
  errorCode: 'DISPATCH_TASK_PERSISTENCE_FAILED',
  retryable: false,
  dispatchStatus: 'accepted',
  workflowRunId: '991',
  workflowUrl: 'https://github.com/acme-labs/mofu/actions/runs/991',
} as const;

describe('dispatch task persistence failure parsing', () => {
  it('returns the exact, safe GitHub run context', () => {
    expect(parseDispatchTaskPersistenceFailure(failureData)).toEqual({
      workflowRunId: 991,
      workflowUrl: failureData.workflowUrl,
    });
    expect(isExactGitHubActionsRunUrl(failureData.workflowUrl, 991)).toBe(true);
  });

  it.each([
    { workflowUrl: 'https://token@github.com/acme-labs/mofu/actions/runs/991' },
    { workflowUrl: 'https://github.com.evil.test/acme-labs/mofu/actions/runs/991' },
    { workflowUrl: 'https://github.com/acme-labs/mofu/actions/runs/991?token=secret' },
    { workflowUrl: 'https://github.com/acme-labs/mofu/actions/runs/991#secret' },
    { workflowUrl: 'https://github.com/acme-labs/mofu/actions/runs/991/job/4' },
    { workflowUrl: 'https://github.com/acme-labs/mofu/actions/runs/992' },
    { workflowUrl: 'javascript:alert(1)' },
    { workflowRunId: '0991' },
    { workflowRunId: '9007199254740992' },
    { workflowRunId: '-1' },
    { retryable: true },
    { dispatchStatus: 'unknown' },
  ])('rejects unsafe or internally inconsistent data: %o', (override) => {
    expect(parseDispatchTaskPersistenceFailure({ ...failureData, ...override })).toBeNull();
  });
});
