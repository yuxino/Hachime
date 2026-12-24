import { locale } from '../../i18n/locale';
import {
  useEffect,
  useId,
  useRef,
  useState,
  type MouseEvent as ReactMouseEvent,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import {
  Activity,
  ArrowUpRight,
  Ban,
  Check,
  ChevronDown,
  Circle,
  CircleAlert,
  Clock3,
  Loader2,
  RefreshCw,
  X,
} from 'lucide-react';
import type { CiTask, CiTaskJob, CiTaskStep } from '../../types';
import { getCiJobLogs } from '../../utils/api';
import {
  formatCiTaskElapsed,
  getCiTaskActivityLabel,
  getCiTaskKindLabel,
  getCiTaskMessage,
  getCiTaskStateLabel,
  isCiTaskActive,
  normalizeCiTaskState,
  selectCiTasksForTarget,
  type CiActivityTarget,
  type CiTaskDisplayState,
} from './ci-task';
import { numberLogLines, selectStepLogLines } from './ci-log';
import { LogViewer } from './LogViewer';

export type CiActivityCenterProps = {
  tasks: readonly CiTask[];
  triggerTasks?: readonly CiTask[];
  target?: CiActivityTarget;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onRefresh: () => void;
  isLoading?: boolean;
  isRefreshing?: boolean;
  error?: string | null;
  floatingTrigger?: boolean;
  openerRef?: RefObject<HTMLElement | null>;
  onTriggerOpen?: (opener: HTMLElement) => void;
  onShowAll?: () => void;
  drawerEnabled?: boolean;
  showTrigger?: boolean;
};

export type CiExecutionPanelProps = {
  tasks: readonly CiTask[];
  target: CiActivityTarget;
  onClose?: () => void;
  onRefresh: () => void;
  isLoading?: boolean;
  isRefreshing?: boolean;
  error?: string | null;
  onShowAll?: () => void;
  embedded?: boolean;
  className?: string;
};

const ALL_CI_ACTIVITY: CiActivityTarget = { kind: 'all' };
const JOB_LOG_POLL_INTERVAL_MS = 5_000;

export function CiActivityCenter({
  tasks,
  triggerTasks,
  target = ALL_CI_ACTIVITY,
  open,
  onOpenChange,
  onRefresh,
  isLoading = false,
  isRefreshing = false,
  error = null,
  floatingTrigger = false,
  openerRef,
  onTriggerOpen,
  onShowAll,
  drawerEnabled = true,
  showTrigger = true,
}: CiActivityCenterProps) {
  const titleId = useId();
  const dialogRef = useRef<HTMLDivElement | null>(null);
  const fallbackOpenerRef = useRef<HTMLElement | null>(null);
  const [now, setNow] = useState(() => Date.now());
  const visibleTasks = selectCiTasksForTarget(tasks, target);
  const activeCount = visibleTasks.filter(isCiTaskActive).length;
  const triggerActiveCount = (triggerTasks ?? tasks).filter(isCiTaskActive).length;
  const sortedTasks = [...visibleTasks].sort((left, right) => {
    const activeDifference = Number(isCiTaskActive(right)) - Number(isCiTaskActive(left));
    if (activeDifference !== 0) return activeDifference;
    return Date.parse(right.createdAt) - Date.parse(left.createdAt);
  });
  const projectGroups = groupCiTasksByProject(sortedTasks);
  const context = getActivityContext(target, sortedTasks);
  const drawerOpen = open && drawerEnabled;

  useEffect(() => {
    if (!drawerOpen || activeCount === 0) return;

    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeCount, drawerOpen]);

  useEffect(() => {
    if (!drawerOpen) return;

    const dialog = dialogRef.current;
    const returnFocusElement = openerRef?.current ?? fallbackOpenerRef.current;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const focusableElements = () => Array.from(dialog?.querySelectorAll<HTMLElement>(
      'button:not([disabled]), a[href], summary, [contenteditable="true"], [tabindex]:not([tabindex="-1"])',
    ) ?? []).filter((element) => {
      if (element.tabIndex < 0 || element.closest('[hidden], [aria-hidden="true"]')) return false;
      let ancestor: HTMLElement | null = element;
      while (ancestor && ancestor !== dialog) {
        if (ancestor instanceof HTMLDetailsElement && !ancestor.open) {
          const summary = Array.from(ancestor.children).find((child) => child.tagName === 'SUMMARY');
          if (!summary?.contains(element)) return false;
        }
        ancestor = ancestor.parentElement;
      }
      return true;
    });
    (focusableElements()[0] ?? dialog)?.focus();

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        onOpenChange(false);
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
      if (returnFocusElement?.isConnected) returnFocusElement.focus();
    };
  }, [drawerOpen, onOpenChange, openerRef]);

  const openFromTrigger = (event: ReactMouseEvent<HTMLButtonElement>) => {
    if (onTriggerOpen) {
      onTriggerOpen(event.currentTarget);
    } else {
      fallbackOpenerRef.current = event.currentTarget;
      onOpenChange(true);
    }
  };
  const triggerLabel = triggerActiveCount > 0
    ? `打开 CI 活动，${triggerActiveCount} 个任务正在运行`
    : '打开 CI 活动';

  const trigger = (
    <button
      type="button"
      onClick={openFromTrigger}
      aria-label={triggerLabel}
      title={triggerActiveCount > 0 ? `${triggerActiveCount} 个 CI 任务正在运行` : 'CI 活动'}
      className="mofu-btn-ghost relative h-10 w-10 shrink-0 p-0"
    >
      <Activity className="h-4 w-4" />
      {triggerActiveCount > 0 ? (
        <span className="absolute -right-1 -top-1 inline-flex h-5 min-w-5 items-center justify-center rounded-full border-2 border-canvas bg-ink px-1 font-mono text-[10px] font-semibold text-canvas">
          {triggerActiveCount > 9 ? '9+' : triggerActiveCount}
        </span>
      ) : null}
    </button>
  );

  const drawer = drawerOpen && typeof document !== 'undefined'
    ? createPortal(
      <div
        className="fixed inset-0 z-[90] bg-ink/30"
        onMouseDown={(event) => {
          if (event.target === event.currentTarget) onOpenChange(false);
        }}
      >
        <div
          ref={dialogRef}
          role="dialog"
          tabIndex={-1}
          aria-modal="true"
          aria-labelledby={titleId}
          className="ml-auto flex h-full w-full max-w-[560px] flex-col border-l border-edge/20 bg-raised shadow-[var(--modal-shadow)]"
          onMouseDown={(event) => event.stopPropagation()}
        >
          <header className="safe-area-top flex shrink-0 items-start justify-between gap-4 border-b border-edge/15 px-4 py-4 sm:px-5">
            <div className="min-w-0">
              <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-ink/35">GitHub Actions</p>
              <h2
                id={titleId}
                className="mt-1 max-w-full break-words text-xl font-semibold leading-tight text-ink [overflow-wrap:anywhere]"
              >
                {context.title}
              </h2>
              <p className="mt-1 text-sm text-ink/45">{context.description}</p>
              {target.kind !== 'all' && onShowAll ? (
                <button
                  type="button"
                  onClick={onShowAll}
                  className="mt-2 text-xs font-medium text-ink/45 underline decoration-edge/35 underline-offset-4 transition hover:text-ink"
                >
                  查看所有项目
                </button>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={onRefresh}
                disabled={isRefreshing}
                aria-label="刷新 CI 活动"
                className="mofu-btn-ghost h-10 w-10 p-0"
              >
                <RefreshCw className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`} />
              </button>
              <button
                type="button"
                onClick={() => onOpenChange(false)}
                aria-label="关闭 CI 活动"
                className="mofu-btn-ghost h-10 w-10 p-0"
              >
                <X className="h-4 w-4" />
              </button>
            </div>
          </header>

          <div className="shrink-0 border-b border-edge/15 px-4 py-3 sm:px-5">
            <p role="status" aria-live="polite" aria-atomic="true" className="flex items-center gap-2 text-sm font-medium text-ink/65">
              {activeCount > 0 ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Activity className="h-4 w-4" aria-hidden="true" />}
              {activeCount > 0 ? `${activeCount} 个任务正在运行` : '当前没有运行中的任务'}
            </p>
          </div>

          <div className="min-h-0 flex-1 overflow-y-auto px-3 py-3 sm:px-4">
            {isLoading && tasks.length === 0 ? (
              <div className="flex min-h-48 items-center justify-center gap-2 text-sm text-ink/45">
                <Loader2 className="h-4 w-4 animate-spin" />
                正在读取 CI 活动…
              </div>
            ) : error && tasks.length === 0 ? (
              <div className="rounded-lg border border-danger/25 bg-danger/10 px-4 py-4 text-sm text-danger-text" role="alert">
                <p className="font-semibold">CI 活动暂时无法读取</p>
                <p className="mt-1 leading-6">{error}</p>
                <button type="button" onClick={onRefresh} className="mofu-btn-ghost mt-3 h-10 px-3">重试</button>
              </div>
            ) : sortedTasks.length === 0 ? (
              <div className="flex min-h-48 flex-col items-center justify-center border border-dashed border-edge/20 bg-panel px-6 text-center">
                <Activity className="h-6 w-6 text-ink/25" />
                <p className="mt-3 text-sm font-semibold text-ink">{context.emptyTitle}</p>
                <p className="mt-1 text-sm leading-6 text-ink/40">{context.emptyDescription}</p>
              </div>
            ) : (
              <div className="space-y-4">
                {error ? (
                  <p className="rounded-lg border border-warning/25 bg-warning/10 px-3 py-2 text-xs leading-5 text-warning-text" role="alert">
                    暂时无法更新，下面保留上一次同步的状态：{error}
                  </p>
                ) : null}
                {projectGroups.map((group, groupIndex) => (
                  <ProjectTaskGroup
                    key={group.project}
                    group={group}
                    now={now}
                    target={target}
                    initiallyOpenFirst={groupIndex === 0}
                  />
                ))}
              </div>
            )}
          </div>
        </div>
      </div>,
      document.body,
    )
    : null;

  const floating = showTrigger && floatingTrigger && typeof document !== 'undefined'
    ? createPortal(
      <div className="safe-area-top fixed right-4 top-3 z-40 lg:hidden">
        {trigger}
      </div>,
      document.body,
    )
    : null;

  return (
    <>
      {showTrigger ? trigger : null}
      {floating}
      {drawer}
    </>
  );
}

export function CiExecutionPanel({
  tasks,
  target,
  onClose,
  onRefresh,
  isLoading = false,
  isRefreshing = false,
  error = null,
  onShowAll,
  embedded = false,
  className = '',
}: CiExecutionPanelProps) {
  const titleId = useId();
  const [now, setNow] = useState(() => Date.now());
  const visibleTasks = selectCiTasksForTarget(tasks, target);
  const activeCount = visibleTasks.filter(isCiTaskActive).length;
  const sortedTasks = [...visibleTasks].sort((left, right) => {
    const activeDifference = Number(isCiTaskActive(right)) - Number(isCiTaskActive(left));
    if (activeDifference !== 0) return activeDifference;
    return Date.parse(right.createdAt) - Date.parse(left.createdAt);
  });
  const context = getActivityContext(target, sortedTasks);
  const panelTitle = embedded ? getEmbeddedActivityTitle(target) : context.title;

  useEffect(() => {
    if (activeCount === 0) return;

    const timer = window.setInterval(() => setNow(Date.now()), 1000);
    return () => window.clearInterval(timer);
  }, [activeCount]);

  return (
    <section
      aria-labelledby={titleId}
      className={`overflow-hidden bg-panel ${embedded ? 'flex min-h-0 flex-col' : 'rounded-lg border border-edge/20'} ${className}`}
    >
      {embedded ? (
        <header className="flex min-h-12 items-center gap-3 border-b border-edge/15 px-4 py-2.5 md:px-5">
          <div className="min-w-0 flex-1">
            <p className="text-[9px] font-semibold uppercase tracking-[0.16em] text-ink/30">GitHub Actions</p>
            <h2 id={titleId} className="mt-0.5 truncate text-sm font-semibold text-ink">CI/CD 过程</h2>
          </div>
          <p role="status" aria-live="polite" aria-atomic="true" className="flex shrink-0 items-center gap-1.5 text-xs font-medium text-ink/55">
            {activeCount > 0 ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden="true" /> : <Activity className="h-3.5 w-3.5" aria-hidden="true" />}
            {activeCount > 0 ? `${activeCount} 个运行中` : `${sortedTasks.length} 条记录`}
          </p>
          {onClose ? (
            <button
              type="button"
              onClick={onClose}
              aria-label="关闭 CI 执行记录"
              className="mofu-btn-ghost h-9 w-9 shrink-0 p-0"
            >
              <X className="h-4 w-4" />
            </button>
          ) : null}
        </header>
      ) : (
        <>
          <header className="flex flex-col gap-4 border-b border-edge/15 px-4 py-4 sm:flex-row sm:items-start sm:justify-between md:px-5">
            <div className="min-w-0">
              <p className="text-[10px] font-semibold uppercase tracking-[0.18em] text-ink/35">GitHub Actions</p>
              <h2 id={titleId} className="mt-1.5 break-words text-xl font-semibold leading-tight text-ink">
                {panelTitle}
              </h2>
              <p className="mt-1 text-sm leading-6 text-ink/45">{context.description}</p>
              {target.kind !== 'all' && onShowAll ? (
                <button
                  type="button"
                  onClick={onShowAll}
                  className="mt-2 text-xs font-medium text-ink/45 underline decoration-edge/35 underline-offset-4 transition hover:text-ink"
                >
                  查看所有项目
                </button>
              ) : null}
            </div>
            <div className="flex shrink-0 items-center gap-2">
              <button
                type="button"
                onClick={onRefresh}
                disabled={isRefreshing}
                aria-label="刷新 CI 执行记录"
                className="mofu-btn-ghost h-10 w-10 p-0"
              >
                <RefreshCw className={`h-4 w-4 ${isRefreshing ? 'animate-spin' : ''}`} />
              </button>
              {onClose ? (
                <button
                  type="button"
                  onClick={onClose}
                  aria-label="关闭 CI 执行记录"
                  className="mofu-btn-ghost h-10 w-10 p-0"
                >
                  <X className="h-4 w-4" />
                </button>
              ) : null}
            </div>
          </header>

          <div className="border-b border-edge/15 px-4 py-3 md:px-5">
            <p role="status" aria-live="polite" aria-atomic="true" className="flex items-center gap-2 text-sm font-medium text-ink/65">
              {activeCount > 0 ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <Activity className="h-4 w-4" aria-hidden="true" />}
              {activeCount > 0 ? `${activeCount} 个任务正在运行` : `${sortedTasks.length} 条执行记录`}
            </p>
          </div>
        </>
      )}

      <div className={`p-3 sm:p-4 ${embedded ? 'min-h-0 flex-1 overflow-y-auto overscroll-contain' : ''}`}>
        {isLoading && tasks.length === 0 ? (
          <div className="flex min-h-48 items-center justify-center gap-2 text-sm text-ink/45">
            <Loader2 className="h-4 w-4 animate-spin" />
            正在读取 CI 执行记录…
          </div>
        ) : error && tasks.length === 0 ? (
          <div className="rounded-lg border border-danger/25 bg-danger/10 px-4 py-4 text-sm text-danger-text" role="alert">
            <p className="font-semibold">CI 执行记录暂时无法读取</p>
            <p className="mt-1 leading-6">{error}</p>
            <button type="button" onClick={onRefresh} className="mofu-btn-ghost mt-3 h-10 px-3">重试</button>
          </div>
        ) : sortedTasks.length === 0 ? (
          <div className="flex min-h-48 flex-col items-center justify-center border border-dashed border-edge/20 bg-canvas px-6 text-center">
            <Activity className="h-6 w-6 text-ink/25" />
            <p className="mt-3 text-sm font-semibold text-ink">{context.emptyTitle}</p>
            <p className="mt-1 text-sm leading-6 text-ink/40">{context.emptyDescription}</p>
          </div>
        ) : (
          <div className="space-y-2">
            {error ? (
              <p className="rounded-lg border border-warning/25 bg-warning/10 px-3 py-2 text-xs leading-5 text-warning-text" role="alert">
                暂时无法更新，下面保留上一次同步的状态：{error}
              </p>
            ) : null}
            {sortedTasks.map((task, index) => (
              <TaskCard
                key={task.id}
                task={task}
                now={now}
                initiallyOpen={isCiTaskActive(task) || normalizeCiTaskState(task) === 'failure' || index === 0}
                forceExpanded={target.kind === 'run' && target.taskId === task.id}
                compact={embedded}
              />
            ))}
          </div>
        )}
      </div>
    </section>
  );
}

type CiProjectGroup = {
  project: string;
  displayName: string;
  tasks: CiTask[];
};

function ProjectTaskGroup({
  group,
  now,
  target,
  initiallyOpenFirst,
}: {
  group: CiProjectGroup;
  now: number;
  target: CiActivityTarget;
  initiallyOpenFirst: boolean;
}) {
  const activeCount = group.tasks.filter(isCiTaskActive).length;
  return (
    <section aria-label={`${group.displayName} CI 活动`} className="overflow-hidden border border-edge/20 bg-panel">
      <header className="flex items-center justify-between gap-3 border-b border-edge/15 bg-ink/[0.025] px-3 py-3 sm:px-4">
        <div className="min-w-0">
          <div className="flex min-w-0 items-baseline gap-2">
            <h3 className="truncate text-sm font-semibold text-ink">{group.displayName}</h3>
            <span className="truncate font-mono text-[10px] text-ink/30">{group.project}</span>
          </div>
          <p className="mt-1 text-[11px] text-ink/40">
            {group.tasks.length} 条独立活动{activeCount > 0 ? ` · ${activeCount} 条运行中` : ''}
          </p>
        </div>
        <span className="font-mono text-[10px] uppercase tracking-[0.1em] text-ink/30">Project</span>
      </header>
      <div className="space-y-2 p-2">
        {group.tasks.map((task, index) => (
          <TaskCard
            key={task.id}
            task={task}
            now={now}
            initiallyOpen={isCiTaskActive(task) || normalizeCiTaskState(task) === 'failure' || (initiallyOpenFirst && index === 0)}
            forceExpanded={target.kind === 'run' && target.taskId === task.id}
          />
        ))}
      </div>
    </section>
  );
}

function TaskCard({
  task,
  now,
  initiallyOpen,
  forceExpanded = false,
  compact = false,
}: {
  task: CiTask;
  now: number;
  initiallyOpen: boolean;
  forceExpanded?: boolean;
  compact?: boolean;
}) {
  const [expanded, setExpanded] = useState(initiallyOpen);
  const state = normalizeCiTaskState(task);
  const projectName = task.displayName || task.project;
  const activityLabel = getCiTaskActivityLabel(task);

  return (
    <details
      className="group overflow-hidden border border-edge/15 bg-raised"
      open={forceExpanded || expanded}
      onToggle={(event) => {
        if (!forceExpanded) setExpanded(event.currentTarget.open);
      }}
    >
      <summary className="flex min-h-16 list-none items-start gap-3 px-3 py-3 transition hover:bg-ink/[0.025] sm:px-4 [&::-webkit-details-marker]:hidden">
        <span className={`mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-full border ${stateTone(state)}`}>
          <StateIcon state={state} className="h-4 w-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <span className="truncate text-sm font-semibold text-ink">{compact ? `Run #${task.workflowRunId}` : activityLabel}</span>
            <span className="font-mono text-[10px] uppercase tracking-[0.08em] text-ink/35">{getCiTaskKindLabel(task.kind)}</span>
          </span>
          <span className={`mt-1 block text-xs leading-5 ${state === 'failure' ? 'text-danger-text' : state === 'queued' ? 'text-warning-text' : 'text-ink/50'}`}>
            {getCiTaskMessage(task)}
          </span>
        </span>
        <span className="flex shrink-0 items-center gap-2">
          <span className={`hidden border px-2 py-1 text-[10px] font-semibold sm:inline-flex ${stateBadge(state)}`}>
            {state === 'in_progress' ? '运行中' : getCiTaskStateLabel(state)}
          </span>
          <ChevronDown className="mt-1 h-4 w-4 text-ink/35 transition group-open:rotate-180" />
        </span>
      </summary>

      <div className="border-t border-edge/15 px-3 pb-4 pt-3 sm:px-4">
        <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink/40">
          <span className="inline-flex items-center gap-1.5">
            <Clock3 className="h-3.5 w-3.5" />
            已用时 {formatCiTaskElapsed(task, now)}
          </span>
          <span className="font-mono">Run #{task.workflowRunId}</span>
        </div>

        {(forceExpanded || expanded) && task.jobs.length > 0 ? (
          <ol className="mt-4 space-y-4" aria-label={`${projectName} ${activityLabel} CI 步骤`}>
            {task.jobs.map((job) => {
              const jobState = normalizeCiTaskState(job);
              return (
                <JobItem
                  key={job.id}
                  taskId={task.id}
                  job={job}
                  taskActive={isCiTaskActive(task)}
                  initiallyOpen={
                    jobState === 'queued' ||
                    jobState === 'in_progress' ||
                    jobState === 'unknown' ||
                    jobState === 'failure'
                  }
                />
              );
            })}
          </ol>
        ) : (
          <p className="mt-4 border border-dashed border-edge/20 px-3 py-4 text-sm leading-6 text-ink/45">
            GitHub 尚未返回 Job 和 Step，Hachime 会继续同步。
          </p>
        )}

        <div className="mt-3 flex justify-end border-t border-edge/10 pt-2">
          <a
            href={task.workflowUrl}
            target="_blank"
            rel="noreferrer"
            className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink/35 underline decoration-edge/30 underline-offset-4 transition hover:text-ink"
          >
            在 GitHub 查看 {projectName}
            <ArrowUpRight className="h-3 w-3" />
          </a>
        </div>
      </div>
    </details>
  );
}

function JobItem({
  taskId,
  job,
  taskActive,
  initiallyOpen = false,
}: {
  taskId: number;
  job: CiTaskJob;
  taskActive: boolean;
  initiallyOpen?: boolean;
}) {
  const state = normalizeCiTaskState(job);
  const [expanded, setExpanded] = useState(initiallyOpen);
  const [fullLogExpanded, setFullLogExpanded] = useState(false);
  const [expandedSteps, setExpandedSteps] = useState<Record<string, boolean>>({});
  const stepKey = (step: CiTaskStep) => `${step.number}:${normalizeCiTaskState(step)}`;
  const isStepExpanded = (step: CiTaskStep) => expandedSteps[stepKey(step)] ??
    ['in_progress', 'unknown', 'failure'].includes(normalizeCiTaskState(step));
  const logs = useJobLogs({
    taskId,
    job,
    active: taskActive && (
      state === 'queued' || state === 'in_progress' || state === 'unknown'
    ),
    enabled: expanded && (fullLogExpanded || job.steps.some(isStepExpanded)),
  });
  return (
    <li>
      <details
        className="overflow-hidden border border-edge/15 bg-panel [&[open]>summary_.job-chevron]:rotate-180"
        open={expanded}
        onToggle={(event) => setExpanded(event.currentTarget.open)}
      >
        <summary className="flex min-h-11 cursor-pointer list-none items-center gap-2 px-3 py-2.5 transition hover:bg-ink/[0.025] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink/20 [&::-webkit-details-marker]:hidden">
          <StateIcon state={state} className="h-4 w-4 shrink-0" />
          <span className="min-w-0 flex-1 truncate text-sm font-semibold text-ink">{job.name}</span>
          <span className="text-[11px] font-medium text-ink/45">{getCiTaskStateLabel(state)}</span>
          <ChevronDown className="job-chevron h-4 w-4 shrink-0 text-ink/35 transition" />
        </summary>

        <div className="border-t border-edge/10 px-3 pb-3 pt-2.5">
          <p className="mb-2 font-mono text-[10px] text-ink/30">
            Job #{job.id} · {job.steps.length} steps
          </p>
          {job.steps.length > 0 ? (
            <ol className="space-y-1" aria-label={`${job.name} Steps`}>
              {job.steps.map((step) => (
                <StepItem
                  key={`${job.id}-${step.number}-${normalizeCiTaskState(step)}`}
                  step={step}
                  job={job}
                  logs={logs}
                  expanded={isStepExpanded(step)}
                  onExpandedChange={(open) => setExpandedSteps((current) => ({ ...current, [stepKey(step)]: open }))}
                />
              ))}
            </ol>
          ) : (
            <p className="py-3 text-xs text-ink/40">GitHub 尚未返回这个 Job 的 Step。</p>
          )}
          <details
            open={fullLogExpanded}
            onToggle={(event) => setFullLogExpanded(event.currentTarget.open)}
            className="mt-2 border-t border-edge/10 pt-2"
          >
            <summary className="cursor-pointer list-none text-[11px] font-medium text-ink/40 hover:text-ink [&::-webkit-details-marker]:hidden">
              完整 Job 日志
            </summary>
            {fullLogExpanded ? <LogPanel job={job} logs={logs} /> : null}
          </details>
          <div className="mt-2 flex justify-end">
            {job.htmlUrl ? (
              <a
                href={job.htmlUrl}
                target="_blank"
                rel="noreferrer"
                aria-label={`在 GitHub 查看 ${job.name} 的完整日志`}
                className="inline-flex items-center gap-1.5 text-[11px] font-medium text-ink/35 underline decoration-edge/30 underline-offset-4 transition hover:text-ink"
              >
                在 GitHub 查看
                <ArrowUpRight className="h-3 w-3" />
              </a>
            ) : null}
          </div>
        </div>
      </details>
    </li>
  );
}

type JobLogsState = {
  content: string;
  available: boolean | null;
  truncated: boolean;
  source: 'github' | 'runner';
  loading: boolean;
  refreshing: boolean;
  error: string | null;
  fetchedAt: string | null;
  refresh: () => void;
};

function useJobLogs({
  taskId,
  job,
  active,
  enabled,
}: {
  taskId: number;
  job: CiTaskJob;
  active: boolean;
  enabled: boolean;
}): JobLogsState {
  const [content, setContent] = useState('');
  const [available, setAvailable] = useState<boolean | null>(null);
  const [truncated, setTruncated] = useState(false);
  const [source, setSource] = useState<'github' | 'runner'>('github');
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fetchedAt, setFetchedAt] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  useEffect(() => {
    if (!enabled) return;
    const controller = new AbortController();
    let disposed = false;
    let inFlight = false;

    const load = async (background: boolean) => {
      if (inFlight) return;
      inFlight = true;
      if (background) setRefreshing(true);
      else setLoading(true);
      try {
        const logs = await getCiJobLogs(taskId, job.id, controller.signal);
        if (disposed) return;
        setContent(logs.content);
        setAvailable(logs.available);
        setTruncated(logs.truncated);
        setSource(logs.source);
        setFetchedAt(logs.fetchedAt);
        setError(null);
      } catch (loadError) {
        if (disposed || controller.signal.aborted) return;
        setError(loadError instanceof Error ? loadError.message : '日志读取失败');
      } finally {
        inFlight = false;
        if (!disposed) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    };

    void load(false);
    const timer = active
      ? window.setInterval(() => void load(true), JOB_LOG_POLL_INTERVAL_MS)
      : null;
    return () => {
      disposed = true;
      controller.abort();
      if (timer !== null) window.clearInterval(timer);
    };
  }, [active, enabled, job.id, refreshKey, taskId]);

  return {
    content,
    available,
    truncated,
    source,
    loading,
    refreshing,
    error,
    fetchedAt,
    refresh: () => setRefreshKey((value) => value + 1),
  };
}

function LogPanel({
  job,
  logs,
  step,
}: {
  job: CiTaskJob;
  logs: JobLogsState;
  step?: CiTaskStep;
}) {
  const active = ['in_progress', 'unknown'].includes(normalizeCiTaskState(step ?? job));
  const allLines = step
    ? selectStepLogLines(logs.content, step, job.steps, logs.source)
    : numberLogLines(logs.content);

  return (
    <section
      className="mt-2 overflow-hidden border border-edge/15 bg-raised"
      aria-label={`${step?.name ?? job.name} 执行日志`}
    >
      <header className="flex min-h-10 items-center justify-between gap-3 border-b border-edge/15 px-3 py-2">
        <div className="min-w-0">
          {step ? (
            <p className="text-[10px] text-ink/35">
              {active ? '运行中自动刷新' : `Step #${step.number}`}
            </p>
          ) : (
            <>
              <p className="text-xs font-semibold text-ink">完整 Job 日志</p>
              <p className="mt-0.5 text-[10px] text-ink/35">GitHub Job 输出</p>
            </>
          )}
        </div>
        <button
          type="button"
          onClick={logs.refresh}
          disabled={logs.loading || logs.refreshing}
          aria-label={`刷新 ${step?.name ?? job.name} 执行日志`}
          className="mofu-btn-ghost h-8 w-8 shrink-0 p-0"
        >
          <RefreshCw className={`h-3.5 w-3.5 ${logs.refreshing ? 'animate-spin' : ''}`} />
        </button>
      </header>

      {logs.error && logs.available !== null ? <p role="alert" className="border-b border-edge/15 px-3 py-2 text-xs leading-5 text-danger-text">更新失败，保留上次日志{logs.fetchedAt ? `（截至 ${new Date(logs.fetchedAt).toLocaleString(locale())}）` : ''}：{logs.error}</p> : null}
      {logs.loading && logs.available === null ? (
        <p className="flex min-h-24 items-center justify-center gap-2 px-3 py-5 text-xs text-ink/40">
          <Loader2 className="h-3.5 w-3.5 animate-spin" />
          正在读取日志
        </p>
      ) : logs.error && logs.available === null ? (
        <div className="px-3 py-4 text-xs">
          <p className="text-danger-text">{logs.error}</p>
          <button
            type="button"
            onClick={logs.refresh}
            className="mt-2 font-medium text-ink/50 underline underline-offset-4"
          >
            重新读取
          </button>
        </div>
      ) : logs.available === false ? (
        <p className="px-3 py-4 text-xs leading-5 text-ink/40">
          GitHub 正在生成日志，Hachime 会自动刷新。
        </p>
      ) : allLines.length === 0 ? (
        <p className="px-3 py-4 text-xs leading-5 text-ink/40">
          {step ? '这个 Step 暂无可分离日志；可展开下方完整 Job 日志。' : '当前日志为空。'}
        </p>
      ) : (
        <>
          <LogViewer lines={allLines} active={active} label={step?.name ?? job.name} />
          {logs.truncated ? (
            <p className="border-t border-edge/10 px-3 py-2 text-[10px] text-warning-text">
              {logs.source === 'runner'
                ? '实时日志较长，当前显示最近一段；任务完成后可读取 GitHub 完整日志。'
                : '日志超过 1 MiB，Hachime 仅显示已读取部分；完整内容仍可在 GitHub 查看。'}
            </p>
          ) : null}
        </>
      )}
    </section>
  );
}

function StepItem({
  step,
  job,
  logs,
  expanded,
  onExpandedChange,
}: {
  step: CiTaskStep;
  job: CiTaskJob;
  logs: JobLogsState;
  expanded: boolean;
  onExpandedChange: (open: boolean) => void;
}) {
  const state = normalizeCiTaskState(step);
  return (
    <li>
      <details
        open={expanded}
        onToggle={(event) => onExpandedChange(event.currentTarget.open)}
        className="overflow-hidden [&[open]>summary]:bg-ink/[0.035] [&[open]>summary_.step-chevron]:rotate-180"
      >
        <summary
          aria-label={`${step.name}，${getCiTaskStateLabel(state)}，Step 日志`}
          className="grid min-h-9 cursor-pointer list-none grid-cols-[18px_minmax(0,1fr)_auto_auto] items-center gap-2 px-2 py-1.5 text-xs transition hover:bg-ink/[0.035] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ink/20 [&::-webkit-details-marker]:hidden"
        >
          <StateIcon state={state} className="h-3.5 w-3.5" />
          <span className={state === 'failure' ? 'text-danger-text' : 'text-ink/60'}>{step.name}</span>
          <span className={`font-medium ${state === 'failure' ? 'text-danger-text' : state === 'queued' ? 'text-warning-text' : 'text-ink/35'}`}>
            {getCiTaskStateLabel(state)}
          </span>
          <span className="flex items-center gap-1 text-[10px] font-medium text-ink/40">
            <ChevronDown className="step-chevron h-3.5 w-3.5 transition" />
          </span>
        </summary>

        <div className="ml-[18px] border-l border-edge/15 pb-2 pl-2">
          {expanded ? <LogPanel job={job} logs={logs} step={step} /> : null}
        </div>
      </details>
    </li>
  );
}

function groupCiTasksByProject(tasks: readonly CiTask[]): CiProjectGroup[] {
  const groups = new Map<string, CiProjectGroup>();
  for (const task of tasks) {
    const existing = groups.get(task.project);
    if (existing) {
      existing.tasks.push(task);
      if (existing.displayName === existing.project && task.displayName) {
        existing.displayName = task.displayName;
      }
      continue;
    }
    groups.set(task.project, {
      project: task.project,
      displayName: task.displayName || task.project,
      tasks: [task],
    });
  }
  return [...groups.values()];
}

function getActivityContext(target: CiActivityTarget, tasks: readonly CiTask[]) {
  const displayName = tasks[0]?.displayName || (target.kind === 'all' ? null : target.project);
  if (target.kind === 'run') {
    const task = tasks.find((item) => item.id === target.taskId);
    const versionLabel = task ? getCiTaskActivityLabel(task) : target.version == null
      ? '版本分配中'
      : `版本 v${target.version}`;
    return {
      title: `${displayName || target.project} · ${versionLabel}`,
      description: task
        ? `Run #${task.workflowRunId} 的独立 Job 和 Step。`
        : '只显示所选 Run 的独立 Job 和 Step。',
      emptyTitle: '这条 CI 活动暂时不可用',
      emptyDescription: '任务可能尚未同步；刷新后仍可从 GitHub Run 查看。',
    };
  }
  if (target.kind === 'version') {
    const versionLabel = target.versionLabel ?? `v${target.version}`;
    return {
      title: `${displayName || target.project} · ${versionLabel} CI`,
      description: `只显示版本 ${versionLabel} 自己的 Run、Job 和 Step。`,
      emptyTitle: `版本 ${versionLabel} 还没有 CI 活动`,
      emptyDescription: '旧版本可能早于 CI 跟踪功能；不会用其他版本的 Run 代替。',
    };
  }
  if (target.kind === 'project') {
    return {
      title: `${displayName || target.project} · CI 活动`,
      description: '该项目的创建记录与各版本构建彼此独立展示。',
      emptyTitle: '这个项目还没有 CI 活动',
      emptyDescription: '创建或构建后，对应版本的运行步骤会出现在这里。',
    };
  }
  return {
    title: 'CI 活动',
    description: '按项目和版本查看真实 Run、Job 和 Step。',
    emptyTitle: '还没有 CI 活动',
    emptyDescription: '创建项目或发起构建后，运行步骤会按项目和版本出现。',
  };
}

function getEmbeddedActivityTitle(target: CiActivityTarget) {
  if (target.kind === 'run') {
    return target.version == null ? '版本分配中' : `v${target.version} CI`;
  }
  if (target.kind === 'version') return `${target.versionLabel ?? 'v' + target.version} CI`;
  if (target.kind === 'project') return 'CI 活动';
  return 'CI 活动';
}

function StateIcon({ state, className }: { state: CiTaskDisplayState; className: string }) {
  if (state === 'in_progress' || state === 'unknown') return <Loader2 className={`${className} animate-spin text-ink/55`} aria-hidden="true" />;
  if (state === 'success' || state === 'completed') return <Check className={`${className} text-ink/70`} aria-hidden="true" />;
  if (state === 'failure') return <CircleAlert className={`${className} text-danger-text`} aria-hidden="true" />;
  if (state === 'cancelled' || state === 'skipped' || state === 'stale') return <Ban className={`${className} text-ink/35`} aria-hidden="true" />;
  if (state === 'queued') return <Clock3 className={`${className} text-warning-text`} aria-hidden="true" />;
  return <Circle className={`${className} text-ink/30`} aria-hidden="true" />;
}

function stateTone(state: CiTaskDisplayState) {
  if (state === 'failure') return 'border-danger/25 bg-danger/10 text-danger-text';
  if (state === 'queued') return 'border-warning/25 bg-warning/10 text-warning-text';
  if (state === 'in_progress' || state === 'unknown') return 'border-edge/25 bg-ink/[0.06] text-ink';
  return 'border-edge/20 bg-raised text-ink/65';
}

function stateBadge(state: CiTaskDisplayState) {
  if (state === 'failure') return 'border-danger/25 bg-danger/10 text-danger-text';
  if (state === 'queued') return 'border-warning/25 bg-warning/10 text-warning-text';
  if (state === 'in_progress' || state === 'unknown') return 'border-ink bg-ink text-canvas';
  return 'border-edge/20 bg-raised text-ink/55';
}
