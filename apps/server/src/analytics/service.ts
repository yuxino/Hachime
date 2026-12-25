import { readAttribution, type AttributionQuery } from './attribution';
import { readVisitor, type VisitorQuery } from './visitor';
import { readBrowserDirectory, type BrowserDirectoryQuery } from './browser-directory';
import { createHash } from 'node:crypto';
import { ensureDataSourceInitialized } from '../config/database';
import { readDashboard, UNKNOWN_DIMENSIONS, type AnalyticsDimensions, type DashboardQuery } from './dashboard';
import { readProjectTrends } from './project-trends';
import { normalizeAnalyticsTarget, normalizeAnalyticsVisitorId } from './privacy';
import { BEHAVIOR_DAILY_EVENT_LIMIT, BehaviorCapacityError, readBehavior, readFunnel, type BehaviorEvent, type BehaviorQuery, type FunnelQuery } from './behavior';
import {
  cleanupTelemetryTables,
  readAcquisitionReport,
  readProjectRecentAnalyticsMap,
  readQualityReport,
  readReleaseComparison,
  recordEventTelemetry,
  recordTelemetrySignal,
  type TelemetryEventMeta,
  type TelemetrySignalInput,
} from './telemetry-service';

type AnalyticsDatabase = {
  query(sql: string, parameters?: unknown[]): Promise<any>;
  transaction<T>(work: (manager: { query(sql: string, parameters?: unknown[]): Promise<any> }) => Promise<T>): Promise<T>;
  readSnapshot?<T>(work: (manager: { query(sql: string, parameters?: unknown[]): Promise<any> }) => Promise<T>): Promise<T>;
};
async function analyticsDatabase(): Promise<AnalyticsDatabase> {
  const db = await ensureDataSourceInitialized();
  return {
    query: (sql, parameters) => db.query(sql, parameters),
    transaction: work => db.transaction(work),
    readSnapshot: work => db.transaction('REPEATABLE READ', work),
  };
}
export type AnalyticsSummary = {
  project: string; days: number; timezone: 'UTC'; enabled: boolean; totalPageViews: number;
  daily: { date: string; pageViews: number }[];
  pages: { path: string; pageViews: number }[];
  referrers: { host: string; pageViews: number }[];
};

export function emptyAnalytics(project: string, days: number, enabled: boolean, now = new Date()): AnalyticsSummary {
  const daily = Array.from({ length: days }, (_, index) => ({
    date: new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() - days + index + 1)).toISOString().slice(0, 10),
    pageViews: 0,
  }));
  return { project, days, timezone: 'UTC', enabled, totalPageViews: 0, daily, pages: [], referrers: [] };
}

export type AnalyticsReceipt = { project: string; eventHash: string } & (
  { outcome: 'stored'; clientIp: string; clientIpSource: string; connectionIp: string } | { outcome: 'duplicate' }
);

export class AnalyticsService {
  private lastCleanup = 0;
  constructor(private readonly database: () => Promise<AnalyticsDatabase> = analyticsDatabase) {}

