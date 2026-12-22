/** Disposable test DB only; every table and repair advisory lock is namespaced. */
import mysql, { type Connection } from 'mysql2/promise';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ANALYTICS_SCHEMA_SQL } from '../src/migrations/analytics';
import { ANALYTICS_BUCKET_SCHEMA_SQL } from '../src/migrations/analytics-dashboard';
import { ANALYTICS_VISITOR_SCHEMA_SQL } from '../src/migrations/analytics-visitors';
import { ANALYTICS_EVENT_SCHEMA_SQL, ANALYTICS_EVENT_BUDGET_SCHEMA_SQL } from '../src/migrations/analytics-behavior';
// @ts-expect-error Operational script is outside the runtime TypeScript build.
import { planCdnInvalidation, applyCdnInvalidation, readSnapshot, digest } from '../scripts/library/analytics-cdn-invalidation.mjs';
// @ts-expect-error Operational script is outside the runtime TypeScript build.
import { TABLES, hashBucket } from '../scripts/library/analytics-geo-repair.mjs';
const suffix = '_cdn_' + randomBytes(4).toString('hex');
const rewrite = (sql: string) => TABLES.reduce((text: string, name: string) => text.replaceAll(name, name + suffix), sql).replaceAll('mofu-analytics-geo-repair', 'mofu-cdn' + suffix);
const config = { host: '127.0.0.1', port: Number(process.env.MOFU_ANALYTICS_TEST_PORT || 3306), user: process.env.MOFU_ANALYTICS_TEST_USER || 'mofu_test', password: process.env.MOFU_ANALYTICS_TEST_PASSWORD || 'mofu_test_password', database: 'mofu_analytics_test', dateStrings: true, supportBigNumbers: true, bigNumberStrings: true };
const cutoff = '2026-09-20T00:00:00.000Z';
describe.skipIf(process.env.MOFU_ANALYTICS_TEST_DATABASE !== '1')('MySQL verified CDN invalidation', () => {
  let db: Connection;
  const adapter = () => ({ query: (sql: string, args?: unknown[]) => db.query(rewrite(sql), args), beginTransaction: () => db.beginTransaction(), rollback: () => db.rollback(), commit: () => db.commit() });
  beforeAll(async () => {
    db = await mysql.createConnection(config);
    for (const sql of [ANALYTICS_SCHEMA_SQL, ANALYTICS_BUCKET_SCHEMA_SQL, ANALYTICS_VISITOR_SCHEMA_SQL, ANALYTICS_EVENT_SCHEMA_SQL, ANALYTICS_EVENT_BUDGET_SCHEMA_SQL]) await db.query(rewrite(sql));
    for (const [table, name, definition] of [
      ['analytics_buckets', 'identifiedPageViews', 'bigint unsigned NOT NULL DEFAULT 0'],
      ['analytics_events', 'geoSource', "varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'unknown'"],
      ['analytics_events', 'geoQueriedAt', 'bigint unsigned NULL DEFAULT NULL'],
      ['analytics_events', 'clientIpSource', "varchar(24) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'legacy-unverified'"],
      ['analytics_events', 'connectionIp', "varchar(45) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT ''"],
    ]) {
      const [columns]: any = await db.query(rewrite('SHOW COLUMNS FROM `' + table + '`'));
      if (!columns.some((column: any) => column.Field === name)) await db.query(rewrite('ALTER TABLE `' + table + '` ADD COLUMN `' + name + '` ' + definition));
    }
    const bucket: any = { project: 'site', day: '2026-09-19', hour: 12, path: '/', referrer: 'direct', country: 'CN', region: 'CN-JS', city: 'Nanjing', operator: 'Old', device: 'desktop', browser: 'chrome', os: 'linux', language: 'zh', isOverflow: 0, pageViews: '2', identifiedPageViews: '2' };
    bucket.bucketHash = hashBucket(bucket);
    async function insert(table: string, row: Record<string, unknown>) {
      const keys = Object.keys(row);
      await db.query(rewrite('INSERT INTO `' + table + '` (' + keys.map(key => '`' + key + '`').join(',') + ') VALUES (' + keys.map(() => '?').join(',') + ')'), keys.map(key => row[key]));
    }
    await insert('analytics_buckets', bucket);
    await insert('analytics_visitors', { project: bucket.project, day: bucket.day, bucketHash: bucket.bucketHash, visitorHash: 'v' });
    for (let i = 1; i <= 2; i++) await insert('analytics_events', { project: bucket.project, day: bucket.day, eventHash: String(i), sessionHash: 's', sequence: i, occurredAt: String(Date.parse('2026-09-19T12:30:00Z')), type: 'pageview', eventName: '', path: '/', referrer: 'direct', country: bucket.country, region: bucket.region, city: bucket.city, operator: bucket.operator, device: bucket.device, browser: bucket.browser, os: bucket.os, language: bucket.language, visitorHash: 'v', clientIp: i === 1 ? '192.0.2.10' : '192.0.2.20', clientIpSource: 'legacy-unverified', connectionIp: '', geoSource: 'ipwhois', geoQueriedAt: String(Date.parse('2026-09-19T13:00:00Z')) });
  });
  afterAll(async () => { if (db) { await db.rollback(); for (const table of TABLES) await db.query('DROP TABLE IF EXISTS `' + table + suffix + '`'); await db.end(); } });
  it('rolls back interrupted event provenance writes together with bucket changes, then applies exactly once', async () => {
    const before = await readSnapshot(adapter()), manifest = planCdnInvalidation(before, ['192.0.2.10'], cutoff);
    const fault = { ...adapter(), query: async (sql: string, args?: unknown[]) => { const result = await adapter().query(sql, args); if (sql.startsWith('UPDATE analytics_events')) throw new Error('Injected provenance failure'); return result; } };
    await expect(applyCdnInvalidation(fault, manifest)).rejects.toThrow('Injected provenance');
    expect(digest(await readSnapshot(adapter()))).toBe(manifest.beforeHash);
    expect(await applyCdnInvalidation(adapter(), manifest)).toEqual({ alreadyApplied: false });
    const after = await readSnapshot(adapter()); expect(digest(after)).toBe(manifest.afterHash);
    expect(after.analytics_events.find((row: any) => row.eventHash === '1')).toMatchObject({ clientIp: '192.0.2.10', connectionIp: '192.0.2.10', clientIpSource: 'cdn-node', city: 'unknown', geoSource: 'unknown', geoQueriedAt: null });
    expect(after.analytics_events.find((row: any) => row.eventHash === '2')).toEqual(before.analytics_events.find((row: any) => row.eventHash === '2'));
    expect(await applyCdnInvalidation(adapter(), manifest)).toEqual({ alreadyApplied: true });
  });
  it('rejects stale snapshots after an unrelated event edit without overwriting it', async () => {
    const manifest = planCdnInvalidation(await readSnapshot(adapter()), ['192.0.2.10'], cutoff);
    await db.query(rewrite("UPDATE analytics_events SET target='retained' WHERE eventHash='2'"));
    await expect(applyCdnInvalidation(adapter(), manifest)).rejects.toThrow('Snapshot changed');
    expect((await readSnapshot(adapter())).analytics_events.find((row: any) => row.eventHash === '2').target).toBe('retained');
  });
  it('blocks new-project writes while the complete repair snapshot is locked', async () => {
    const other = await mysql.createConnection(config); let completed = false; let pending: Promise<unknown> | undefined;
    try {
      await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ'); await db.beginTransaction(); await readSnapshot(adapter(), true);
      pending = other.query(rewrite('INSERT INTO analytics_event_budgets (project,day,storedEvents,limited,firstEventAt) VALUES (?,?,?,?,?)'), ['new-site', '2026-09-19', 1, 0, Date.now()]).then(() => { completed = true; });
      await new Promise(resolve => setTimeout(resolve, 150)); expect(completed).toBe(false);
      await db.rollback(); await pending; expect(completed).toBe(true);
    } finally { await db.rollback(); if (pending) await pending; await other.end(); }
  });
});
