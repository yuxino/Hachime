import { randomBytes } from 'node:crypto';
import mysql, { type Connection, type RowDataPacket } from 'mysql2/promise';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { parseAttributionQuery, readAttribution } from '../src/analytics/attribution';
import { DEFAULT_EXCLUDED_ANALYTICS_PROJECTS } from '../src/analytics/dashboard';
import { ANALYTICS_EVENT_BUDGET_SCHEMA_SQL, ANALYTICS_EVENT_SCHEMA_SQL } from '../src/migrations/analytics-behavior';
import { ANALYTICS_EVENT_ENRICHMENT_SCHEMA_SQL } from '../src/migrations/analytics-telemetry';

const enabled = process.env.MOFU_ANALYTICS_TEST_DATABASE === '1';
const day = '2026-12-24';
const start = Date.parse(day + 'T00:00:00+08:00');
const end = start + 86_400_000;
const copy = '复制安装命令';
const excluded = DEFAULT_EXCLUDED_ANALYTICS_PROJECTS[0];

describe.skipIf(!enabled)('MySQL 8 event attribution', () => {
  // The CTE reads the same sources twice. Use isolated InnoDB tables rather
  // than connection-local temporary tables that MySQL cannot always reopen.
  const suffix = '_attr_' + randomBytes(8).toString('hex');
  const schemas = {
    analytics_events: ANALYTICS_EVENT_SCHEMA_SQL,
    analytics_event_budgets: ANALYTICS_EVENT_BUDGET_SCHEMA_SQL,
    analytics_event_enrichment: ANALYTICS_EVENT_ENRICHMENT_SCHEMA_SQL,
  };
  const created: string[] = [];
  const isolate = (sql: string) => sql.replace(/\banalytics_\w+\b/g, table => {
    if (!Object.prototype.hasOwnProperty.call(schemas, table)) throw new Error('Unexpected analytics table: ' + table);
    return table + suffix;
  });
  let connection: Connection;
  const db = {
    async query(sql: string, args: unknown[]) {
      const [rows] = await connection.query<RowDataPacket[]>(isolate(sql), args);
      return rows;
    },
  };
  const report = (filters = {}) => readAttribution(db, parseAttributionQuery(
    { from: day, to: day, event: copy, ...filters }, new Date(end),
  ));

  beforeAll(async () => {
    connection = await mysql.createConnection({
      host: '127.0.0.1', port: Number(process.env.MOFU_ANALYTICS_TEST_PORT || 3306),
      user: process.env.MOFU_ANALYTICS_TEST_USER || 'mofu_test',
      password: process.env.MOFU_ANALYTICS_TEST_PASSWORD || 'mofu_test_password',
      database: 'mofu_analytics_test',
    });
    for (const [table, ddl] of Object.entries(schemas)) {
      // Never adopt or drop an existing table if the random name collides.
      const create = isolate(ddl).replace('CREATE TABLE IF NOT EXISTS', 'CREATE TABLE');
      expect(create.startsWith('CREATE TABLE `' + table + suffix + '` (')).toBe(true);
      await connection.query(create);
      created.push(table + suffix);
    }

    const rows: unknown[][] = [];
    const add = (project: string, session: string, sequence: number, time: number, source: string, name = '', path = '/start') => {
      rows.push([
        project, session + sequence, session, sequence, new Date(time).toISOString().slice(0, 10),
        time, name ? 'event' : 'pageview', name, path, source, 'ZZ', 'unknown', 'unknown', 'unknown',
        project === 'docs' ? 'mobile' : 'desktop', 'firefox', 'linux', 'en',
      ]);
    };
    // Both edges are on UTC dates touched by the selected Beijing date.
    add('docs', 'early', 1, start - 1, 'before.example', copy);
    add('docs', 'a', 1, start, 'direct');
    add('docs', 'a', 2, start + 1, 'direct', copy);
    add('docs', 'a', 3, start + 2, 'direct', copy);
    add('docs', 'a', 4, start + 3, 'github.com', '', '/guide');
    add('docs', 'a', 5, start + 4, 'github.com', copy, '/guide');
    add('docs', 'a', 6, start + 5, 'github.com', 'publish', '/guide');
    add('docs', 'b', 1, end - 2, 'direct');
    add('docs', 'b', 2, end - 1, 'ref:producthunt.com', copy);
    add('docs', 'late', 1, end, 'after.example', copy);
    // Deliberately reuse session and event keys across projects.
    for (const project of ['demo', excluded]) {
      add(project, 'a', 1, start, 'direct');
      add(project, 'a', 2, start + 1, 'direct', copy);
    }
    for (let i = 0; i < 21; i++) add('many', 'v', i + 1, start - 86_400_000, 'src' + i + '.example');
    add('files', 'd', 1, start - 86_400_000, 'direct', 'download');
    add('files', 'd', 2, start - 86_399_999, 'direct', 'download');
    await connection.query(isolate(`INSERT INTO analytics_events
      (project,eventHash,sessionHash,\`sequence\`,day,occurredAt,type,eventName,path,referrer,
       country,region,city,operator,device,browser,os,language) VALUES ?`), [rows]);
    await connection.query(isolate(`UPDATE analytics_events SET target=IF(eventHash='d1','/client.DMG?source=home','/manual.pdf?file=x.exe')
      WHERE project='files'`));
    // Enrichment can be written on a different UTC date. It is supplemental.
    await connection.query(isolate(`INSERT INTO analytics_event_enrichment
      (project,eventHash,day,utmContent,appContainer) VALUES ('docs','a1',?,'hero','wechat')`), [day]);
    await connection.query(isolate(`UPDATE analytics_events SET sourceEvidence='log_candidate',
      sourceParam='ref', sourceValue='producthunt.com' WHERE project='docs' AND eventHash='a2'`));
    // An app's crawler can look like its embedded browser. Keep its event but
    // don't present the historical UA label as evidence of an in-app open.
    await connection.query(isolate(`UPDATE analytics_events SET browser='bot' WHERE project='demo'`));
    await connection.query(isolate(`INSERT INTO analytics_event_enrichment
      (project,eventHash,day,utmSource,utmTerm,appContainer) VALUES
      ('docs','a2',?,'newsletter','','wechat'), ('docs','a3',?,'newsletter','','none'),
      ('docs','a4',?,'newsletter','','none'), ('docs','a5',?,'partner','','none'),
      ('docs','b1',?,'','topic','none'), ('demo','a1',?,'','','telegram'),
      ('demo','a2',?,'','','telegram'), ('files','d1',?,'release','','none'),
      ('files','d2',?,'manual','','none'), ('docs','late1',?,'too-late','','none')`), Array(10).fill(day));
    await connection.query(isolate(`INSERT INTO analytics_event_enrichment
      (project,eventHash,day,utmSource) VALUES ?`), [Array.from({ length: 12 }, (_, i) =>
        ['many', 'v' + (i + 1), day, i ? 'test-' + i : 'old/path'])]);
    await connection.query(isolate(`INSERT INTO analytics_event_budgets
      (project,day,limited,firstEventAt) VALUES ('demo',?,1,?), ('docs','2026-12-22',1,?)`), [day, start, start - 86_400_000]);
  });

  afterAll(async () => {
    if (!connection) return;
    try {
      if (created.length) await connection.query('DROP TABLE ' + created.map(table => mysql.escapeId(table)).join(','));
    } finally { await connection.end(); }
  });

  it('keeps the source at action time and deduplicates visits across sources but within each project', async () => {
    const result = await report();
    expect(result.totals).toEqual({ pageViews: 4, actions: 5, actionVisits: 3 });
    expect(result.sources).toEqual([
      { referrer: 'direct', pageViews: 3, actions: 3, actionVisits: 2 },
      { referrer: 'github.com', pageViews: 1, actions: 1, actionVisits: 1 },
      { referrer: 'ref:producthunt.com', pageViews: 0, actions: 1, actionVisits: 1 },
    ]);
    expect(result.eventNames).toEqual([copy, 'publish']);
    expect(result.coverage).toEqual({
      directViews: 3, directTagged: 2, directInApp: 1, captureLimited: true, moreSources: false,
    });
  });

  it('groups labels at event time independently of referral, excludes known bots from app hints and keeps unlabeled actions', async () => {
    const result = await report();
    expect(result.evidence).toEqual({
      unknownActions: 3, taggedActions: 2, inAppActions: 1, moreChannels: false,
      channels: [
        { source: 'newsletter', pageViews: 1, actions: 2, actionVisits: 1 },
        { source: 'partner', pageViews: 0, actions: 1, actionVisits: 1 },
      ],
    });
    expect((await report({ referrer: 'direct', project: 'docs' })).evidence.channels).toEqual([
      { source: 'newsletter', pageViews: 0, actions: 2, actionVisits: 1 },
    ]);
    expect((await report({ event: 'absent' })).evidence.channels).toEqual([
      { source: 'newsletter', pageViews: 1, actions: 0, actionVisits: 0 },
    ]);
    expect((await report({ project: 'demo' })).evidence).toEqual({
      unknownActions: 1, taggedActions: 0, inAppActions: 0, channels: [], moreChannels: false,
    });
  });

  it('applies the same filters to names and totals, keeping page views when no action matches', async () => {
    const scope = { project: 'docs', device: 'mobile', path: '/guide', referrer: 'github.com' };
    const all = await report({ ...scope, event: undefined });
    expect(all.totals).toEqual({ pageViews: 1, actions: 2, actionVisits: 1 });
    expect(all.coverage.captureLimited).toBe(false);
    const other = await report({ ...scope, event: 'absent' });
    expect(other.totals).toEqual({ pageViews: 1, actions: 0, actionVisits: 0 });
    expect(other.eventNames.sort()).toEqual([copy, 'publish'].sort());
    expect((await report({ project: excluded })).totals).toEqual({ pageViews: 1, actions: 1, actionVisits: 1 });
    const empty = await report({ project: 'missing' });
    expect(empty.totals).toEqual({ pageViews: 0, actions: 0, actionVisits: 0 });
    expect(empty.sources).toEqual([]);
  });

  it('separates file extensions from a download event and ignores URL queries', async () => {
    const scope = { project: 'files', from: '2026-12-23', to: '2026-12-23', event: 'download' };
    expect((await report(scope)).totals.actions).toBe(2);
    const data = await report({ ...scope, target: 'package' });
    expect(data.totals).toEqual({ pageViews: 0, actions: 1, actionVisits: 1 });
    expect(data.evidence.channels).toEqual([{ source: 'release', pageViews: 0, actions: 1, actionVisits: 1 }]);
    expect(JSON.stringify(data)).not.toContain('client.DMG');
  });

  it('counts all sources before limiting the displayed list', async () => {
    const result = await report({ project: 'many', from: '2026-12-23', to: '2026-12-23' });
    expect(result.sources).toHaveLength(20);
    expect(result.totals.pageViews).toBe(21);
    expect(result.coverage.moreSources).toBe(true);
    expect(result.evidence.channels).toHaveLength(10);
    expect(result.evidence.moreChannels).toBe(true);
    expect(JSON.stringify(result)).not.toContain('old/path');
  });
});
