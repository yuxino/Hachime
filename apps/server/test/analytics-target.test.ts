import { randomUUID } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { normalizeAnalyticsTarget } from '../src/analytics/privacy';
import { parseBehaviorEvent, parseFunnelQuery } from '../src/analytics/behavior';
import { ANALYTICS_EVENT_SCHEMA_SQL, ANALYTICS_EVENT_BUDGET_SCHEMA_SQL, ANALYTICS_EVENT_TARGET_ALTER, ANALYTICS_EVENT_TARGET_EXPAND, assertAnalyticsBehaviorSchema, migrateAnalyticsBehavior } from '../src/migrations/analytics-behavior';

describe('click target privacy', () => {
  it.each([
    ['https://user:password@GitHub.COM:8443/acme-labs/lumen/releases/download/v1.3.0/Lumen_1.3.0_aarch64.dmg?token=secret#fragment', 'https://github.com/acme-labs/lumen/releases/download/v1.3.0/Lumen_1.3.0_aarch64.dmg'],
    ['http://cdn.example/apps/Atlas_1.0.0_x64-setup.exe', 'http://cdn.example/apps/Atlas_1.0.0_x64-setup.exe'],
    ['https://example.com/users/alice/download/Hachime_1.0.0.zip', 'https://example.com/users/:id/download/Hachime_1.0.0.zip'],
    ['https://example.com/profiles/alice%40example.com/report.pdf', 'https://example.com/profiles/:id/report.pdf'],
    ['https://example.com/token/superSecretToken/file', 'https://example.com/token/:id/file'],
    ['https://example.com/download/0123456789abcdef0123456789abcdef.zip', 'https://example.com/download/:id.zip'],
    ['https://example.com/download/ApplicationForWindowsUniversalSetup2026.EXE?file=x.msi#ref', 'https://example.com/download/:id.exe'],
    ['https://example.com/files/alice%40example.com.DMG', 'https://example.com/files/:id.dmg'],
    ['https://example.com/token/private.zip/readme', 'https://example.com/token/:id/readme'],
    ['https://example.com/token/private.pdf?file=x.zip', 'https://example.com/token/:id'],
    ['https://example.com/file/alice%40example.com.pdf', 'https://example.com/file/:id'],
    ['https://example.com/docs/%252Fsecret/hello%2Fworld', 'https://example.com/docs/:id/:id'],
    ['https://example.com', 'https://example.com/'],
    ['https://example.com/%3Cscript%3E', 'https://example.com/%3Cscript%3E'],
  ])('keeps useful safe destinations and is idempotent: %s', (input, expected) => {
    expect(normalizeAnalyticsTarget(input)).toBe(expected);
    expect(normalizeAnalyticsTarget(expected)).toBe(expected);
  });
  it.each(['http://192.168.1.1/download', 'http://127.1/', 'http://2130706433/', 'http://0x7f000001/', 'http://[::1]/', 'http://[2001:db8::1234]/', 'http://localhost/', 'http://service.localhost/', 'http://service.local/', 'http://service.internal/', 'http://printer/', 'javascript:alert(1)', 'mailto:person@example.com', 'file:///home/private', '//example.com/path', 'https://example.com/' + 'x'.repeat(2048), '', null])('omits private, malformed and non-HTTP(S) targets: %s', input => {
    expect(normalizeAnalyticsTarget(input)).toBeNull();
  });
  it('bounds output to a canonical 2048-character URL without cutting a path segment', () => {
    const input = 'https://' + 'h'.repeat(60) + '.example/' + Array(12).fill('public-section-' + 'a'.repeat(30)).join('/');
    const result = normalizeAnalyticsTarget(input)!;
    expect(result.length).toBeLessThanOrEqual(2048);
    expect(normalizeAnalyticsTarget(result)).toBe(result);
  });
  it('validates target types and never lets a target-only payload become a pageview', () => {
    const now = new Date(), envelope = { sessionId: randomUUID(), eventId: randomUUID(), sequence: 1, timestamp: now.getTime(), type: 'event', eventName: 'outbound' };
    expect(parseBehaviorEvent({ ...envelope, target: 'https://user:private@example.com:3000/docs?secret=yes#fragment' }, now)?.target).toBe('https://example.com/docs');
    expect(parseBehaviorEvent({ ...envelope, target: 'http://127.0.0.1/private' }, now)).not.toHaveProperty('target');
    expect(() => parseBehaviorEvent({ ...envelope, target: { email: 'private' } }, now)).toThrow();
    expect(() => parseBehaviorEvent({ ...envelope, type: 'pageview', eventName: undefined, target: 'https://example.com/' }, now)).toThrow();
    expect(() => parseBehaviorEvent({ target: 'https://example.com/' }, now)).toThrow();
  });
  it('accepts five full-length link conditions without the old 4000-character cutoff', () => {
    const target = 'https://example.com/' + 'guide/'.repeat(333) + 'en';
    expect(target).toHaveLength(2020);
    const steps = Array.from({ length: 5 }, () => ({ type: 'event', value: 'outbound', target }));
    expect(parseFunnelQuery({ project: 'site', steps: JSON.stringify(steps) }).steps).toEqual(steps);
  });
  it('accepts canonical exact event targets only in funnels', () => {
    const parse = (target: unknown, type = 'event') => parseFunnelQuery({ project: 'site', steps: JSON.stringify([{ type: 'path', value: '/' }, { type, value: type === 'event' ? 'outbound' : '/docs', target }]) });
    expect(parse('https://github.com/acme-labs/lumen').steps[1].target).toBe('https://github.com/acme-labs/lumen');
    for (const target of ['', null, 'https://example.com/?secret=yes', 'https://example.com:8443/', 'http://127.0.0.1/', 'https://example.com']) expect(() => parse(target)).toThrow();
    expect(() => parse('https://example.com/', 'path')).toThrow();
    expect(parse(undefined).steps[1]).not.toHaveProperty('target');
  });
});

