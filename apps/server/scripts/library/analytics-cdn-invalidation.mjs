import { isIP } from 'node:net';
import { TABLES, digest, hashBucket, readSnapshot } from './analytics-geo-repair.mjs';
export { digest, readSnapshot };
const GEO = ['country', 'region', 'city', 'operator'];
const UNKNOWN = { country: 'ZZ', region: 'unknown', city: 'unknown', operator: 'unknown' };
const DIMENSIONS = ['project', 'path', 'referrer', 'device', 'browser', 'os', 'language'];
const MUTABLE = [...GEO, 'geoSource', 'geoQueriedAt', 'clientIpSource', 'connectionIp'];
const bucketId = row => JSON.stringify([row.project, row.day, row.bucketHash]);
const eventId = row => JSON.stringify([row.project, row.eventHash]);
const dimensions = row => JSON.stringify(DIMENSIONS.map(key => row[key]));
const geography = row => JSON.stringify(GEO.map(key => row[key]));
const unknownGeography = geography(UNKNOWN);
const integer = value => { const n = Number(value); if (!Number.isSafeInteger(n) || n < 0) throw new Error('Unsafe integer'); return n; };
const ipKey = ip => isIP(ip) === 6 ? new URL(`http://[${ip}]/`).hostname.slice(1, -1) : ip;
function config(allowlist, cutoff) {
  if (!Array.isArray(allowlist) || !allowlist.length || allowlist.length > 4096 || allowlist.some(ip => typeof ip !== 'string' || !isIP(ip))) throw new Error('Provide an explicit nonempty verified CDN IP array');
  if (typeof cutoff !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(cutoff) || !Number.isFinite(Date.parse(cutoff)) || new Date(cutoff).toISOString() !== cutoff) throw new Error('Cutoff must be an exact UTC ISO timestamp');
  return { ips: [...new Set(allowlist.map(ipKey))].sort(), cutoffMs: Date.parse(cutoff) };
}
function invariant(snapshot) {
  const totals = new Map(), members = new Set(), buckets = new Map();
  const keyOf = b => JSON.stringify([b.day, integer(b.hour), integer(b.isOverflow), ...DIMENSIONS.map(key => b[key])]);
  for (const b of snapshot.analytics_buckets) {
    const key = keyOf(b), sum = totals.get(key) ?? [0, 0];
    sum[0] = integer(sum[0] + integer(b.pageViews)); sum[1] = integer(sum[1] + integer(b.identifiedPageViews));
    totals.set(key, sum); buckets.set(bucketId(b), b);
  }
  for (const v of snapshot.analytics_visitors) {
    const b = buckets.get(bucketId(v)); if (!b) throw new Error('Orphan visitor membership');
    members.add(JSON.stringify([keyOf(b), v.visitorHash]));
  }
  return { totals: Object.fromEntries(totals), members: [...members].sort() };
}
function assertPreserved(before, after) {
  if (digest(invariant(before)) !== digest(invariant(after))) throw new Error('PV/UV or non-geographic bucket dimensions changed');
  const immutable = rows => rows.map(row => Object.fromEntries(Object.entries(row).filter(([key]) => !MUTABLE.includes(key))));
  if (digest(immutable(before.analytics_events)) !== digest(immutable(after.analytics_events))) throw new Error('Event IDs, raw IP, or non-geographic fields changed');
  for (const table of ['analytics_event_budgets', 'page_view_aggregates']) if (digest(before[table]) !== digest(after[table])) throw new Error('Counter or budget table changed');
}

