import { describe, expect, it } from 'vitest';
import {
  classifyRolloutDevice,
  evaluateConditionalRolloutRules,
  normalizeConditionalRolloutRules,
  type ConditionalRolloutContext,
} from '../src/config/conditional-rollout';

const baseContext: ConditionalRolloutContext = {
  query: {},
  cookies: {},
  headers: {},
  path: '/',
  domain: 'app.example.com',
  ip: '203.0.113.10',
  device: 'desktop',
};

function candidatePolicy(condition: Record<string, unknown>) {
  return normalizeConditionalRolloutRules({
    schemaVersion: 1,
    groups: [
      {
        id: 'candidate-rule',
        name: 'Candidate rule',
        enabled: true,
        match: 'all',
        action: 'candidate',
        conditions: [condition],
      },
    ],
  });
}

describe('conditional rollout rule evaluation', () => {
  it('evaluates enabled groups in array order and supports all/any matching', () => {
    const rules = normalizeConditionalRolloutRules({
      schemaVersion: 1,
      groups: [
        {
          id: 'disabled-first',
          name: 'Disabled rule',
          enabled: false,
          match: 'all',
          action: 'stable',
          conditions: [{ source: 'query', key: 'beta', operator: 'equals', value: '1' }],
        },
        {
          id: 'stable-bots',
          name: 'Keep bots stable',
          enabled: true,
          match: 'all',
          action: 'stable',
          conditions: [
            { source: 'device', devices: ['bot'] },
            { source: 'path', operator: 'prefix', value: '/checkout' },
          ],
        },
        {
          id: 'candidate-preview',
          name: 'Preview cohort',
          enabled: true,
          match: 'any',
          action: 'candidate',
          conditions: [
            { source: 'query', key: 'beta', operator: 'equals', value: '1' },
            { source: 'cookie', key: 'cohort', operator: 'oneOf', values: ['qa', 'staff'] },
          ],
        },
      ],
    });

    expect(evaluateConditionalRolloutRules(rules, {
      ...baseContext,
      path: '/checkout/cart',
      device: 'bot',
      query: { beta: '1' },
    })).toMatchObject({ groupId: 'stable-bots', action: 'stable', groupIndex: 1 });

    expect(evaluateConditionalRolloutRules(rules, {
      ...baseContext,
      cookies: { cohort: 'staff' },
    })).toMatchObject({ groupId: 'candidate-preview', action: 'candidate', groupIndex: 2 });

    expect(evaluateConditionalRolloutRules(rules, baseContext)).toBeNull();
  });

  it.each([
    [
      'query',
      { source: 'query', key: 'preview', operator: 'equals', value: 'yes' },
      { query: { preview: ['no', 'yes'] } },
    ],
    [
      'cookie',
      { source: 'cookie', key: 'cohort', operator: 'oneOf', values: ['qa', 'staff'] },
      { cookies: { cohort: 'qa' } },
    ],
    [
      'header',
      { source: 'header', key: 'x-mofu-cohort', operator: 'equals', value: 'internal' },
      { headers: { 'X-Mofu-Cohort': 'internal' } },
    ],
    [
      'path',
      { source: 'path', operator: 'prefix', value: '/preview' },
      { path: '/preview/page' },
    ],
    [
      'domain',
      { source: 'domain', operator: 'suffix', value: 'example.com' },
      { domain: 'beta.example.com' },
    ],
    [
      'ip',
      { source: 'ip', cidrs: ['203.0.113.0/24'] },
      { ip: '::ffff:203.0.113.42' },
    ],
    [
      'device',
      { source: 'device', devices: ['mobile', 'tablet'] },
      { device: 'mobile' },
    ],
  ])('matches the %s condition source', (_source, condition, patch) => {
    const rules = candidatePolicy(condition as Record<string, unknown>);
    expect(evaluateConditionalRolloutRules(rules, { ...baseContext, ...patch })).toMatchObject({
      groupId: 'candidate-rule',
      action: 'candidate',
    });
  });

  it('uses path-segment and domain-label boundaries', () => {
    const pathRules = candidatePolicy({ source: 'path', operator: 'prefix', value: '/preview' });
    const domainRules = candidatePolicy({ source: 'domain', operator: 'suffix', value: 'example.com' });

    expect(evaluateConditionalRolloutRules(pathRules, {
      ...baseContext,
      path: '/preview-page',
    })).toBeNull();
    expect(evaluateConditionalRolloutRules(domainRules, {
      ...baseContext,
      domain: 'badexample.com',
    })).toBeNull();
  });

  it('matches strict IPv4 and IPv6 CIDRs and rejects malformed ranges', () => {
    const ipv6Rules = candidatePolicy({ source: 'ip', cidrs: ['2001:db8::/32'] });
    expect(evaluateConditionalRolloutRules(ipv6Rules, {
      ...baseContext,
      ip: '2001:db8:abcd::10',
    })).not.toBeNull();
    expect(evaluateConditionalRolloutRules(ipv6Rules, {
      ...baseContext,
      ip: '2001:db9::10',
    })).toBeNull();

    expect(() => candidatePolicy({ source: 'ip', cidrs: ['203.0.113.1/99'] })).toThrow(
      'CIDR',
    );
    expect(() => candidatePolicy({ source: 'ip', cidrs: ['2001:db8::/129'] })).toThrow(
      'CIDR',
    );
  });

  it('accepts exact IPv4 and IPv6 addresses as single-host ranges', () => {
    const rules = candidatePolicy({
      source: 'ip',
      cidrs: ['203.0.113.42', '2001:db8::42'],
    });

    expect(rules.groups[0].conditions[0]).toEqual({
      source: 'ip',
      cidrs: ['203.0.113.42/32', '2001:db8::42/128'],
    });
    expect(evaluateConditionalRolloutRules(rules, {
      ...baseContext,
      ip: '203.0.113.42',
    })).not.toBeNull();
    expect(evaluateConditionalRolloutRules(rules, {
      ...baseContext,
      ip: '203.0.113.43',
    })).toBeNull();
    expect(evaluateConditionalRolloutRules(rules, {
      ...baseContext,
      ip: '2001:db8::42',
    })).not.toBeNull();
  });
});

