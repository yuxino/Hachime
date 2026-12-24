export const CONDITIONAL_ROLLOUT_SCHEMA_VERSION = 1 as const;

const MAX_RULES_JSON_BYTES = 32 * 1024;
const MAX_GROUPS = 32;
const MAX_CONDITIONS_PER_GROUP = 16;
const MAX_TOTAL_CONDITIONS = 128;
const MAX_GROUP_ID_LENGTH = 64;
const MAX_GROUP_NAME_LENGTH = 120;
const MAX_KEY_LENGTH = 64;
const MAX_VALUE_LENGTH = 256;
const MAX_PATH_LENGTH = 1024;
const MAX_VALUES = 32;
const MAX_CIDRS = 32;
const MAX_USER_AGENT_LENGTH = 1024;

const DEVICE_CLASSES = ['mobile', 'tablet', 'desktop', 'bot'] as const;
const KEYED_SOURCES = ['query', 'cookie', 'header'] as const;
const KEYED_OPERATORS = ['exists', 'equals', 'oneOf'] as const;

export type RolloutDeviceClass = (typeof DEVICE_CLASSES)[number];
export type ConditionalRolloutAction = 'stable' | 'candidate';
export type ConditionalRolloutMatchMode = 'all' | 'any';
export type ConditionalRolloutKeyedSource = (typeof KEYED_SOURCES)[number];
export type ConditionalRolloutKeyedOperator = (typeof KEYED_OPERATORS)[number];

type KeyedExistsCondition = {
  source: ConditionalRolloutKeyedSource;
  key: string;
  operator: 'exists';
};

type KeyedEqualsCondition = {
  source: ConditionalRolloutKeyedSource;
  key: string;
  operator: 'equals';
  value: string;
};

type KeyedOneOfCondition = {
  source: ConditionalRolloutKeyedSource;
  key: string;
  operator: 'oneOf';
  values: string[];
};

export type ConditionalRolloutCondition =
  | KeyedExistsCondition
  | KeyedEqualsCondition
  | KeyedOneOfCondition
  | { source: 'path'; operator: 'equals' | 'prefix'; value: string }
  | { source: 'domain'; operator: 'equals' | 'suffix'; value: string }
  | { source: 'percentage'; percent: number }
  | { source: 'device'; devices: RolloutDeviceClass[] }
  | { source: 'ip'; cidrs: string[] };

export type ConditionalRolloutRuleGroup = {
  id: string;
  name: string;
  enabled: boolean;
  match: ConditionalRolloutMatchMode;
  action: ConditionalRolloutAction;
  conditions: ConditionalRolloutCondition[];
};

export type ConditionalRolloutRules = {
  schemaVersion: typeof CONDITIONAL_ROLLOUT_SCHEMA_VERSION;
  groups: ConditionalRolloutRuleGroup[];
};

type ContextValue = string | readonly string[] | undefined;

export type ConditionalRolloutContext = {
  query: Readonly<Record<string, ContextValue>>;
  cookies: Readonly<Record<string, ContextValue>>;
  headers: Readonly<Record<string, ContextValue>>;
  path: string;
  domain: string;
  ip: string;
  device: RolloutDeviceClass;
  bucket?: number;
};

export type ConditionalRolloutMatch = {
  groupId: string;
  groupName: string;
  groupIndex: number;
  action: ConditionalRolloutAction;
};

export class ConditionalRolloutValidationError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'ConditionalRolloutValidationError';
  }
}

type ParsedIpAddress = {
  bits: 32 | 128;
  value: bigint;
};

type ParsedCidr = ParsedIpAddress & {
  prefix: number;
};

function fail(message: string): never {
  throw new ConditionalRolloutValidationError(message);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    return false;
  }

  const prototype = Object.getPrototypeOf(value);
  return prototype === Object.prototype || prototype === null;
}

function requireObject(value: unknown, label: string): Record<string, unknown> {
  if (!isPlainObject(value)) {
    fail(`${label} 必须是普通对象`);
  }
  return value;
}

function assertKnownFields(
  value: Record<string, unknown>,
  allowedFields: readonly string[],
  label: string,
): void {
  const allowed = new Set(allowedFields);
  const unknownFields = Object.keys(value).filter((key) => !allowed.has(key));
  if (unknownFields.length > 0) {
    fail(`${label} 包含未知字段: ${unknownFields.join(', ')}`);
  }
}

