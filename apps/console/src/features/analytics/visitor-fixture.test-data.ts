import type { VisitorReport } from './behavior-types';

export const sharedVisitorId = `shared:${'a'.repeat(64)}`;
export function visitorFixture(visitorId = sharedVisitorId): VisitorReport {
  const identityScope = visitorId.startsWith('shared:') ? 'shared' : 'site';
  const record: VisitorReport['records'][number] = { project: 'prism', visitorId, identityScope, visitId: 'b'.repeat(64), clientIp: '69.12.58.90',
    pageUrl: 'https://prism.example.cn/en.html', occurredAt: '2026-09-16T02:48:00.000Z',
    type: 'pageview' as const, path: '/en.html', eventName: '', target: '' };
  return { enabled: true, timezone: 'Asia/Shanghai', range: { from: '2026-09-16', to: '2026-09-16' }, visitorId,
    identityScope, generatedAt: '2026-09-16T04:00:00.000Z', coverage: { truncated: false, eventLimit: 20000 },
    totals: { projects: 1, visits: 1, pageViews: 1, events: 1 },
    records: [{ ...record, type: 'event', eventName: 'outbound', target: 'https://github.com/example/prism/releases/tag/v1.0.0', occurredAt: '2026-09-16T02:49:00.000Z' }, record] };
}
