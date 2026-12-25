import { createHash } from 'node:crypto';
import type { AnalyticsAppContainer } from './enrichment';
import { DEFAULT_EXCLUDED_ANALYTICS_PROJECTS, measuredUniqueVisitors, type DashboardQuery } from './dashboard';
import { BEIJING_OFFSET_MS } from './timezone';
import {
  VITALS_THRESHOLDS,
  type AnalyticsColorScheme,
  type AnalyticsEngagement,
  type AnalyticsErrorPayload,
  type AnalyticsEventProps,
  type AnalyticsRolloutVariant,
  type AnalyticsUtm,
  type AnalyticsViewportBucket,
  type AnalyticsVitals,
} from './telemetry';

type Queryable = { query(sql: string, parameters?: unknown[]): Promise<any> };

export type TelemetryEventMeta = {
  releaseVersion?: number | null;
  rolloutVariant?: AnalyticsRolloutVariant;
  appContainer?: AnalyticsAppContainer;
  referrerUrl?: string | null;
  utm?: AnalyticsUtm | null;
  viewportBucket?: AnalyticsViewportBucket;
  colorScheme?: AnalyticsColorScheme;
  eventProps?: AnalyticsEventProps | null;
};

export type TelemetrySignalInput = {
  project: string;
  path: string;
  day: string;
  occurredAt: number;
  device: string;
  releaseVersion: number;
  rolloutVariant: AnalyticsRolloutVariant;
  viewportBucket: AnalyticsViewportBucket;
  colorScheme: AnalyticsColorScheme;
  engagement?: AnalyticsEngagement | null;
  vitals?: AnalyticsVitals | null;
  error?: (AnalyticsErrorPayload & { fingerprint: string }) | null;
};

type VitalsSampleStore = {
  ttfb?: number[];
  fcp?: number[];
  lcp?: number[];
  cls?: number[];
  inp?: number[];
};

const MAX_SAMPLES_PER_METRIC = 64;
const ACQ_DAILY_LIMIT = 2000;

function isMissingTableError(error: unknown): boolean {
  const code = error && typeof error === 'object' && 'code' in error ? String((error as { code?: unknown }).code) : '';
  return code === 'ER_NO_SUCH_TABLE' || code === 'ER_BAD_FIELD_ERROR';
}

function mergeSampleList(existing: number[] | undefined, value: number | undefined): number[] | undefined {
  if (value === undefined) return existing;
  const list = Array.isArray(existing) ? [...existing] : [];
  if (list.length < MAX_SAMPLES_PER_METRIC) {
    list.push(value);
  } else {
    // Deterministic reservoir-like replacement keeping recent distribution bounded.
    const idx = Math.floor(Math.random() * MAX_SAMPLES_PER_METRIC);
    list[idx] = value;
  }
  return list;
}

function parseSamples(raw: unknown): VitalsSampleStore {
  if (typeof raw !== 'string' || !raw) return {};
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === 'object' ? (parsed as VitalsSampleStore) : {};
  } catch {
    return {};
  }
}

export function computePercentile(values: readonly number[], percentile: number): number | null {
  if (!values.length) return null;
  const sorted = [...values].sort((a, b) => a - b);
  const rank = Math.min(sorted.length - 1, Math.max(0, Math.ceil((percentile / 100) * sorted.length) - 1));
  return sorted[rank];
}

