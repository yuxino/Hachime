import type {
  ConditionalRolloutCondition,
  ProjectReleasePolicy,
  RolloutAction,
  RolloutDevice,
  RolloutPolicyDraft,
  RolloutRuleGroup,
  UpdateProjectReleasePolicyInput,
} from '../types';

export type RolloutConditionSource = ConditionalRolloutCondition['source'];
export type RolloutMoveDirection = 'up' | 'down';

export const ROLLOUT_RULE_LIMITS = {
  maxJsonBytes: 32 * 1024,
  maxGroups: 32,
  maxConditionsPerGroup: 16,
  maxTotalConditions: 128,
  maxGroupIdLength: 64,
  maxGroupNameLength: 120,
  maxKeyLength: 64,
  maxValueLength: 256,
  maxPathLength: 1024,
  maxValues: 32,
  maxCidrs: 32,
} as const;

const ROLLOUT_KEY_PATTERN = /^[A-Za-z0-9!#$%&'*+.^_`|~:-]+$/;
const ROLLOUT_GROUP_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

function hasControlCharacters(value: string) {
  return Array.from(value).some((character) => {
    const codePoint = character.codePointAt(0) ?? 0;
    return codePoint <= 0x1f || codePoint === 0x7f;
  });
}

const SOURCE_LABELS: Record<RolloutConditionSource, string> = {
  query: '查询参数',
  cookie: 'Cookie',
  header: '请求头',
  path: '路径',
  domain: '域名',
  percentage: '流量比例',
  device: '设备',
  ip: 'IP',
};

const DEVICE_LABELS: Record<RolloutDevice, string> = {
  mobile: '手机',
  tablet: '平板',
  desktop: '桌面端',
  bot: '机器人',
};

const ACTION_LABELS: Record<RolloutAction, string> = {
  stable: '线上稳定版',
  candidate: '候选版本',
};

const FORBIDDEN_HEADER_NAMES = new Set([
  'authorization',
  'cookie',
  'cf-connecting-ip',
  'fastly-client-ip',
  'fly-client-ip',
  'forwarded',
  'host',
  'proxy-authorization',
  'set-cookie',
  'true-client-ip',
  'x-real-ip',
]);

function quote(value: string) {
  return `“${value || '未填写'}”`;
}

function joinWithOr(values: string[]) {
  if (values.length === 0) return '未填写';
  return values.join(' 或 ');
}

function isValidIpv4(value: string) {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(value)) return false;
  return value.split('.').every((part) => {
    const number = Number(part);
    return Number.isInteger(number) && number >= 0 && number <= 255;
  });
}

function normalizeIpv6(value: string) {
  if (!value.includes(':') || value.includes('%')) return null;
  try {
    const hostname = new URL(`http://[${value}]/`).hostname;
    return hostname.startsWith('[') && hostname.endsWith(']')
      ? hostname.slice(1, -1).toLowerCase()
      : null;
  } catch {
    return null;
  }
}

export function isValidRolloutDomain(rawValue: string) {
  const domain = rawValue.trim().toLowerCase().replace(/\.$/, '');
  if (!domain || domain.length > 253 || domain.includes(':') || domain.includes('/') || domain.includes('@')) {
    return false;
  }
  return domain.split('.').every((label) => (
    label.length > 0 &&
    label.length <= 63 &&
    /^[a-z0-9-]+$/.test(label) &&
    !label.startsWith('-') &&
    !label.endsWith('-')
  ));
}

export function isValidRolloutPath(rawValue: string) {
  const path = rawValue.trim();
  return path.length > 0 &&
    path.length <= ROLLOUT_RULE_LIMITS.maxPathLength &&
    path.startsWith('/') &&
    !path.includes('?') &&
    !path.includes('#') &&
    !path.includes('\\') &&
    !hasControlCharacters(path);
}

export function isValidRolloutIpRange(rawValue: string) {
  const value = rawValue.trim().replace(/^\[|\]$/g, '');
  if (!value || value.length > 64) return false;

  const [address, rawPrefix, ...extraParts] = value.split('/');
  if (extraParts.length > 0) return false;
  const isIpv4 = isValidIpv4(address);
  const normalizedIpv6 = isIpv4 ? null : normalizeIpv6(address);
  if (!isIpv4 && !normalizedIpv6) return false;
  if (rawPrefix === undefined) return true;
  if (!/^\d{1,3}$/.test(rawPrefix)) return false;

  const prefix = Number(rawPrefix);
  if (isIpv4) return prefix >= 0 && prefix <= 32;
  if (normalizedIpv6?.startsWith('::ffff:')) {
    return prefix >= 96 && prefix <= 128;
  }
  return prefix >= 0 && prefix <= 128;
}

