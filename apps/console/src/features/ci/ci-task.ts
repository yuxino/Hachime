import type { CiTask, CiTaskJob, CiTaskStep } from '../../types';

export type CiTaskDisplayState =
  | 'queued'
  | 'in_progress'
  | 'success'
  | 'failure'
  | 'cancelled'
  | 'skipped'
  | 'completed'
  | 'stale'
  | 'unknown';

export type SelectedCiTaskStep = {
  job: CiTaskJob;
  step: CiTaskStep;
};

export type CiActivityTarget =
  | { kind: 'all' }
  | { kind: 'project'; project: string }
  | { kind: 'version'; project: string; version: number; versionLabel?: string }
  | { kind: 'run'; taskId: number; project: string; version: number | null };

const FAILURE_CONCLUSIONS = new Set([
  'action_required',
  'failure',
  'startup_failure',
  'timed_out',
]);

const ACTIVE_STATUSES = new Set(['in_progress', 'pending', 'running', 'waiting']);
const QUEUED_STATUSES = new Set(['queued', 'requested']);
const CI_TASK_POLL_INTERVAL_MS = 4000;

function normalizedToken(value: string | null | undefined) {
  return value?.trim().toLowerCase() || '';
}

export function normalizeCiTaskState(
  source: Pick<CiTask, 'status' | 'conclusion'> | Pick<CiTaskJob, 'status' | 'conclusion'> | Pick<CiTaskStep, 'status' | 'conclusion'>,
): CiTaskDisplayState {
  const status = normalizedToken(source.status);
  const conclusion = normalizedToken(source.conclusion);

  if (QUEUED_STATUSES.has(status)) return 'queued';
  if (ACTIVE_STATUSES.has(status)) return 'in_progress';

  if (conclusion === 'success') return 'success';
  if (FAILURE_CONCLUSIONS.has(conclusion)) return 'failure';
  if (conclusion === 'cancelled') return 'cancelled';
  if (conclusion === 'skipped') return 'skipped';
  if (conclusion === 'stale') return 'stale';
  if (status === 'completed') return 'completed';

  return 'unknown';
}

export function isCiTaskActive(task: Pick<CiTask, 'status' | 'conclusion'>) {
  const state = normalizeCiTaskState(task);
  return state === 'queued' || state === 'in_progress' || state === 'unknown';
}

export function getCiTaskPollingInterval(tasks: readonly Pick<CiTask, 'status' | 'conclusion'>[] | undefined) {
  return tasks?.some(isCiTaskActive) ? CI_TASK_POLL_INTERVAL_MS : false;
}

export function getActiveReleaseCiTask(
  tasks: readonly CiTask[] | undefined,
  project: string,
) {
  return tasks?.find((task) => (
    task.kind === 'release' &&
    task.project === project &&
    isCiTaskActive(task)
  )) ?? null;
}

export function getReleaseCiTaskForVersion(
  tasks: readonly CiTask[] | undefined,
  project: string,
  version: number,
) {
  return [...(tasks ?? [])]
    .filter((task) => (
      task.kind === 'release' &&
      task.project === project &&
      task.version === version
    ))
    .sort((left, right) => Date.parse(right.createdAt) - Date.parse(left.createdAt))[0] ?? null;
}

export function selectCiTasksForTarget(
  tasks: readonly CiTask[],
  target: CiActivityTarget,
) {
  if (target.kind === 'all') return [...tasks];
  if (target.kind === 'run') return tasks.filter((task) => task.id === target.taskId);
  if (target.kind === 'version') {
    return tasks.filter((task) => (
      task.kind === 'release' &&
      task.project === target.project &&
      task.version === target.version
    ));
  }
  return tasks.filter((task) => task.project === target.project);
}

export function getCiTaskActivityLabel(task: Pick<CiTask, 'kind' | 'version'>) {
  if (task.kind === 'bootstrap') return '项目创建';
  return task.version == null ? '版本分配中' : `版本 v${task.version}`;
}

export function selectCiTaskStep(task: Pick<CiTask, 'jobs' | 'status' | 'conclusion'>): SelectedCiTaskStep | null {
  const steps = task.jobs.flatMap((job) => job.steps.map((step) => ({ job, step })));
  const findByState = (state: CiTaskDisplayState) =>
    steps.find((entry) => normalizeCiTaskState(entry.step) === state) ?? null;
  const taskState = normalizeCiTaskState(task);

  return (taskState === 'failure' ? findByState('failure') : null)
    ?? findByState('in_progress')
    ?? findByState('failure')
    ?? findByState('queued')
    ?? (taskState === 'success'
      ? [...steps].reverse().find((entry) => normalizeCiTaskState(entry.step) === 'success') ?? null
      : null);
}

export function getCiTaskMessage(task: CiTask) {
  const state = normalizeCiTaskState(task);
  const selected = selectCiTaskStep(task);

  if (state === 'queued') return '等待 GitHub Actions 开始';
  if (state === 'stale') return '状态未知，已停止自动跟踪；可前往 GitHub 查看';
  if (state === 'unknown') return '暂时无法同步 GitHub 状态，正在重试';
  if (state === 'in_progress') {
    if (selected) return `正在执行 · ${selected.step.name}`;
    const runningJob = task.jobs.find((job) => normalizeCiTaskState(job) === 'in_progress');
    return runningJob ? `正在执行 · ${runningJob.name}` : 'GitHub Actions 正在运行';
  }
  if (state === 'success') {
    return task.kind === 'bootstrap' ? '项目创建流程已完成' : '构建已完成';
  }
  if (state === 'failure') {
    return selected ? `在“${selected.step.name}”步骤失败` : 'GitHub Actions 执行失败';
  }
  if (state === 'cancelled') return '任务已取消';
  if (state === 'skipped') return '任务已跳过';
  return '任务已结束';
}

export function getCiTaskStateLabel(state: CiTaskDisplayState) {
  switch (state) {
    case 'queued': return '排队中';
    case 'in_progress': return '进行中';
    case 'success': return '成功';
    case 'failure': return '失败';
    case 'cancelled': return '已取消';
    case 'skipped': return '已跳过';
    case 'completed': return '已完成';
    case 'stale': return '已停止跟踪';
    case 'unknown': return '同步中';
  }
}

export function getCiTaskKindLabel(kind: CiTask['kind']) {
  return kind === 'bootstrap' ? '创建项目' : '项目构建';
}

export function formatCiTaskElapsed(task: Pick<CiTask, 'createdAt' | 'runStartedAt' | 'completedAt'>, now = Date.now()) {
  const startedAt = Date.parse(task.runStartedAt || task.createdAt);
  const completedAt = task.completedAt ? Date.parse(task.completedAt) : now;
  if (!Number.isFinite(startedAt) || !Number.isFinite(completedAt)) return '时间未知';

  const totalSeconds = Math.max(0, Math.floor((completedAt - startedAt) / 1000));
  if (totalSeconds < 60) return `${totalSeconds} 秒`;
  const minutes = Math.floor(totalSeconds / 60);
  const seconds = totalSeconds % 60;
  if (minutes < 60) return seconds === 0 ? `${minutes} 分钟` : `${minutes} 分 ${seconds} 秒`;
  const hours = Math.floor(minutes / 60);
  const remainingMinutes = minutes % 60;
  return remainingMinutes === 0 ? `${hours} 小时` : `${hours} 小时 ${remainingMinutes} 分`;
}

export function upsertCiTask(tasks: readonly CiTask[] | undefined, task: CiTask) {
  return [task, ...(tasks ?? []).filter((item) => item.id !== task.id)];
}
