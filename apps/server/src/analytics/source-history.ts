import { normalizeAnalyticsLinkSource, type AnalyticsLinkSource } from './source';

export type SourceAccess = { second: number; peer: string; host: string; status: number; pageUrl: string; source: AnalyticsLinkSource | null };
export type SourceReceipt = { second: number; peer: string; host: string; status: number; project: string; eventHash: string; outcome: string; clientIp: string; clientIpSource: string; connectionIp: string };

export function parseSourceAccess(line: string): SourceAccess | null {
  const match = /^(\S+) \S+ \S+ \[([^\]]+)\] "([^" ]+) ([^" ]+) [^"]*" (\d+) \S+ "([^"]*)" "([^"]*)"/.exec(line);
  if (!match || match[3] !== 'POST' || match[4] !== '/api/v1/analytics/collect' || match[5] !== '204') return null;
  const time = /^(\d{2})\/(\w{3})\/(\d{4}):(\d{2}:\d{2}:\d{2}) ([+-]\d{4})$/.exec(match[2]);
  const months = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  if (!time || !months.includes(time[2])) return null;
  const second = Date.parse(`${time[3]}-${String(months.indexOf(time[2]) + 1).padStart(2, '0')}-${time[1]}T${time[4]}${time[5].slice(0, 3)}:${time[5].slice(3)}`) / 1000;
  try {
    const page = new URL(match[6]);
    if (!Number.isSafeInteger(second) || !['https:', 'http:'].includes(page.protocol) || page.username || page.password) return null;
    let source: AnalyticsLinkSource | null = null;
    for (const param of ['utm_source', 'ref']) {
      const values = page.searchParams.getAll(param);
      if (values.length === 1) source = normalizeAnalyticsLinkSource({ param, value: values[0] });
      if (source) break;
    }
    return { second, peer: match[1], host: page.hostname.toLowerCase(), status: 204, pageUrl: page.origin + page.pathname, source };
  } catch { return null; }
}

export function parseSourceReceipt(line: string): SourceReceipt | null {
  try {
    const row = JSON.parse(line), second = Math.floor(Number(row.timestamp));
    if (row.method !== 'POST' || row.path !== '/api/v1/analytics/collect' || Number(row.status) !== 204 || !['stored', 'duplicate'].includes(row.outcome)
      || !Number.isSafeInteger(second) || second <= 0 || typeof row.project !== 'string' || !/^[a-z0-9][a-z0-9_-]{0,127}$/i.test(row.project) || !/^[0-9a-f]{64}$/.test(row.eventHash)
      || ![row.host, row.requestPeer].every(value => typeof value === 'string' && value.length > 0)) return null;
    return { second, peer: row.requestPeer, host: row.host.toLowerCase(), status: 204, project: row.project, eventHash: row.eventHash, outcome: row.outcome,
      clientIp: row.clientIp ?? '', clientIpSource: row.clientIpSource ?? '', connectionIp: row.connectionIp ?? '' };
  } catch { return null; }
}

/** No request-ID join is possible: even one-to-one matches stay explicitly unconfirmed. */
export function sourceHistoryCandidates(accesses: SourceAccess[], receipts: SourceReceipt[]) {
  const key = (row: SourceAccess | SourceReceipt) => JSON.stringify([row.second, row.peer, row.host, row.status]);
  const group = <T extends SourceAccess | SourceReceipt>(rows: T[]) => {
    const result = new Map<string, T[]>();
    for (const row of rows) { const values = result.get(key(row)) ?? []; values.push(row); result.set(key(row), values); }
    return result;
  };
  const accessGroups = group(accesses), receiptGroups = group(receipts);
  const candidates = new Map<string, SourceReceipt & { pageUrl: string; source: AnalyticsLinkSource }>();
  const conflicts = new Set<string>();
  for (const [scope, rows] of accessGroups) {
    const matched = receiptGroups.get(scope);
    if (rows.length !== 1 || matched?.length !== 1 || !rows[0].source || matched[0].outcome !== 'stored') continue;
    const receipt = matched[0], eventKey = JSON.stringify([receipt.project, receipt.eventHash]);
    if (candidates.has(eventKey)) { conflicts.add(eventKey); continue; }
    candidates.set(eventKey, { ...receipt, pageUrl: rows[0].pageUrl, source: rows[0].source });
  }
  return [...candidates].filter(([key]) => !conflicts.has(key)).map(([, row]) => row);
}