  async record(
    project: string,
    path: string,
    referrer: string,
    now = new Date(),
    dimensions: AnalyticsDimensions = UNKNOWN_DIMENSIONS,
    visitorId?: string,
    event?: BehaviorEvent,
    telemetryMeta?: TelemetryEventMeta,
  ): Promise<AnalyticsReceipt | void> {
    const db = await this.database();
    const day = now.toISOString().slice(0, 10);
    const normalizedVisitor = normalizeAnalyticsVisitorId(visitorId);
    const visitorHash = normalizedVisitor === null ? null : createHash('sha256').update(JSON.stringify([project, normalizedVisitor])).digest('hex');
    const outcome = await db.transaction(async (manager): Promise<AnalyticsReceipt | 'limited' | void> => {
      let receipt: AnalyticsReceipt | undefined;
      if (event) {
        const eventDay = new Date(event.timestamp).toISOString().slice(0, 10);
        const eventHash = createHash('sha256').update(JSON.stringify([project, event.eventId])).digest('hex');
        const sessionHash = createHash('sha256').update(JSON.stringify([project, event.sessionId])).digest('hex');
        // One bounded counter row replaces repeated COUNT scans of the event table.
        // Acquire an exclusive lock immediately. INSERT IGNORE takes a shared duplicate
        // lock; concurrent writers then deadlock while upgrading it with FOR UPDATE.
        await manager.query('INSERT INTO `analytics_event_budgets` (`project`,`day`,`firstEventAt`) VALUES (?,?,?) ON DUPLICATE KEY UPDATE `project` = VALUES(`project`)', [project, eventDay, event.timestamp]);
        const budget = await manager.query('SELECT `storedEvents` FROM `analytics_event_budgets` WHERE `project` = ? AND `day` = ? FOR UPDATE', [project, eventDay]);
        if (Number(budget[0]?.storedEvents) >= BEHAVIOR_DAILY_EVENT_LIMIT) {
          const duplicate = await manager.query('SELECT `eventHash` FROM `analytics_events` WHERE `project` = ? AND `eventHash` = ?', [project, eventHash]);
          if (duplicate.length) return { project, eventHash, outcome: 'duplicate' };
          await manager.query('UPDATE `analytics_event_budgets` SET `limited` = 1 WHERE `project` = ? AND `day` = ?', [project, eventDay]);
          return 'limited';
        }
        const stored = await manager.query('INSERT IGNORE INTO `analytics_events` (`project`,`eventHash`,`sessionHash`,`sequence`,`day`,`occurredAt`,`type`,`eventName`,`path`,`referrer`,`country`,`region`,`city`,`operator`,`device`,`browser`,`os`,`language`,`target`,`visitorHash`,`identityHash`,`identityScope`,`clientIp`,`pageUrl`,`geoSource`,`geoQueriedAt`,`clientIpSource`,`connectionIp`,`sourceParam`,`sourceValue`,`sourceEvidence`) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)', [project, eventHash, sessionHash, event.sequence, eventDay, event.timestamp, event.type, event.eventName ?? '', path, referrer, dimensions.country, dimensions.region, dimensions.city ?? 'unknown', dimensions.operator ?? 'unknown', dimensions.device, dimensions.browser, dimensions.os, dimensions.language, event.type === 'event' ? normalizeAnalyticsTarget(event.target) ?? '' : '', visitorHash ?? '', event.browserId && event.sharedDomain ? createHash('sha256').update(JSON.stringify(['shared', event.sharedDomain, event.browserId])).digest('hex') : visitorHash ?? '', event.browserId && event.sharedDomain ? 'shared' : visitorHash ? 'site' : '', event.clientIp ?? '', event.pageUrl ?? '', dimensions.geoSource ?? 'unknown', dimensions.geoQueriedAt ? Date.parse(dimensions.geoQueriedAt) : null, event.clientIpSource ?? 'legacy-unverified', event.connectionIp ?? '', event.linkSource?.param ?? '', event.linkSource?.value ?? '', event.linkSource ? 'tracker' : '']);
        // Idempotency and PV/UV increments share one transaction, including concurrent retries.
        if (Number(stored.affectedRows) === 0) {
          // A session/sequence collision can also be ignored. Never attest a nonexistent event key.
          const duplicate = await manager.query('SELECT `eventHash` FROM `analytics_events` WHERE `project` = ? AND `eventHash` = ?', [project, eventHash]);
          return duplicate.length ? { project, eventHash, outcome: 'duplicate' } : undefined;
        }
        receipt = { project, eventHash, outcome: 'stored', clientIp: event.clientIp ?? '', clientIpSource: event.clientIpSource ?? 'legacy-unverified', connectionIp: event.connectionIp ?? '' };
        await manager.query('UPDATE `analytics_event_budgets` SET `storedEvents` = `storedEvents` + 1, `firstEventAt` = LEAST(`firstEventAt`,?) WHERE `project` = ? AND `day` = ?', [event.timestamp, project, eventDay]);
        if (event.type === 'event') {
          if (telemetryMeta) {
            await recordEventTelemetry(manager, {
              project,
              eventHash,
              day: eventDay,
              path,
              referrerHost: referrer,
              device: dimensions.device,
              isEntry: event.sequence === 1,
              isPageview: false,
              meta: telemetryMeta,
            });
          }
          return receipt;
        }
      }
      for (const [dimension, rawValue] of [['total', ''], ['path', path], ['referrer', referrer]]) {
        let value = rawValue;
        if (dimension !== 'total') {
          // The preceding total-row UPSERT holds an exclusive row lock until commit.
          // All writers for this project/day serialize here, including across processes.
          // Count only this bounded, primary-key-indexed dimension, never the whole table.
          const counts = await manager.query('SELECT COUNT(*) AS `count`, COALESCE(MAX(`valueHash` = ?), 0) AS `existing` FROM `page_view_aggregates` WHERE `project` = ? AND `day` = ? AND `dimension` = ?',
            [createHash('sha256').update(value).digest('hex'), project, day, dimension]);
          const cap = dimension === 'path' ? 500 : 100;
          if (!Number(counts[0]?.existing) && Number(counts[0]?.count) >= cap) value = dimension === 'path' ? '/:other' : 'other';
        }
        await manager.query(`INSERT INTO \`page_view_aggregates\` (\`day\`, \`project\`, \`dimension\`, \`valueHash\`, \`value\`, \`pageViews\`)
VALUES (?, ?, ?, ?, ?, 1) ON DUPLICATE KEY UPDATE \`pageViews\` = \`pageViews\` + 1`,
        [day, project, dimension, createHash('sha256').update(value).digest('hex'), value]);
      }
      // Reuse the total-row lock held above: the per-day joint budget is atomic across workers.
      const hour = now.getUTCHours();
      let values = [path, referrer, dimensions.country, dimensions.region, dimensions.device, dimensions.browser, dimensions.os, dimensions.language];
      const city = dimensions.city ?? 'unknown';
      const operator = dimensions.operator ?? 'unknown';
      // Preserve the original hash for old unknown city/operator rows after additive migration.
      const hashValues = city === 'unknown' && operator === 'unknown' ? [hour, ...values] : [hour, ...values, city, operator];
      let bucketHash = createHash('sha256').update(JSON.stringify(hashValues)).digest('hex');
      const budget = await manager.query('SELECT COUNT(*) AS `count`, COALESCE(MAX(`bucketHash` = ?), 0) AS `existing` FROM `analytics_buckets` WHERE `project` = ? AND `day` = ? AND `isOverflow` = 0', [bucketHash, project, day]);
      let isOverflow = 0;
      if (!Number(budget[0]?.existing) && Number(budget[0]?.count) >= 2000) {
        isOverflow = 1;
        values = ['/:other', 'other', 'ZZ', 'unknown', 'other', 'other', 'other', 'other'];
        bucketHash = createHash('sha256').update(JSON.stringify(['overflow', hour])).digest('hex');
      }
      await manager.query('INSERT INTO `analytics_buckets` (`day`,`hour`,`project`,`bucketHash`,`path`,`referrer`,`country`,`region`,`device`,`browser`,`os`,`language`,`city`,`operator`,`isOverflow`,`pageViews`,`identifiedPageViews`) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,1,?) ON DUPLICATE KEY UPDATE `pageViews` = `pageViews` + 1, `identifiedPageViews` = `identifiedPageViews` + VALUES(`identifiedPageViews`)', [day, hour, project, bucketHash, ...values, isOverflow ? 'unknown' : city, isOverflow ? 'unknown' : operator, isOverflow, visitorHash === null ? 0 : 1]);
      if (visitorHash !== null) {
        // Use the final stored bucket, including hourly overflow, to keep filtered UV aligned with PV.
        // No raw browser identifier is persisted.
        await manager.query('INSERT IGNORE INTO `analytics_visitors` (`project`,`day`,`bucketHash`,`visitorHash`) VALUES (?,?,?,?)', [project, day, bucketHash, visitorHash]);
      }
      if (telemetryMeta) {
        await recordEventTelemetry(manager, {
          project,
          eventHash: receipt?.outcome === 'stored' ? receipt.eventHash : undefined,
          day,
          path,
          referrerHost: referrer,
          device: dimensions.device,
          isEntry: event?.sequence === 1,
          isPageview: true,
          meta: telemetryMeta,
        });
      }
      return receipt;
    });
    if (outcome === 'limited') throw new BehaviorCapacityError('Daily event capacity reached');
    if (now.getTime() - this.lastCleanup >= 3600000) {
      // Retain aggregate counters and hashed bucket membership for at most 90 UTC days.
      const cutoff = new Date(now.getTime() - 89 * 86400000).toISOString().slice(0, 10);
      this.lastCleanup = now.getTime();
      try {
        await db.query('DELETE FROM `page_view_aggregates` WHERE `day` < ?', [cutoff]);
        await db.query('DELETE FROM `analytics_buckets` WHERE `day` < ?', [cutoff]);
        await db.query('DELETE FROM `analytics_visitors` WHERE `day` < ?', [cutoff]);
        await db.query('DELETE FROM `analytics_events` WHERE `day` < ?', [cutoff]);
        await db.query('DELETE FROM `analytics_event_budgets` WHERE `day` < ?', [cutoff]);
        await cleanupTelemetryTables(db, cutoff);
      }
      catch { this.lastCleanup = 0; }
    }
    return outcome;
  }

