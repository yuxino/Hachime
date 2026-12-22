import { storedLinkSource, type AnalyticsSourceEvidence } from './source';
import { storedIpProvenance, type AnalyticsIpProvenance } from './client-ip';
import { parseDashboardQuery } from './dashboard';
import { behaviorVisitorId, eventGeoProvenance, eventDisplayGeography, type StoredBehaviorEvent } from './behavior';

export const VISITOR_EVENT_LIMIT = 20000;
export type VisitorQuery = { visitorId: string; identityScope: 'shared' | 'site'; hash: string; project?: string; from: string; to: string };
export function parseVisitorQuery(input: Record<string, unknown>, now = new Date()): VisitorQuery {
  const { visitorId, from, to, ...extra } = input;
  if (Object.keys(extra).length || typeof visitorId !== 'string') throw new Error('访客编号无效');
  const match = /^(?:shared:([a-f0-9]{64})|site:([a-z0-9][a-z0-9_-]{0,127}):([a-f0-9]{64}))$/i.exec(visitorId);
  if (!match) throw new Error('访客编号无效');
  const range = parseDashboardQuery({ from, to }, now);
  return { visitorId, identityScope: match[1] ? 'shared' : 'site', hash: (match[1] || match[3]).toLowerCase(), ...(match[2] ? { project: match[2] } : {}), from: range.from, to: range.to };
}
export function emptyVisitor(query: VisitorQuery, enabled: boolean, now = new Date()) {
  return { enabled, timezone: 'Asia/Shanghai' as const, range: { from: query.from, to: query.to }, visitorId: query.visitorId, identityScope: query.identityScope, generatedAt: now.toISOString(), coverage: { truncated: false, eventLimit: VISITOR_EVENT_LIMIT }, totals: { projects: 0, visits: 0, pageViews: 0, events: 0 }, records: [] as (AnalyticsIpProvenance & { geoSource: 'ipinfo' | 'ipwhois' | 'unknown'; geoQueriedAt: string | null; project: string; visitorId: string | null; identityScope: 'shared' | 'site'; visitId: string; clientIp: string | null; occurredAt: string; type: 'pageview' | 'event'; path: string; pageUrl: string | null; eventName: string; target: string; context: AnalyticsSourceEvidence & { country: string; region: string; city: string; operator: string; device: string; browser: string; os: string; language: string; referrer: string } })[] };
}
/** Exact browser identity only: IP changes never join or split identities. Totals cover returned records. */
export async function readVisitor(database: { query(sql: string, parameters?: unknown[]): Promise<any> }, query: VisitorQuery, now = new Date()) {
  const result = emptyVisitor(query, true, now);
  const from = Date.parse(query.from + 'T00:00:00+08:00'), to = Date.parse(query.to + 'T00:00:00+08:00') + 86400000;
  const rows: (StoredBehaviorEvent & { project: string })[] = await database.query(`SELECT \`project\`,\`visitorHash\`,\`identityHash\`,\`identityScope\`,\`clientIp\`,\`clientIpSource\`,\`connectionIp\`,\`pageUrl\`,\`sessionHash\`,\`sequence\`,\`occurredAt\`,\`type\`,\`path\`,\`eventName\`,\`target\`,\`country\`,\`region\`,\`city\`,\`operator\`,\`geoSource\`,\`geoQueriedAt\`,\`device\`,\`browser\`,\`os\`,\`language\`,\`referrer\`,\`sourceParam\`,\`sourceValue\`,\`sourceEvidence\` FROM \`analytics_events\` WHERE \`identityHash\` = ? AND \`identityScope\` = ?${query.project ? ' AND `project` = ?' : ''} AND \`occurredAt\` >= ? AND \`occurredAt\` < ? ORDER BY \`occurredAt\` DESC,\`project\`,\`sessionHash\`,\`sequence\` DESC,\`eventHash\` LIMIT ${VISITOR_EVENT_LIMIT + 1}`, [query.hash, query.identityScope, ...(query.project ? [query.project] : []), from, to]);
  result.coverage.truncated = rows.length > VISITOR_EVENT_LIMIT;
  result.records = rows.slice(0, VISITOR_EVENT_LIMIT).map(row => ({ ...eventGeoProvenance(row), ...storedIpProvenance(row), project: row.project, visitorId: behaviorVisitorId(row, row.project), identityScope: query.identityScope, visitId: row.sessionHash, clientIp: row.clientIp || null, occurredAt: new Date(Number(row.occurredAt)).toISOString(), type: row.type, path: row.path, pageUrl: row.pageUrl || null, eventName: row.eventName, target: row.target, context: { ...storedLinkSource(row), device: row.device, browser: row.browser, os: row.os, language: row.language, referrer: row.referrer, ...eventDisplayGeography(row) } }));
  result.totals = { projects: new Set(result.records.map(row => row.project)).size, visits: new Set(result.records.map(row => JSON.stringify([row.project, row.visitId]))).size, pageViews: result.records.filter(row => row.type === 'pageview').length, events: result.records.filter(row => row.type === 'event').length };
  return result;
}