export async function recordEventTelemetry(
  db: Queryable,
  params: {
    project: string;
    eventHash?: string;
    day: string;
    path: string;
    referrerHost: string;
    device: string;
    isEntry: boolean;
    isPageview: boolean;
    meta: TelemetryEventMeta;
  },
): Promise<void> {
  const { project, eventHash, day, path, referrerHost, device, isEntry, isPageview, meta } = params;
  const releaseVersion = meta.releaseVersion ?? 0;
  const rolloutVariant = meta.rolloutVariant ?? '';
  const appContainer = meta.appContainer ?? 'none';
  const referrerUrl = meta.referrerUrl ?? '';
  const utmSource = meta.utm?.source ?? '';
  const utmMedium = meta.utm?.medium ?? '';
  const utmCampaign = meta.utm?.campaign ?? '';
  const utmContent = meta.utm?.content ?? '';
  const utmTerm = meta.utm?.term ?? '';
  const viewportBucket = meta.viewportBucket ?? 'unknown';
  const colorScheme = meta.colorScheme ?? 'unknown';
  const hasEnrichment = Boolean(
    releaseVersion > 0 || rolloutVariant || appContainer !== 'none' || referrerUrl ||
    utmSource || utmMedium || utmCampaign || utmContent || utmTerm ||
    viewportBucket !== 'unknown' || colorScheme !== 'unknown' || meta.eventProps,
  );

  try {
    if (eventHash && hasEnrichment) {
      await db.query(
        'INSERT IGNORE INTO `analytics_event_enrichment` (`project`,`eventHash`,`day`,`releaseVersion`,`rolloutVariant`,`appContainer`,`referrerUrl`,`utmSource`,`utmMedium`,`utmCampaign`,`utmContent`,`utmTerm`,`viewportBucket`,`colorScheme`,`eventProps`) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)',
        [
          project, eventHash, day, releaseVersion, rolloutVariant, appContainer, referrerUrl,
          utmSource, utmMedium, utmCampaign, utmContent, utmTerm, viewportBucket, colorScheme,
          meta.eventProps ? JSON.stringify(meta.eventProps) : null,
        ],
      );
    }

    if (isPageview) {
      let acqValues = [utmSource, utmMedium, utmCampaign, utmContent, appContainer, referrerHost, referrerUrl, releaseVersion, rolloutVariant];
      let acqHash = createHash('sha256').update(JSON.stringify(acqValues)).digest('hex');
      let isOverflow = 0;
      const budget = await db.query(
        'SELECT COUNT(*) AS `count`, COALESCE(MAX(`acqHash` = ?), 0) AS `existing` FROM `analytics_acquisition_daily` WHERE `project` = ? AND `day` = ? AND `isOverflow` = 0',
        [acqHash, project, day],
      );
      if (!Number(budget[0]?.existing) && Number(budget[0]?.count) >= ACQ_DAILY_LIMIT) {
        isOverflow = 1;
        acqValues = ['other', '', '', '', 'none', 'other', '', releaseVersion, rolloutVariant];
        acqHash = createHash('sha256').update(JSON.stringify(['overflow', releaseVersion, rolloutVariant])).digest('hex');
      }
      await db.query(
        'INSERT INTO `analytics_acquisition_daily` (`project`,`day`,`acqHash`,`utmSource`,`utmMedium`,`utmCampaign`,`utmContent`,`appContainer`,`referrerHost`,`referrerUrl`,`releaseVersion`,`rolloutVariant`,`pageViews`,`entries`,`isOverflow`) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,1,?,?) ON DUPLICATE KEY UPDATE `pageViews` = `pageViews` + 1, `entries` = `entries` + VALUES(`entries`)',
        [project, day, acqHash, ...acqValues, isEntry ? 1 : 0, isOverflow],
      );

      const qualityHash = createHash('sha256')
        .update(JSON.stringify([releaseVersion, rolloutVariant, path, device, viewportBucket, colorScheme]))
        .digest('hex');
      await db.query(
        'INSERT INTO `analytics_quality_daily` (`project`,`day`,`qualityHash`,`releaseVersion`,`rolloutVariant`,`path`,`device`,`viewportBucket`,`colorScheme`,`pageViews`) VALUES (?,?,?,?,?,?,?,?,?,1) ON DUPLICATE KEY UPDATE `pageViews` = `pageViews` + 1',
        [project, day, qualityHash, releaseVersion, rolloutVariant, path, device, viewportBucket, colorScheme],
      );
    }
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
  }
}

