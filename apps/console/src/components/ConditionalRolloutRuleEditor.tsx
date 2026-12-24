import { useId, useRef, useState } from 'react';
import {
  ArrowDown,
  ArrowUp,
  Check,
  Plus,
  Trash2,
} from 'lucide-react';
import type {
  ConditionalRolloutCondition,
  RolloutDevice,
  RolloutKeyValueOperator,
  RolloutPolicyDraft,
  RolloutRuleGroup,
} from '../types';
import {
  createRolloutCondition,
  createRolloutRuleGroup,
  getRolloutConditionSourceLabel,
  isForbiddenRolloutHeaderName,
  moveRolloutRuleGroup,
  ROLLOUT_RULE_LIMITS,
  summarizeRolloutRuleGroup,
  type RolloutConditionSource,
} from '../utils/conditional-rollout';

export interface ConditionalRolloutRuleEditorProps {
  draft: RolloutPolicyDraft;
  onChange: (draft: RolloutPolicyDraft) => void;
}

const CONDITION_SOURCES: RolloutConditionSource[] = [
  'query',
  'percentage',
  'cookie',
  'header',
  'path',
  'domain',
  'device',
  'ip',
];

const DEVICE_OPTIONS: Array<{ value: RolloutDevice; label: string }> = [
  { value: 'mobile', label: '手机' },
  { value: 'tablet', label: '平板' },
  { value: 'desktop', label: '桌面端' },
];

const KEY_VALUE_OPERATOR_OPTIONS: Array<{
  value: RolloutKeyValueOperator;
  label: string;
}> = [
  { value: 'exists', label: '存在' },
  { value: 'equals', label: '等于' },
  { value: 'oneOf', label: '是其中之一' },
];

interface ConditionEditorProps {
  group: RolloutRuleGroup;
  condition: ConditionalRolloutCondition;
  conditionIndex: number;
  onChange: (condition: ConditionalRolloutCondition) => void;
  onRemove: () => void;
}