function cloneCondition(condition: ConditionalRolloutCondition): ConditionalRolloutCondition {
  switch (condition.source) {
    case 'query':
    case 'cookie':
    case 'header':
      if (condition.operator === 'exists') return { ...condition };
      if (condition.operator === 'equals') return { ...condition };
      return { ...condition, values: [...condition.values] };
    case 'device':
      return { ...condition, devices: [...condition.devices] };
    case 'ip':
      return { ...condition, cidrs: [...condition.cidrs] };
    case 'percentage':
    case 'path':
    case 'domain':
      return { ...condition };
  }
}

function cloneRuleGroup(group: RolloutRuleGroup): RolloutRuleGroup {
  return {
    ...group,
    conditions: group.conditions.map(cloneCondition),
  };
}

function createRolloutId() {
  if (typeof globalThis.crypto?.randomUUID === 'function') {
    return globalThis.crypto.randomUUID();
  }
  return `rollout-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 9)}`;
}

export function getRolloutConditionSourceLabel(source: RolloutConditionSource) {
  return SOURCE_LABELS[source];
}

export function createRolloutCondition(
  source: RolloutConditionSource,
): ConditionalRolloutCondition {
  switch (source) {
    case 'query':
    case 'cookie':
    case 'header':
      return { source, key: '', operator: 'equals', value: '' };
    case 'path':
      return { source, operator: 'prefix', value: '/' };
    case 'domain':
      return { source, operator: 'equals', value: '' };
    case 'percentage':
      return { source, percent: 10 };
    case 'device':
      return { source, devices: ['mobile'] };
    case 'ip':
      return { source, cidrs: [''] };
  }
}

export function createRolloutRuleGroup(index = 0): RolloutRuleGroup {
  return {
    id: createRolloutId(),
    name: `规则组 ${index + 1}`,
    enabled: true,
    match: 'all',
    action: 'candidate',
    conditions: [createRolloutCondition('query')],
  };
}

export function createConditionalRolloutDraft(
  policy: ProjectReleasePolicy,
): RolloutPolicyDraft {
  return {
    buildMode: policy.buildMode,
    enabled: policy.enabled,
    candidateBuildId: policy.candidateBuildId,
    rules: {
      schemaVersion: 1,
      groups: policy.rules.groups.map(cloneRuleGroup),
    },
  };
}

export function serializeConditionalRolloutDraft(
  draft: RolloutPolicyDraft,
  expectedRevision: number,
): UpdateProjectReleasePolicyInput {
  return {
    buildMode: draft.buildMode,
    enabled: draft.enabled,
    candidateBuildId: draft.candidateBuildId,
    rules: {
      schemaVersion: 1,
      groups: draft.rules.groups.map(cloneRuleGroup),
    },
    expectedRevision,
  };
}

export function moveRolloutRuleGroup(
  groups: RolloutRuleGroup[],
  id: string,
  direction: RolloutMoveDirection,
) {
  const currentIndex = groups.findIndex((group) => group.id === id);
  const nextIndex = direction === 'up' ? currentIndex - 1 : currentIndex + 1;
  if (currentIndex < 0 || nextIndex < 0 || nextIndex >= groups.length) return groups;

  const nextGroups = [...groups];
  [nextGroups[currentIndex], nextGroups[nextIndex]] = [
    nextGroups[nextIndex],
    nextGroups[currentIndex],
  ];
  return nextGroups;
}

