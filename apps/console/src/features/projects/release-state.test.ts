import { describe, expect, it } from 'vitest';
import type { ProjectOverview, ReleaseBuild, RuntimeConfig } from '../../types';
import type { BuildDispatchFeedback } from '../../utils/build-dispatch';
import { projectNeedsAttention } from '../../utils/project-list-state';
import { deriveProjectReleaseState } from './release-state';

const NOW = '2026-08-23T10:00:00.000Z';

function build(
  version: number,
  status: ReleaseBuild['status'],
  overrides: Partial<ReleaseBuild> = {},
): ReleaseBuild {
  return {
    id: version,
    project: 'mofu',
    version,
    status,
    createdAt: new Date(Date.parse(NOW) - (20 - version) * 60_000).toISOString(),
    activatedAt: status === 'active' ? NOW : null,
    isCurrent: status === 'active',
    ...overrides,
  };
}

function overview(overrides: Partial<ProjectOverview> = {}): ProjectOverview {
  return {
    project: 'mofu',
    displayName: 'Hachime',
    description: null,
    routingMode: 'history',
    indexFile: 'index.html',
    accessPolicy: 'public',
    liveDomain: 'hachime.example.com',
    liveUrl: 'https://hachime.example.com',
    iconUrl: null,
    currentVersion: null,
    currentVersionDomain: null,
    currentVersionUrl: null,
    currentStatus: null,
    lastBuildVersion: null,
    lastBuildStatus: null,
    lastBuildAt: null,
    ...overrides,
  };
}

function runtime(version: number, overrides: Partial<RuntimeConfig> = {}): RuntimeConfig {
  return {
    project: 'mofu',
    version,
    status: 'active',
    indexUrl: 'https://hachime.example.com/index.html',
    activatedAt: NOW,
    ...overrides,
  };
}

function feedback(overrides: Partial<BuildDispatchFeedback> = {}): BuildDispatchFeedback {
  return {
    project: 'mofu',
    workflowUrl: 'https://github.com/acme-labs/mofu/actions/runs/101',
    workflowRunId: 101,
    requestedAt: Date.parse(NOW),
    timedOut: false,
    correlationUnknown: false,
    ...overrides,
  };
}

