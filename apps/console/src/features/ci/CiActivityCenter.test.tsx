// @vitest-environment jsdom

import { useState } from 'react';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { CiTask } from '../../types';
import { CiActivityCenter, CiExecutionPanel } from './CiActivityCenter';
import {
  getActiveReleaseCiTask,
  getCiTaskMessage,
  getCiTaskPollingInterval,
  isCiTaskActive,
  normalizeCiTaskState,
  selectCiTaskStep,
} from './ci-task';
import { selectStepLogLines } from './ci-log';

function task(overrides: Partial<CiTask> = {}): CiTask {
  return {
    id: 41,
    kind: 'bootstrap',
    project: 'whale',
    releaseId: null,
    version: null,
    displayName: 'Whale',
    repository: 'acme-labs/whale',
    workflowRunId: '991',
    workflowUrl: 'https://github.com/acme-labs/mofu-bootstrap/actions/runs/991',
    status: 'in_progress',
    conclusion: null,
    createdAt: '2026-08-25T01:00:00.000Z',
    runStartedAt: '2026-08-25T01:00:10.000Z',
    completedAt: null,
    jobs: [
      {
        id: '501',
        name: 'Create project',
        status: 'in_progress',
        conclusion: null,
        htmlUrl: 'https://github.com/acme-labs/mofu-bootstrap/actions/runs/991/job/501',
        steps: [
          {
            number: 1,
            name: '准备仓库',
            status: 'completed',
            conclusion: 'success',
            startedAt: '2026-08-25T01:00:10.000Z',
            completedAt: '2026-08-25T01:00:12.000Z',
          },
          {
            number: 2,
            name: '生成项目',
            status: 'in_progress',
            conclusion: null,
            startedAt: '2026-08-25T01:00:12.000Z',
            completedAt: null,
          },
          { number: 3, name: '首次发布', status: 'queued', conclusion: null },
        ],
      },
    ],
    ...overrides,
  };
}

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

describe('CI task state', () => {
  it('assigns timestamped GitHub lines to the matching Step and keeps original line numbers', () => {
    const steps = task().jobs[0].steps;
    const content = [
      '2026-08-25T01:00:10.000Z Checkout',
      'checkout continuation',
      '2026-08-25T01:00:12.000Z Run build',
      '2026-08-25T01:00:13.000Z Upload artifact',
    ].join('\n');

    expect(selectStepLogLines(content, steps[0], steps, 'github')).toEqual([
      { number: 1, text: '2026-08-25T01:00:10.000Z Checkout' },
      { number: 2, text: 'checkout continuation' },
    ]);
    expect(selectStepLogLines(content, steps[1], steps, 'github')).toEqual([
      { number: 3, text: '2026-08-25T01:00:12.000Z Run build' },
      { number: 4, text: '2026-08-25T01:00:13.000Z Upload artifact' },
    ]);
  });

  it('normalizes active and terminal GitHub states without inventing progress', () => {
    expect(normalizeCiTaskState(task({ status: 'queued' }))).toBe('queued');
    expect(normalizeCiTaskState(task())).toBe('in_progress');
    expect(normalizeCiTaskState(task({ status: 'completed', conclusion: 'success' }))).toBe('success');
    expect(normalizeCiTaskState(task({ status: 'completed', conclusion: 'failure' }))).toBe('failure');
    expect(normalizeCiTaskState(task({ status: 'completed', conclusion: 'cancelled' }))).toBe('cancelled');
    expect(normalizeCiTaskState(task({ status: 'unknown' }))).toBe('unknown');
    expect(normalizeCiTaskState(task({ status: 'unknown', conclusion: 'stale' }))).toBe('stale');
    expect(isCiTaskActive(task({ status: 'unknown' }))).toBe(true);
    expect(isCiTaskActive(task({ status: 'unknown', conclusion: 'stale' }))).toBe(false);
    expect(isCiTaskActive(task({ status: 'completed', conclusion: 'success' }))).toBe(false);
    expect(getCiTaskPollingInterval([task()])).toBe(4000);
    expect(getCiTaskPollingInterval([
      task({ status: 'completed', conclusion: 'success' }),
      task({ id: 42, status: 'completed', conclusion: 'failure' }),
      task({ id: 43, status: 'unknown', conclusion: 'stale' }),
    ])).toBe(false);
    expect(getCiTaskMessage(task({ status: 'unknown', conclusion: 'stale' }))).toContain('已停止自动跟踪');
  });

  it('selects the running step and preserves the failed step at a terminal state', () => {
    expect(selectCiTaskStep(task())?.step.name).toBe('生成项目');

    const failed = task({
      status: 'completed',
      conclusion: 'failure',
      jobs: [{
        id: '501',
        name: 'Create project',
        status: 'completed',
        conclusion: 'failure',
        htmlUrl: 'https://github.com/acme-labs/mofu-bootstrap/actions/runs/991/job/501',
        steps: [
          { number: 1, name: '准备仓库', status: 'completed', conclusion: 'success' },
          { number: 2, name: '首次发布', status: 'completed', conclusion: 'failure' },
        ],
      }],
    });

    expect(selectCiTaskStep(failed)?.step.name).toBe('首次发布');
    expect(getCiTaskMessage(failed)).toContain('首次发布');
    expect(getCiTaskMessage(failed)).toContain('失败');
  });

  it('uses distinct success copy for project creation and release builds', () => {
    expect(getCiTaskMessage(task({ status: 'completed', conclusion: 'success' }))).toBe(
      '项目创建流程已完成',
    );
    expect(getCiTaskMessage(task({
      kind: 'release',
      status: 'completed',
      conclusion: 'success',
    }))).toBe('构建已完成');
  });

  it('only finds active release work for the selected project', () => {
    const activeRelease = task({ kind: 'release', project: 'mofu' });
    const staleRelease = task({
      id: 42,
      kind: 'release',
      project: 'mofu',
      status: 'unknown',
      conclusion: 'stale',
    });
    const completedRelease = task({
      id: 43,
      kind: 'release',
      project: 'mofu',
      status: 'completed',
      conclusion: 'success',
    });

    expect(getActiveReleaseCiTask([staleRelease, completedRelease, activeRelease], 'mofu')).toBe(activeRelease);
    expect(getActiveReleaseCiTask([staleRelease, completedRelease], 'mofu')).toBeNull();
    expect(getActiveReleaseCiTask([task({ kind: 'release', project: 'whale' })], 'mofu')).toBeNull();
    expect(getActiveReleaseCiTask([task({ kind: 'bootstrap', project: 'mofu' })], 'mofu')).toBeNull();
  });
});