export async function recordTelemetrySignal(db: Queryable, input: TelemetrySignalInput): Promise<void> {
  try {
    if (input.engagement || input.vitals) {
      const qualityHash = createHash('sha256')
        .update(JSON.stringify([
          input.releaseVersion,
          input.rolloutVariant,
          input.path,
          input.device,
          input.viewportBucket,
          input.colorScheme,
        ]))
        .digest('hex');

      const engCount = input.engagement ? 1 : 0;
      const duration = input.engagement?.activeDurationMs ?? 0;
      const scroll = input.engagement?.maxScrollDepth ?? 0;
      const scroll50 = input.engagement && scroll >= 50 ? 1 : 0;
      const scroll90 = input.engagement && scroll >= 90 ? 1 : 0;
      const bounced = input.engagement?.bounced ? 1 : 0;

      const v = input.vitals ?? {};
      const ttfbCount = v.ttfb !== undefined ? 1 : 0;
      const ttfbSum = v.ttfb ?? 0;
      const ttfbGood = v.ttfb !== undefined && v.ttfb <= VITALS_THRESHOLDS.ttfb.good ? 1 : 0;
      const fcpCount = v.fcp !== undefined ? 1 : 0;
      const fcpSum = v.fcp ?? 0;
      const fcpGood = v.fcp !== undefined && v.fcp <= VITALS_THRESHOLDS.fcp.good ? 1 : 0;
      const lcpCount = v.lcp !== undefined ? 1 : 0;
      const lcpSum = v.lcp ?? 0;
      const lcpGood = v.lcp !== undefined && v.lcp <= VITALS_THRESHOLDS.lcp.good ? 1 : 0;
      const clsCount = v.cls !== undefined ? 1 : 0;
      const clsSumScaled = v.cls !== undefined ? Math.round(v.cls * 10000) : 0;
      const clsGood = v.cls !== undefined && v.cls <= VITALS_THRESHOLDS.cls.good ? 1 : 0;
      const inpCount = v.inp !== undefined ? 1 : 0;
      const inpSum = v.inp ?? 0;
      const inpGood = v.inp !== undefined && v.inp <= VITALS_THRESHOLDS.inp.good ? 1 : 0;

      let nextSamplesJson: string | null = null;
      if (input.vitals) {
        const existingRows = await db.query(
          'SELECT `vitalsSamples` FROM `analytics_quality_daily` WHERE `project` = ? AND `day` = ? AND `qualityHash` = ?',
          [input.project, input.day, qualityHash],
        );
        const samples = parseSamples(existingRows?.[0]?.vitalsSamples);
        const updated: VitalsSampleStore = {};
        for (const metric of ['ttfb', 'fcp', 'lcp', 'cls', 'inp'] as const) {
          const merged = mergeSampleList(samples[metric], v[metric]);
          if (merged && merged.length) updated[metric] = merged;
        }
        nextSamplesJson = JSON.stringify(updated);
      }

      await db.query(
        `INSERT INTO \`analytics_quality_daily\` (
          \`project\`,\`day\`,\`qualityHash\`,\`releaseVersion\`,\`rolloutVariant\`,\`path\`,\`device\`,\`viewportBucket\`,\`colorScheme\`,
          \`engagementCount\`,\`activeDurationMsSum\`,\`scrollDepthSum\`,\`scroll50Count\`,\`scroll90Count\`,\`bounceCount\`,
          \`ttfbCount\`,\`ttfbSum\`,\`ttfbGood\`,\`fcpCount\`,\`fcpSum\`,\`fcpGood\`,\`lcpCount\`,\`lcpSum\`,\`lcpGood\`,
          \`clsCount\`,\`clsSumScaled\`,\`clsGood\`,\`inpCount\`,\`inpSum\`,\`inpGood\`,\`vitalsSamples\`
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?,?)
        ON DUPLICATE KEY UPDATE
          \`engagementCount\` = \`engagementCount\` + VALUES(\`engagementCount\`),
          \`activeDurationMsSum\` = \`activeDurationMsSum\` + VALUES(\`activeDurationMsSum\`),
          \`scrollDepthSum\` = \`scrollDepthSum\` + VALUES(\`scrollDepthSum\`),
          \`scroll50Count\` = \`scroll50Count\` + VALUES(\`scroll50Count\`),
          \`scroll90Count\` = \`scroll90Count\` + VALUES(\`scroll90Count\`),
          \`bounceCount\` = \`bounceCount\` + VALUES(\`bounceCount\`),
          \`ttfbCount\` = \`ttfbCount\` + VALUES(\`ttfbCount\`),
          \`ttfbSum\` = \`ttfbSum\` + VALUES(\`ttfbSum\`),
          \`ttfbGood\` = \`ttfbGood\` + VALUES(\`ttfbGood\`),
          \`fcpCount\` = \`fcpCount\` + VALUES(\`fcpCount\`),
          \`fcpSum\` = \`fcpSum\` + VALUES(\`fcpSum\`),
          \`fcpGood\` = \`fcpGood\` + VALUES(\`fcpGood\`),
          \`lcpCount\` = \`lcpCount\` + VALUES(\`lcpCount\`),
          \`lcpSum\` = \`lcpSum\` + VALUES(\`lcpSum\`),
          \`lcpGood\` = \`lcpGood\` + VALUES(\`lcpGood\`),
          \`clsCount\` = \`clsCount\` + VALUES(\`clsCount\`),
          \`clsSumScaled\` = \`clsSumScaled\` + VALUES(\`clsSumScaled\`),
          \`clsGood\` = \`clsGood\` + VALUES(\`clsGood\`),
          \`inpCount\` = \`inpCount\` + VALUES(\`inpCount\`),
          \`inpSum\` = \`inpSum\` + VALUES(\`inpSum\`),
          \`inpGood\` = \`inpGood\` + VALUES(\`inpGood\`),
          \`vitalsSamples\` = COALESCE(VALUES(\`vitalsSamples\`), \`vitalsSamples\`)`,
        [
          input.project, input.day, qualityHash, input.releaseVersion, input.rolloutVariant,
          input.path, input.device, input.viewportBucket, input.colorScheme,
          engCount, duration, scroll, scroll50, scroll90, bounced,
          ttfbCount, ttfbSum, ttfbGood, fcpCount, fcpSum, fcpGood, lcpCount, lcpSum, lcpGood,
          clsCount, clsSumScaled, clsGood, inpCount, inpSum, inpGood, nextSamplesJson,
        ],
      );
    }

    if (input.error) {
      const err = input.error;
      await db.query(
        `INSERT INTO \`analytics_error_groups\` (
          \`project\`,\`day\`,\`releaseVersion\`,\`rolloutVariant\`,\`fingerprint\`,
          \`errorName\`,\`errorMessage\`,\`sourcePath\`,\`line\`,\`col\`,\`samplePath\`,
          \`occurrences\`,\`affectedSessions\`,\`firstSeenAt\`,\`lastSeenAt\`
        ) VALUES (?,?,?,?,?,?,?,?,?,?,?,1,?,?,?)
        ON DUPLICATE KEY UPDATE
          \`occurrences\` = \`occurrences\` + 1,
          \`affectedSessions\` = \`affectedSessions\` + VALUES(\`affectedSessions\`),
          \`firstSeenAt\` = LEAST(\`firstSeenAt\`, VALUES(\`firstSeenAt\`)),
          \`lastSeenAt\` = GREATEST(\`lastSeenAt\`, VALUES(\`lastSeenAt\`))`,
        [
          input.project, input.day, input.releaseVersion, input.rolloutVariant, err.fingerprint,
          err.name, err.message, err.source ?? '', err.line ?? 0, err.col ?? 0, input.path,
          err.firstInSession ? 1 : 0, input.occurredAt, input.occurredAt,
        ],
      );
    }
  } catch (error) {
    if (!isMissingTableError(error)) throw error;
  }
}

export async function cleanupTelemetryTables(db: Queryable, cutoff: string): Promise<void> {
  for (const table of ['analytics_event_enrichment', 'analytics_acquisition_daily', 'analytics_quality_daily', 'analytics_error_groups']) {
    try {
      await db.query(`DELETE FROM \`${table}\` WHERE \`day\` < ?`, [cutoff]);
    } catch (error) {
      if (!isMissingTableError(error)) throw error;
    }
  }
}

