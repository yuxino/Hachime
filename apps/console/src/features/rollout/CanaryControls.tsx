import { useEffect, useId, useState } from 'react';
import { ArrowUpRight } from 'lucide-react';
import type { ProjectReleasePolicy, ReleaseBuild, UpdateProjectReleasePolicyInput } from '../../types';
import { createRolloutRuleGroup } from '../../utils/conditional-rollout';
import { releaseHint, releaseLabel, releaseRoute } from '../../utils/release-identity';
import { isReleaseBuildPublishable } from '../../utils/release-build';
import { PreviewActions } from '../projects/PreviewActions';

export type CanaryChange = {
  stable: ReleaseBuild;
  candidate: ReleaseBuild;
  percent: number;
  previous: number;
  adopt: boolean;
  input: UpdateProjectReleasePolicyInput;
};

type Props = {
  policy: ProjectReleasePolicy;
  builds: readonly ReleaseBuild[];
  stable: ReleaseBuild;
  configured: number;
  preselectedId?: number | null;
  disabled: boolean;
  onReview: (change: CanaryChange, trigger: HTMLButtonElement) => void;
  onPause: (trigger: HTMLButtonElement) => void;
  onDirtyChange: (dirty: boolean) => void;
};

export function CanaryControls({ policy, builds, stable, configured, preselectedId, disabled, onReview, onPause, onDirtyChange }: Props) {
  const start = configured || 10;
  const [percent, setPercent] = useState(start);
  const [selection, setSelection] = useState<number | null | undefined>();
  const candidates = [...builds];
  if (policy.candidateBuild && !candidates.some(build => build.id === policy.candidateBuild?.id)) candidates.push(policy.candidateBuild);
  const choices = candidates.filter(build => build.id !== stable.id && isReleaseBuildPublishable(build)
    && (!build.project || build.project === policy.project));
  const selectedId = policy.enabled ? policy.candidateBuildId : selection === undefined
    ? preselectedId ?? policy.candidateBuildId : selection;
  const candidate = choices.find(build => build.id === selectedId);
  const dirty = percent !== start || selectedId !== policy.candidateBuildId;
  const description = useId();
  useEffect(() => {
    onDirtyChange(dirty);
    return () => onDirtyChange(false);
  }, [dirty, onDirtyChange]);

  function review(trigger: HTMLButtonElement) {
    if (!candidate || !Number.isInteger(percent) || percent < 1 || percent > 100) return;
    const group = policy.rules.groups[0] ?? { ...createRolloutRuleGroup(), name: '按比例试用' };
    onReview({
      stable, candidate, percent, previous: policy.enabled ? configured : 0,
      adopt: policy.buildMode === 'immediate',
      input: {
        expectedRevision: policy.revision, buildMode: 'stage', enabled: true,
        candidateBuildId: candidate.id,
        rules: { schemaVersion: 1, groups: [{ ...group, conditions: [{ source: 'percentage', percent }] }] },
      },
    }, trigger);
  }

  if (!choices.length) return <p className="text-sm text-ink-secondary">还没有可用的候选版本。请先发布另一个版本。</p>;

  return <fieldset disabled={disabled} className="min-w-0 space-y-3">
    <legend className="text-sm font-semibold text-ink">按比例灰度</legend>
    <div className="flex min-w-0 flex-wrap items-center gap-2">
      <select aria-label="按比例发布的候选版本" value={candidate ? releaseRoute(candidate) : ''} disabled={policy.enabled}
        className="mofu-input min-h-11 min-w-0 flex-1 text-sm disabled:opacity-70"
        onChange={event => setSelection(choices.find(build => String(releaseRoute(build)) === event.target.value)?.id ?? null)}>
        <option value="">选择候选版本</option>
        {choices.map(build => <option key={build.id} value={releaseRoute(build)}>
          {releaseLabel(build)}{releaseHint(build) ? ` · ${releaseHint(build)}` : ''}
        </option>)}
      </select>
      {candidate?.versionUrl && candidate.id !== policy.candidateBuildId && <PreviewActions
        project={policy.project} version={candidate.version} href={candidate.versionUrl} className="mofu-btn-ghost min-h-11 px-3 text-xs">
        预览 <ArrowUpRight size={14} aria-hidden="true" />
      </PreviewActions>}
    </div>
    <div className="flex flex-wrap items-center justify-between gap-2">
      <span className="text-xs text-ink-secondary">候选流量比例</span>
      <span className="font-mono text-lg font-semibold tabular-nums">{percent}%</span>
    </div>
    <input type="range" min="1" max="100" step="1" value={percent}
      aria-label="候选流量比例" aria-valuetext={percent + '%'} aria-describedby={description}
      onChange={event => setPercent(Number(event.target.value))}
      className="block min-h-7 w-full cursor-pointer accent-current disabled:cursor-not-allowed" />
    <div className="flex flex-wrap items-center gap-1.5">
      {[10, 25, 50, 100].map(value => <button type="button" key={value} aria-pressed={percent === value}
        className="min-h-10 rounded-lg border border-edge/15 px-3 text-xs font-medium hover:bg-raised aria-pressed:bg-ink aria-pressed:text-panel"
        onClick={() => setPercent(value)}>{value}%</button>)}
      {policy.enabled && <button type="button" onClick={event => onPause(event.currentTarget)} className="mofu-btn-ghost min-h-10 px-3 text-xs sm:ml-auto">停止灰度 · 0%</button>}
    </div>
    <p className="text-xs leading-5 text-ink-secondary" id={description}>{percent === 100
      ? '100% 仍是灰度。线上版本保持不变，随时可以停止；要替换线上版本，请选择全量发布。'
      : '按浏览器分配。比例是分流目标，实际访问量可能不同。调整后在下次打开页面时生效。'}</p>
    <div className="flex flex-wrap items-center justify-end gap-2">
      {dirty && <button type="button" className="mofu-btn-ghost min-h-11 px-3" onClick={() => { setSelection(policy.candidateBuildId); setPercent(start); }}>还原</button>}
      <button type="button" className="mofu-btn-primary min-h-11 px-4" onClick={event => review(event.currentTarget)}
        disabled={!candidate || (policy.enabled && !dirty)}>
        {policy.enabled ? '更新灰度比例' : '按比例开始灰度'}
      </button>
    </div>
  </fieldset>;
}