describe('conditional rollout validation', () => {
  it.each([
    'authorization',
    'cookie',
    'host',
    'forwarded',
    'x-forwarded-for',
    'x-real-ip',
    'cf-connecting-ip',
  ])('rejects the sensitive header %s', (key) => {
    expect(() => candidatePolicy({
      source: 'header',
      key,
      operator: 'exists',
    })).toThrow('敏感 Header');
  });

  it('rejects unsupported operators, unknown fields, empty groups, and oversized input', () => {
    expect(() => candidatePolicy({
      source: 'query',
      key: 'preview',
      operator: 'regex',
      value: '.*',
    })).toThrow('operator');
    expect(() => candidatePolicy({
      source: 'query',
      key: 'preview',
      operator: 'equals',
      value: '1',
      unexpected: true,
    })).toThrow('未知字段');
    expect(normalizeConditionalRolloutRules({
      schemaVersion: 1,
      groups: [],
    })).toEqual({ schemaVersion: 1, groups: [] });
    expect(() => normalizeConditionalRolloutRules({
      schemaVersion: 1,
      groups: [{
        id: 'empty',
        name: 'Empty rule',
        enabled: true,
        match: 'all',
        action: 'candidate',
        conditions: [],
      }],
    })).toThrow('至少包含一个条件');
    expect(() => candidatePolicy({
      source: 'query',
      key: 'preview',
      operator: 'equals',
      value: 'x'.repeat(300),
    })).toThrow('长度');
  });

  it('normalizes header names and domain values without mutating source values', () => {
    const rules = normalizeConditionalRolloutRules({
      schemaVersion: 1,
      groups: [{
        id: 'NORMALIZED',
        name: 'Normalized values',
        enabled: true,
        match: 'all',
        action: 'candidate',
        conditions: [
          { source: 'header', key: 'X-Mofu-Cohort', operator: 'equals', value: 'Staff' },
          { source: 'domain', operator: 'equals', value: 'Beta.Example.COM.' },
        ],
      }],
    });

    expect(rules.groups[0].conditions).toEqual([
      { source: 'header', key: 'x-mofu-cohort', operator: 'equals', value: 'Staff' },
      { source: 'domain', operator: 'equals', value: 'beta.example.com' },
    ]);
  });
});

describe('rollout device classification', () => {
  it.each([
    ['Googlebot/2.1 (+http://www.google.com/bot.html)', undefined, 'bot'],
    ['Mozilla/5.0 (iPad; CPU OS 17_0 like Mac OS X)', undefined, 'tablet'],
    ['Mozilla/5.0 (Linux; Android 14; Pixel 8) Mobile', undefined, 'mobile'],
    ['Mozilla/5.0 (Macintosh; Intel Mac OS X 14_0)', undefined, 'desktop'],
    ['Mozilla/5.0 (X11; Linux x86_64)', '?1', 'mobile'],
  ])('classifies a bounded user agent as %s -> %s', (userAgent, mobileHint, expected) => {
    expect(classifyRolloutDevice(userAgent, mobileHint)).toBe(expected);
  });
});

it('uses exact integer percentage boundaries and excludes unknown sample buckets', () => {
  const rules = candidatePolicy({ source: 'percentage', percent: 10 });
  const matches = Array.from({ length: 100 }, (_, bucket) =>
    evaluateConditionalRolloutRules(rules, { ...baseContext, bucket })?.action === 'candidate');
  expect(matches.filter(Boolean)).toHaveLength(10);
  expect(matches[9]).toBe(true);
  expect(matches[10]).toBe(false);
  expect(evaluateConditionalRolloutRules(rules, baseContext)).toBeNull();
  for (const percent of [-1, 0, 1.5, 101, '10', null]) {
    expect(() => candidatePolicy({ source: 'percentage', percent })).toThrow();
  }
});