export type AcquisitionReport = {
  enabled: boolean;
  timezone: 'UTC';
  unavailableReason?: 'schema';
  range: { from: string; to: string };
  filters: DashboardQuery['filters'];
  generatedAt: string;
  totals: {
    pageViews: number;
    entries: number;
    utmPageViews: number;
    appContainerPageViews: number;
    unknownReferrerPageViews: number;
    referrerUrlPageViews: number;
    overflowPageViews: number;
  };
  utmSources: { source: string; pageViews: number; entries: number }[];
  utmCampaigns: { source: string; medium: string; campaign: string; pageViews: number; entries: number }[];
  referrerUrls: { url: string; host: string; pageViews: number; entries: number }[];
  appContainers: { container: string; pageViews: number; entries: number; unknownReferrerPageViews: number }[];
};

export function emptyAcquisitionReport(query: DashboardQuery, enabled: boolean, now = new Date()): AcquisitionReport {
  return {
    enabled,
    timezone: 'UTC',
    range: { from: query.from, to: query.to },
    filters: {
      ...(query.filters.project && { project: query.filters.project }),
      ...(query.filters.referrer && { referrer: query.filters.referrer }),
    },
    generatedAt: now.toISOString(),
    totals: {
      pageViews: 0, entries: 0, utmPageViews: 0, appContainerPageViews: 0,
      unknownReferrerPageViews: 0, referrerUrlPageViews: 0, overflowPageViews: 0,
    },
    utmSources: [],
    utmCampaigns: [],
    referrerUrls: [],
    appContainers: [],
  };
}

// Daily telemetry has no hour column. Compare the exact stored UTC dates;
// expanding either end to the UTC days touched by a Beijing day adds a whole day.
function dailyReportScope(query: DashboardQuery) {
  const where: string[] = ['`day` BETWEEN ? AND ?'];
  const params: unknown[] = [query.from, query.to];
  if (query.filters.project) {
    where.push('`project` = ?');
    params.push(query.filters.project);
  } else if (DEFAULT_EXCLUDED_ANALYTICS_PROJECTS.length) {
    where.push(`\`project\` NOT IN (${DEFAULT_EXCLUDED_ANALYTICS_PROJECTS.map(() => '?').join(',')})`);
    params.push(...DEFAULT_EXCLUDED_ANALYTICS_PROJECTS);
  }
  return { where, params };
}

export async function readAcquisitionReport(db: Queryable, query: DashboardQuery, now = new Date()): Promise<AcquisitionReport> {
  const result = emptyAcquisitionReport(query, true, now);
  const { where, params } = dailyReportScope(query);
  if (query.filters.referrer) {
    where.push('`referrerHost` = ?');
    params.push(query.filters.referrer);
  }

  let rows: any[] = [];
  try {
    rows = await db.query(
      `SELECT \`utmSource\`,\`utmMedium\`,\`utmCampaign\`,\`utmContent\`,\`appContainer\`,\`referrerHost\`,\`referrerUrl\`,\`pageViews\`,\`entries\`,\`isOverflow\`
       FROM \`analytics_acquisition_daily\` WHERE ${where.join(' AND ')}`,
      params,
    );
  } catch (error) {
    if (isMissingTableError(error)) return { ...result, enabled: false, unavailableReason: 'schema' };
    throw error;
  }

  const sources = new Map<string, { source: string; pageViews: number; entries: number }>();
  const campaigns = new Map<string, { source: string; medium: string; campaign: string; pageViews: number; entries: number }>();
  const refUrls = new Map<string, { url: string; host: string; pageViews: number; entries: number }>();
  const containers = new Map<string, { container: string; pageViews: number; entries: number; unknownReferrerPageViews: number }>();

  for (const row of rows) {
    const pv = Number(row.pageViews || 0);
    const entries = Number(row.entries || 0);
    result.totals.pageViews += pv;
    result.totals.entries += entries;
    if (Number(row.isOverflow)) {
      result.totals.overflowPageViews += pv;
      continue;
    }
    // Link tags and Android packages can identify a channel without an HTTP referrer.
    const missingReferrer = !row.referrerHost || /^(?:direct$|utm_source:|ref:|android-app:)/i.test(row.referrerHost);
    if (missingReferrer) result.totals.unknownReferrerPageViews += pv;
    if (row.utmSource || row.utmMedium || row.utmCampaign || row.utmContent) {
      result.totals.utmPageViews += pv;
    }
    if (row.utmSource) {
      const item = sources.get(row.utmSource) ?? { source: row.utmSource, pageViews: 0, entries: 0 };
      item.pageViews += pv; item.entries += entries;
      sources.set(row.utmSource, item);
    }
    if (row.utmSource || row.utmMedium || row.utmCampaign) {
      const key = `${row.utmSource}\0${row.utmMedium}\0${row.utmCampaign}`;
      const item = campaigns.get(key) ?? { source: row.utmSource || '—', medium: row.utmMedium || '—', campaign: row.utmCampaign || '—', pageViews: 0, entries: 0 };
      item.pageViews += pv; item.entries += entries;
      campaigns.set(key, item);
    }
    if (row.referrerUrl) {
      result.totals.referrerUrlPageViews += pv;
      const item = refUrls.get(row.referrerUrl) ?? { url: row.referrerUrl, host: row.referrerHost || '', pageViews: 0, entries: 0 };
      item.pageViews += pv; item.entries += entries;
      refUrls.set(row.referrerUrl, item);
    }
    if (row.appContainer && row.appContainer !== 'none') {
      result.totals.appContainerPageViews += pv;
      const item = containers.get(row.appContainer) ?? { container: row.appContainer, pageViews: 0, entries: 0, unknownReferrerPageViews: 0 };
      item.pageViews += pv; item.entries += entries;
      if (missingReferrer) item.unknownReferrerPageViews += pv;
      containers.set(row.appContainer, item);
    }
  }

  result.utmSources = [...sources.values()].sort((a, b) => b.pageViews - a.pageViews || a.source.localeCompare(b.source)).slice(0, 50);
  result.utmCampaigns = [...campaigns.values()].sort((a, b) => b.pageViews - a.pageViews || a.campaign.localeCompare(b.campaign)).slice(0, 50);
  result.referrerUrls = [...refUrls.values()].sort((a, b) => b.pageViews - a.pageViews || a.url.localeCompare(b.url)).slice(0, 50);
  result.appContainers = [...containers.values()].sort((a, b) => b.pageViews - a.pageViews || a.container.localeCompare(b.container));
  return result;
}