  async visitor(query: VisitorQuery, now = new Date()) {
    return readVisitor(await this.database(), query, now);
  }

  async browserDirectory(query: BrowserDirectoryQuery, now = new Date()) {
    const db = await this.database();
    const work = (manager: { query(sql: string, parameters?: unknown[]): Promise<any> }) => readBrowserDirectory(manager, query, now);
    // Production fixes the isolation level before the first snapshot read. Test
    // adapters may provide their own repeatable-read transaction implementation.
    return db.readSnapshot ? db.readSnapshot(work) : db.transaction(work);
  }

  async behavior(query: BehaviorQuery, now = new Date()) {
    return readBehavior(await this.database(), query, now);
  }

  async funnel(query: FunnelQuery, now = new Date()) {
    return readFunnel(await this.database(), query, now);
  }

  async dashboard(query: DashboardQuery, now = new Date()) {
    return readDashboard(await this.database(), query, now);
  }

  async projectTrends(query: DashboardQuery, now = new Date()) {
    return readProjectTrends(await this.database(), query, now);
  }

  async recordSignal(input: TelemetrySignalInput) {
    return recordTelemetrySignal(await this.database(), input);
  }

  async attribution(query: AttributionQuery) {
    const db = await this.database();
    const read = (manager: Pick<AnalyticsDatabase, 'query'>) => readAttribution(manager, query);
    return db.readSnapshot ? db.readSnapshot(read) : db.transaction(read);
  }

