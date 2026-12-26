import { releaseHint, releaseLabel, releaseRoute } from '../utils/release-identity';
import { ApiError } from '../utils/api';
import { formError, useLocale } from '../i18n/locale';
import { CanaryControls, type CanaryChange } from '../features/rollout/CanaryControls';
import { useEffect, useId, useMemo, useRef, useState, type ReactNode } from 'react';
import {
  ArrowRight,
  ArrowUpRight,
  ChevronDown,
  CirclePause,
  FlaskConical,
  Loader2,
  MoreHorizontal,
  Rocket,
  Settings2,
  ShieldCheck,
  X,
} from 'lucide-react';
import { ConfirmDialog } from './ui/ConfirmDialog';
import { PreviewActions } from '../features/projects/PreviewActions';
import type {
  ProjectReleasePolicy,
  ReleaseBuild,
  RolloutPolicyDraft,
  RolloutPolicyRevisionInput,
  RolloutRuleGroup,
  UpdateProjectReleasePolicyInput,
} from '../types';
import {
  createConditionalRolloutDraft,
  createRolloutRuleGroup,
  serializeConditionalRolloutDraft,
  simpleCanaryPercent,
  summarizeRolloutRuleGroup,
  validateConditionalRolloutDraft,
} from '../utils/conditional-rollout';
import { isReleaseBuildPublishable } from '../utils/release-build';
import ConditionalRolloutRuleEditor from './ConditionalRolloutRuleEditor';
import ReleaseConfirmationDialog from './ReleaseConfirmationDialog';

type PolicyAction = 'pause' | 'resume' | 'promote' | 'discard';
type ConfirmedPolicyAction = Exclude<PolicyAction, 'promote'>;
type RevisionCallback = (input: RolloutPolicyRevisionInput) => void | Promise<void>;

interface PolicyConfirmationSnapshot {
  action: PolicyAction;
  change?: CanaryChange;
  stable: ReleaseBuild | null;
  project: string;
  revision: number;
  candidate: ReleaseBuild | null;
}

export interface ConditionalRolloutPanelProps {
  offline?: boolean;
  onRefresh?: () => void;
  policy: ProjectReleasePolicy;
  builds: readonly ReleaseBuild[];
  isBusy?: boolean;
  preselectedCandidateId?: number | null;
  onPreselectConsumed?: () => void;
  comparisonSlot?: ReactNode;
  onSave: (input: UpdateProjectReleasePolicyInput) => void | Promise<void>;
  onPause: RevisionCallback;
  onResume: RevisionCallback;
  onPromote: RevisionCallback;
  onDiscard: RevisionCallback;
  onDirtyChange?: (dirty: boolean) => void;
}

function errorMessage(error: unknown) {
  if (error instanceof ApiError) {
    if (error.status === 409 && error.data && typeof error.data === 'object'
        && 'reason' in error.data && error.data.reason === 'artifact_mismatch') {
      return '候选版本的文件不完整，流量未切换。请核对构建清单，重新上传后再试。';
    }
    if (error.status === 409) return '策略已变化或候选版本不可用。请刷新策略，核对线上版本后再确认。';
    if (error.status === 401 || error.status === 403) return '没有发布权限或登录已失效。请使用管理员密钥重新登录。';
    if (error.outcomeUnknown) return '无法确认灰度是否已更新。请先刷新策略核对，避免重复提交。';
    if (error.status === 429) return '请求过于频繁，请稍后重试。';
  }
  return error instanceof Error ? error.message : '操作没有完成，请稍后重试。';
}

function releaseSummary(build: ReleaseBuild) {
  const hint = releaseHint(build);
  return hint ? `${releaseLabel(build)} · ${hint}` : releaseLabel(build);
}

function findCandidateBuild(policy: ProjectReleasePolicy, builds: readonly ReleaseBuild[]) {
  return policy.candidateBuild
    ?? builds.find((build) => build.id === policy.candidateBuildId)
    ?? null;
}

function getFocusableElements(container: HTMLElement) {
  return Array.from(container.querySelectorAll<HTMLElement>(
    'button:not(:disabled), input:not(:disabled), select:not(:disabled), textarea:not(:disabled), summary, [href], [tabindex]:not([tabindex="-1"])',
  ));
}

function restoreFocus(
  preferred: HTMLElement | null,
  fallbackRef: Readonly<{ current: HTMLElement | null }>,
) {
  const focusTarget = preferred?.isConnected ? preferred : fallbackRef.current;
  focusTarget?.focus();
}

function trapDialogFocus(event: React.KeyboardEvent<HTMLElement>, container: HTMLElement | null) {
  if (event.key !== 'Tab' || !container) return;
  const focusable = getFocusableElements(container);
  const first = focusable[0];
  const last = focusable.at(-1);
  if (!first || !last) return;

  if (event.shiftKey && document.activeElement === first) {
    event.preventDefault();
    last.focus();
  } else if (!event.shiftKey && document.activeElement === last) {
    event.preventDefault();
    first.focus();
  }
}

function getPolicyStatus(policy: ProjectReleasePolicy) {
  if (policy.buildMode === 'immediate') {
    return {
      label: '自动上线模式',
      detail: '构建后自动上线',
      tone: 'border-pending/25 bg-pending/10 text-pending-text',
    };
  }
  if (policy.enabled) {
    return {
      label: '灰度中',
      detail: '命中访问条件的人正在使用候选版本',
      tone: 'border-edge/25 bg-ink/[0.06] text-ink/75',
    };
  }
  if (policy.candidateBuildId != null) {
    return {
      label: '未运行',
      detail: '当前全部访问仍使用线上版本',
      tone: 'border-edge/20 bg-canvas/45 text-ink/55',
    };
  }
  return {
    label: '未设置',
    detail: '选择候选版本后即可配置分流',
    tone: 'border-edge/20 bg-canvas/45 text-ink/55',
  };
}