function ActivityHarness({
  tasks,
  target,
}: {
  tasks: CiTask[];
  target?: Parameters<typeof CiActivityCenter>[0]['target'];
}) {
  const [open, setOpen] = useState(false);
  return (
    <CiActivityCenter
      tasks={tasks}
      target={target}
      open={open}
      onOpenChange={setOpen}
      onRefresh={vi.fn()}
    />
  );
}

describe('CiActivityCenter', () => {
  it('updates elapsed time only while a visible CI task is active', () => {
    const setIntervalSpy = vi.spyOn(window, 'setInterval');
    const clearIntervalSpy = vi.spyOn(window, 'clearInterval');
    const elapsedIntervalCount = () => setIntervalSpy.mock.calls.filter(
      ([, delay]) => delay === 1_000,
    ).length;
    const completedTask = task({ status: 'completed', conclusion: 'success' });
    const commonCenterProps = {
      onOpenChange: vi.fn(),
      onRefresh: vi.fn(),
      open: true,
    };
    const { rerender } = render(
      <CiActivityCenter {...commonCenterProps} tasks={[completedTask]} />,
    );

    expect(elapsedIntervalCount()).toBe(0);

    rerender(<CiActivityCenter {...commonCenterProps} tasks={[task()]} />);
    expect(elapsedIntervalCount()).toBe(1);

    rerender(<CiActivityCenter {...commonCenterProps} tasks={[completedTask]} />);
    expect(clearIntervalSpy).toHaveBeenCalled();

    cleanup();
    setIntervalSpy.mockClear();
    clearIntervalSpy.mockClear();

    const commonPanelProps = {
      onRefresh: vi.fn(),
      target: { kind: 'all' } as const,
    };
    const panel = render(
      <CiExecutionPanel {...commonPanelProps} tasks={[completedTask]} />,
    );

    expect(elapsedIntervalCount()).toBe(0);

    panel.rerender(<CiExecutionPanel {...commonPanelProps} tasks={[task()]} />);
    expect(elapsedIntervalCount()).toBe(1);

    panel.rerender(<CiExecutionPanel {...commonPanelProps} tasks={[completedTask]} />);
    expect(clearIntervalSpy).toHaveBeenCalled();
  });

  it('groups the global activity feed by project and labels each release by version', () => {
    const whaleV1 = task({
      id: 51,
      kind: 'release',
      releaseId: 101,
      version: 1,
      status: 'completed',
      conclusion: 'success',
    });
    const mofuV7 = task({
      id: 52,
      kind: 'release',
      project: 'mofu',
      displayName: 'Hachime',
      repository: 'acme-labs/mofu',
      workflowRunId: '107',
      releaseId: 207,
      version: 7,
      status: 'completed',
      conclusion: 'success',
    });

    render(<ActivityHarness tasks={[whaleV1, mofuV7]} />);
    fireEvent.click(screen.getByRole('button', { name: '打开 CI 活动' }));

    const whaleGroup = screen.getByRole('region', { name: 'Whale CI 活动' });
    const mofuGroup = screen.getByRole('region', { name: 'Hachime CI 活动' });
    expect(within(whaleGroup).getByText('版本 v1')).toBeTruthy();
    expect(within(mofuGroup).getByText('版本 v7')).toBeTruthy();
  });

  it('shows only the exact project version when opened with a version target', () => {
    const tasks = [
      task({
        id: 61,
        kind: 'release',
        project: 'mofu',
        displayName: 'Hachime',
        repository: 'acme-labs/mofu',
        releaseId: 301,
        version: 7,
        status: 'completed',
        conclusion: 'success',
      }),
      task({
        id: 62,
        kind: 'release',
        project: 'mofu',
        displayName: 'Hachime',
        repository: 'acme-labs/mofu',
        workflowRunId: '992',
        releaseId: 302,
        version: 8,
        status: 'completed',
        conclusion: 'success',
      }),
      task({
        id: 63,
        kind: 'release',
        releaseId: 303,
        version: 7,
        status: 'completed',
        conclusion: 'success',
      }),
    ];

    render(
      <ActivityHarness
        tasks={tasks}
        target={{ kind: 'version', project: 'mofu', version: 7 }}
      />,
    );
    fireEvent.click(screen.getByRole('button', { name: '打开 CI 活动' }));

    const dialog = screen.getByRole('dialog', { name: 'Hachime · v7 CI' });
    expect(within(dialog).getByText('版本 v7')).toBeTruthy();
    expect(within(dialog).queryByText('版本 v8')).toBeNull();
    expect(within(dialog).queryByRole('region', { name: 'Whale CI 活动' })).toBeNull();
  });

  it('force-expands the exact run when an already-open drawer switches scope', () => {
    const first = task({
      id: 71,
      kind: 'release',
      project: 'mofu',
      displayName: 'Hachime',
      repository: 'acme-labs/mofu',
      releaseId: 401,
      version: 7,
      status: 'completed',
      conclusion: 'success',
      createdAt: '2026-08-26T03:00:00.000Z',
    });
    const exactRun = task({
      id: 72,
      kind: 'release',
      project: 'mofu',
      displayName: 'Hachime',
      repository: 'acme-labs/mofu',
      workflowRunId: '1072',
      releaseId: 402,
      version: 8,
      status: 'completed',
      conclusion: 'success',
      createdAt: '2026-08-26T02:00:00.000Z',
    });

    function ScopeSwitchHarness() {
      const [target, setTarget] = useState<Parameters<typeof CiActivityCenter>[0]['target']>({
        kind: 'project',
        project: 'mofu',
      });
      return (
        <>
          <button
            type="button"
            onClick={() => setTarget({
              kind: 'run',
              taskId: exactRun.id,
              project: exactRun.project,
              version: exactRun.version,
            })}
          >
            聚焦 Run
          </button>
          <CiActivityCenter
            tasks={[first, exactRun]}
            target={target}
            open
            onOpenChange={vi.fn()}
            onRefresh={vi.fn()}
          />
        </>
      );
    }

    render(<ScopeSwitchHarness />);
    const exactRunDetails = screen.getByText('版本 v8').closest('details');
    expect(exactRunDetails?.open).toBe(false);

    fireEvent.click(screen.getByRole('button', { name: '聚焦 Run' }));

    expect(screen.getByText('版本 v8').closest('details')?.open).toBe(true);
    expect(screen.getByRole('dialog', { name: 'Hachime · 版本 v8' })).toBeTruthy();
  });

  it('keeps every visible task summary inside the keyboard focus trap', () => {
    const first = task({
      id: 81,
      kind: 'release',
      releaseId: 501,
      version: 1,
    });
    const second = task({
      id: 82,
      kind: 'release',
      releaseId: 502,
      version: 2,
      workflowRunId: '1082',
      status: 'completed',
      conclusion: 'success',
    });

    render(
      <CiActivityCenter
        tasks={[first, second]}
        open
        onOpenChange={vi.fn()}
        onRefresh={vi.fn()}
      />,
    );

    const refresh = screen.getByRole('button', { name: '刷新 CI 活动' });
    const secondSummary = screen.getByText('版本 v2').closest('summary');
    refresh.focus();
    fireEvent.keyDown(document, { key: 'Tab', shiftKey: true });

    expect(document.activeElement).toBe(secondSummary);
  });

  it('announces active work and exposes the exact run and discrete job/step states', () => {
    render(<ActivityHarness tasks={[task()]} />);

    const trigger = screen.getByRole('button', { name: '打开 CI 活动，1 个任务正在运行' });
    fireEvent.click(trigger);

    const dialog = screen.getByRole('dialog', { name: 'CI 活动' });
    expect(within(dialog).getByRole('status').textContent).toContain('1 个任务正在运行');
    expect(within(dialog).getByText('Create project').closest('details')?.open).toBe(true);

    expect(within(dialog).getAllByText('生成项目')).not.toHaveLength(0);
    expect(within(dialog).getAllByText('进行中')).not.toHaveLength(0);
    const activeStepSummary = within(dialog).getByLabelText('生成项目，进行中，Step 日志');
    const activeStep = activeStepSummary.closest('details')!;
    expect(activeStep.open).toBe(true);
    expect(within(activeStep).getByText('运行中自动刷新')).toBeTruthy();
    expect(within(activeStep).queryByRole('link')).toBeNull();
    fireEvent.click(activeStepSummary);
    expect(activeStep.open).toBe(false);
    expect(within(dialog).getByRole('link', { name: '在 GitHub 查看 Whale' }).getAttribute('href')).toBe(
      'https://github.com/acme-labs/mofu-bootstrap/actions/runs/991',
    );
    expect(dialog.textContent).not.toMatch(/%|百分比/);
  });

  it('shows the Job log inline with line numbers instead of requiring GitHub', async () => {
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      code: 0,
      data: {
        taskId: 41,
        jobId: '501',
        available: true,
        content: 'Run build\nUpload artifact\nDone\n',
        truncated: false,
        fetchedAt: '2026-08-25T01:00:20.000Z',
        source: 'runner',
      },
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);

    render(<ActivityHarness tasks={[task()]} />);
    fireEvent.click(screen.getByRole('button', { name: '打开 CI 活动，1 个任务正在运行' }));

    const log = await screen.findByRole('region', { name: '生成项目 执行日志' });
    expect(within(log).getByText('运行中自动刷新')).toBeTruthy();
    expect(within(log).getByText('Run build')).toBeTruthy();
    expect(within(log).getByText('Upload artifact')).toBeTruthy();
    expect(within(log).getByText('3')).toBeTruthy();
    expect(fetchMock.mock.calls[0]?.[0]).toBe('/api/v1/ci/tasks/41/jobs/501/logs');
  });

  it('keeps successful Jobs collapsed until the user opens them', () => {
    const completedTask = task({
      status: 'completed',
      conclusion: 'success',
      jobs: task().jobs.map((job) => ({
        ...job,
        status: 'completed',
        conclusion: 'success',
        steps: job.steps.map((step) => ({ ...step, status: 'completed', conclusion: 'success' })),
      })),
    });
    render(<ActivityHarness tasks={[completedTask]} />);
    fireEvent.click(screen.getByRole('button', { name: '打开 CI 活动' }));

    const job = screen.getByText('Create project').closest('details')!;
    expect(job.open).toBe(false);
    fireEvent.click(job.querySelector('summary')!);
    expect(job.open).toBe(true);
    expect(within(job).getByText('Job #501 · 3 steps')).toBeTruthy();
    expect(within(job).getByRole('link', {
      name: '在 GitHub 查看 Create project 的完整日志',
    }).getAttribute('href')).toBe(
      'https://github.com/acme-labs/mofu-bootstrap/actions/runs/991/job/501',
    );
    expect(within(job).queryByText('在 GitHub 查看所属 Job 详情')).toBeNull();
  });

  it('keeps the last Job log and marks its timestamp when refresh fails', async () => {
    const fetchMock = vi.fn()
      .mockImplementationOnce(() => Promise.resolve(new Response(JSON.stringify({ code: 0, data: {
        taskId: 41, jobId: '501', available: true, content: 'Previous output\n', truncated: false,
        fetchedAt: '2026-08-25T01:00:20.000Z', source: 'runner',
      } }), { status: 200, headers: { 'Content-Type': 'application/json' } })))
      .mockRejectedValue(new Error('Network unavailable'));
    vi.stubGlobal('fetch', fetchMock);
    render(<ActivityHarness tasks={[task()]} />);
    fireEvent.click(screen.getByRole('button', { name: '打开 CI 活动，1 个任务正在运行' }));
    await screen.findByText('Previous output');
    fireEvent.click(screen.getByRole('button', { name: '刷新 生成项目 执行日志' }));
    await waitFor(() => expect(screen.getByRole('alert').textContent).toContain('更新失败，保留上次日志'));
    expect(screen.getByText('Previous output')).toBeTruthy();
    expect(screen.getByRole('alert').textContent).toContain('截至');
  });

  it('stops polling when the last open Step log is closed', async () => {
    const fetchMock = vi.fn().mockImplementation(() => Promise.resolve(new Response(JSON.stringify({ code: 0, data: {
      taskId: 41, jobId: '501', available: true, content: 'Current output\n', truncated: false,
      fetchedAt: '2026-08-25T01:00:20.000Z', source: 'runner',
    } }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    vi.stubGlobal('fetch', fetchMock);
    const intervals = vi.spyOn(window, 'setInterval');
    const clearInterval = vi.spyOn(window, 'clearInterval');
    render(<ActivityHarness tasks={[task()]} />);
    fireEvent.click(screen.getByRole('button', { name: '打开 CI 活动，1 个任务正在运行' }));
    await screen.findByText('Current output');
    const pollingIndex = intervals.mock.calls.findIndex((args) => args[1] === 5000);
    expect(pollingIndex).toBeGreaterThanOrEqual(0);
    const timer = intervals.mock.results[pollingIndex].value;
    fireEvent.click(screen.getByLabelText('生成项目，进行中，Step 日志'));
    await waitFor(() => expect(clearInterval).toHaveBeenCalledWith(timer));
    expect(fetchMock.mock.calls[0][1].signal.aborted).toBe(true);
  });

  it('collapses an automatically opened Step after it completes', async () => {
    const activeTask = task();
    const { rerender } = render(<ActivityHarness tasks={[activeTask]} />);
    fireEvent.click(screen.getByRole('button', { name: '打开 CI 活动，1 个任务正在运行' }));

    const stepSummary = screen.getByLabelText('生成项目，进行中，Step 日志');
    expect(stepSummary.closest('details')?.open).toBe(true);

    const completedTask = task({
      status: 'completed',
      conclusion: 'success',
      jobs: activeTask.jobs.map((job) => ({
        ...job,
        status: 'completed',
        conclusion: 'success',
        steps: job.steps.map((step) => ({
          ...step,
          status: 'completed',
          conclusion: 'success',
          completedAt: step.completedAt ?? '2026-08-25T01:00:15.000Z',
        })),
      })),
    });
    rerender(<ActivityHarness tasks={[completedTask]} />);

    await waitFor(() => {
      expect(screen.getByLabelText('生成项目，成功，Step 日志').closest('details')?.open).toBe(false);
    });
  });

  it('can hide the page trigger without disabling the controlled drawer', () => {
    render(
      <CiActivityCenter
        tasks={[task()]}
        open
        showTrigger={false}
        onOpenChange={vi.fn()}
        onRefresh={vi.fn()}
      />,
    );

    expect(screen.queryByRole('button', { name: /打开 CI 活动/ })).toBeNull();
    expect(screen.getByRole('dialog', { name: 'CI 活动' })).toBeTruthy();
  });

  it('closes with Escape and restores focus to the header activity control', async () => {
    render(<ActivityHarness tasks={[task()]} />);
    const trigger = screen.getByRole('button', { name: '打开 CI 活动，1 个任务正在运行' });
    fireEvent.click(trigger);
    expect(screen.getByRole('dialog', { name: 'CI 活动' })).toBeTruthy();

    fireEvent.keyDown(document, { key: 'Escape' });

    await waitFor(() => expect(screen.queryByRole('dialog', { name: 'CI 活动' })).toBeNull());
    expect(document.activeElement).toBe(trigger);
  });
});
