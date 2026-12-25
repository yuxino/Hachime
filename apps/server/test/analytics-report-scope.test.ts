import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { DEFAULT_EXCLUDED_ANALYTICS_PROJECTS, parseDashboardQuery } from '../src/analytics/dashboard';
import {
  readAcquisitionReport, readProjectRecentAnalyticsMap, readQualityReport, readReleaseComparison,
} from '../src/analytics/telemetry-service';

const range = { from: '2026-12-24', to: '2026-12-24' };
const project = 'demo';
const excluded = DEFAULT_EXCLUDED_ANALYTICS_PROJECTS[0];
const now = new Date('2026-12-24T16:30:00Z');

// Exercise the reports' SELECTs against isolated rows. Only the MySQL-specific
// DATE_FORMAT expression for project cards needs a precomputed result.
let store: Database.Database;
const db = {
  async query(sql: string, params: unknown[] = []) {
    return store.prepare(sql).all(...params);
  },
};
beforeEach(() => { store = new Database(':memory:'); });
afterEach(() => { store.close(); });

describe('acquisition totals', () => {
  it('counts each tagged view once and keeps HTTP referrers separate from link and app hints', async () => {
    store.exec(`
      CREATE TABLE analytics_acquisition_daily (
        project, day, utmSource, utmMedium, utmCampaign, utmContent,
        appContainer, referrerHost, referrerUrl, pageViews, entries, isOverflow
      );
      INSERT INTO analytics_acquisition_daily VALUES
        ('demo','2026-12-23','','','','','none','direct','',90,1,0),
        ('${excluded}','2026-12-24','','','','','none','direct','',91,1,0),
        ('demo','2026-12-24','github','','','','wechat','utm_source:github.com','',1,1,0),
        ('demo','2026-12-24','','social','','','wechat','ref:producthunt.com','',2,1,0),
        ('demo','2026-12-24','','','launch','','wechat','android-app://com.tencent.mm','',3,1,0),
        ('demo','2026-12-24','','','','hero','none','direct','',4,1,0),
        ('demo','2026-12-24','news','email','launch','cta','none','news.example','https://news.example/',5,1,0),
        ('demo','2026-12-24','','','','','wechat','','',6,1,0),
        ('demo','2026-12-24','','','','','wechat','direct','',7,1,0),
        ('demo','2026-12-24','','','','','wechat','github.com','',8,1,0),
        ('demo','2026-12-24','other','','','','none','other','',9,1,1);
    `);
    const report = await readAcquisitionReport(db, { ...range, filters: { path: '/' } });
    expect(report.timezone).toBe('UTC');
    expect(report.filters).toEqual({});
    expect(report.totals).toEqual({
      pageViews: 45, entries: 9, utmPageViews: 15, appContainerPageViews: 27,
      unknownReferrerPageViews: 23, referrerUrlPageViews: 5, overflowPageViews: 9,
    });
    expect(report.appContainers).toEqual([
      { container: 'wechat', pageViews: 27, entries: 6, unknownReferrerPageViews: 19 },
    ]);
    expect(report.utmSources.map(item => item.source)).toEqual(['news', 'github']);
    const filtered = await readAcquisitionReport(db, { ...range, filters: { project, referrer: 'direct' } });
    expect(filtered.totals).toMatchObject({ pageViews: 11, unknownReferrerPageViews: 11, utmPageViews: 4 });
    const own = await readAcquisitionReport(db, { ...range, filters: { project: excluded } });
    expect(own.totals.pageViews).toBe(91);
  });
});