function ConditionEditor({
  group,
  condition,
  conditionIndex,
  onChange,
  onRemove,
}: ConditionEditorProps) {
  const fieldId = useId();
  const conditionName = `${group.name || '未命名规则'}的第 ${conditionIndex + 1} 个条件`;

  return (
    <fieldset className="rounded-xl border border-edge/15 bg-canvas/35 p-3">
      <legend className="sr-only">{conditionName}</legend>
      <div className="grid gap-3 lg:grid-cols-[150px_minmax(0,1fr)_auto]">
        <label className="block">
          <span className="mb-1.5 block text-xs font-medium text-ink/50">条件来源</span>
          <select
            data-condition-source
            value={condition.source}
            onChange={(event) => onChange(createRolloutCondition(
              event.target.value as RolloutConditionSource,
            ))}
            className="mofu-input min-h-10"
            aria-label={`${conditionName}的来源`}
          >
            {CONDITION_SOURCES.map((source) => (
              <option key={source} value={source}>
                {getRolloutConditionSourceLabel(source)}
              </option>
            ))}
          </select>
        </label>

        <div className="min-w-0">
          {(condition.source === 'query'
            || condition.source === 'cookie'
            || condition.source === 'header') ? (
            <div className="grid gap-2 sm:grid-cols-[minmax(120px,0.8fr)_140px_minmax(160px,1.2fr)]">
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium text-ink/50">
                  {condition.source === 'header' ? '请求头名称' : '名称'}
                </span>
                <input
                  id={`${fieldId}-key`}
                  value={condition.key}
                  onChange={(event) => onChange({ ...condition, key: event.target.value })}
                  className="mofu-input min-h-10 font-mono"
                  placeholder={condition.source === 'query'
                    ? 'preview'
                    : condition.source === 'cookie'
                      ? 'beta'
                      : 'X-Channel'}
                />
              </label>
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium text-ink/50">匹配方式</span>
                <select
                  value={condition.operator}
                  onChange={(event) => {
                    const operator = event.target.value as RolloutKeyValueOperator;
                    const currentValues = condition.operator === 'oneOf'
                      ? condition.values
                      : condition.operator === 'equals'
                        ? [condition.value]
                        : [''];

                    if (operator === 'exists') {
                      onChange({ source: condition.source, key: condition.key, operator });
                    } else if (operator === 'oneOf') {
                      onChange({
                        source: condition.source,
                        key: condition.key,
                        operator,
                        values: currentValues,
                      });
                    } else {
                      onChange({
                        source: condition.source,
                        key: condition.key,
                        operator,
                        value: currentValues[0] ?? '',
                      });
                    }
                  }}
                  className="mofu-input min-h-10"
                >
                  {KEY_VALUE_OPERATOR_OPTIONS.map((option) => (
                    <option key={option.value} value={option.value}>{option.label}</option>
                  ))}
                </select>
              </label>
              {condition.operator === 'exists' ? (
                <div className="flex min-h-10 items-end pb-2 text-xs leading-5 text-ink/40">
                  只检查是否存在，不比较内容。
                </div>
              ) : condition.operator === 'oneOf' ? (
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium text-ink/50">候选值（每行一个）</span>
                  <textarea
                    value={condition.values.join('\n')}
                    onChange={(event) => onChange({
                      ...condition,
                      values: event.target.value.split('\n'),
                    })}
                    className="mofu-input min-h-20 resize-y leading-6"
                    placeholder={'staff\nqa'}
                    aria-label={`${conditionName}的候选值，每行一个`}
                  />
                </label>
              ) : (
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium text-ink/50">匹配值</span>
                  <input
                    value={condition.value || ''}
                    onChange={(event) => onChange({ ...condition, value: event.target.value })}
                    className="mofu-input min-h-10"
                    placeholder="yes"
                    aria-label={`${conditionName}的匹配值`}
                  />
                </label>
              )}
              {condition.source === 'header' && isForbiddenRolloutHeaderName(condition.key) ? (
                <p className="sm:col-span-3 text-xs leading-5 text-danger-text" role="alert">
                  这个安全敏感请求头不能用于灰度条件。
                </p>
              ) : null}
            </div>
          ) : condition.source === 'path' ? (
            <div className="grid gap-2 sm:grid-cols-[150px_minmax(0,1fr)]">
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium text-ink/50">匹配方式</span>
                <select
                  value={condition.operator}
                  onChange={(event) => onChange({
                    ...condition,
                    operator: event.target.value as 'equals' | 'prefix',
                  })}
                  className="mofu-input min-h-10"
                >
                  <option value="equals">完整路径等于</option>
                  <option value="prefix">路径前缀</option>
                </select>
              </label>
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium text-ink/50">路径</span>
                <input
                  value={condition.value}
                  onChange={(event) => onChange({ ...condition, value: event.target.value })}
                  className="mofu-input min-h-10 font-mono"
                  placeholder="/labs"
                  aria-label={`${conditionName}的路径`}
                />
              </label>
            </div>
          ) : condition.source === 'domain' ? (
            <div className="grid gap-2 sm:grid-cols-[150px_minmax(0,1fr)]">
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium text-ink/50">匹配方式</span>
                <select
                  value={condition.operator}
                  onChange={(event) => onChange({
                    ...condition,
                    operator: event.target.value as 'equals' | 'suffix',
                  })}
                  className="mofu-input min-h-10"
                >
                  <option value="equals">域名等于</option>
                  <option value="suffix">域名或其子域</option>
                </select>
              </label>
              <label className="block">
                <span className="mb-1.5 block text-xs font-medium text-ink/50">域名</span>
                <input
                  value={condition.value}
                  onChange={(event) => onChange({ ...condition, value: event.target.value })}
                  className="mofu-input min-h-10 font-mono"
                  placeholder="example.com"
                  aria-label={`${conditionName}的域名`}
                />
              </label>
            </div>
          ) : condition.source === 'percentage' ? (
            <label className="block">
              <span className="block text-xs font-medium text-ink/60">流量比例 (%)</span>
              <input type="number" className="mofu-input mt-1 min-h-10" min={1} max={100} step={1}
                aria-label={conditionName + '的流量比例'} required value={condition.percent || ''}
                onChange={event => onChange({ ...condition, percent: Number(event.target.value) })} />
              <span className="mt-1.5 block text-xs leading-5 text-ink-secondary">按浏览器随机分组，实际占比会波动。使用 HTTPS 并允许 Cookie 可保持分组。和其他条件组合时，选「全部满足」可限制范围。</span>
            </label>
          ) : condition.source === 'device' ? (
            <fieldset>
              <legend className="mb-1.5 text-xs font-medium text-ink/50">设备类型</legend>
              <div className="flex min-h-10 flex-wrap items-center gap-x-4 gap-y-2 rounded-lg border border-edge/15 bg-panel px-3 py-2">
                {DEVICE_OPTIONS.map((device) => (
                  <label key={device.value} className="inline-flex items-center gap-2 text-sm text-ink/70">
                    <input
                      type="checkbox"
                      checked={condition.devices.includes(device.value)}
                      onChange={(event) => onChange({
                        ...condition,
                        devices: event.target.checked
                          ? [...condition.devices, device.value]
                          : condition.devices.filter((value) => value !== device.value),
                      })}
                      className="h-4 w-4 rounded border-edge/30 bg-panel text-accent focus:ring-accent/30"
                    />
                    {device.label}
                  </label>
                ))}
              </div>
              <p className="mt-1.5 text-xs leading-5 text-ink/40">
                机器人始终使用线上稳定版，不参与设备灰度条件。
              </p>
            </fieldset>
          ) : (
            <label className="block">
              <span className="mb-1.5 block text-xs font-medium text-ink/50">IP 或 CIDR 网段</span>
              <textarea
                value={condition.cidrs.join('\n')}
                onChange={(event) => onChange({
                  ...condition,
                  cidrs: event.target.value.split('\n'),
                })}
                className="mofu-input min-h-20 resize-y font-mono leading-6"
                placeholder={'10.0.0.0/8\n192.168.1.10'}
                aria-label={`${conditionName}的 IP 或 CIDR，每行一个`}
              />
            </label>
          )}
        </div>

        <button
          type="button"
          onClick={onRemove}
          className="mofu-btn-ghost mt-6 h-10 w-10 p-0 text-ink/45 hover:text-danger-text"
          aria-label={`删除${conditionName}`}
          title="删除条件"
        >
          <Trash2 className="h-4 w-4" />
        </button>
      </div>
    </fieldset>
  );
}

