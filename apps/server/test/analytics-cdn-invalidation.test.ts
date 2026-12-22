import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error Operational script is outside the runtime TypeScript build.
import { planCdnInvalidation, applyCdnInvalidation, digest } from '../scripts/library/analytics-cdn-invalidation.mjs';
// @ts-expect-error Operational script is outside the runtime TypeScript build.
import { hashBucket } from '../scripts/library/analytics-geo-repair.mjs';
const cutoff = '2026-09-20T00:00:00.000Z';
const unknown = { country: 'ZZ', region: 'unknown', city: 'unknown', operator: 'unknown' };
function fixture() {
  const bucket: any = { project: 'site', day: '2026-09-19', hour: 12, path: '/', referrer: 'direct', country: 'CN', region: 'CN-JS', city: 'Nanjing', operator: 'Network', device: 'desktop', browser: 'chrome', os: 'linux', language: 'zh', isOverflow: 0, pageViews: '2', identifiedPageViews: '2' };
  bucket.bucketHash = hashBucket(bucket);
  const event: any = { project: 'site', day: bucket.day, eventHash: 'one', sessionHash: 's', sequence: 1, occurredAt: String(Date.parse('2026-09-19T12:30:00Z')), type: 'pageview', eventName: '', target: '', path: '/', referrer: 'direct', country: bucket.country, region: bucket.region, city: bucket.city, operator: bucket.operator, device: bucket.device, browser: bucket.browser, os: bucket.os, language: bucket.language, visitorHash: 'v', identityHash: 'id', identityScope: 'shared', clientIp: '192.0.2.10', clientIpSource: 'legacy-unverified', connectionIp: '', geoSource: 'ipwhois', geoQueriedAt: '1789790400000' };
  return { analytics_event_budgets: [], page_view_aggregates: [], analytics_buckets: [bucket], analytics_visitors: [{ project: bucket.project, day: bucket.day, bucketHash: bucket.bucketHash, visitorHash: 'v' }], analytics_events: [event, { ...event, eventHash: 'two', sequence: 2, clientIp: '192.0.2.20' }] };
}
describe('verified CDN historical invalidation', () => {
  it('invalidates only the explicit node, keeps original IP/IDs and clears a shared geographic bucket without changing PV/UV', () => {
    const before = fixture(), plan = planCdnInvalidation(before, ['192.0.2.10'], cutoff);
    expect(plan.summary).toMatchObject({ matchedEvents: 1, changedEvents: 1, clearedBuckets: 1, clearedBucketPV: 2 });
    expect(plan.after.analytics_events[0]).toMatchObject({ ...unknown, clientIp: '192.0.2.10', connectionIp: '192.0.2.10', clientIpSource: 'cdn-node', eventHash: 'one', identityHash: 'id', geoSource: 'unknown', geoQueriedAt: null });
    expect(plan.after.analytics_events[1]).toEqual(before.analytics_events[1]);
    expect(plan.after.analytics_buckets[0]).toMatchObject({ ...unknown, pageViews: '2', identifiedPageViews: '2' });
    expect(plan.after.analytics_visitors).toEqual([{ ...before.analytics_visitors[0], bucketHash: plan.after.analytics_buckets[0].bucketHash }]);
    expect(before.analytics_events[0].city).toBe('Nanjing');
  });
  it('uses an exclusive timestamp cutoff and never guesses another IP from the same browser', () => {
    const before = fixture(); before.analytics_events[0].occurredAt = String(Date.parse(cutoff));
    const plan = planCdnInvalidation(before, ['192.0.2.10'], cutoff);
    expect(plan.afterHash).toBe(plan.beforeHash); expect(plan.summary.matchedEvents).toBe(0);
  });
  it('preserves unrelated buckets and unions existing unknown memberships when hashes merge', () => {
    const before = fixture(), b = before.analytics_buckets[0];
    const cleared = { ...b, ...unknown, pageViews: '1', identifiedPageViews: '1' }; cleared.bucketHash = hashBucket(cleared);
    const unrelated = { ...b, project: 'other', pageViews: '8', identifiedPageViews: '0' };
    before.analytics_buckets.push(cleared, unrelated);
    before.analytics_visitors.push({ ...before.analytics_visitors[0], bucketHash: cleared.bucketHash });
    const plan = planCdnInvalidation(before, ['192.0.2.10'], cutoff);
    expect(plan.after.analytics_buckets.find((row: any) => row.project === 'other')).toEqual(unrelated);
    expect(plan.after.analytics_buckets.find((row: any) => row.project === 'site')).toMatchObject({ ...unknown, pageViews: '3', identifiedPageViews: '3' });
    expect(plan.after.analytics_visitors).toHaveLength(1);
  });
  it('clears both possible receipt-hour buckets at a boundary but never assigns an invented client address', () => {
    const before = fixture(), adjacent = { ...before.analytics_buckets[0], day: '2026-09-20', hour: 0 };
    Object.assign(before.analytics_buckets[0], { hour: 23 }); before.analytics_buckets[0].bucketHash = hashBucket(before.analytics_buckets[0]);
    adjacent.bucketHash = hashBucket(adjacent); before.analytics_buckets.push(adjacent);
    before.analytics_visitors = before.analytics_buckets.map(b => ({ project: b.project, day: b.day, bucketHash: b.bucketHash, visitorHash: 'v' }));
    before.analytics_events[0].occurredAt = String(Date.parse('2026-09-19T23:58:00Z'));
    const plan = planCdnInvalidation(before, ['192.0.2.10'], cutoff);
    expect(plan.summary.clearedBuckets).toBe(2); expect(plan.after.analytics_events[0].clientIp).toBe('192.0.2.10');
  });
  it('accepts a bucket cleared by the prior geography repair without broadening to unrelated geography', () => {
    const before = fixture(), b = before.analytics_buckets[0]; Object.assign(b, unknown); b.bucketHash = hashBucket(b); before.analytics_visitors[0].bucketHash = b.bucketHash;
    const plan = planCdnInvalidation(before, ['192.0.2.10'], cutoff);
    expect(plan.summary.clearedBuckets).toBe(0); expect(plan.after.analytics_buckets).toEqual(before.analytics_buckets);
    expect(plan.after.analytics_events[0].clientIpSource).toBe('cdn-node');
  });
  it('refuses detached historical geography rather than wiping the whole group', () => {
    const before = fixture(); before.analytics_buckets[0].city = 'Other'; before.analytics_buckets[0].bucketHash = hashBucket(before.analytics_buckets[0]); before.analytics_visitors[0].bucketHash = before.analytics_buckets[0].bucketHash;
    expect(() => planCdnInvalidation(before, ['192.0.2.10'], cutoff)).toThrow('Ambiguous historical');
  });
  it.each([[], ['192.0.2.0/24'], ['Nanjing'], { ips: ['192.0.2.10'] }])('rejects non-explicit allowlist %j', ips => {
    expect(() => planCdnInvalidation(fixture(), ips, cutoff)).toThrow('explicit');
  });
  it('refuses missing schema or conflicting connection evidence', () => {
    const before = fixture(); delete before.analytics_events[0].connectionIp;
    expect(() => planCdnInvalidation(before, ['192.0.2.10'], cutoff)).toThrow('migration');
    before.analytics_events[0].connectionIp = '192.0.2.99';
    expect(() => planCdnInvalidation(before, ['192.0.2.10'], cutoff)).toThrow('different connection');
  });
  it('does not touch PV buckets for a custom event and refuses trusted provenance', () => {
    const before = fixture(); before.analytics_events[0].type = 'event'; before.analytics_events[0].eventName = 'outbound';
    const plan = planCdnInvalidation(before, ['192.0.2.10'], cutoff);
    expect(plan.after.analytics_buckets).toEqual(before.analytics_buckets); expect(plan.summary.clearedBuckets).toBe(0);
    expect(plan.after.analytics_events[0]).toMatchObject({ clientIpSource: 'cdn-node', eventName: 'outbound', type: 'event' });
    before.analytics_events[0].clientIpSource = 'trusted-forwarded';
    expect(() => planCdnInvalidation(before, ['192.0.2.10'], cutoff)).toThrow('trusted');
  });
  it('re-plans an already invalidated snapshot without changing it', () => {
    const first = planCdnInvalidation(fixture(), ['192.0.2.10'], cutoff), second = planCdnInvalidation(first.after, ['192.0.2.10'], cutoff);
    expect(second.afterHash).toBe(first.afterHash); expect(second.summary.changedEvents).toBe(0);
  });
  it('rejects a rehashed manifest that changes a non-eligible event before database writes', async () => {
    const manifest = planCdnInvalidation(fixture(), ['192.0.2.10'], cutoff);
    manifest.after.analytics_events[1].clientIp = '192.0.2.99'; manifest.afterHash = digest(manifest.after);
    const db = { query: vi.fn() };
    await expect(applyCdnInvalidation(db, manifest)).rejects.toThrow('exceeds'); expect(db.query).not.toHaveBeenCalled();
  });
});
