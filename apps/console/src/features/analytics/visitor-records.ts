import type { VisitorReport } from './behavior-types';

/** A readable label only; all association and grouping still use the complete ID. */
export function visitorLabel(id: string | null | undefined): string {
  if (!id) return '未记录 ID';
  const hash = id.slice(id.lastIndexOf(':') + 1);
  return `浏览器 ${hash.slice(0, 6).toUpperCase()}·${hash.slice(-4).toUpperCase()}`;
}

export type VisitorSession = {
  key: string;
  project: string;
  visitId: string;
  records: VisitorReport['records'];
  firstEventAt: string;
  lastEventAt: string;
  pageViews: number;
  events: number;
};

/** Interleaved project events belong to their actual visit, not adjacent fragments. */
export function visitorSessions(records: VisitorReport['records']): VisitorSession[] {
  const sessions = new Map<string, VisitorSession>();
  for (const record of records) {
    const key = JSON.stringify([record.project, record.visitId]);
    let session = sessions.get(key);
    if (!session) {
      session = { key, project: record.project, visitId: record.visitId, records: [],
        firstEventAt: record.occurredAt, lastEventAt: record.occurredAt, pageViews: 0, events: 0 };
      sessions.set(key, session);
    }
    session.records.push(record);
    if (Date.parse(record.occurredAt) < Date.parse(session.firstEventAt)) session.firstEventAt = record.occurredAt;
    if (Date.parse(record.occurredAt) > Date.parse(session.lastEventAt)) session.lastEventAt = record.occurredAt;
    if (record.type === 'pageview') session.pageViews++;
    else session.events++;
  }
  // Stable sorting preserves the API's existing tie order for equally recent visits.
  return [...sessions.values()].sort((a, b) => Date.parse(b.lastEventAt) - Date.parse(a.lastEventAt));
}

/** Observed event range, never a dwell-time or departure measurement. */
export function visitSpan(first: string, last: string): string {
  const milliseconds = Date.parse(last) - Date.parse(first);
  if (!Number.isFinite(milliseconds) || milliseconds < 0) return '记录跨度 未知';
  const seconds = Math.floor(milliseconds / 1000);
  if (seconds === 0) return '记录跨度 不足 1 秒';
  if (seconds < 60) return `记录跨度 ${seconds} 秒`;
  const minutes = Math.floor(seconds / 60);
  if (minutes < 60) return `记录跨度 ${minutes} 分${seconds % 60 ? ` ${seconds % 60} 秒` : ''}`;
  const hours = Math.floor(minutes / 60);
  return `记录跨度 ${hours} 小时${minutes % 60 ? ` ${minutes % 60} 分` : ''}`;
}