/** Only explicit independently verified node IPs are eligible. No city, ASN, or browser-ID inference. */
export function planCdnInvalidation(before, allowlist, cutoff) {
  const { ips, cutoffMs } = config(allowlist, cutoff), allowed = new Set(ips), after = structuredClone(before);
  for (const table of TABLES) if (!Array.isArray(before[table]) || before[table].length > 100000) throw new Error('Invalid or unbounded snapshot');
  const affected = before.analytics_events.filter(e => integer(e.occurredAt) < cutoffMs && typeof e.clientIp === 'string' && isIP(e.clientIp) && allowed.has(ipKey(e.clientIp)));
  for (const e of affected) {
    if (!Object.hasOwn(e, 'clientIpSource') || !Object.hasOwn(e, 'connectionIp') || !Object.hasOwn(e, 'geoSource') || !Object.hasOwn(e, 'geoQueriedAt')) throw new Error('Run client IP provenance migration first');
    if (!['legacy-unverified', 'cdn-node'].includes(e.clientIpSource)) throw new Error('Matched event already has trusted or unsupported IP provenance');
    if (e.connectionIp && e.connectionIp !== e.clientIp) throw new Error('Matched event contains different connection evidence');
  }
  const affectedIds = new Set(affected.map(eventId)), groups = new Map(), targets = new Set();
  for (const b of before.analytics_buckets) { const key = dimensions(b); if (!groups.has(key)) groups.set(key, []); groups.get(key).push(b); }
  let unmatchedPageViews = 0;
  for (const e of affected.filter(e => e.type === 'pageview')) {
    const timestamp = integer(e.occurredAt);
    const nearby = (groups.get(dimensions(e)) ?? []).filter(b => {
      const start = Date.parse(`${b.day}T00:00:00Z`) + integer(b.hour) * 3600000;
      if (!Number.isFinite(start)) throw new Error('Invalid bucket date');
      return start <= timestamp + 300000 && start + 3600000 > timestamp - 300000;
    });
    // A previous repair changed event geography and either reconstructed exact
    // buckets to that same geography, or cleared incomplete buckets to unknown.
    // Unknown buckets already have no geographic claim; never expand by city/ASN.
    const matching = nearby.filter(b => geography(b) === geography(e) || geography(b) === unknownGeography);
    if (!matching.length) {
      if (nearby.some(b => geography(b) !== unknownGeography)) throw new Error('Ambiguous historical bucket geography; inspect prior repair evidence before broadening');
      unmatchedPageViews++;
    }
    for (const b of matching) if (geography(b) !== unknownGeography) targets.add(bucketId(b));
  }
  const merged = new Map(), mapping = new Map(); let clearedBucketPV = 0;
  for (const b of before.analytics_buckets) {
    const originalId = bucketId(b), changed = targets.has(originalId);
    const row = changed ? { ...b, ...UNKNOWN } : { ...b };
    if (changed) { row.bucketHash = hashBucket(row); clearedBucketPV += integer(b.pageViews); }
    const id = bucketId(row), existing = merged.get(id); mapping.set(originalId, row);
    if (existing) {
      if (dimensions(existing) !== dimensions(row) || geography(existing) !== geography(row) || integer(existing.hour) !== integer(row.hour) || integer(existing.isOverflow) !== integer(row.isOverflow)) throw new Error('Bucket hash collision');
      existing.pageViews = String(integer(integer(existing.pageViews) + integer(row.pageViews)));
      existing.identifiedPageViews = String(integer(integer(existing.identifiedPageViews) + integer(row.identifiedPageViews)));
    } else merged.set(id, row);
  }
  const visitors = new Map();
  for (const v of before.analytics_visitors) {
    const b = mapping.get(bucketId(v)); if (!b) throw new Error('Orphan visitor membership');
    const row = { ...v, bucketHash: b.bucketHash };
    visitors.set(JSON.stringify([row.project, row.day, row.bucketHash, row.visitorHash]), row);
  }
  after.analytics_buckets = [...merged.values()]; after.analytics_visitors = [...visitors.values()];
  after.analytics_events = after.analytics_events.map(e => affectedIds.has(eventId(e)) ? { ...e, ...UNKNOWN, geoSource: 'unknown', geoQueriedAt: null, clientIpSource: 'cdn-node', connectionIp: e.clientIp } : e);
  assertPreserved(before, after);
  return { version: 1, kind: 'verified-cdn-invalidation', verifiedCdnIps: ips, cutoff, createdAt: new Date().toISOString(), beforeHash: digest(before), afterHash: digest(after), summary: { matchedEvents: affected.length, changedEvents: after.analytics_events.filter((e, i) => digest(e) !== digest(before.analytics_events[i])).length, clearedBuckets: targets.size, clearedBucketPV, unmatchedPageViews }, before, after };
}