function createPresetRule(kind: 'preview' | 'mobile' | 'sample'): RolloutRuleGroup {
  const base = createRolloutRuleGroup(0);
  if (kind === 'sample') {
    return { ...base, name: '按比例试用', conditions: [{ source: 'percentage', percent: 10 }] };
  }
  if (kind === 'mobile') {
    return {
      ...base,
      name: '手机访问',
      conditions: [{ source: 'device', devices: ['mobile'] }],
    };
  }
  return {
    ...base,
    name: '预览链接',
    conditions: [{ source: 'query', key: 'preview', operator: 'equals', value: 'yes' }],
  };
}

interface SettingsDrawerProps {
  offline: boolean;
  policy: ProjectReleasePolicy;
  builds: readonly ReleaseBuild[];
  isBusy: boolean;
  initialCandidateBuildId?: number | null;
  returnFocusTo: HTMLElement | null;
  fallbackFocusRef: Readonly<{ current: HTMLElement | null }>;
  onSave: (input: UpdateProjectReleasePolicyInput) => void | Promise<void>;
  onClose: () => void;
  onDirtyChange?: (dirty: boolean) => void;
}

function SettingsDrawer({
  offline,
  policy,
  builds,
  isBusy,
  initialCandidateBuildId = null,
  returnFocusTo,
  fallbackFocusRef,
  onSave,
  onClose,
  onDirtyChange,
}: SettingsDrawerProps) {
  const titleId = useId();
  const descriptionId = useId();
  const dialogRef = useRef<HTMLElement>(null);
  const closeRef = useRef<HTMLButtonElement>(null);
  const advancedRef = useRef<HTMLButtonElement>(null);
  const validationRef = useRef<HTMLDivElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const initialRevisionRef = useRef(policy.revision);
  const [persistedDraft] = useState(() => createConditionalRolloutDraft(policy));
  const [editorBaseline] = useState<RolloutPolicyDraft>(() => ({
    ...persistedDraft,
    buildMode: policy.buildMode === 'immediate' ? 'stage' : persistedDraft.buildMode,
    enabled: policy.buildMode === 'immediate' ? false : persistedDraft.enabled,
  }));
  const [draft, setDraft] = useState<RolloutPolicyDraft>(() => ({
    ...editorBaseline,
    ...(initialCandidateBuildId != null ? { candidateBuildId: initialCandidateBuildId } : {}),
  }));
  const [showAdvanced, setShowAdvanced] = useState(false);
  const [showValidation, setShowValidation] = useState(false);
  const [adoptionConfirmed, setAdoptionConfirmed] = useState(false);
  const [discardConfirmOpen, setDiscardConfirmOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      restoreFocus(returnFocusTo, fallbackFocusRef);
    };
  }, [fallbackFocusRef, returnFocusTo]);

  useEffect(() => {
    if (localError) errorRef.current?.focus();
  }, [localError]);

  const candidatePool = useMemo(() => (
    policy.candidateBuild && !builds.some((build) => build.id === policy.candidateBuild?.id)
      ? [...builds, policy.candidateBuild]
      : [...builds]
  ), [builds, policy.candidateBuild]);
  const candidateOptions = useMemo(() => candidatePool
    .filter((build) => (
      isReleaseBuildPublishable(build) || (!build.isCurrent && build.id === draft.candidateBuildId)
    ))
    .sort((a, b) => b.version - a.version), [candidatePool, draft.candidateBuildId]);
  const draftCandidate = candidatePool.find((build) => build.id === draft.candidateBuildId) ?? null;
  const validationErrors = useMemo(() => validateConditionalRolloutDraft(draft), [draft]);
  const hasChanges = JSON.stringify(draft) !== JSON.stringify(persistedDraft);
  const hasUserChanges = JSON.stringify(draft) !== JSON.stringify(editorBaseline);
  useEffect(() => { onDirtyChange?.(hasUserChanges); return () => onDirtyChange?.(false); }, [hasUserChanges, onDirtyChange]);
  const enabledGroups = draft.rules.groups.filter((group) => group.enabled);

  function requestClose() {
    if (pending) return;
    if (hasUserChanges) {
      setDiscardConfirmOpen(true);
      return;
    }
    onClose();
  }

  async function save() {
    setShowValidation(true);
    setLocalError(null);
    if (validationErrors.length > 0) {
      window.setTimeout(() => validationRef.current?.focus(), 0);
      return;
    }

    setPending(true);
    try {
      await onSave(serializeConditionalRolloutDraft(draft, initialRevisionRef.current));
      onClose();
    } catch (error) {
      setLocalError(errorMessage(error));
    } finally {
      setPending(false);
    }
  }

  function addPreset(kind: 'preview' | 'mobile' | 'sample') {
    // Adding the first rule replaces the preset buttons.
    advancedRef.current?.focus();
    setDraft((current) => ({
      ...current,
      rules: {
        ...current.rules,
        groups: [...current.rules.groups, createPresetRule(kind)],
      },
    }));
  }

  return (
    <div
      className="fixed inset-0 z-[80] flex justify-end bg-ink/30"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget) requestClose();
      }}
    >
      <aside
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-busy={pending || isBusy}
        aria-labelledby={titleId}
        aria-describedby={descriptionId}
        onKeyDown={(event) => {
          if (event.key === 'Escape') {
            // The same key must not also dismiss the confirmation we just opened.
            event.preventDefault();
            event.stopPropagation();
            requestClose();
            return;
          }
          trapDialogFocus(event, dialogRef.current);
        }}
        className="flex h-full w-full flex-col border-l border-edge/15 bg-panel sm:max-w-2xl"
      >
        <header className="flex items-start justify-between gap-4 border-b border-edge/15 px-5 py-5 sm:px-6">
          <div>
            <h2 id={titleId} className="font-heading text-xl font-semibold text-ink">设置灰度发布</h2>
            <p id={descriptionId} className="mt-1.5 text-sm leading-6 text-ink/50">
              选择候选版本和访问条件，未命中的访问仍使用线上版本。
            </p>
          </div>
          <button
            ref={closeRef}
            type="button"
            onClick={requestClose}
            disabled={pending}
            className="mofu-btn-ghost h-10 w-10 shrink-0 p-0"
            aria-label="关闭灰度设置"
          >
            <X className="h-4 w-4" />
          </button>
        </header>

        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-5 sm:px-6">
          <fieldset disabled={pending || isBusy} className="contents">
            <div className="space-y-6">
            {policy.buildMode === 'immediate' ? (
              <div className="rounded-xl border border-pending/25 bg-pending/10 px-4 py-3">
                <p className="text-sm font-medium text-ink">开启后，构建不再自动上线</p>
                <p className="mt-1 text-xs leading-5 text-ink/50">
                  新构建先成为候选版，灰度或全量发布后才接收流量。此设置不可撤销。
                </p>
                <label className="mt-3 flex items-start gap-2.5 border-t border-edge/15 pt-3 text-xs leading-5 text-ink/60">
                  <input
                    type="checkbox"
                    checked={adoptionConfirmed}
                    onChange={(event) => setAdoptionConfirmed(event.target.checked)}
                    className="mt-0.5 h-4 w-4 shrink-0 rounded border-edge/30 bg-panel text-pending focus:ring-pending/30"
                  />
                  <span>我确认开启候选发布，并了解此设置不能撤销</span>
                </label>
              </div>
            ) : null}

            <section aria-labelledby={`${titleId}-candidate`}>
              <div className="flex items-end justify-between gap-3">
                <div>
                  <p className="text-xs font-semibold text-accent-text">01</p>
                  <h3 id={`${titleId}-candidate`} className="mt-1 text-base font-semibold text-ink">选择候选版本</h3>
                </div>
                {!offline && draftCandidate?.versionUrl ? (
                  <PreviewActions
                    project={policy.project}
                    version={draftCandidate.version}
                    href={draftCandidate.versionUrl}
                    className="inline-flex items-center gap-1.5 text-xs font-medium text-accent-text hover:underline"
                  >
                    预览 {releaseLabel(draftCandidate)}
                    <ArrowUpRight className="h-3.5 w-3.5" />
                  </PreviewActions>
                ) : null}
              </div>
              <label className="mt-3 block">
                <span className="sr-only">候选版本</span>
                <select
                  value={draftCandidate ? releaseRoute(draftCandidate) : ''}
                  onChange={(event) => setDraft((current) => ({
                    ...current,
                    candidateBuildId: candidateOptions.find(build => String(releaseRoute(build)) === event.target.value)?.id ?? null,
                  }))}
                  disabled={policy.enabled}
                  className="mofu-input min-h-12 disabled:opacity-50"
                  aria-label="候选版本"
                >
                  <option value="">选择一个可发布版本</option>
                  {candidateOptions.map((build) => (
                    <option key={build.id} value={releaseRoute(build)}>{releaseSummary(build)} · 可发布</option>
                  ))}
                </select>
              </label>
              {policy.enabled ? (
                <p className="mt-2 text-xs leading-5 text-ink/45">灰度运行中不能更换候选版本；结束当前灰度后再选择。</p>
              ) : candidateOptions.length === 0 ? (
                <p className="mt-2 text-xs leading-5 text-ink/45">暂无可作为候选的版本，请先构建新版本。</p>
              ) : null}
            </section>

            <section aria-labelledby={`${titleId}-audience`} className="border-t border-edge/15 pt-6">
              <div>
                <p className="text-xs font-semibold text-accent-text">02</p>
                <h3 id={`${titleId}-audience`} className="mt-1 text-base font-semibold text-ink">谁能看到候选版？</h3>
                <p className="mt-1 text-xs leading-5 text-ink/45">规则从上到下匹配；没有命中时始终使用线上版本。</p>
              </div>

              {enabledGroups.length > 0 ? (
                <div className="mt-3 space-y-2">
                  {enabledGroups.map((group, index) => (
                    <div key={group.id} className="rounded-xl border border-edge/15 bg-canvas/35 px-4 py-3">
                      <div className="flex items-center gap-2">
                        <span className="flex h-6 w-6 items-center justify-center rounded-md bg-accent/10 font-mono text-[11px] font-semibold text-accent-text">
                          {index + 1}
                        </span>
                        <p className="text-sm font-medium text-ink">{group.name}</p>
                        <span className="ml-auto text-[11px] text-ink/35">
                          {group.action === 'candidate' ? '候选版' : '线上版'}
                        </span>
                      </div>
                      <p className="mt-2 text-xs leading-5 text-ink/50">{summarizeRolloutRuleGroup(group)}</p>
                    </div>
                  ))}
                </div>
              ) : (
                <div className="mt-3 rounded-xl border border-dashed border-edge/20 bg-canvas/20 px-4 py-4">
                  <p className="text-sm font-medium text-ink">添加一个常用条件</p>
                  <p className="mt-1 text-xs leading-5 text-ink/45">选模板后仍可进入高级规则细调。</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <button type="button" onClick={() => addPreset('sample')} className="mofu-btn-ghost px-3 py-2.5">
                      随机开放 10%
                    </button>
                    <button type="button" onClick={() => addPreset('preview')} className="mofu-btn-ghost px-3 py-2.5">
                      预览链接 ?preview=yes
                    </button>
                    <button type="button" onClick={() => addPreset('mobile')} className="mofu-btn-ghost px-3 py-2.5">
                      仅手机访问
                    </button>
                  </div>
                </div>
              )}

              <button
                ref={advancedRef}
                type="button"
                onClick={() => setShowAdvanced((current) => !current)}
                className="mt-3 flex min-h-11 w-full items-center justify-between rounded-xl border border-edge/15 bg-canvas/25 px-4 py-3 text-left text-sm font-medium text-ink transition hover:border-edge/30"
                aria-expanded={showAdvanced}
              >
                <span>{showAdvanced ? '收起高级规则' : '编辑高级规则'}</span>
                <ChevronDown className={`h-4 w-4 text-ink/40 transition ${showAdvanced ? 'rotate-180' : ''}`} />
              </button>

              {showAdvanced ? (
                <div className="mt-4 rounded-xl border border-edge/15 bg-canvas/15 p-3 sm:p-4">
                  <ConditionalRolloutRuleEditor draft={draft} onChange={setDraft} />
                </div>
              ) : null}
            </section>

            {showValidation && validationErrors.length > 0 ? (
              <div
                ref={validationRef}
                tabIndex={-1}
                role="alert"
                className="rounded-xl border border-danger/25 bg-danger/10 px-4 py-3 text-sm text-danger-text outline-none"
              >
                <p className="font-medium">还有几项没有设置好：</p>
                <ul className="mt-2 list-disc space-y-1 pl-5 text-xs leading-5">
                  {validationErrors.map((validationError) => <li key={validationError}>{validationError}</li>)}
                </ul>
              </div>
            ) : null}

            {localError ? (
              <div
                ref={errorRef}
                role="alert"
                tabIndex={-1}
                className="rounded-xl border border-danger/25 bg-danger/10 px-4 py-3 text-sm text-danger-text outline-none"
              >
                {localError}
              </div>
            ) : null}
            </div>
          </fieldset>
        </div>

        <footer className="border-t border-edge/15 bg-panel px-5 pb-[max(1.25rem,env(safe-area-inset-bottom))] pt-4 sm:px-6">
          <div className="flex flex-col-reverse gap-2 sm:flex-row sm:items-center sm:justify-between">
            <p className="text-xs text-ink/40">
              {policy.enabled ? '灰度运行中，保存后立即生效。' : '保存设置不会自动开始灰度。'}
            </p>
            <div className="flex gap-2">
              <button type="button" onClick={requestClose} disabled={pending} className="mofu-btn-ghost flex-1 px-4 py-2.5 sm:flex-none">
                取消
              </button>
              <button
                type="button"
                onClick={() => void save()}
                disabled={
                  !hasChanges
                  || pending
                  || isBusy
                  || (policy.buildMode === 'immediate' && !adoptionConfirmed)
                }
                className="mofu-btn-primary flex-1 px-5 py-2.5 sm:flex-none"
              >
                {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
                {policy.buildMode === 'immediate' ? '确认开启候选发布' : '保存设置'}
              </button>
            </div>
          </div>
        </footer>
      </aside>
      <ConfirmDialog
        open={discardConfirmOpen}
        title="放弃未保存的灰度设置？"
        description="关闭后，本次编辑的候选版本和分流规则草稿将不会保存。"
        confirmLabel="放弃修改"
        cancelLabel="继续编辑"
        tone="danger"
        onCancel={() => setDiscardConfirmOpen(false)}
        onConfirm={() => {
          setDiscardConfirmOpen(false);
          onClose();
        }}
      />
    </div>
  );
}