function requireString(
  value: unknown,
  label: string,
  maximumLength = MAX_VALUE_LENGTH,
  allowEmpty = false,
): string {
  if (typeof value !== 'string') {
    fail(`${label} 必须是字符串`);
  }

  const normalized = value.trim();
  if (!allowEmpty && !normalized) {
    fail(`${label} 不能为空`);
  }
  if (normalized.length > maximumLength) {
    fail(`${label} 长度不能超过 ${maximumLength}`);
  }
  if (/[\u0000-\u001f\u007f]/.test(normalized)) {
    fail(`${label} 不能包含控制字符`);
  }
  return normalized;
}

function requireStringArray(
  value: unknown,
  label: string,
  maximumItems: number,
  maximumLength = MAX_VALUE_LENGTH,
): string[] {
  if (!Array.isArray(value) || value.length === 0 || value.length > maximumItems) {
    fail(`${label} 必须包含 1-${maximumItems} 个值`);
  }

  return Array.from(new Set(
    value.map((item, index) => requireString(item, `${label}[${index}]`, maximumLength, true)),
  ));
}

function requireEnum<T extends string>(
  value: unknown,
  allowedValues: readonly T[],
  label: string,
): T {
  if (typeof value !== 'string' || !allowedValues.includes(value as T)) {
    fail(`${label} 必须是 ${allowedValues.join('、')} 之一`);
  }
  return value as T;
}