describe('deriveProjectReleaseState', () => {
  it('keeps an old activated build out of the pending queue after rollback', () => {
    const current = overview({
      currentVersion: 1, currentStatus: 'active', lastBuildVersion: 2,
      lastBuildStatus: 'uploaded', lastBuildActivatedAt: NOW,
    });
    expect(projectNeedsAttention(current)).toBe(false);
    expect(projectNeedsAttention({ ...current, lastBuildActivatedAt: null })).toBe(true);
    expect(deriveProjectReleaseState({
      overview: current, runtime: runtime(1), builds: [build(2, 'uploaded', { activatedAt: NOW }), build(1, 'active')],
    }).kind).toBe('stable');
  });

  it('returns an empty first-release task when no production or builds exist', () => {
    const state = deriveProjectReleaseState({
      overview: overview(),
      runtime: null,
      builds: [],
    });

    expect(state.kind).toBe('empty');
    expect(state.productionConsistency).toBe('missing');
    expect(state.nextAction).toMatchObject({
      kind: 'dispatch',
      label: '构建首个版本',
    });
    expect(state.canDispatch).toBe(true);
  });

  it('treats an unresolved dispatch as waiting for a version record', () => {
    const current = build(12, 'active');
    const state = deriveProjectReleaseState({
      overview: overview({ currentVersion: 12, currentStatus: 'active' }),
      runtime: runtime(12),
      builds: [current],
      dispatchFeedback: feedback(),
    });

    expect(state.kind).toBe('awaiting-record');
    expect(state.productionVersion).toBe(12);
    expect(state.productionProtected).toBe(true);
    expect(state.canDispatch).toBe(false);
    expect(state.nextAction.kind).toBe('open-workflow');
  });

  it.each([
    feedback({ timedOut: true }),
    feedback({ workflowRunId: null, timedOut: true, correlationUnknown: true }),
  ])('keeps timed-out or uncorrelated dispatches uncertain instead of failed', (dispatchFeedback) => {
    const state = deriveProjectReleaseState({
      overview: overview(),
      runtime: null,
      builds: [],
      dispatchFeedback,
    });

    expect(state.kind).toBe('dispatch-uncertain');
    expect(state.description).toContain('不是构建失败');
    expect(state.canDispatch).toBe(false);
  });

  it('explains a GitHub dispatch whose Hachime tracking record could not be saved', () => {
    const state = deriveProjectReleaseState({
      overview: overview(),
      runtime: null,
      builds: [],
      dispatchFeedback: feedback({ trackingPersistenceFailed: true }),
    });

    expect(state.kind).toBe('dispatch-uncertain');
    expect(state.title).toBe('GitHub 已启动构建');
    expect(state.description).toContain('Hachime 未能保存');
    expect(state.description).toContain('请勿重复发起');
    expect(state.canDispatch).toBe(false);
    expect(state.nextAction).toMatchObject({
      kind: 'open-workflow',
      label: '在 GitHub 查看',
    });
  });

  it('disables the build entry while an active release CI task has not produced a build record', () => {
    const state = deriveProjectReleaseState({
      overview: overview({ currentVersion: 12, currentStatus: 'active' }),
      runtime: runtime(12),
      builds: [build(12, 'active')],
      hasActiveReleaseTask: true,
    });

    expect(state.kind).toBe('building');
    expect(state.title).toBe('构建任务正在执行');
    expect(state.canDispatch).toBe(false);
    expect(state.nextAction).toMatchObject({
      kind: 'dispatch',
      label: '正在执行',
    });
  });

  it('shows a pending build as the task while preserving the current production version', () => {
    const state = deriveProjectReleaseState({
      overview: overview({ currentVersion: 12, currentStatus: 'active' }),
      runtime: runtime(12),
      builds: [build(12, 'active'), build(13, 'pending', { isCurrent: false })],
      dispatchFeedback: feedback(),
    });

    expect(state.kind).toBe('building');
    expect(state.latestDelivery?.version).toBe(13);
    expect(state.productionVersion).toBe(12);
    expect(state.description).toContain('线上仍为 v12');
    expect(state.nextAction.kind).toBe('open-workflow');
    expect(state.canDispatch).toBe(false);
  });

  it('reports multiple externally-created pending builds without choosing a fake percentage', () => {
    const state = deriveProjectReleaseState({
      overview: overview({ currentVersion: 12, currentStatus: 'active' }),
      runtime: runtime(12),
      builds: [
        build(12, 'active'),
        build(13, 'pending', { isCurrent: false }),
        build(14, 'pending', { isCurrent: false }),
      ],
    });

    expect(state.kind).toBe('building');
    expect(state.title).toBe('2 个版本正在构建');
    expect(state.pendingBuilds.map((item) => item.version)).toEqual([14, 13]);
  });

  it('keeps production explicit when the latest delivery failed', () => {
    const state = deriveProjectReleaseState({
      overview: overview({
        currentVersion: 12,
        currentStatus: 'active',
        lastBuildVersion: 13,
        lastBuildStatus: 'failed',
      }),
      runtime: runtime(12),
      builds: [
        build(12, 'active'),
        build(13, 'failed', { isCurrent: false, failureReason: 'bundle failed' }),
      ],
    });

    expect(state.kind).toBe('failed');
    expect(state.productionProtected).toBe(true);
    expect(state.description).toContain('线上仍为 v12');
    expect(state.nextAction).toMatchObject({
      kind: 'inspect-version',
      targetVersion: 13,
    });
  });

  it('does not claim production protection when a failed build has no current version', () => {
    const state = deriveProjectReleaseState({
      overview: overview({ lastBuildVersion: 1, lastBuildStatus: 'failed' }),
      runtime: null,
      builds: [build(1, 'failed', { isCurrent: false })],
    });

    expect(state.kind).toBe('failed');
    expect(state.productionProtected).toBe(false);
    expect(state.description).toContain('没有可确认的线上版本');
  });

  it('offers inspection for an uploaded version instead of pretending it is an automatic pipeline stage', () => {
    const state = deriveProjectReleaseState({
      overview: overview({
        currentVersion: 12,
        currentStatus: 'active',
        lastBuildVersion: 13,
        lastBuildStatus: 'uploaded',
      }),
      runtime: runtime(12),
      builds: [build(12, 'active'), build(13, 'uploaded', { isCurrent: false })],
    });

    expect(state.kind).toBe('ready');
    expect(state.nextAction).toMatchObject({
      kind: 'inspect-version',
      label: '检查 v13',
      targetVersion: 13,
    });
  });

  it('returns a stable build task when production sources agree', () => {
    const state = deriveProjectReleaseState({
      overview: overview({ currentVersion: 12, currentStatus: 'active' }),
      runtime: runtime(12),
      builds: [build(12, 'active')],
      dispatchFeedback: feedback({
        workflowRunId: 101,
      }),
    });

    // Once the exact run appears in buildInfo the saved dispatch is no longer blocking.
    const observed = deriveProjectReleaseState({
      overview: overview({ currentVersion: 12, currentStatus: 'active' }),
      runtime: runtime(12),
      builds: [
        build(12, 'active', {
          buildInfo: { github: { runId: 101 } },
        }),
      ],
      dispatchFeedback: feedback(),
    });

    expect(state.kind).toBe('awaiting-record');
    expect(observed.kind).toBe('stable');
    expect(observed.title).toBe('线上运行正常');
    expect(observed.productionConsistency).toBe('synced');
    expect(observed.nextAction.kind).toBe('dispatch');
  });

  it('infers production when only one authoritative source is available', () => {
    const state = deriveProjectReleaseState({
      overview: overview({ currentVersion: 12, currentStatus: 'active' }),
      runtime: null,
      builds: [],
    });

    expect(state.productionVersion).toBe(12);
    expect(state.productionConsistency).toBe('inferred');
    expect(state.kind).toBe('stable');
  });

  it('blocks publishing when a recorded production build is not active', () => {
    const state = deriveProjectReleaseState({
      overview: overview({ currentVersion: 12, currentStatus: 'active' }),
      runtime: runtime(12),
      builds: [build(12, 'uploaded', { isCurrent: false })],
    });

    expect(state.kind).toBe('out-of-sync');
    expect(state.productionConsistency).toBe('conflict');
  });

  it('blocks publishing when overview, runtime, or current markers disagree', () => {
    const state = deriveProjectReleaseState({
      overview: overview({ currentVersion: 12, currentStatus: 'active' }),
      runtime: runtime(11),
      builds: [
        build(11, 'uploaded', { isCurrent: false }),
        build(12, 'active'),
      ],
    });

    expect(state.kind).toBe('out-of-sync');
    expect(state.productionConsistency).toBe('conflict');
    expect(state.nextAction.kind).toBe('refresh');
    expect(state.canDispatch).toBe(false);
  });

  it('sorts builds explicitly before choosing the latest delivery and timeline', () => {
    const newest = build(7, 'failed', {
      isCurrent: false,
      createdAt: '2026-08-23T12:00:00.000Z',
    });
    const olderHigherVersion = build(99, 'uploaded', {
      isCurrent: false,
      createdAt: '2026-08-22T12:00:00.000Z',
    });
    const state = deriveProjectReleaseState({
      overview: overview({ lastBuildVersion: 99, lastBuildStatus: 'uploaded' }),
      runtime: null,
      builds: [olderHigherVersion, newest],
    });

    expect(state.orderedBuilds.map((item) => item.version)).toEqual([7, 99]);
    expect(state.latestDelivery?.version).toBe(7);
  });
});