describe('additive target schema migration', () => {
  function database(old = false, defaultValue = '') {
    const tableColumns = new Map<string, any[]>();
    for (const [name, schema] of [['analytics_events', ANALYTICS_EVENT_SCHEMA_SQL], ['analytics_event_budgets', ANALYTICS_EVENT_BUDGET_SCHEMA_SQL]]) {
      tableColumns.set(name, [...schema.matchAll(/^  `([^`]+)` (date|(?:var)?char\(\d+\)|(?:bigint|int|tinyint) unsigned)(?: CHARACTER SET \w+ COLLATE (\w+))? NOT NULL/gm)].map(match => ({ Field: match[1], Type: match[2], Collation: match[3], Null: 'NO', Default: match[1] === 'target' ? defaultValue : '' })).filter(column => !old || column.Field !== 'target'));
    }
    tableColumns.get('analytics_events')!.find(column => column.Field === 'geoSource').Default = 'unknown';
    tableColumns.get('analytics_events')!.find(column => column.Field === 'clientIpSource').Default = 'legacy-unverified';
    tableColumns.get('analytics_events')!.push({ Field: 'geoQueriedAt', Type: 'bigint unsigned', Null: 'YES', Default: null });
    const query = vi.fn(async (sql: string, parameters?: unknown[]) => {
      if (sql === ANALYTICS_EVENT_TARGET_ALTER) tableColumns.get('analytics_events')!.push({ Field: 'target', Type: 'varchar(512)', Collation: 'utf8mb4_bin', Null: 'NO', Default: '' });
      if (sql === ANALYTICS_EVENT_TARGET_EXPAND) tableColumns.get('analytics_events')!.find(column => column.Field === 'target')!.Type = 'varchar(2048)';
      if (sql.startsWith('SHOW FULL COLUMNS')) return tableColumns.get(sql.match(/`([^`]+)`/)![1]);
      if (sql.startsWith('SHOW INDEX')) {
        const event = sql.includes('`analytics_events`');
        return (event ? [['PRIMARY', 'project,eventHash', 0], ['sequence', 'project,sessionHash,sequence', 0], ['range', 'project,day,occurredAt', 1], ['IDX_analytics_event_identity', 'identityHash,identityScope,occurredAt', 1], ['retention', 'day', 1]] : [['PRIMARY', 'project,day', 0], ['retention', 'day', 1]]).flatMap(([name, columns, unique]) => String(columns).split(',').map((column, index) => ({ Key_name: name, Column_name: column, Non_unique: unique, Seq_in_index: index + 1 })));
      }
      if (sql.includes('information_schema')) return [{ ENGINE: 'InnoDB' }];
      return [];
    });
    return { query };
  }
  it('adds target once to an existing table then accepts repeated migration and checks', async () => {
    const db = database(true);
    await migrateAnalyticsBehavior(db); await migrateAnalyticsBehavior(db); await assertAnalyticsBehaviorSchema(db);
    expect(db.query.mock.calls.filter(([sql]) => sql === ANALYTICS_EVENT_TARGET_ALTER)).toHaveLength(1);
  });
  it('does not alter an already current table and rejects a wrong legacy default', async () => {
    const db = database(); await migrateAnalyticsBehavior(db);
    expect(db.query.mock.calls.some(([sql]) => sql === ANALYTICS_EVENT_TARGET_ALTER)).toBe(false);
    await expect(assertAnalyticsBehaviorSchema(database(false, 'fabricated'))).rejects.toThrow('empty target default');
    await expect(assertAnalyticsBehaviorSchema(database(true))).rejects.toThrow('target');
  });
});