export type VitalSummary = {
  samples: number;
  p50: number | null;
  p75: number | null;
  p95: number | null;
  goodRate: number | null;
};

export type QualityErrorItem = {
  fingerprint: string;
  project: string;
  releaseVersion: number;
  rolloutVariant: string;
  errorName: string;
  errorMessage: string;
  sourcePath: string;
  line: number;
  col: number;
  samplePath: string;
  occurrences: number;
  affectedSessions: number;
  firstSeenAt: string;
  lastSeenAt: string;
};

export type QualityReport = {
  enabled: boolean;
  timezone: 'UTC';
  unavailableReason?: 'schema';
  range: { from: string; to: string };
  filters: DashboardQuery['filters'];
  generatedAt: string;
  engagement: {
    pageViews: number;
    engagementSamples: number;
    avgActiveDurationMs: number | null;
    avgScrollDepth: number | null;
    scroll50Rate: number | null;
    scroll90Rate: number | null;
    bounceRate: number | null;
  };
  vitals: Record<'ttfb' | 'fcp' | 'lcp' | 'cls' | 'inp', VitalSummary>;
  pages: { path: string; pageViews: number; engagementSamples: number; avgActiveDurationMs: number | null; avgScrollDepth: number | null; bounceRate: number | null; lcpP75: number | null }[];
  viewports: { bucket: string; pageViews: number }[];
  colorSchemes: { scheme: string; pageViews: number }[];
  errors: QualityErrorItem[];
  errorsUnavailable?: boolean;
};

const emptyVital = (): VitalSummary => ({ samples: 0, p50: null, p75: null, p95: null, goodRate: null });

export function emptyQualityReport(query: DashboardQuery, enabled: boolean, now = new Date()): QualityReport {
  return {
    enabled,
    timezone: 'UTC',
    range: { from: query.from, to: query.to },
    filters: {
      ...(query.filters.project && { project: query.filters.project }),
      ...(query.filters.path && { path: query.filters.path }),
      ...(query.filters.device && { device: query.filters.device }),
    },
    generatedAt: now.toISOString(),
    engagement: {
      pageViews: 0,
      engagementSamples: 0,
      avgActiveDurationMs: null,
      avgScrollDepth: null,
      scroll50Rate: null,
      scroll90Rate: null,
      bounceRate: null,
    },
    vitals: { ttfb: emptyVital(), fcp: emptyVital(), lcp: emptyVital(), cls: emptyVital(), inp: emptyVital() },
    pages: [],
    viewports: [],
    colorSchemes: [],
    errors: [],
    // Error groups only have one sample path per fingerprint and no device.
    errorsUnavailable: Boolean(query.filters.path || query.filters.device),
  };
}

function summarizeQualityRows(rows: readonly any[]) {
  let pageViews = 0;
  let engagementSamples = 0;
  let durationSum = 0;
  let scrollSum = 0;
  let scroll50 = 0;
  let scroll90 = 0;
  let bounce = 0;

  const vitalCounts = { ttfb: 0, fcp: 0, lcp: 0, cls: 0, inp: 0 };
  const vitalGoods = { ttfb: 0, fcp: 0, lcp: 0, cls: 0, inp: 0 };
  const vitalSamples: Record<'ttfb' | 'fcp' | 'lcp' | 'cls' | 'inp', number[]> = { ttfb: [], fcp: [], lcp: [], cls: [], inp: [] };

  for (const row of rows) {
    pageViews += Number(row.pageViews || 0);
    engagementSamples += Number(row.engagementCount || 0);
    durationSum += Number(row.activeDurationMsSum || 0);
    scrollSum += Number(row.scrollDepthSum || 0);
    scroll50 += Number(row.scroll50Count || 0);
    scroll90 += Number(row.scroll90Count || 0);
    bounce += Number(row.bounceCount || 0);

    const parsed = parseSamples(row.vitalsSamples);
    for (const metric of ['ttfb', 'fcp', 'lcp', 'cls', 'inp'] as const) {
      vitalCounts[metric] += Number(row[metric + 'Count'] || 0);
      vitalGoods[metric] += Number(row[metric + 'Good'] || 0);
      const samples = parsed[metric];
      if (Array.isArray(samples)) vitalSamples[metric].push(...samples.filter(Number.isFinite));
    }
  }

  const buildVital = (metric: 'ttfb' | 'fcp' | 'lcp' | 'cls' | 'inp'): VitalSummary => {
    const samples = vitalCounts[metric];
    if (samples <= 0) return emptyVital();
    const list = vitalSamples[metric];
    return {
      samples,
      p50: computePercentile(list, 50),
      p75: computePercentile(list, 75),
      p95: computePercentile(list, 95),
      goodRate: Math.round((vitalGoods[metric] / samples) * 1000) / 10,
    };
  };

  return {
    engagement: {
      pageViews,
      engagementSamples,
      avgActiveDurationMs: engagementSamples > 0 ? Math.round(durationSum / engagementSamples) : null,
      avgScrollDepth: engagementSamples > 0 ? Math.round(scrollSum / engagementSamples) : null,
      scroll50Rate: engagementSamples > 0 ? Math.round((scroll50 / engagementSamples) * 1000) / 10 : null,
      scroll90Rate: engagementSamples > 0 ? Math.round((scroll90 / engagementSamples) * 1000) / 10 : null,
      bounceRate: engagementSamples > 0 ? Math.round((bounce / engagementSamples) * 1000) / 10 : null,
    },
    vitals: {
      ttfb: buildVital('ttfb'),
      fcp: buildVital('fcp'),
      lcp: buildVital('lcp'),
      cls: buildVital('cls'),
      inp: buildVital('inp'),
    },
  };
}