  async acquisition(query: DashboardQuery, now = new Date()) {
    return readAcquisitionReport(await this.database(), query, now);
  }

  async quality(query: DashboardQuery & { releaseVersion?: number | null; rolloutVariant?: string | null }, now = new Date()) {
    return readQualityReport(await this.database(), query, now);
  }

  async releaseComparison(
    query: { project: string; from: string; to: string; stableVersion?: number | null; candidateVersion?: number | null },
    now = new Date(),
  ) {
    return readReleaseComparison(await this.database(), query, now);
  }

  async recentProjectStats(projects: readonly string[], days = 7, now = new Date()) {
    return readProjectRecentAnalyticsMap(await this.database(), projects, days, now);
  }

  async summary(project: string, days: number, now = new Date()): Promise<AnalyticsSummary> {
    const db = await this.database();
    const result = emptyAnalytics(project, days, true, now);
    const range = [project, result.daily[0].date, result.daily[result.daily.length - 1].date];
    // One statement gives all dimensions the same InnoDB read view even at READ COMMITTED.
    // Separate pool queries (or a transaction with an unspecified isolation level) can disagree.
    const rows: { dimension: string; value: string; pageViews: number | string }[] = await db.query(`
SELECT 'daily' AS \`dimension\`, DATE_FORMAT(\`day\`, '%Y-%m-%d') AS \`value\`, SUM(\`pageViews\`) AS \`pageViews\`
FROM \`page_view_aggregates\` WHERE \`project\` = ? AND \`day\` BETWEEN ? AND ? AND \`dimension\` = 'total' GROUP BY \`day\`
UNION ALL
SELECT 'path', \`value\`, \`pageViews\` FROM (
  SELECT \`value\`, SUM(\`pageViews\`) AS \`pageViews\` FROM \`page_view_aggregates\`
  WHERE \`project\` = ? AND \`day\` BETWEEN ? AND ? AND \`dimension\` = 'path'
  GROUP BY \`value\` ORDER BY \`pageViews\` DESC, \`value\` ASC LIMIT 50
) AS \`pages\`
UNION ALL
SELECT 'referrer', \`value\`, \`pageViews\` FROM (
  SELECT \`value\`, SUM(\`pageViews\`) AS \`pageViews\` FROM \`page_view_aggregates\`
  WHERE \`project\` = ? AND \`day\` BETWEEN ? AND ? AND \`dimension\` = 'referrer'
  GROUP BY \`value\` ORDER BY \`pageViews\` DESC, \`value\` ASC LIMIT 50
) AS \`referrers\``, [...range, ...range, ...range]);
    const ranked = (dimension: string) => rows.filter((row) => row.dimension === dimension)
      .sort((a, b) => Number(b.pageViews) - Number(a.pageViews) || (a.value < b.value ? -1 : a.value > b.value ? 1 : 0));
    for (const item of result.daily) {
      item.pageViews = Number(rows.find((row) => row.dimension === 'daily' && row.value === item.date)?.pageViews || 0);
    }
    result.totalPageViews = result.daily.reduce((total, item) => total + item.pageViews, 0);
    result.pages = ranked('path').map((row) => ({ path: row.value, pageViews: Number(row.pageViews) }));
    result.referrers = ranked('referrer').map((row) => ({ host: row.value, pageViews: Number(row.pageViews) }));
    return result;
  }
}

export const analyticsService = new AnalyticsService();