interface ConfirmationDialogProps {
  action: ConfirmedPolicyAction;
  stable: ReleaseBuild | null;
  change?: CanaryChange;
  refreshRequired?: boolean;
  onRefresh?: () => void;
  candidate: ReleaseBuild | null;
  pending: boolean;
  error: string | null;
  returnFocusTo: HTMLElement | null;
  fallbackFocusRef: Readonly<{ current: HTMLElement | null }>;
  onCancel: () => void;
  onConfirm: () => void;
}

function ConfirmationDialog({
  action,
  stable,
  change,
  refreshRequired,
  onRefresh,
  candidate,
  pending,
  error,
  returnFocusTo,
  fallbackFocusRef,
  onCancel,
  onConfirm,
}: ConfirmationDialogProps) {
  const titleId = useId();
  const descriptionId = useId();
  const errorId = useId();
  const dialogRef = useRef<HTMLElement>(null);
  const cancelRef = useRef<HTMLButtonElement>(null);
  const errorRef = useRef<HTMLDivElement>(null);
  const [isolationConfirmed, setIsolationConfirmed] = useState(false);
  const [adopted, setAdopted] = useState(false);
  const checkCache = action === 'resume' && !change?.previous;
  const versionLabel = candidate ? releaseLabel(candidate) : '候选版本';
  const copy = {
    pause: {
      title: '暂停灰度？',
      description: stable && candidate
        ? `线上 ${releaseSummary(stable)} 将接收全部新访问。候选 ${releaseSummary(candidate)} 的流量降至 0%，保留现有规则。`
        : '暂停后，所有新访问都会使用线上版本；候选版本和规则会保留。',
      confirm: '确认暂停',
      tone: 'mofu-btn-primary',
    },
    resume: change ? {
      title: '确认按比例灰度',
      description: `线上 ${releaseSummary(change.stable)}，候选 ${releaseSummary(change.candidate)}。候选流量从 ${change.previous}% 调整到 ${change.percent}%。`,
      confirm: '确认应用比例',
      tone: 'mofu-btn-primary',
    } : {
      title: '开始灰度？',
      description: `开始后，命中访问条件的人会立即使用 ${versionLabel}。`,
      confirm: '确认开始灰度',
      tone: 'mofu-btn-primary',
    },
    discard: {
      title: '结束灰度？',
      description: `线上版本保持不变，${versionLabel} 会回到版本记录，不再接收灰度流量。`,
      confirm: '确认结束灰度',
      tone: 'mofu-btn-danger',
    },
  }[action];

  useEffect(() => {
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    cancelRef.current?.focus();
    return () => {
      document.body.style.overflow = previousOverflow;
      restoreFocus(returnFocusTo, fallbackFocusRef);
    };
  }, [fallbackFocusRef, returnFocusTo]);

  useEffect(() => {
    if (error) errorRef.current?.focus();
  }, [error]);

  const confirmDisabled = pending || refreshRequired || (checkCache && !isolationConfirmed) || (change?.adopt && !adopted);

  return (
    <div
      className="fixed inset-0 z-[90] flex items-center justify-center bg-ink/30 px-4 py-8"
      role="presentation"
      onMouseDown={(event) => {
        if (event.target === event.currentTarget && !pending) onCancel();
      }}
    >
      <section
        ref={dialogRef}
        role="dialog"
        aria-modal="true"
        aria-busy={pending}
        aria-labelledby={titleId}
        aria-describedby={`${descriptionId}${error ? ` ${errorId}` : ''}`}
        onKeyDown={(event) => {
          if (event.key === 'Escape' && !pending) onCancel();
          trapDialogFocus(event, dialogRef.current);
        }}
        className="mofu-card max-h-[90dvh] w-full max-w-md overflow-y-auto break-words shadow-[var(--modal-shadow)]"
      >
        <div className="flex items-start justify-between gap-4 border-b border-edge/15 px-5 py-5">
          <div>
            <h2 id={titleId} className="font-heading text-lg font-semibold text-ink">{copy.title}</h2>
            <p id={descriptionId} className="mt-2 text-sm leading-6 text-ink/55">{copy.description}</p>
          </div>
          <button type="button" onClick={onCancel} disabled={pending} className="mofu-btn-ghost h-9 w-9 shrink-0 p-0" aria-label="关闭确认窗口">
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="space-y-4 px-5 py-5">
          {change?.percent === 100 && <p className="text-sm leading-6">100% 仍是灰度，线上版本保持不变。全量发布才会替换线上版本。</p>}
          {change?.adopt && <label className="flex items-start gap-3 text-sm leading-6">
            <input type="checkbox" checked={adopted} onChange={event => setAdopted(event.target.checked)}
              className="mt-1 h-5 w-5 shrink-0 accent-current" />
            我确认开启候选发布。后续构建需手动上线，此设置不可撤销。
          </label>}
          {checkCache ? (
            <div className="rounded-xl border border-pending/25 bg-pending/10 px-4 py-3">
              <label className="flex items-start gap-3">
                <input
                  type="checkbox"
                  checked={isolationConfirmed}
                  onChange={(event) => setIsolationConfirmed(event.target.checked)}
                  className="mt-0.5 h-5 w-5 shrink-0 rounded border-edge/30 bg-panel text-ink focus:ring-ink/25"
                />
                <span>
                  <span className="block text-sm font-medium text-ink">我已完成上线前缓存检查</span>
                  <span className="mt-1 block text-xs leading-5 text-ink/50">线上版和候选版没有活动 Service Worker，历史共享缓存也已清理。</span>
                </span>
              </label>
              <details className="mt-3 border-t border-edge/15 pt-3 text-xs leading-5 text-ink/45">
                <summary className="font-medium text-ink/60">为什么需要检查？</summary>
                <p className="mt-2">Service Worker 或不遵守 private、no-store 的 CDN 可能跳过选版，导致两套资源混用。</p>
              </details>
            </div>
          ) : null}

          {error ? (
            <div
              ref={errorRef}
              id={errorId}
              role="alert"
              tabIndex={-1}
              className="rounded-xl border border-danger/25 bg-danger/10 px-4 py-3 text-sm leading-6 text-danger-text outline-none"
            >
              {error}
              {refreshRequired && onRefresh && <button type="button" className="ml-2 underline underline-offset-4" onClick={onRefresh}>刷新策略</button>}
            </div>
          ) : null}

          <div className="flex flex-wrap justify-end gap-2">
            <button ref={cancelRef} type="button" onClick={onCancel} disabled={pending} className="mofu-btn-ghost px-4 py-2.5">取消</button>
            <button type="button" onClick={onConfirm} disabled={confirmDisabled} className={`${copy.tone} px-4 py-2.5`}>
              {pending ? <Loader2 className="h-4 w-4 animate-spin" /> : null}
              {copy.confirm}
            </button>
          </div>
        </div>
      </section>
    </div>
  );
}