export function summarizeRolloutCondition(condition: ConditionalRolloutCondition) {
  switch (condition.source) {
    case 'query':
    case 'cookie':
    case 'header': {
      const label = SOURCE_LABELS[condition.source];
      const key = condition.key || '未填写名称';
      if (condition.operator === 'exists') return `${label} ${key} 存在`;
      if (condition.operator === 'oneOf') {
        return `${label} ${key} 是 ${joinWithOr((condition.values || []).map(quote))}`;
      }
      return `${label} ${key} 等于 ${quote(condition.value || '')}`;
    }
    case 'path':
      return condition.operator === 'prefix'
        ? `路径为 ${condition.value || '未填写'} 或其下级路径`
        : `路径等于 ${condition.value || '未填写'}`;
    case 'domain':
      return condition.operator === 'suffix'
        ? `域名为 ${condition.value || '未填写'} 或其子域`
        : `域名等于 ${condition.value || '未填写'}`;
    case 'percentage':
      return '约 ' + condition.percent + '% 的浏览器';
    case 'device':
      return `设备是${condition.devices.length > 0
        ? condition.devices.map((device) => DEVICE_LABELS[device]).join('或')
        : '未填写'}`;
    case 'ip':
      return `IP 位于 ${joinWithOr(condition.cidrs.filter(Boolean))}`;
  }
}

export function summarizeRolloutRuleGroup(group: RolloutRuleGroup) {
  const matchLabel = group.match === 'all' ? '全部满足' : '任一满足';
  const conditions = group.conditions.length > 0
    ? group.conditions.map(summarizeRolloutCondition).join('；')
    : '尚未添加条件';
  return `${matchLabel}：${conditions} → ${ACTION_LABELS[group.action]}`;
}

export function isForbiddenRolloutHeaderName(name: string) {
  const normalizedName = name.trim().toLowerCase();
  return FORBIDDEN_HEADER_NAMES.has(normalizedName)
    || normalizedName.startsWith('x-forwarded-');
}