export async function applyCdnInvalidation(db, manifest) {
  if (manifest.version !== 1 || manifest.kind !== 'verified-cdn-invalidation' || digest(manifest.before) !== manifest.beforeHash || digest(manifest.after) !== manifest.afterHash) throw new Error('Invalid manifest hashes');
  const reviewed = planCdnInvalidation(manifest.before, manifest.verifiedCdnIps, manifest.cutoff);
  if (reviewed.afterHash !== manifest.afterHash || digest(reviewed.summary) !== digest(manifest.summary)) throw new Error('Manifest exceeds the explicit CDN invalidation plan');
  const [[lock]] = await db.query("SELECT GET_LOCK('mofu-analytics-geo-repair',0) acquired");
  if (Number(lock.acquired) !== 1) throw new Error('Another repair is active');
  try {
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ'); await db.beginTransaction();
    const snapshot = await readSnapshot(db, true), hash = digest(snapshot);
    const [engines] = await db.query('SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN (' + TABLES.map(name => "'" + name + "'").join(',') + ')');
    if (engines.length !== TABLES.length || engines.some(row => String(row.ENGINE).toLowerCase() !== 'innodb')) throw new Error('Transactional InnoDB tables are required');
    if (hash === manifest.afterHash) { await db.rollback(); return { alreadyApplied: true }; }
    if (hash !== manifest.beforeHash) throw new Error('Snapshot changed; regenerate dry-run before applying');
    for (const table of ['analytics_visitors', 'analytics_buckets']) {
      if (digest(manifest.before[table]) === digest(manifest.after[table])) continue;
      await db.query(`DELETE FROM \`${table}\``);
      const rows = manifest.after[table];
      for (let offset = 0; offset < rows.length; offset += 100) {
        const batch = rows.slice(offset, offset + 100), keys = Object.keys(batch[0]);
        if (keys.some(key => !/^[A-Za-z][A-Za-z0-9]*$/.test(key)) || batch.some(row => JSON.stringify(Object.keys(row)) !== JSON.stringify(keys))) throw new Error('Unexpected column');
        await db.query(`INSERT INTO \`${table}\` (${keys.map(key => '`' + key + '`').join(',')}) VALUES ${batch.map(() => '(' + keys.map(() => '?').join(',') + ')').join(',')}`, batch.flatMap(row => keys.map(key => row[key])));
      }
    }
    const originalEvents = new Map(manifest.before.analytics_events.map(e => [eventId(e), e]));
    for (const row of manifest.after.analytics_events) {
      if (digest(row) === digest(originalEvents.get(eventId(row)))) continue;
      await db.query('UPDATE analytics_events SET country=?,region=?,city=?,operator=?,geoSource=?,geoQueriedAt=?,clientIpSource=?,connectionIp=? WHERE project=? AND eventHash=?', [...GEO.map(key => row[key]), row.geoSource, row.geoQueriedAt, row.clientIpSource, row.connectionIp, row.project, row.eventHash]);
    }
    if (digest(await readSnapshot(db)) !== manifest.afterHash) throw new Error('Post-write verification failed');
    await db.commit(); return { alreadyApplied: false };
  } catch (error) { await db.rollback(); throw error; }
  finally { await db.query("SELECT RELEASE_LOCK('mofu-analytics-geo-repair')"); }
}
