import { afterEach, describe, expect, it, vi } from 'vitest';
import type {
  ConditionalRolloutCondition,
  ProjectReleasePolicy,
  RolloutPolicyDraft,
  RolloutRuleGroup,
} from '../types';
import { updateProjectReleasePolicy } from './api';
import {
  createConditionalRolloutDraft,
  isForbiddenRolloutHeaderName,
  isValidRolloutDomain,
  isValidRolloutIpRange,
  isValidRolloutPath,
  moveRolloutRuleGroup,
  ROLLOUT_RULE_LIMITS,
  serializeConditionalRolloutDraft,
  summarizeRolloutCondition,
  summarizeRolloutRuleGroup,
  validateConditionalRolloutDraft,
} from './conditional-rollout';

const conditions: ConditionalRolloutCondition[] = [
  { source: 'query', key: 'preview', operator: 'equals', value: 'yes' },
  { source: 'cookie', key: 'beta', operator: 'exists' },
  { source: 'header', key: 'X-Channel', operator: 'oneOf', values: ['staff', 'qa'] },
  { source: 'path', operator: 'prefix', value: '/labs' },
  { source: 'domain', operator: 'suffix', value: 'example.com' },
  { source: 'device', devices: ['mobile', 'tablet'] },
  { source: 'ip', cidrs: ['10.0.0.0/8', '192.168.1.10'] },
];

const candidateRule: RolloutRuleGroup = {
  id: 'staff-preview',
  name: '内部预览',
  enabled: true,
  match: 'all',
  action: 'candidate',
  conditions: [conditions[0], conditions[2]],
};

const stableRule: RolloutRuleGroup = {
  id: 'exclude-office',
  name: '排除办公室',
  enabled: true,
  match: 'any',
  action: 'stable',
  conditions: [conditions[6]],
};

const policy: ProjectReleasePolicy = {
  project: 'mofu',
  buildMode: 'stage',
  enabled: true,
  revision: 7,
  candidateBuildId: 42,
  rules: {
    schemaVersion: 1,
    groups: [stableRule, candidateRule],
  },
};

describe('conditional rollout draft', () => {
  it('creates an isolated editable copy of the server policy', () => {
    const draft = createConditionalRolloutDraft(policy);

    draft.rules.groups[0].name = 'changed locally';
    const firstCondition = draft.rules.groups[0].conditions[0];
    if (firstCondition.source === 'ip') firstCondition.cidrs.push('172.16.0.0/12');

    expect(policy.rules.groups[0].name).toBe('排除办公室');
    expect(policy.rules.groups[0].conditions[0]).toEqual({
      source: 'ip',
      cidrs: ['10.0.0.0/8', '192.168.1.10'],
    });
  });

  it('moves ordered groups without mutating the original array or crossing a boundary', () => {
    const groups = [stableRule, candidateRule];

    expect(moveRolloutRuleGroup(groups, 'staff-preview', 'up').map((rule) => rule.id))
      .toEqual(['staff-preview', 'exclude-office']);
    expect(moveRolloutRuleGroup(groups, 'exclude-office', 'up')).toBe(groups);
    expect(moveRolloutRuleGroup(groups, 'staff-preview', 'down')).toBe(groups);
    expect(groups.map((rule) => rule.id)).toEqual(['exclude-office', 'staff-preview']);
  });

  it('serializes the complete draft with an optimistic-lock revision', () => {
    const draft: RolloutPolicyDraft = {
      buildMode: 'stage',
      enabled: false,
      candidateBuildId: 42,
      rules: {
        schemaVersion: 1,
        groups: [candidateRule],
      },
    };

    expect(serializeConditionalRolloutDraft(draft, 7)).toEqual({
      buildMode: 'stage',
      enabled: false,
      candidateBuildId: 42,
      rules: {
        schemaVersion: 1,
        groups: [candidateRule],
      },
      expectedRevision: 7,
    });
  });

  it('rejects a candidate that is left behind in immediate mode', () => {
    const draft = createConditionalRolloutDraft(policy);
    draft.buildMode = 'immediate';
    draft.enabled = false;

    expect(validateConditionalRolloutDraft(draft)).toContain(
      '“构建后立即上线”不能保留候选版本。',
    );
  });
});

describe('conditional rollout summaries', () => {
  it.each([
    [conditions[0], '查询参数 preview 等于 “yes”'],
    [conditions[1], 'Cookie beta 存在'],
    [conditions[2], '请求头 X-Channel 是 “staff” 或 “qa”'],
    [conditions[3], '路径为 /labs 或其下级路径'],
    [conditions[4], '域名为 example.com 或其子域'],
    [conditions[5], '设备是手机或平板'],
    [conditions[6], 'IP 位于 10.0.0.0/8 或 192.168.1.10'],
  ] as const)('describes %j in plain language', (condition, expected) => {
    expect(summarizeRolloutCondition(condition)).toBe(expected);
  });

  it('makes match semantics and the selected action explicit', () => {
    expect(summarizeRolloutRuleGroup(candidateRule)).toBe(
      '全部满足：查询参数 preview 等于 “yes”；请求头 X-Channel 是 “staff” 或 “qa” → 候选版本',
    );
    expect(summarizeRolloutRuleGroup(stableRule)).toBe(
      '任一满足：IP 位于 10.0.0.0/8 或 192.168.1.10 → 线上稳定版',
    );
  });
});