export async function readQualityReport(
  db: Queryable,
  query: DashboardQuery & { releaseVersion?: number | null; rolloutVariant?: string | null },
  now = new Date(),
): Promise<QualityReport> {
  const result = emptyQualityReport(query, true, now);
  const { where, params } = dailyReportScope(query);
  if (query.filters.path) { where.push('`path` = ?'); params.push(query.filters.path); }
  if (query.filters.device) { where.push('`device` = ?'); params.push(query.filters.device); }
  if (query.releaseVersion) { where.push('`releaseVersion` = ?'); params.push(query.releaseVersion); }
  if (query.rolloutVariant) { where.push('`rolloutVariant` = ?'); params.push(query.rolloutVariant); }

  let rows: any[] = [];
  let errorRows: any[] = [];
  try {
    rows = await db.query(`SELECT * FROM \`analytics_quality_daily\` WHERE ${where.join(' AND ')}`, params);
    if (!result.errorsUnavailable) {
      errorRows = await db.query(
        `SELECT \`project\`,\`releaseVersion\`,\`rolloutVariant\`,\`fingerprint\`,\`errorName\`,\`errorMessage\`,\`sourcePath\`,\`line\`,\`col\`,\`samplePath\`,
                SUM(\`occurrences\`) AS \`occurrences\`, SUM(\`affectedSessions\`) AS \`affectedSessions\`,
                MIN(\`firstSeenAt\`) AS \`firstSeenAt\`, MAX(\`lastSeenAt\`) AS \`lastSeenAt\`
         FROM \`analytics_error_groups\` WHERE ${where.join(' AND ')}
         GROUP BY \`project\`,\`releaseVersion\`,\`rolloutVariant\`,\`fingerprint\`,\`errorName\`,\`errorMessage\`,\`sourcePath\`,\`line\`,\`col\`,\`samplePath\`
         ORDER BY \`occurrences\` DESC, \`lastSeenAt\` DESC LIMIT 50`,
        params,
      );
    }
  } catch (error) {
    if (isMissingTableError(error)) return { ...result, enabled: false, unavailableReason: 'schema' };
    throw error;
  }

  const summary = summarizeQualityRows(rows);
  result.engagement = summary.engagement;
  result.vitals = summary.vitals;

  const byPage = new Map<string, any[]>();
  const byViewport = new Map<string, number>();
  const byColorScheme = new Map<string, number>();

  for (const row of rows) {
    const pv = Number(row.pageViews || 0);
    const list = byPage.get(row.path) ?? [];
    list.push(row);
    byPage.set(row.path, list);
    if (row.viewportBucket && row.viewportBucket !== 'unknown') {
      byViewport.set(row.viewportBucket, (byViewport.get(row.viewportBucket) ?? 0) + pv);
    }
    if (row.colorScheme && row.colorScheme !== 'unknown') {
      byColorScheme.set(row.colorScheme, (byColorScheme.get(row.colorScheme) ?? 0) + pv);
    }
  }

  result.pages = [...byPage.entries()]
    .map(([path, pageRows]) => {
      const s = summarizeQualityRows(pageRows);
      return {
        path,
        pageViews: s.engagement.pageViews,
        engagementSamples: s.engagement.engagementSamples,
        avgActiveDurationMs: s.engagement.avgActiveDurationMs,
        avgScrollDepth: s.engagement.avgScrollDepth,
        bounceRate: s.engagement.bounceRate,
        lcpP75: s.vitals.lcp.p75,
      };
    })
    .sort((a, b) => b.pageViews - a.pageViews || a.path.localeCompare(b.path))
    .slice(0, 50);

  result.viewports = [...byViewport.entries()]
    .map(([bucket, pageViews]) => ({ bucket, pageViews }))
    .sort((a, b) => b.pageViews - a.pageViews);
  result.colorSchemes = [...byColorScheme.entries()]
    .map(([scheme, pageViews]) => ({ scheme, pageViews }))
    .sort((a, b) => b.pageViews - a.pageViews);

  result.errors = errorRows.map((row) => ({
    fingerprint: row.fingerprint,
    project: row.project,
    releaseVersion: Number(row.releaseVersion || 0),
    rolloutVariant: row.rolloutVariant || '',
    errorName: row.errorName,
    errorMessage: row.errorMessage,
    sourcePath: row.sourcePath || '',
    line: Number(row.line || 0),
    col: Number(row.col || 0),
    samplePath: row.samplePath || '/',
    occurrences: Number(row.occurrences || 0),
    affectedSessions: Number(row.affectedSessions || 0),
    firstSeenAt: new Date(Number(row.firstSeenAt || 0)).toISOString(),
    lastSeenAt: new Date(Number(row.lastSeenAt || 0)).toISOString(),
  }));

  return result;
}