describe('release policy wording', () => {
  it('describes the reserved preview even if the next release will go live immediately', () => {
    const state = deriveProjectReleaseState({ overview: null, runtime: null, buildMode: 'immediate',
      builds: [build(1, 'pending', { activationModeSnapshot: 'stage' })] });
    expect(state.description).toContain('候选版本');
    expect(state.description).not.toContain('自动上线');
  });

  it.each(['stable', 'empty', 'pending', 'active-task'] as const)('uses the confirmed policy in %s state', kind => {
    for (const mode of ['stage', 'immediate', null] as const) {
      const state = deriveProjectReleaseState({
        overview: kind === 'empty' ? null : overview({ currentVersion: 12, currentStatus: 'active' }),
        runtime: kind === 'empty' ? null : runtime(12),
        builds: kind === 'empty' ? [] : [build(12, 'active'), ...(kind === 'pending' ? [build(13, 'pending')] : [])],
        hasActiveReleaseTask: kind === 'active-task', buildMode: mode,
      });
      if (mode === 'stage') expect(state.description).toContain('候选版本，检查后需单独上线');
      if (mode === 'immediate') expect(state.description).toContain('构建成功后会自动上线');
      if (mode === null) {
        expect(state.description).toContain('发布策略尚未确认');
        expect(state.description + state.nextAction.description).not.toContain('成功后会自动');
      }
    }
  });
});