export default function ConditionalRolloutRuleEditor({
  draft,
  onChange,
}: ConditionalRolloutRuleEditorProps) {
  const titleId = useId();
  const addRuleButtonRef = useRef<HTMLButtonElement>(null);
  const groupRefs = useRef(new Map<string, HTMLLIElement>());
  const [lastChange, setLastChange] = useState<'up' | 'down' | { name?: string; position?: number } | null>(null);
  const announcement = lastChange === 'up' ? '规则已上移。' : lastChange === 'down' ? '规则已下移。' :
    !lastChange ? '' : lastChange.position == null
      ? `规则“${lastChange.name || '未命名规则'}”已删除。`
      : `规则“${lastChange.name || '未命名规则'}”的第 ${lastChange.position} 个条件已删除。`;
  const totalConditionCount = draft.rules.groups.reduce(
    (total, group) => total + group.conditions.length,
    0,
  );

  function updateGroups(groups: RolloutRuleGroup[]) {
    onChange({
      ...draft,
      rules: {
        ...draft.rules,
        groups,
      },
    });
  }

  function updateRule(groupId: string, update: (group: RolloutRuleGroup) => RolloutRuleGroup) {
    updateGroups(draft.rules.groups.map((group) => (
      group.id === groupId ? update(group) : group
    )));
  }

  function removeRule(groupId: string) {
    const removedIndex = draft.rules.groups.findIndex((item) => item.id === groupId);
    const group = draft.rules.groups[removedIndex];
    const remainingGroups = draft.rules.groups.filter((item) => item.id !== groupId);
    updateGroups(remainingGroups);
    setLastChange({ name: group?.name });
    window.setTimeout(() => {
      const nextGroup = remainingGroups[Math.min(removedIndex, remainingGroups.length - 1)];
      if (!nextGroup) {
        addRuleButtonRef.current?.focus();
        return;
      }
      groupRefs.current
        .get(nextGroup.id)
        ?.querySelector<HTMLInputElement>('[data-rule-name]')
        ?.focus();
    }, 0);
  }

  function removeCondition(group: RolloutRuleGroup, conditionIndex: number) {
    const remainingConditions = group.conditions.filter((_, index) => index !== conditionIndex);
    updateRule(group.id, (current) => ({
      ...current,
      conditions: remainingConditions,
    }));
    setLastChange({ name: group.name, position: conditionIndex + 1 });
    window.setTimeout(() => {
      const groupElement = groupRefs.current.get(group.id);
      const conditionSources = groupElement?.querySelectorAll<HTMLSelectElement>('[data-condition-source]');
      if (conditionSources && conditionSources.length > 0) {
        conditionSources[Math.min(conditionIndex, conditionSources.length - 1)]?.focus();
        return;
      }
      groupElement?.querySelector<HTMLButtonElement>('[data-add-condition]')?.focus();
    }, 0);
  }

  function moveRule(groupId: string, direction: 'up' | 'down') {
    updateGroups(moveRolloutRuleGroup(draft.rules.groups, groupId, direction));
    setLastChange(direction);
  }

  return (
    <section aria-labelledby={titleId}>
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h3 id={titleId} className="text-sm font-semibold text-ink">
            匹配规则
          </h3>
          <p className="mt-1 text-xs leading-5 text-ink/45">
            从上到下检查，命中一组后停止。组内可以要求全部或任一条件满足。
          </p>
        </div>
        <button
          ref={addRuleButtonRef}
          type="button"
          onClick={() => updateGroups([
            ...draft.rules.groups,
            createRolloutRuleGroup(draft.rules.groups.length),
          ])}
          disabled={draft.rules.groups.length >= ROLLOUT_RULE_LIMITS.maxGroups}
          className="mofu-btn-ghost px-3 py-2"
          title={draft.rules.groups.length >= ROLLOUT_RULE_LIMITS.maxGroups
            ? `最多添加 ${ROLLOUT_RULE_LIMITS.maxGroups} 个规则组`
            : undefined}
        >
          <Plus className="h-4 w-4" />
          添加规则组
        </button>
      </div>

      <p className="sr-only" aria-live="polite" aria-atomic="true">{announcement}</p>

      <ol className="mt-3 space-y-3" aria-label="按命中顺序排列的灰度规则">
        {draft.rules.groups.map((group, groupIndex) => (
          <li
            key={group.id}
            ref={(node) => {
              if (node) groupRefs.current.set(group.id, node);
              else groupRefs.current.delete(group.id);
            }}
            className={`rounded-xl border bg-canvas/25 ${
              group.enabled ? 'border-edge/15' : 'border-edge/10 opacity-70'
            }`}
          >
            <div className="flex flex-wrap items-center gap-3 border-b border-edge/15 px-3 py-3 sm:px-4">
              <span
                className="flex h-8 min-w-8 items-center justify-center rounded-lg border border-edge/15 bg-panel px-2 font-mono text-xs font-semibold text-ink/55"
                aria-label={`匹配顺序 ${groupIndex + 1}`}
              >
                {groupIndex + 1}
              </span>
              <label className="min-w-[180px] flex-1">
                <span className="sr-only">规则组名称</span>
                <input
                  data-rule-name
                  value={group.name}
                  onChange={(event) => updateRule(group.id, (current) => ({
                    ...current,
                    name: event.target.value,
                  }))}
                  className="mofu-input min-h-9 font-medium"
                  aria-label={`第 ${groupIndex + 1} 个规则组的名称`}
                />
              </label>
              <label className="inline-flex items-center gap-2 text-xs font-medium text-ink/55">
                <input
                  type="checkbox"
                  checked={group.enabled}
                  onChange={(event) => updateRule(group.id, (current) => ({
                    ...current,
                    enabled: event.target.checked,
                  }))}
                  className="h-4 w-4 rounded border-edge/30 bg-panel text-accent focus:ring-accent/30"
                  aria-label={`启用规则组“${group.name || `第 ${groupIndex + 1} 组`}”`}
                />
                启用
              </label>
              <div className="flex items-center gap-1">
                <button
                  type="button"
                  onClick={() => moveRule(group.id, 'up')}
                  disabled={groupIndex === 0}
                  className="mofu-btn-ghost h-9 w-9 p-0"
                  aria-label={`上移规则“${group.name}”`}
                  title="上移"
                >
                  <ArrowUp className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => moveRule(group.id, 'down')}
                  disabled={groupIndex === draft.rules.groups.length - 1}
                  className="mofu-btn-ghost h-9 w-9 p-0"
                  aria-label={`下移规则“${group.name}”`}
                  title="下移"
                >
                  <ArrowDown className="h-4 w-4" />
                </button>
                <button
                  type="button"
                  onClick={() => removeRule(group.id)}
                  className="mofu-btn-ghost h-9 w-9 p-0 text-ink/45 hover:text-danger-text"
                  aria-label={`删除规则“${group.name}”`}
                  title="删除规则组"
                >
                  <Trash2 className="h-4 w-4" />
                </button>
              </div>
            </div>

            <div className="space-y-3 p-3 sm:p-4">
              <div className="grid gap-3 sm:grid-cols-2">
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium text-ink/50">组内条件</span>
                  <select
                    value={group.match}
                    onChange={(event) => updateRule(group.id, (current) => ({
                      ...current,
                      match: event.target.value as 'all' | 'any',
                    }))}
                    className="mofu-input min-h-10"
                    aria-label={`规则“${group.name}”的组内匹配方式`}
                  >
                    <option value="all">全部满足</option>
                    <option value="any">任一满足</option>
                  </select>
                </label>
                <label className="block">
                  <span className="mb-1.5 block text-xs font-medium text-ink/50">命中后使用</span>
                  <select
                    value={group.action}
                    onChange={(event) => updateRule(group.id, (current) => ({
                      ...current,
                      action: event.target.value as 'stable' | 'candidate',
                    }))}
                    className="mofu-input min-h-10"
                    aria-label={`规则“${group.name}”命中后的版本`}
                  >
                    <option value="candidate">候选版本</option>
                    <option value="stable">线上稳定版</option>
                  </select>
                </label>
              </div>

              <div className="space-y-2">
                {group.conditions.map((condition, conditionIndex) => (
                  <ConditionEditor
                    key={`${group.id}-${conditionIndex}`}
                    group={group}
                    condition={condition}
                    conditionIndex={conditionIndex}
                    onChange={(nextCondition) => updateRule(group.id, (current) => ({
                      ...current,
                      conditions: current.conditions.map((item, index) => (
                        index === conditionIndex ? nextCondition : item
                      )),
                    }))}
                    onRemove={() => removeCondition(group, conditionIndex)}
                  />
                ))}
              </div>

              <div className="flex flex-wrap items-center justify-between gap-3">
                <button
                  data-add-condition
                  type="button"
                  onClick={() => updateRule(group.id, (current) => ({
                    ...current,
                    conditions: [...current.conditions, createRolloutCondition('query')],
                  }))}
                  disabled={
                    group.conditions.length >= ROLLOUT_RULE_LIMITS.maxConditionsPerGroup
                    || totalConditionCount >= ROLLOUT_RULE_LIMITS.maxTotalConditions
                  }
                  className="mofu-btn-ghost px-3 py-2"
                  title={group.conditions.length >= ROLLOUT_RULE_LIMITS.maxConditionsPerGroup
                    ? `每组最多 ${ROLLOUT_RULE_LIMITS.maxConditionsPerGroup} 个条件`
                    : totalConditionCount >= ROLLOUT_RULE_LIMITS.maxTotalConditions
                      ? `全部规则最多 ${ROLLOUT_RULE_LIMITS.maxTotalConditions} 个条件`
                      : undefined}
                >
                  <Plus className="h-4 w-4" />
                  添加条件
                </button>
                <p
                  className="max-w-3xl text-xs leading-5 text-ink/50"
                  aria-label={`规则摘要：${summarizeRolloutRuleGroup(group)}`}
                >
                  {summarizeRolloutRuleGroup(group)}
                </p>
              </div>
            </div>
          </li>
        ))}
      </ol>

      {draft.rules.groups.length === 0 ? (
        <div className="mt-3 rounded-xl border border-dashed border-edge/20 px-4 py-8 text-center text-sm text-ink/45">
          暂无规则组。未命中任何规则时仍会使用线上稳定版。
        </div>
      ) : null}

      <div className="mt-3 flex items-start gap-2 rounded-xl border border-info/20 bg-info/10 px-4 py-3 text-xs leading-5 text-info-text">
        <Check className="mt-0.5 h-4 w-4 shrink-0" />
        <p>
          固定回退：没有命中、规则不可用或候选失效时，访问者都会使用线上稳定版。
          所有条件都可能由访问者伪造，只用于发布验证，不用于保护内容。
        </p>
      </div>
    </section>
  );
}