export type ReleaseVariantMetrics = {
  version: number | null;
  variant: string;
  pageViews: number;
  engagementSamples: number;
  avgActiveDurationMs: number | null;
  avgScrollDepth: number | null;
  bounceRate: number | null;
  vitals: {
    ttfbP75: number | null;
    fcpP75: number | null;
    lcpP75: number | null;
    clsP75: number | null;
    inpP75: number | null;
    lcpGoodRate: number | null;
  };
  errorOccurrences: number;
  affectedSessions: number;
  errorRate: number | null;
};

export type ReleaseComparisonReport = {
  enabled: boolean;
  timezone: 'UTC';
  unavailableReason?: 'schema';
  project: string;
  range: { from: string; to: string };
  generatedAt: string;
  stable: ReleaseVariantMetrics;
  candidate: ReleaseVariantMetrics;
  versions: ReleaseVariantMetrics[];
};

function emptyVariant(variant: string, version: number | null = null): ReleaseVariantMetrics {
  return {
    version,
    variant,
    pageViews: 0,
    engagementSamples: 0,
    avgActiveDurationMs: null,
    avgScrollDepth: null,
    bounceRate: null,
    vitals: { ttfbP75: null, fcpP75: null, lcpP75: null, clsP75: null, inpP75: null, lcpGoodRate: null },
    errorOccurrences: 0,
    affectedSessions: 0,
    errorRate: null,
  };
}

export function emptyReleaseComparison(project: string, from: string, to: string, enabled: boolean, now = new Date()): ReleaseComparisonReport {
  return {
    enabled,
    timezone: 'UTC',
    project,
    range: { from, to },
    generatedAt: now.toISOString(),
    stable: emptyVariant('stable'),
    candidate: emptyVariant('candidate'),
    versions: [],
  };
}

function buildVariantMetrics(variant: string, version: number | null, qualityRows: readonly any[], errorRows: readonly any[]): ReleaseVariantMetrics {
  const s = summarizeQualityRows(qualityRows);
  const errorOccurrences = errorRows.reduce((sum, row) => sum + Number(row.occurrences || 0), 0);
  const affectedSessions = errorRows.reduce((sum, row) => sum + Number(row.affectedSessions || 0), 0);
  const pv = s.engagement.pageViews;
  return {
    version,
    variant,
    pageViews: pv,
    engagementSamples: s.engagement.engagementSamples,
    avgActiveDurationMs: s.engagement.avgActiveDurationMs,
    avgScrollDepth: s.engagement.avgScrollDepth,
    bounceRate: s.engagement.bounceRate,
    vitals: {
      ttfbP75: s.vitals.ttfb.p75,
      fcpP75: s.vitals.fcp.p75,
      lcpP75: s.vitals.lcp.p75,
      clsP75: s.vitals.cls.p75,
      inpP75: s.vitals.inp.p75,
      lcpGoodRate: s.vitals.lcp.goodRate,
    },
    errorOccurrences,
    affectedSessions,
    errorRate: pv > 0 ? Math.round((errorOccurrences / pv) * 1000) / 10 : null,
  };
}

export async function readReleaseComparison(
  db: Queryable,
  query: { project: string; from: string; to: string; stableVersion?: number | null; candidateVersion?: number | null },
  now = new Date(),
): Promise<ReleaseComparisonReport> {
  const result = emptyReleaseComparison(query.project, query.from, query.to, true, now);
  let qualityRows: any[] = [];
  let errorRows: any[] = [];
  try {
    qualityRows = await db.query(
      'SELECT * FROM `analytics_quality_daily` WHERE `project` = ? AND `day` BETWEEN ? AND ?',
      [query.project, query.from, query.to],
    );
    errorRows = await db.query(
      'SELECT `releaseVersion`,`rolloutVariant`,`occurrences`,`affectedSessions` FROM `analytics_error_groups` WHERE `project` = ? AND `day` BETWEEN ? AND ?',
      [query.project, query.from, query.to],
    );
  } catch (error) {
    if (isMissingTableError(error)) return { ...result, enabled: false, unavailableReason: 'schema' };
    throw error;
  }

  // A candidate can later become stable. Preview visits are never rollout traffic.
  const cohort = (variant: 'stable' | 'candidate', version?: number | null) => {
    const matches = (row: { rolloutVariant: string; releaseVersion: number }) =>
      row.rolloutVariant === variant && (version == null || Number(row.releaseVersion) === version);
    const quality = qualityRows.filter(matches);
    const errors = errorRows.filter(matches);
    const observed = new Set([...quality, ...errors].map(row => Number(row.releaseVersion)));
    const singleVersion = observed.size === 1 ? [...observed][0] || null : null;
    return buildVariantMetrics(variant, version ?? singleVersion, quality, errors);
  };
  result.stable = cohort('stable', query.stableVersion);
  result.candidate = cohort('candidate', query.candidateVersion);

  const versionKeys = new Set<number>();
  for (const row of qualityRows) if (Number(row.releaseVersion) > 0) versionKeys.add(Number(row.releaseVersion));
  for (const row of errorRows) if (Number(row.releaseVersion) > 0) versionKeys.add(Number(row.releaseVersion));

  result.versions = [...versionKeys]
    .sort((a, b) => b - a)
    .slice(0, 20)
    .map((ver) => buildVariantMetrics(
      'version',
      ver,
      qualityRows.filter((row) => Number(row.releaseVersion) === ver),
      errorRows.filter((row) => Number(row.releaseVersion) === ver),
    ));

  return result;
}