describe('conditional rollout safety guardrails', () => {
  it.each([
    'Authorization',
    'Proxy-Authorization',
    'Cookie',
    'Set-Cookie',
    'Host',
    'Forwarded',
    'X-Forwarded-For',
    'X-Real-IP',
    'CF-Connecting-IP',
    'True-Client-IP',
    'Fastly-Client-IP',
    'Fly-Client-IP',
  ])('rejects the same security-sensitive header as the API: %s', (name) => {
    expect(isForbiddenRolloutHeaderName(name)).toBe(true);
  });

  it('allows an application-owned audience header', () => {
    expect(isForbiddenRolloutHeaderName('X-Mofu-Audience')).toBe(false);
  });

  it.each([
    '192.168.1.10',
    '10.0.0.0/8',
    '2001:db8::1',
    '2001:db8::/32',
    '::ffff:192.0.2.1/128',
  ])('accepts a valid IP or CIDR: %s', (value) => {
    expect(isValidRolloutIpRange(value)).toBe(true);
  });

  it.each([
    '999.1.1.1',
    '10.0.0.0/33',
    '2001:db8::/129',
    '::ffff:192.0.2.1/64',
    'not-an-ip',
  ])('rejects an invalid IP or CIDR: %s', (value) => {
    expect(isValidRolloutIpRange(value)).toBe(false);
  });

  it('validates hostnames and paths using the API contract', () => {
    expect(isValidRolloutDomain('preview.example.com')).toBe(true);
    expect(isValidRolloutDomain('https://example.com')).toBe(false);
    expect(isValidRolloutDomain('-preview.example.com')).toBe(false);
    expect(isValidRolloutPath('/labs/release')).toBe(true);
    expect(isValidRolloutPath('labs/release')).toBe(false);
    expect(isValidRolloutPath('/labs?preview=yes')).toBe(false);
  });

  it('rejects bots, malformed keys and server-side collection limit violations', () => {
    const draft = createConditionalRolloutDraft(policy);
    draft.rules.groups[0].conditions = [
      { source: 'device', devices: ['bot'] },
      { source: 'header', key: 'bad header', operator: 'exists' },
    ];
    draft.rules.groups = Array.from(
      { length: ROLLOUT_RULE_LIMITS.maxGroups + 1 },
      (_, index) => ({
        ...draft.rules.groups[0],
        id: index === 0 ? '-invalid-group' : `group-${index}`,
        name: `规则 ${index + 1}`,
        conditions: draft.rules.groups[0].conditions.map((condition) => ({ ...condition })),
      }),
    );

    const errors = validateConditionalRolloutDraft(draft);
    expect(errors).toContain(`规则组不能超过 ${ROLLOUT_RULE_LIMITS.maxGroups} 个。`);
    expect(errors.some((error) => error.includes('机器人始终使用线上稳定版'))).toBe(true);
    expect(errors.some((error) => error.includes('条件名称格式不合法'))).toBe(true);
    expect(errors.some((error) => error.includes('必须以字母或数字开头'))).toBe(true);
  });

  it('rejects blank CIDR rows before the API does', () => {
    const draft = createConditionalRolloutDraft(policy);
    draft.rules.groups[0].conditions = [
      { source: 'ip', cidrs: ['203.0.113.0/24', ''] },
    ];

    expect(validateConditionalRolloutDraft(draft)).toContain('排除办公室包含格式不合法的 IP 或 CIDR。');
  });
});

describe('conditional rollout API serialization', () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it('sends one atomic policy update with expectedRevision', async () => {
    const responsePolicy = { ...policy, revision: 8, enabled: false };
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      code: 0,
      message: 'ok',
      data: responsePolicy,
    }), {
      status: 200,
      headers: { 'Content-Type': 'application/json' },
    }));
    vi.stubGlobal('fetch', fetchMock);
    const input = serializeConditionalRolloutDraft({
      ...createConditionalRolloutDraft(policy),
      enabled: false,
    }, policy.revision);

    await expect(updateProjectReleasePolicy('mofu', input)).resolves.toEqual(responsePolicy);

    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('/api/v1/releases/projects/mofu/rollout-policy');
    expect(init.method).toBe('PUT');
    expect(JSON.parse(String(init.body))).toEqual(input);
  });
});

it('keeps the percentage when editing a staged release and rejects unsafe percentages', () => {
  const draft = createConditionalRolloutDraft(policy);
  const sample = { source: 'percentage' as const, percent: 10 };
  draft.rules.groups[1].conditions = [sample];
  expect(summarizeRolloutCondition(sample)).toContain('10%');
  expect(validateConditionalRolloutDraft(draft)).toEqual([]);
  expect(serializeConditionalRolloutDraft(draft, policy.revision).rules.groups[1].conditions).toEqual([sample]);
  for (const percent of [0, 0.2, 101, NaN]) {
    sample.percent = percent;
    expect(validateConditionalRolloutDraft(draft).join('')).toContain('比例');
  }
});