export default function ConditionalRolloutPanel({
  offline = false,
  onRefresh,
  policy,
  builds,
  isBusy = false,
  preselectedCandidateId = null,
  onPreselectConsumed,
  comparisonSlot,
  onSave,
  onPause,
  onResume,
  onPromote,
  onDiscard,
  onDirtyChange,
}: ConditionalRolloutPanelProps) {
  useLocale();
  const titleId = useId();
  const moreActionsId = useId();
  const returnFocusRef = useRef<HTMLElement | null>(null);
  const primaryActionRef = useRef<HTMLButtonElement>(null);
  const moreContainerRef = useRef<HTMLDivElement>(null);
  const moreButtonRef = useRef<HTMLButtonElement>(null);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [drawerInitialCandidateId, setDrawerInitialCandidateId] = useState<number | null>(null);
  const [moreOpen, setMoreOpen] = useState(false);
  const [confirmation, setConfirmation] = useState<PolicyConfirmationSnapshot | null>(null);
  const [pendingAction, setPendingAction] = useState<PolicyAction | null>(null);
  const [refreshRequired, setRefreshRequired] = useState(false);
  const [drawerDirty, setDrawerDirty] = useState(false);
  const [quickDirty, setQuickDirty] = useState(false);
  const [selection, setSelection] = useState<{ revision: number; id: number } | null>(null);
  const [localError, setLocalError] = useState<string | null>(null);
  const [lastResult, setLastResult] = useState<PolicyAction | number | null>(null);
  const announcement = lastResult == null ? formError(localError) : typeof lastResult === 'number'
    ? `灰度目标已更新为 ${lastResult}%。`
    : {
      pause: '灰度已暂停。',
      resume: '灰度已开始。',
      promote: '全量发布请求已提交。',
      discard: '灰度已结束。',
    }[lastResult];

  const stableBuild = policy.stableBuild ?? builds.find((build) => build.isCurrent) ?? null;
  const configured = simpleCanaryPercent(policy);
  const quick = !offline && configured !== null && stableBuild?.status === 'active' &&
    !builds.some(build => build.isCurrent && build.id !== stableBuild.id);
  useEffect(() => {
    onDirtyChange?.(drawerDirty || quickDirty);
    return () => onDirtyChange?.(false);
  }, [drawerDirty, quickDirty, onDirtyChange]);

  useEffect(() => {
    if (preselectedCandidateId != null) {
      if (quick && !policy.enabled) {
        setSelection({ revision: policy.revision, id: preselectedCandidateId });
      } else {
        setDrawerInitialCandidateId(preselectedCandidateId);
        setSettingsOpen(true);
      }
      onPreselectConsumed?.();
    }
  }, [preselectedCandidateId, onPreselectConsumed, quick, policy.enabled, policy.revision]);

  const candidateBuild = findCandidateBuild(policy, builds);
  const status = getPolicyStatus(policy);
  const savedPair = stableBuild && candidateBuild && candidateBuild.id === policy.candidateBuildId
    && stableBuild.version !== candidateBuild.version;
  const sameLabel = savedPair && releaseLabel(stableBuild) === releaseLabel(candidateBuild);
  const displayBuild = sameLabel ? releaseSummary : releaseLabel;
  const enabledGroups = policy.rules.groups.filter((group) => group.enabled);
  const candidateGroups = enabledGroups.filter((group) => group.action === 'candidate');
  const canStart = policy.buildMode === 'stage'
    && candidateBuild != null
    && candidateGroups.length > 0;

  useEffect(() => {
    if (!moreOpen) return undefined;

    function closeOnOutsidePointer(event: PointerEvent) {
      if (event.target instanceof Node && !moreContainerRef.current?.contains(event.target)) {
        setMoreOpen(false);
      }
    }

    function closeOnEscape(event: KeyboardEvent) {
      if (event.key !== 'Escape') return;
      event.preventDefault();
      setMoreOpen(false);
      moreButtonRef.current?.focus();
    }

    document.addEventListener('pointerdown', closeOnOutsidePointer);
    document.addEventListener('keydown', closeOnEscape);
    return () => {
      document.removeEventListener('pointerdown', closeOnOutsidePointer);
      document.removeEventListener('keydown', closeOnEscape);
    };
  }, [moreOpen]);

  function openSettings(trigger?: HTMLElement) {
    returnFocusRef.current = trigger ?? (document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null);
    setLocalError(null);
    setMoreOpen(false);
    setSettingsOpen(true);
  }

  function openConfirmation(action: PolicyAction, trigger?: HTMLElement, change?: CanaryChange) {
    returnFocusRef.current = trigger ?? (document.activeElement instanceof HTMLElement
      ? document.activeElement
      : null);
    setLocalError(null);
    setMoreOpen(false);
    setRefreshRequired(false);
    setConfirmation({
      action,
      change,
      stable: stableBuild,
      project: policy.project,
      revision: policy.revision,
      candidate: change?.candidate ?? (candidateBuild ? { ...candidateBuild } : null),
    });
  }

  async function runConfirmedAction(snapshot: PolicyConfirmationSnapshot) {
    const { action } = snapshot;
    const callback = {
      pause: onPause,
      resume: onResume,
      promote: onPromote,
      discard: onDiscard,
    }[action];
    setLastResult(null);
    setPendingAction(action);
    setLocalError(null);
    try {
      if (snapshot.project !== policy.project) {
        throw new Error('项目已经切换，请重新确认。');
      }
      if (snapshot.change) {
        const selected = builds.find(build => build.id === snapshot.change?.candidate.id) ??
          (candidateBuild?.id === snapshot.change.candidate.id ? candidateBuild : null);
        if (!quick || snapshot.revision !== policy.revision || snapshot.stable?.id !== stableBuild?.id ||
          !selected || selected.version !== snapshot.change.candidate.version || !isReleaseBuildPublishable(selected)) {
          throw new ApiError('灰度策略已经变化，请刷新后重试。', 409);
        }
        await onSave(snapshot.change.input);
      } else {
        await callback({ expectedRevision: snapshot.revision });
      }
      setLastResult(snapshot.change?.percent ?? action);
      setConfirmation(null);
    } catch (error) {
      setRefreshRequired(error instanceof ApiError && (error.status === 409 || error.outcomeUnknown || error.status === 401 || error.status === 403));
      setLocalError(errorMessage(error));
    } finally {
      setPendingAction(null);
    }
  }

  const actionsDisabled = isBusy || pendingAction != null;

  return (
    <section aria-labelledby={titleId} className="mofu-card relative overflow-visible">
      <div className="rounded-xl">
        <div className="flex flex-col gap-5 px-5 py-5 sm:px-6 sm:py-6">
          <div className="flex items-start justify-between gap-4">
            <div className="flex min-w-0 items-start gap-3">
              <span className="flex h-10 w-10 shrink-0 items-center justify-center rounded-xl border border-accent/20 bg-accent/10 text-accent-text">
                <FlaskConical className="h-[18px] w-[18px]" />
              </span>
              <div className="min-w-0">
                <h2 id={titleId} className="font-heading text-base font-semibold text-ink">灰度发布</h2>
                <p className="mt-1 text-xs leading-5 text-ink-secondary">
                  {offline ? '站点已下线。这里显示已保存的分流设置。'
                    : policy.enabled ? '暂停后，新访问回到线上版。全量发布会用候选版替换线上版。'
                    : '只让符合条件的访问使用候选版本。'}
                </p>
              </div>
            </div>
            <span className={`max-w-[45%] shrink-0 rounded-full border px-3 py-1.5 text-center text-xs font-semibold ${status.tone}`}>
              {offline ? '已下线' : status.label}
            </span>
          </div>

          <div className="rounded-2xl border border-edge/15 bg-canvas/70 px-4 py-4 sm:px-5">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
              <span className="inline-flex max-w-full items-center gap-1.5 break-all rounded-md border border-edge/15 bg-panel px-2.5 py-1 font-mono text-xs font-semibold text-ink">
                {!offline && stableBuild && <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-success" aria-hidden="true" />}
                线上 {stableBuild ? displayBuild(stableBuild) : '—'}
              </span>
              <ArrowRight className="h-4 w-4 text-ink-tertiary" aria-hidden="true" />
              <span className={`inline-flex max-w-full items-center gap-1.5 break-all rounded-md border px-2.5 py-1 font-mono text-xs font-semibold ${candidateBuild ? 'border-edge/15 bg-panel text-ink' : 'border-dashed border-edge/15 text-ink-tertiary'}`}>
                {!offline && policy.enabled && candidateBuild ? <span className="h-1.5 w-1.5 shrink-0 rounded-full bg-warning" aria-hidden="true" /> : null}
                候选 {candidateBuild ? displayBuild(candidateBuild) : '未选择'}
              </span>
              {!offline && candidateBuild?.versionUrl ? (
                <PreviewActions
                  project={policy.project}
                  version={candidateBuild.version}
                  href={candidateBuild.versionUrl}
                  className="ml-auto inline-flex min-h-8 items-center gap-1.5 rounded-lg border border-edge/15 bg-panel px-2.5 text-xs font-medium text-ink transition hover:bg-raised"
                >
                  预览
                  <ArrowUpRight className="h-3.5 w-3.5" />
                </PreviewActions>
              ) : null}
            </div>

            <div className="mt-4" aria-label="流量分流示意">
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-ink-secondary [overflow-wrap:anywhere]">
                <span>
                  {!stableBuild ? '暂无线上版本' : policy.enabled && configured !== null
                    ? `线上目标 ${100 - configured}%`
                    : policy.enabled && candidateBuild
                    ? `默认流量 → 稳定版 ${stableBuild ? releaseLabel(stableBuild) : '线上'}`
                    : '线上目标 100%'}
                </span>
                <span className="font-mono">
                  {!stableBuild ? '尚未分流' : policy.enabled && configured !== null
                    ? `候选目标 ${configured}%`
                    : policy.enabled && candidateBuild
                    ? `条件命中 (${candidateGroups.length} 组) → ${releaseLabel(candidateBuild)}`
                    : '候选流量 0%'}
                </span>
              </div>
              {stableBuild && configured !== null && <div className="mt-2 flex h-2 w-full justify-end overflow-hidden rounded-full bg-ink/15">
                <div className="h-full bg-accent motion-safe:transition-[width] motion-safe:duration-300" style={{ width: `${policy.enabled ? configured : 0}%` }} />
              </div>}
            </div>

            <div className="mt-3.5 border-t border-edge/10 pt-3">
              {quick && quickDirty && (
                <p role="status" className="mb-2 text-xs font-medium leading-5 text-accent-text">
                  草稿尚未生效。上方仍显示已保存的分流目标。
                </p>
              )}
              {policy.buildMode === 'immediate' ? (
                <p className="text-sm text-ink/55">{status.detail}</p>
              ) : configured !== null && quick ? null : enabledGroups.length > 0 ? (
                <div className="flex items-start gap-3">
                  <div className="min-w-0 flex-1">
                    <p className="text-sm font-medium text-ink">{enabledGroups.length} 组访问条件</p>
                    <p className="mt-1 line-clamp-2 text-xs leading-5 text-ink/45">
                      {candidateGroups[0]
                        ? `${candidateGroups[0].name}：${summarizeRolloutRuleGroup(candidateGroups[0])}`
                        : '当前规则只会回到线上版本。'}
                    </p>
                  </div>
                  <ShieldCheck className="mt-0.5 h-4 w-4 shrink-0 text-ink/55" aria-hidden="true" />
                </div>
              ) : (
                <p className="text-sm text-ink/45">还没有访问条件，所有人都会继续使用线上版本。</p>
              )}
              {configured === null && <p className="mt-2 text-xs leading-5 text-ink-secondary">已保留高级规则。请在分流设置中调整条件，无法直接按单一比例修改。</p>}
            </div>
            {quick && <CanaryControls key={`${policy.project}:${policy.revision}:${stableBuild.id}`}
              policy={policy} builds={builds} stable={stableBuild} configured={configured}
              preselectedId={selection?.revision === policy.revision ? selection.id : null}
              disabled={actionsDisabled || !!confirmation || settingsOpen}
              onDirtyChange={setQuickDirty}
              onReview={(change, trigger) => openConfirmation('resume', trigger, change)}
              onPause={trigger => openConfirmation('pause', trigger)} />}
          </div>

          {!confirmation && localError ? (
            <div role="alert" className="rounded-xl border border-danger/25 bg-danger/10 px-4 py-3 text-sm text-danger-text">
              {formError(localError)}
            </div>
          ) : null}
          {savedPair ? comparisonSlot : null}
          <p className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</p>

          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            {policy.buildMode === 'immediate' ? (
              <button ref={primaryActionRef} type="button" onClick={(event) => openSettings(event.currentTarget)} disabled={actionsDisabled} className="mofu-btn-primary min-h-11 px-5 py-2.5">
                <Settings2 className="h-4 w-4" />
                开启候选发布
              </button>
            ) : policy.enabled && candidateBuild ? (
              <button ref={primaryActionRef} type="button" onClick={(event) => openConfirmation('promote', event.currentTarget)} disabled={actionsDisabled} className="mofu-btn-primary min-h-11 min-w-0 px-5 py-2.5" aria-label={`全量发布 ${releaseLabel(candidateBuild)}`}>
                <Rocket className="h-4 w-4 shrink-0" />
                <span className="min-w-0 whitespace-normal [overflow-wrap:anywhere]">全量发布 {releaseLabel(candidateBuild)}</span>
              </button>
            ) : canStart && !quick ? (
              <button ref={primaryActionRef} type="button" onClick={(event) => openConfirmation('resume', event.currentTarget)} disabled={actionsDisabled} className="mofu-btn-primary min-h-11 px-5 py-2.5">
                <Rocket className="h-4 w-4" />
                开始灰度
              </button>
            ) : (
              <button ref={primaryActionRef} type="button" onClick={(event) => openSettings(event.currentTarget)} disabled={actionsDisabled} className="mofu-btn-primary min-h-11 px-5 py-2.5">
                <Settings2 className="h-4 w-4" />
                设置灰度
              </button>
            )}

            {policy.buildMode === 'stage' && candidateBuild ? (
              <div ref={moreContainerRef} className="relative sm:ml-auto">
                <button
                  ref={moreButtonRef}
                  type="button"
                  onClick={() => setMoreOpen((current) => !current)}
                  disabled={actionsDisabled}
                  className="mofu-btn-ghost min-h-11 w-full px-4 py-2.5 sm:w-11 sm:px-0"
                  aria-label="更多操作"
                  aria-expanded={moreOpen}
                  aria-controls={moreOpen ? moreActionsId : undefined}
                >
                  <MoreHorizontal className="h-4 w-4" />
                  <span className="sm:sr-only">更多操作</span>
                </button>
                {moreOpen ? (
                  <div id={moreActionsId} className="absolute bottom-full right-0 z-20 mb-2 w-full min-w-44 rounded-xl border border-edge/15 bg-panel p-1.5 shadow-[var(--modal-shadow)] sm:w-48">
                    <button
                      type="button"
                      onClick={() => openSettings(moreButtonRef.current ?? undefined)}
                      className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-ink-secondary transition hover:bg-raised hover:text-ink"
                    >
                      <Settings2 className="h-4 w-4" />
                      编辑分流
                    </button>
                    {policy.enabled ? (
                      <button type="button" onClick={() => openConfirmation('pause', moreButtonRef.current ?? undefined)} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-ink-secondary transition hover:bg-raised hover:text-ink">
                        <CirclePause className="h-4 w-4" />
                        暂停灰度
                      </button>
                    ) : null}
                    <button type="button" onClick={() => openConfirmation('discard', moreButtonRef.current ?? undefined)} className="flex min-h-10 w-full items-center gap-2 rounded-lg px-3 py-2 text-left text-sm text-danger-text transition hover:bg-danger/10">
                      <X className="h-4 w-4" />
                      结束灰度
                    </button>
                  </div>
                ) : null}
              </div>
            ) : null}
          </div>
        </div>
      </div>

      {settingsOpen ? (
        <SettingsDrawer
          offline={offline}
          policy={policy}
          builds={builds}
          isBusy={isBusy}
          initialCandidateBuildId={drawerInitialCandidateId}
          returnFocusTo={returnFocusRef.current}
          fallbackFocusRef={primaryActionRef}
          onSave={onSave}
          onDirtyChange={setDrawerDirty}
          onClose={() => {
            setSettingsOpen(false);
            setDrawerInitialCandidateId(null);
          }}
        />
      ) : null}

      {confirmation?.action === 'promote' && confirmation.candidate ? (
        <ReleaseConfirmationDialog
          build={confirmation.candidate}
          pending={pendingAction === 'promote'}
          error={formError(localError)}
          returnFocusTo={returnFocusRef.current}
          fallbackFocusRef={primaryActionRef}
          description={confirmation.stable
            ? `候选 ${releaseSummary(confirmation.candidate)} 将替换线上 ${releaseSummary(confirmation.stable)}。灰度结束，新访问使用新版本。`
            : `${releaseSummary(confirmation.candidate)} 会成为新的线上版本，所有访问都会使用它，当前灰度随即结束。`}
          onCancel={() => setConfirmation(null)}
          onConfirm={() => void runConfirmedAction(confirmation)}
        />
      ) : confirmation && confirmation.action !== 'promote' ? (
        <ConfirmationDialog
          action={confirmation.action}
          stable={confirmation.stable}
          change={confirmation.change}
          refreshRequired={refreshRequired}
          onRefresh={onRefresh && (() => { setConfirmation(null); setLocalError(null); onRefresh(); })}
          candidate={confirmation.candidate}
          pending={pendingAction === confirmation.action}
          error={formError(localError)}
          returnFocusTo={returnFocusRef.current}
          fallbackFocusRef={primaryActionRef}
          onCancel={() => setConfirmation(null)}
          onConfirm={() => void runConfirmedAction(confirmation)}
        />
      ) : null}
    </section>
  );
}