export type ProjectRecentAnalytics = {
  days: number;
  pageViews: number;
  uniqueVisitors: number | null;
  errorCount: number | null;
  daily: number[];
};

export async function readProjectRecentAnalyticsMap(
  db: Queryable,
  projects: readonly string[],
  days = 7,
  now = new Date(),
): Promise<Record<string, ProjectRecentAnalytics>> {
  if (!projects.length) return {};
  const endMs = now.getTime() + BEIJING_OFFSET_MS;
  const dates: string[] = [];
  for (let i = days - 1; i >= 0; i--) {
    dates.push(new Date(endMs - i * 86_400_000).toISOString().slice(0, 10));
  }
  const fromUtc = new Date(Date.parse(`${dates[0]}T00:00:00+08:00`)).toISOString().slice(0, 10);
  const toUtc = new Date(Date.parse(`${dates[dates.length - 1]}T23:59:59+08:00`)).toISOString().slice(0, 10);

  const fromErrorDay = new Date(now.getTime() - (days - 1) * 86_400_000).toISOString().slice(0, 10);
  const toErrorDay = now.toISOString().slice(0, 10);
  const identified = new Map<string, number>();
  const output: Record<string, ProjectRecentAnalytics> = {};
  for (const project of projects) {
    output[project] = { days, pageViews: 0, uniqueVisitors: 0, errorCount: 0, daily: dates.map(() => 0) };
  }

  try {
    const placeholders = projects.map(() => '?').join(',');
    const pvRows: any[] = await db.query(
      `SELECT \`project\`, DATE_FORMAT(DATE_ADD(TIMESTAMP(\`day\`, MAKETIME(\`hour\`, 0, 0)), INTERVAL 8 HOUR), '%Y-%m-%d') AS \`bjDay\`, SUM(\`pageViews\`) AS \`pv\`, SUM(\`identifiedPageViews\`) AS identified
       FROM \`analytics_buckets\` WHERE \`project\` IN (${placeholders}) AND \`day\` BETWEEN ? AND ?
       GROUP BY \`project\`, \`bjDay\``,
      [...projects, fromUtc, toUtc],
    );
    // Visitor memberships have no hour. Join the exact UTC bucket, then bound
    // both edges at 16:00 UTC so the UV and PV ranges cover the same local days.
    const uvRows: any[] = await db.query(
      `SELECT b.project, COUNT(DISTINCT v.visitorHash) AS uv
       FROM analytics_buckets b JOIN analytics_visitors v
         ON v.project = b.project AND v.day = b.day AND v.bucketHash = b.bucketHash
       WHERE b.project IN (${placeholders}) AND b.day BETWEEN ? AND ?
         AND (b.day > ? OR b.hour >= 16) AND (b.day < ? OR b.hour < 16)
       GROUP BY b.project`,
      [...projects, fromUtc, toUtc, fromUtc, toUtc],
    );
    const dateIdx = new Map(dates.map((d, idx) => [d, idx]));
    for (const row of pvRows) {
      const target = output[row.project];
      const idx = dateIdx.get(String(row.bjDay));
      if (target && idx !== undefined) {
        const pv = Number(row.pv || 0);
        target.daily[idx] += pv;
        target.pageViews += pv;
        identified.set(row.project, (identified.get(row.project) ?? 0) + Number(row.identified || 0));
      }
    }
    for (const row of uvRows) {
      const target = output[row.project];
      if (target) target.uniqueVisitors = Number(row.uv || 0);
    }
    for (const project of projects) {
      const item = output[project];
      item.uniqueVisitors = measuredUniqueVisitors(item.pageViews, identified.get(project) ?? 0, item.uniqueVisitors ?? 0);
    }
    try {
      const errRows: any[] = await db.query(
        `SELECT \`project\`, SUM(\`occurrences\`) AS \`err\`
         FROM \`analytics_error_groups\` WHERE \`project\` IN (${placeholders}) AND \`day\` BETWEEN ? AND ?
         GROUP BY \`project\``,
        [...projects, fromErrorDay, toErrorDay],
      );
      for (const row of errRows) {
        const target = output[row.project];
        if (target) target.errorCount = Number(row.err || 0);
      }
    } catch (error) {
      if (!isMissingTableError(error)) throw error;
      for (const project of projects) output[project].errorCount = null;
    }
  } catch (error) {
    if (isMissingTableError(error)) return {};
    throw error;
  }

  return output;
}