function normalizeKey(value: unknown, label: string): string {
  const key = requireString(value, label, MAX_KEY_LENGTH);
  if (!/^[A-Za-z0-9!#$%&'*+.^_`|~:-]+$/.test(key)) {
    fail(`${label} 格式不合法`);
  }
  return key;
}

function isSensitiveHeaderName(key: string): boolean {
  const normalized = key.toLowerCase();
  return (
    [
      'authorization',
      'proxy-authorization',
      'cookie',
      'set-cookie',
      'host',
      'forwarded',
      'x-real-ip',
      'cf-connecting-ip',
      'true-client-ip',
      'fastly-client-ip',
      'fly-client-ip',
    ].includes(normalized) || normalized.startsWith('x-forwarded-')
  );
}

function normalizeDomain(value: unknown, label: string): string {
  const domain = requireString(value, label, 253).toLowerCase().replace(/\.$/, '');
  if (!domain || domain.includes(':') || domain.includes('/') || domain.includes('@')) {
    fail(`${label} 必须是纯 hostname`);
  }

  const labels = domain.split('.');
  if (labels.some((item) => (
    !item ||
    item.length > 63 ||
    !/^[a-z0-9-]+$/.test(item) ||
    item.startsWith('-') ||
    item.endsWith('-')
  ))) {
    fail(`${label} hostname 格式不合法`);
  }
  return domain;
}

function normalizePath(value: unknown, operator: 'equals' | 'prefix', label: string): string {
  const path = requireString(value, label, MAX_PATH_LENGTH);
  if (!path.startsWith('/') || path.includes('?') || path.includes('#') || path.includes('\\')) {
    fail(`${label} 必须是以 / 开头且不带查询、片段或反斜线的路径`);
  }

  if (operator === 'prefix' && path.length > 1) {
    return path.replace(/\/+$/, '');
  }
  return path;
}

function parseIpv4(input: string): bigint | null {
  if (!/^\d{1,3}(?:\.\d{1,3}){3}$/.test(input)) {
    return null;
  }

  const parts = input.split('.').map(Number);
  if (parts.some((part) => !Number.isInteger(part) || part < 0 || part > 255)) {
    return null;
  }

  return parts.reduce((result, part) => (result << 8n) | BigInt(part), 0n);
}

function parseIpv6(input: string): { value: bigint; groups: number[] } | null {
  let normalized = input.toLowerCase();
  if (!normalized || normalized.includes('%')) {
    return null;
  }

  if (normalized.includes('.')) {
    const lastColon = normalized.lastIndexOf(':');
    if (lastColon < 0) {
      return null;
    }
    const ipv4 = parseIpv4(normalized.slice(lastColon + 1));
    if (ipv4 === null) {
      return null;
    }
    const high = Number((ipv4 >> 16n) & 0xffffn).toString(16);
    const low = Number(ipv4 & 0xffffn).toString(16);
    normalized = `${normalized.slice(0, lastColon)}:${high}:${low}`;
  }

  const compressedParts = normalized.split('::');
  if (compressedParts.length > 2) {
    return null;
  }

  const parseSide = (side: string): string[] => side ? side.split(':') : [];
  const head = parseSide(compressedParts[0]);
  const tail = compressedParts.length === 2 ? parseSide(compressedParts[1]) : [];
  const hasCompression = compressedParts.length === 2;
  const missingGroups = 8 - head.length - tail.length;

  if ((hasCompression && missingGroups < 1) || (!hasCompression && missingGroups !== 0)) {
    return null;
  }

  const rawGroups = hasCompression
    ? [...head, ...Array.from({ length: missingGroups }, () => '0'), ...tail]
    : head;
  if (
    rawGroups.length !== 8 ||
    rawGroups.some((group) => !/^[0-9a-f]{1,4}$/.test(group))
  ) {
    return null;
  }

  const groups = rawGroups.map((group) => Number.parseInt(group, 16));
  const value = groups.reduce((result, group) => (result << 16n) | BigInt(group), 0n);
  return { value, groups };
}

function parseIpAddress(rawInput: string): ParsedIpAddress | null {
  const input = rawInput.trim().replace(/^\[|\]$/g, '');
  const ipv4 = parseIpv4(input);
  if (ipv4 !== null) {
    return { bits: 32, value: ipv4 };
  }

  const ipv6 = parseIpv6(input);
  if (!ipv6) {
    return null;
  }

  if (
    ipv6.groups.slice(0, 5).every((group) => group === 0) &&
    ipv6.groups[5] === 0xffff
  ) {
    return {
      bits: 32,
      value: (BigInt(ipv6.groups[6]) << 16n) | BigInt(ipv6.groups[7]),
    };
  }

  return { bits: 128, value: ipv6.value };
}

function parseCidr(value: string): ParsedCidr | null {
  const parts = value.split('/');
  if (parts.length !== 2 || !/^\d{1,3}$/.test(parts[1])) {
    return null;
  }

  const rawAddress = parts[0];
  const address = parseIpAddress(rawAddress);
  if (!address) {
    return null;
  }

  let prefix = Number(parts[1]);
  if (address.bits === 32 && rawAddress.includes(':')) {
    if (prefix < 96 || prefix > 128) {
      return null;
    }
    prefix -= 96;
  }
  if (!Number.isInteger(prefix) || prefix < 0 || prefix > address.bits) {
    return null;
  }

  return { ...address, prefix };
}

function normalizeIpRange(value: string): string | null {
  const normalized = value.trim().replace(/^\[|\]$/g, '');
  if (!normalized) {
    return null;
  }

  if (normalized.includes('/')) {
    return parseCidr(normalized) ? normalized : null;
  }

  const address = parseIpAddress(normalized);
  if (!address) {
    return null;
  }

  // IPv4-mapped IPv6 values are parsed as 32-bit addresses, but their textual CIDR
  // prefix is still expressed in the original 128-bit address space.
  const prefix = address.bits === 32 && normalized.includes(':') ? 128 : address.bits;
  return `${normalized}/${prefix}`;
}

function ipMatchesCidr(ipValue: string, cidrValue: string): boolean {
  const ip = parseIpAddress(ipValue);
  const cidr = parseCidr(cidrValue);
  if (!ip || !cidr || ip.bits !== cidr.bits) {
    return false;
  }

  const shift = BigInt(ip.bits - cidr.prefix);
  return (ip.value >> shift) === (cidr.value >> shift);
}

function normalizeKeyedCondition(
  value: Record<string, unknown>,
  source: ConditionalRolloutKeyedSource,
  label: string,
): ConditionalRolloutCondition {
  const operator = requireEnum(value.operator, KEYED_OPERATORS, `${label}.operator`);
  const rawKey = normalizeKey(value.key, `${label}.key`);
  const key = source === 'header' ? rawKey.toLowerCase() : rawKey;
  if (source === 'header' && isSensitiveHeaderName(key)) {
    fail(`${label}.key 不能使用敏感 Header: ${key}`);
  }

  if (operator === 'exists') {
    assertKnownFields(value, ['source', 'key', 'operator'], label);
    return { source, key, operator };
  }
  if (operator === 'equals') {
    assertKnownFields(value, ['source', 'key', 'operator', 'value'], label);
    return {
      source,
      key,
      operator,
      value: requireString(value.value, `${label}.value`, MAX_VALUE_LENGTH, true),
    };
  }

  assertKnownFields(value, ['source', 'key', 'operator', 'values'], label);
  return {
    source,
    key,
    operator,
    values: requireStringArray(value.values, `${label}.values`, MAX_VALUES),
  };
}

function normalizeCondition(value: unknown, label: string): ConditionalRolloutCondition {
  const condition = requireObject(value, label);
  const source = requireString(condition.source, `${label}.source`, 20);

  if ((KEYED_SOURCES as readonly string[]).includes(source)) {
    return normalizeKeyedCondition(
      condition,
      source as ConditionalRolloutKeyedSource,
      label,
    );
  }

  if (source === 'path') {
    assertKnownFields(condition, ['source', 'operator', 'value'], label);
    const operator = requireEnum(condition.operator, ['equals', 'prefix'] as const, `${label}.operator`);
    return {
      source,
      operator,
      value: normalizePath(condition.value, operator, `${label}.value`),
    };
  }

  if (source === 'domain') {
    assertKnownFields(condition, ['source', 'operator', 'value'], label);
    const operator = requireEnum(condition.operator, ['equals', 'suffix'] as const, `${label}.operator`);
    return {
      source,
      operator,
      value: normalizeDomain(condition.value, `${label}.value`),
    };
  }

  if (source === 'percentage') {
    assertKnownFields(condition, ['source', 'percent'], label);
    const percent = condition.percent;
    if (typeof percent !== 'number' || !Number.isInteger(percent) || percent < 1 || percent > 100) {
      fail(label + ' 的比例必须是 1 到 100 的整数');
    }
    return { source, percent };
  }

  if (source === 'device') {
    assertKnownFields(condition, ['source', 'devices'], label);
    const devices = requireStringArray(condition.devices, `${label}.devices`, DEVICE_CLASSES.length)
      .map((device, index) => requireEnum(
        device,
        DEVICE_CLASSES,
        `${label}.devices[${index}]`,
      ));
    return { source, devices };
  }

  if (source === 'ip') {
    assertKnownFields(condition, ['source', 'cidrs'], label);
    const cidrs = requireStringArray(condition.cidrs, `${label}.cidrs`, MAX_CIDRS, 64)
      .map((value, index) => {
        const normalized = normalizeIpRange(value);
        if (!normalized) {
          fail(`${label}.cidrs[${index}] 不是有效 IP 或 CIDR`);
        }
        return normalized;
      });
    return { source, cidrs };
  }

  fail(`${label}.source 不支持: ${source}`);
}

function normalizeGroup(value: unknown, index: number): ConditionalRolloutRuleGroup {
  const label = `groups[${index}]`;
  const group = requireObject(value, label);
  assertKnownFields(
    group,
    ['id', 'name', 'enabled', 'match', 'action', 'conditions'],
    label,
  );

  const id = requireString(group.id, `${label}.id`, MAX_GROUP_ID_LENGTH);
  if (!/^[A-Za-z0-9][A-Za-z0-9_-]*$/.test(id)) {
    fail(`${label}.id 只能包含字母、数字、下划线和连字符`);
  }
  const name = requireString(group.name, `${label}.name`, MAX_GROUP_NAME_LENGTH);
  if (typeof group.enabled !== 'boolean') {
    fail(`${label}.enabled 必须是布尔值`);
  }

  const match = requireEnum(group.match, ['all', 'any'] as const, `${label}.match`);
  const action = requireEnum(group.action, ['stable', 'candidate'] as const, `${label}.action`);
  if (
    !Array.isArray(group.conditions) ||
    group.conditions.length === 0 ||
    group.conditions.length > MAX_CONDITIONS_PER_GROUP
  ) {
    fail(`${label}.conditions 至少包含一个条件且不能超过 ${MAX_CONDITIONS_PER_GROUP} 个`);
  }

  return {
    id,
    name,
    enabled: group.enabled,
    match,
    action,
    conditions: group.conditions.map((condition, conditionIndex) => (
      normalizeCondition(condition, `${label}.conditions[${conditionIndex}]`)
    )),
  };
}

export function normalizeConditionalRolloutRules(input: unknown): ConditionalRolloutRules {
  let encoded: string;
  try {
    encoded = JSON.stringify(input);
  } catch {
    fail('条件灰度规则必须是可序列化 JSON');
  }
  if (!encoded || Buffer.byteLength(encoded, 'utf8') > MAX_RULES_JSON_BYTES) {
    fail(`条件灰度规则 JSON 长度不能超过 ${MAX_RULES_JSON_BYTES} 字节`);
  }

  const policy = requireObject(input, '条件灰度规则');
  assertKnownFields(policy, ['schemaVersion', 'groups'], '条件灰度规则');
  if (policy.schemaVersion !== CONDITIONAL_ROLLOUT_SCHEMA_VERSION) {
    fail(`schemaVersion 只支持 ${CONDITIONAL_ROLLOUT_SCHEMA_VERSION}`);
  }
  if (!Array.isArray(policy.groups) || policy.groups.length > MAX_GROUPS) {
    fail(`groups 必须是数组且不能超过 ${MAX_GROUPS} 个`);
  }

  const groups = policy.groups.map(normalizeGroup);
  const duplicateIds = groups
    .map((group) => group.id)
    .filter((id, index, ids) => ids.indexOf(id) !== index);
  if (duplicateIds.length > 0) {
    fail(`规则组 id 不能重复: ${Array.from(new Set(duplicateIds)).join(', ')}`);
  }

  const totalConditions = groups.reduce((total, group) => total + group.conditions.length, 0);
  if (totalConditions > MAX_TOTAL_CONDITIONS) {
    fail(`条件总数不能超过 ${MAX_TOTAL_CONDITIONS}`);
  }

  return {
    schemaVersion: CONDITIONAL_ROLLOUT_SCHEMA_VERSION,
    groups,
  };
}

function contextValues(
  source: ConditionalRolloutKeyedSource,
  key: string,
  context: ConditionalRolloutContext,
): string[] {
  const values = source === 'query'
    ? context.query
    : source === 'cookie'
      ? context.cookies
      : context.headers;
  let value: ContextValue;

  if (source === 'header') {
    const entry = Object.entries(values).find(([candidate]) => candidate.toLowerCase() === key);
    value = entry?.[1];
  } else {
    value = values[key];
  }

  if (typeof value === 'string') {
    return [value];
  }
  if (Array.isArray(value)) {
    return value.filter((item): item is string => typeof item === 'string');
  }
  return [];
}

function normalizeContextPath(value: string): string | null {
  if (typeof value !== 'string') {
    return null;
  }
  const path = value.split(/[?#]/, 1)[0];
  return path.startsWith('/') && !path.includes('\\') ? path : null;
}

function conditionMatches(
  condition: ConditionalRolloutCondition,
  context: ConditionalRolloutContext,
): boolean {
  if (
    condition.source === 'query' ||
    condition.source === 'cookie' ||
    condition.source === 'header'
  ) {
    const values = contextValues(condition.source, condition.key, context);
    if (condition.operator === 'exists') {
      return values.length > 0;
    }
    if (condition.operator === 'equals') {
      return values.includes(condition.value);
    }
    return values.some((value) => condition.values.includes(value));
  }

  if (condition.source === 'path') {
    const path = normalizeContextPath(context.path);
    if (!path) {
      return false;
    }
    if (condition.operator === 'equals') {
      return path === condition.value;
    }
    return condition.value === '/'
      ? path.startsWith('/')
      : path === condition.value || path.startsWith(`${condition.value}/`);
  }

  if (condition.source === 'domain') {
    let domain: string;
    try {
      domain = normalizeDomain(context.domain, '请求域名');
    } catch {
      return false;
    }
    if (condition.operator === 'equals') {
      return domain === condition.value;
    }
    return domain === condition.value || domain.endsWith(`.${condition.value}`);
  }

  if (condition.source === 'percentage') {
    const bucket = context.bucket;
    return typeof bucket === 'number' && Number.isInteger(bucket) && bucket >= 0 && bucket < condition.percent;
  }

  if (condition.source === 'device') {
    return condition.devices.includes(context.device);
  }

  if (condition.source === 'ip') {
    return condition.cidrs.some((cidr) => ipMatchesCidr(context.ip, cidr));
  }

  return false;
}

export function evaluateConditionalRolloutRules(
  rules: ConditionalRolloutRules,
  context: ConditionalRolloutContext,
): ConditionalRolloutMatch | null {
  for (let groupIndex = 0; groupIndex < rules.groups.length; groupIndex += 1) {
    const group = rules.groups[groupIndex];
    if (!group.enabled) {
      continue;
    }

    const matches = group.match === 'all'
      ? group.conditions.every((condition) => conditionMatches(condition, context))
      : group.conditions.some((condition) => conditionMatches(condition, context));
    if (matches) {
      return {
        groupId: group.id,
        groupName: group.name,
        groupIndex,
        action: group.action,
      };
    }
  }

  return null;
}

export function classifyRolloutDevice(
  userAgent?: string | null,
  secChUaMobile?: string | null,
): RolloutDeviceClass {
  const normalizedUserAgent = String(userAgent || '')
    .slice(0, MAX_USER_AGENT_LENGTH)
    .toLowerCase();

  if (/bot|crawler|spider|slurp|headless|lighthouse|monitoring/.test(normalizedUserAgent)) {
    return 'bot';
  }
  if (/ipad|tablet|playbook|silk/.test(normalizedUserAgent)) {
    return 'tablet';
  }
  if (secChUaMobile?.trim() === '?1') {
    return 'mobile';
  }
  if (/mobile|iphone|ipod|windows phone/.test(normalizedUserAgent)) {
    return 'mobile';
  }
  if (/android/.test(normalizedUserAgent)) {
    return 'tablet';
  }
  return 'desktop';
}