export function validateConditionalRolloutDraft(draft: RolloutPolicyDraft) {
  const errors: string[] = [];
  const ids = new Set<string>();
  const totalConditions = draft.rules.groups.reduce(
    (total, group) => total + group.conditions.length,
    0,
  );

  if (draft.rules.groups.length > ROLLOUT_RULE_LIMITS.maxGroups) {
    errors.push(`规则组不能超过 ${ROLLOUT_RULE_LIMITS.maxGroups} 个。`);
  }
  if (totalConditions > ROLLOUT_RULE_LIMITS.maxTotalConditions) {
    errors.push(`条件总数不能超过 ${ROLLOUT_RULE_LIMITS.maxTotalConditions} 个。`);
  }
  if (new TextEncoder().encode(JSON.stringify(draft.rules)).length > ROLLOUT_RULE_LIMITS.maxJsonBytes) {
    errors.push('规则内容过大，请精简后再应用。');
  }

  if (draft.enabled && draft.buildMode !== 'stage') {
    errors.push('开始条件灰度前，请将构建方式改为“构建候选版本”。');
  }
  if (draft.buildMode === 'immediate' && draft.candidateBuildId != null) {
    errors.push('“构建后立即上线”不能保留候选版本。');
  }
  if (draft.enabled && draft.candidateBuildId == null) {
    errors.push('开始条件灰度前，请选择候选版本。');
  }
  if (draft.enabled && !draft.rules.groups.some((group) => group.enabled && group.action === 'candidate')) {
    errors.push('至少需要启用一个指向候选版本的规则组。');
  }

  draft.rules.groups.forEach((group, groupIndex) => {
    const label = group.name.trim() || `规则组 ${groupIndex + 1}`;
    if (!group.name.trim()) errors.push(`${label}需要填写名称。`);
    if (group.name.trim().length > ROLLOUT_RULE_LIMITS.maxGroupNameLength) {
      errors.push(`${label}的名称不能超过 ${ROLLOUT_RULE_LIMITS.maxGroupNameLength} 个字符。`);
    }
    if (hasControlCharacters(group.name)) errors.push(`${label}的名称不能包含控制字符。`);
    if (!group.id || ids.has(group.id)) errors.push(`${label}的标识无效或重复。`);
    if (group.id.length > ROLLOUT_RULE_LIMITS.maxGroupIdLength) {
      errors.push(`${label}的标识不能超过 ${ROLLOUT_RULE_LIMITS.maxGroupIdLength} 个字符。`);
    }
    if (group.id && !ROLLOUT_GROUP_ID_PATTERN.test(group.id)) {
      errors.push(`${label}的标识只能包含字母、数字、下划线和连字符，且必须以字母或数字开头。`);
    }
    ids.add(group.id);
    if (group.conditions.length === 0) errors.push(`${label}至少需要一个条件。`);
    if (group.conditions.length > ROLLOUT_RULE_LIMITS.maxConditionsPerGroup) {
      errors.push(`${label}不能超过 ${ROLLOUT_RULE_LIMITS.maxConditionsPerGroup} 个条件。`);
    }

    group.conditions.forEach((condition) => {
      if (condition.source === 'query' || condition.source === 'cookie' || condition.source === 'header') {
        if (!condition.key.trim()) errors.push(`${label}有条件未填写名称。`);
        if (condition.key.trim().length > ROLLOUT_RULE_LIMITS.maxKeyLength) {
          errors.push(`${label}有条件名称超过 ${ROLLOUT_RULE_LIMITS.maxKeyLength} 个字符。`);
        }
        if (condition.key.trim() && !ROLLOUT_KEY_PATTERN.test(condition.key.trim())) {
          errors.push(`${label}有条件名称格式不合法。`);
        }
        if (condition.source === 'header' && isForbiddenRolloutHeaderName(condition.key)) {
          errors.push(`${label}使用了不允许的安全敏感请求头。`);
        }
        if (condition.operator === 'equals' && !condition.value?.trim()) {
          errors.push(`${label}有条件未填写匹配值。`);
        }
        if (condition.operator === 'equals' && (
          (condition.value?.trim().length ?? 0) > ROLLOUT_RULE_LIMITS.maxValueLength ||
          hasControlCharacters(condition.value || '')
        )) {
          errors.push(`${label}有匹配值过长或包含控制字符。`);
        }
        if (condition.operator === 'oneOf' && !(condition.values || []).some((value) => value.trim())) {
          errors.push(`${label}有条件未填写候选值。`);
        }
        if (condition.operator === 'oneOf') {
          if (condition.values.length > ROLLOUT_RULE_LIMITS.maxValues) {
            errors.push(`${label}的候选值不能超过 ${ROLLOUT_RULE_LIMITS.maxValues} 个。`);
          }
          if (condition.values.some((value) => (
            value.trim().length > ROLLOUT_RULE_LIMITS.maxValueLength ||
            hasControlCharacters(value)
          ))) {
            errors.push(`${label}有候选值过长或包含控制字符。`);
          }
        }
      } else if (condition.source === 'path') {
        if (!isValidRolloutPath(condition.value)) {
          errors.push(`${label}的路径必须以 / 开头，且不能带查询参数、片段或反斜线。`);
        }
      } else if (condition.source === 'domain') {
        if (!isValidRolloutDomain(condition.value)) errors.push(`${label}的域名格式不合法。`);
      } else if (condition.source === 'percentage') {
        if (!Number.isInteger(condition.percent) || condition.percent < 1 || condition.percent > 100) {
          errors.push(label + '的流量比例必须是 1 到 100 的整数。');
        }
      } else if (condition.source === 'device') {
        if (condition.devices.length === 0) errors.push(`${label}至少需要选择一种设备。`);
        if (condition.devices.includes('bot')) {
          errors.push(`${label}不能使用机器人条件；机器人始终使用线上稳定版。`);
        }
      } else if (condition.source === 'ip') {
        const cidrs = condition.cidrs.map((cidr) => cidr.trim());
        if (cidrs.length === 0 || cidrs.every((cidr) => !cidr)) {
          errors.push(`${label}至少需要填写一个 IP 或 CIDR。`);
        }
        if (condition.cidrs.length > ROLLOUT_RULE_LIMITS.maxCidrs) {
          errors.push(`${label}的 IP 或 CIDR 不能超过 ${ROLLOUT_RULE_LIMITS.maxCidrs} 个。`);
        }
        if (cidrs.some((cidr) => !cidr || !isValidRolloutIpRange(cidr))) {
          errors.push(`${label}包含格式不合法的 IP 或 CIDR。`);
        }
      }
    });
  });

  return [...new Set(errors)];
}

// Only an empty policy or a single, enabled percentage condition can be
// changed without losing rule ordering, exceptions or a disabled draft.
export function simpleCanaryPercent(policy: ProjectReleasePolicy): number | null {
  const { groups, schemaVersion } = policy.rules;
  if (schemaVersion !== 1) return null;
  if (!groups.length && !policy.enabled) return 0;
  const group = groups[0];
  if (groups.length !== 1 || !group.enabled || group.action !== 'candidate' || group.conditions.length !== 1) return null;
  const condition = group.conditions[0];
  return condition.source === 'percentage' && Number.isInteger(condition.percent) &&
    condition.percent > 0 && condition.percent <= 100 ? condition.percent : null;
}
