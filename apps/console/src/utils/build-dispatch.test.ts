import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  BUILD_DISPATCH_FEEDBACK_STORAGE_KEY,
  BUILD_DISPATCH_POLL_TIMEOUT_MS,
  clearObservedBuildDispatchFeedback,
  getBuildDispatchPollingTimeLeft,
  hasBuildForWorkflowRun,
  hasBuildDispatchPollingTimedOut,
  isBuildDispatchRetryAllowed,
  loadBuildDispatchFeedback,
  saveBuildDispatchFeedback,
} from './build-dispatch';

class MemoryStorage implements Pick<Storage, 'getItem' | 'setItem' | 'removeItem'> {
  private readonly values = new Map<string, string>();

  getItem(key: string) {
    return this.values.get(key) ?? null;
  }

  setItem(key: string, value: string) {
    this.values.set(key, value);
  }

  removeItem(key: string) {
    this.values.delete(key);
  }
}

const feedback = {
  project: 'mofu',
  workflowUrl: 'https://github.com/acme-labs/mofu/actions/runs/101',
  workflowRunId: 101,
  requestedAt: Date.parse('2026-08-22T00:00:00.000Z'),
  timedOut: false,
  correlationUnknown: false,
} as const;

describe('build dispatch polling deadline', () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it('keeps polling before 45 seconds and stops exactly at the deadline', () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-08-22T00:00:00.000Z'));
    const requestedAt = Date.now();

    vi.advanceTimersByTime(BUILD_DISPATCH_POLL_TIMEOUT_MS - 1);
    expect(getBuildDispatchPollingTimeLeft(requestedAt)).toBe(1);
    expect(hasBuildDispatchPollingTimedOut(requestedAt)).toBe(false);

    vi.advanceTimersByTime(1);
    expect(getBuildDispatchPollingTimeLeft(requestedAt)).toBe(0);
    expect(hasBuildDispatchPollingTimedOut(requestedAt)).toBe(true);
  });
});

describe('build dispatch record detection', () => {
  it('never counts a GitLab upload as a GitHub Actions run', () => {
    expect(hasBuildForWorkflowRun([
      { buildInfo: { deploySource: 'gitlab', github: { runId: '101' } } },
    ], 101)).toBe(false);
  });

  it('matches the exact GitHub run instead of any later version', () => {
    const builds = [
      { buildInfo: { github: { runId: '100' } } },
      { buildInfo: { github: { runId: '101' } } },
    ];
    expect(hasBuildForWorkflowRun(builds, 101)).toBe(true);
    expect(hasBuildForWorkflowRun(builds, 102)).toBe(false);
  });

  it('only clears persisted feedback after observing the exact workflow run', () => {
    const current = { mofu: feedback };
    const unrelatedBuilds = [{ buildInfo: { github: { runId: '100' } } }];
    const matchingBuilds = [{ buildInfo: { github: { runId: '101' } } }];

    expect(clearObservedBuildDispatchFeedback(current, 'mofu', unrelatedBuilds)).toBe(current);
    expect(clearObservedBuildDispatchFeedback(current, 'mofu', matchingBuilds)).toEqual({});
  });
});

describe('build dispatch feedback persistence', () => {
  it('round-trips unresolved feedback per project in session storage', () => {
    const storage = new MemoryStorage();

    expect(saveBuildDispatchFeedback({ mofu: feedback }, storage)).toBe(true);
    expect(loadBuildDispatchFeedback(storage)).toEqual({ mofu: feedback });
  });

  it('persists a task-tracking failure and never allows it to be re-dispatched', () => {
    const storage = new MemoryStorage();
    const persistenceFailure = {
      ...feedback,
      trackingPersistenceFailed: true,
    };

    expect(saveBuildDispatchFeedback({ mofu: persistenceFailure }, storage)).toBe(true);
    expect(loadBuildDispatchFeedback(storage)).toEqual({ mofu: persistenceFailure });
    expect(isBuildDispatchRetryAllowed(persistenceFailure)).toBe(false);
    expect(isBuildDispatchRetryAllowed({ ...feedback, timedOut: true })).toBe(true);
  });

  it('keeps valid entries while rejecting incompatible or unsafe stored data', () => {
    const storage = new MemoryStorage();
    storage.setItem(BUILD_DISPATCH_FEEDBACK_STORAGE_KEY, JSON.stringify({
      version: 1,
      feedbackByProject: {
        mofu: feedback,
        unsafe: {
          ...feedback,
          project: 'unsafe',
          workflowUrl: 'javascript:alert(1)',
        },
        mismatched: feedback,
        invalidRun: {
          ...feedback,
          project: 'invalidRun',
          workflowRunId: -1,
        },
        mismatchedRunUrl: {
          ...feedback,
          project: 'mismatchedRunUrl',
          workflowUrl: 'https://github.com/acme-labs/mofu/actions/runs/102',
        },
      },
    }));

    expect(loadBuildDispatchFeedback(storage)).toEqual({ mofu: feedback });

    storage.setItem(BUILD_DISPATCH_FEEDBACK_STORAGE_KEY, '{not-json');
    expect(loadBuildDispatchFeedback(storage)).toEqual({});

    storage.setItem(BUILD_DISPATCH_FEEDBACK_STORAGE_KEY, JSON.stringify({
      version: 2,
      feedbackByProject: { mofu: feedback },
    }));
    expect(loadBuildDispatchFeedback(storage)).toEqual({});
  });

  it('removes the storage item once no unresolved dispatch remains', () => {
    const storage = new MemoryStorage();
    saveBuildDispatchFeedback({ mofu: feedback }, storage);

    expect(saveBuildDispatchFeedback({}, storage)).toBe(true);
    expect(storage.getItem(BUILD_DISPATCH_FEEDBACK_STORAGE_KEY)).toBeNull();
  });
});