describe('quality and rollout reporting', () => {
  beforeEach(() => {
    store.exec(`
      CREATE TABLE analytics_quality_daily (
        project, day, releaseVersion, rolloutVariant, path, device, pageViews, lcpCount, lcpSum
      );
      INSERT INTO analytics_quality_daily VALUES
        ('demo','2026-12-23',2,'candidate','/','mobile',90,0,0),
        ('demo','2026-12-24',2,'candidate','/','mobile',7,2,4000),
        ('demo','2026-12-24',2,'preview','/','mobile',10,0,0),
        ('demo','2026-12-24',2,'stable','/','mobile',40,0,0),
        ('${excluded}','2026-12-24',2,'candidate','/','mobile',91,0,0);
      CREATE TABLE analytics_error_groups (
        project, day, releaseVersion, rolloutVariant, fingerprint, errorName, errorMessage, sourcePath,
        line, col, samplePath, occurrences, affectedSessions, firstSeenAt, lastSeenAt
      );
      INSERT INTO analytics_error_groups VALUES
        ('demo','2026-12-24',2,'candidate','a','Error','example','/app.js',1,1,'/',3,2,0,1),
        ('demo','2026-12-24',2,'preview','b','Error','example','/app.js',1,1,'/',8,2,0,1),
        ('${excluded}','2026-12-24',2,'candidate','c','Error','example','/app.js',1,1,'/',9,2,0,1);
    `);
  });
  const candidate = { ...range, rolloutVariant: 'candidate', releaseVersion: 2 };

  it.each([
    [{ path: '/' }, 7], [{ path: '/missing' }, 0], [{ device: 'mobile' }, 7], [{ device: 'desktop' }, 0],
  ] as const)('withholds unsliceable error groups when filtering by %j', async (filters, pageViews) => {
    const report = await readQualityReport(db, { ...candidate, filters });
    expect(report).toMatchObject({ enabled: true, filters, engagement: { pageViews }, errorsUnavailable: true, errors: [] });
  });

  it('uses the same day, project, version and variant for errors and views', async () => {
    const report = await readQualityReport(db, { ...candidate, filters: {} });
    expect(report.errorsUnavailable).toBe(false);
    expect(report.errors.map(error => error.occurrences)).toEqual([3]);
    expect(report.engagement.pageViews).toBe(7);
    expect(report.vitals.lcp).toMatchObject({ samples: 2, p75: null });
    const comparison = await readReleaseComparison(db, { ...range, project, candidateVersion: 2 });
    expect(comparison.candidate).toMatchObject({ version: 2, pageViews: 7, errorOccurrences: 3 });
  });
});

it('resolves UTC report days separately from Beijing traffic and counts only visitors in matching buckets', async () => {
  expect(parseDashboardQuery({}, now, 'UTC').to).toBe('2026-12-24');
  expect(parseDashboardQuery({}, now).to).toBe('2026-12-25');
  store.exec(`
    CREATE TABLE analytics_buckets (project, day, hour, bucketHash);
    INSERT INTO analytics_buckets VALUES
      ('demo','2026-12-24',15,'a'), ('demo','2026-12-24',16,'b'),
      ('demo','2026-12-25',15,'c'), ('demo','2026-12-25',16,'d');
    CREATE TABLE analytics_visitors (project, day, bucketHash, visitorHash);
    INSERT INTO analytics_visitors VALUES
      ('demo','2026-12-24','a','before'), ('demo','2026-12-24','b','first'),
      ('demo','2026-12-25','c','first'), ('demo','2026-12-25','c','second'),
      ('demo','2026-12-25','d','after');
    CREATE TABLE analytics_error_groups (project, day, occurrences);
    INSERT INTO analytics_error_groups VALUES ('demo','2026-12-24',3), ('demo','2026-12-25',5);
  `);
  const cards = await readProjectRecentAnalyticsMap({
    async query(sql, params) {
      if (sql.includes('DATE_FORMAT')) return [
        { project, bjDay: '2026-12-25', pv: 3, identified: 3 },
        { project: 'anonymous', bjDay: '2026-12-25', pv: 2, identified: 0 },
      ];
      return db.query(sql, params);
    },
  }, [project, 'anonymous'], 1, now);
  expect(cards.demo).toMatchObject({ pageViews: 3, uniqueVisitors: 2, errorCount: 3 });
  expect(cards.anonymous.uniqueVisitors).toBeNull();
});
