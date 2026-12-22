import { createHash } from 'node:crypto';
import { isIP } from 'node:net';
export const TABLES = ['analytics_event_budgets', 'page_view_aggregates', 'analytics_events', 'analytics_buckets', 'analytics_visitors'];
const unknown = { country: 'ZZ', region: 'unknown', city: 'unknown', operator: 'unknown' };
const geoFields = Object.keys(unknown);
const dimensions = ['project','path','referrer','country','region','city','operator','device','browser','os','language'];
const bucketId = row => JSON.stringify([row.project,row.day,row.bucketHash]);
const groupKey = row => JSON.stringify(dimensions.map(key => row[key]));
function canonical(value) {
  if (Array.isArray(value)) { const values=value.map(canonical); return values.every(item=>item && typeof item==='object' && !Array.isArray(item)) ? values.sort((a,b)=>JSON.stringify(a).localeCompare(JSON.stringify(b))) : values; }
  if (value && typeof value === 'object') return Object.fromEntries(Object.keys(value).sort().map(key=>[key,canonical(value[key])]));
  return value;
}
export const digest = value => createHash('sha256').update(JSON.stringify(canonical(value))).digest('hex');
const count = value => { const number = Number(value); if (!Number.isSafeInteger(number) || number < 0) throw new Error('Unsafe counter'); return number; };
export function normalizeResults(input) {
  if (!input || Array.isArray(input) || typeof input !== 'object') throw new Error('Expected IP lookup object');
  const result = {};
  for (const [ip,row] of Object.entries(input)) {
    if (!isIP(ip) || !row || !['ipinfo','ipwhois'].includes(row.geoSource) || !/^[A-Z]{2}$/.test(row.country)) throw new Error('Invalid lookup identity/provider/country');
    for (const field of ['region','city','operator']) if (typeof row[field] !== 'string' || !row[field] || row[field].length>128 || /[\u0000-\u001f\u007f]/.test(row[field])) throw new Error('Invalid lookup dimension');
    if (typeof row.geoQueriedAt !== 'string' || !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{3}Z$/.test(row.geoQueriedAt) || !Number.isFinite(Date.parse(row.geoQueriedAt))) throw new Error('Invalid lookup timestamp');
    if (new Date(row.geoQueriedAt).toISOString()!==row.geoQueriedAt || Date.parse(row.geoQueriedAt)>Date.now()+60000) throw new Error('Invalid lookup date');
    result[ip] = Object.fromEntries([...geoFields,'geoSource','geoQueriedAt'].map(field=>[field,field==='geoQueriedAt'?String(Date.parse(row[field])):row[field]]));
  }
  return result;
}
export function hashBucket(row) {
  if (count(row.isOverflow)) return createHash('sha256').update(JSON.stringify(['overflow',count(row.hour)])).digest('hex');
  const values = [count(row.hour),row.path,row.referrer,row.country,row.region,row.device,row.browser,row.os,row.language];
  if (row.city!=='unknown'||row.operator!=='unknown') values.push(row.city,row.operator);
  return createHash('sha256').update(JSON.stringify(values)).digest('hex');
}
function invariants(snapshot) {
  const totals=new Map(), memberships=new Set();
  for (const b of snapshot.analytics_buckets) {
    const key=JSON.stringify([b.project,b.day,count(b.hour),b.path,b.referrer,b.device,b.browser,b.os,b.language,count(b.isOverflow)]);
    const prev=totals.get(key)||[0,0];prev[0]+=count(b.pageViews);prev[1]+=count(b.identifiedPageViews);totals.set(key,prev);
  }
  const buckets=new Map(snapshot.analytics_buckets.map(b=>[bucketId(b),b]));
  for(const v of snapshot.analytics_visitors){const b=buckets.get(bucketId(v));if(!b)throw new Error('Orphan visitor membership');memberships.add(JSON.stringify([b.project,b.day,count(b.hour),b.path,b.referrer,b.device,b.browser,b.os,b.language,count(b.isOverflow),v.visitorHash]));}
  return {totals:Object.fromEntries([...totals].map(([key,[pageViews,identifiedPageViews]])=>[key,{pageViews,identifiedPageViews}])),memberships:[...memberships].sort()};
}
export function planRepair(before, input, throughDay) {
  if(!/^\d{4}-\d\d-\d\d$/.test(throughDay)||new Date(throughDay+'T00:00:00Z').toISOString().slice(0,10)!==throughDay)throw new Error('Invalid UTC through-day');
  const results=normalizeResults(input), after=structuredClone(before);
  const scope=row=>row.day<=throughDay;
  if(before.analytics_events.some(e=>scope(e)&&(!Object.hasOwn(e,'geoSource')||!Object.hasOwn(e,'geoQueriedAt'))))throw new Error('Run geography provenance migration first');
  if(before.analytics_events.some(e=>scope(e)&&!['unknown',''].includes(e.geoSource??'unknown')))throw new Error('Scope already contains online geography; choose an earlier day');
  const groups=new Map(),assigned=new Map(),ambiguous=new Set(),members=new Map();
  for(const b of before.analytics_buckets){const key=groupKey(b);if(!groups.has(key))groups.set(key,[]);groups.get(key).push(b);}
  for(const v of before.analytics_visitors){const id=bucketId(v);if(!members.has(id))members.set(id,new Set());members.get(id).add(v.visitorHash);}
  for(const e of before.analytics_events.filter(e=>e.type==='pageview')){
    const timestamp=count(e.occurredAt);
    const candidates=(groups.get(groupKey(e))||[]).filter(b=>{const hour=Date.parse(b.day+'T00:00:00Z')+count(b.hour)*3600000;return hour<=timestamp+300000&&hour+3600000>timestamp-300000;});
    // Event time is a client timestamp; receipt can be up to five minutes either
    // side. Even one matching normal bucket is not proof at an hour boundary:
    // the actual receipt may belong to an adjacent overflow bucket whose lost
    // dimensions cannot appear in this candidate list. Treat both endpoints as
    // inclusive, matching the collector's accepted clock-skew window.
    const crossesReceiptHour=Math.floor((timestamp-300000)/3600000)!==Math.floor((timestamp+300000)/3600000);
    if(crossesReceiptHour||candidates.length!==1){candidates.forEach(b=>ambiguous.add(bucketId(b)));continue;}
    const id=bucketId(candidates[0]);if(!assigned.has(id))assigned.set(id,[]);assigned.get(id).push(e);
  }
  const merged=new Map(),newVisitors=new Map();let correctedBuckets=0,correctedPV=0,clearedPV=0,correctedEvents=0,clearedEvents=0;
  function addBucket(b,pv,identified,hashes){const row={...b,bucketHash:hashBucket(b),pageViews:String(pv),identifiedPageViews:String(identified)},id=bucketId(row);const existing=merged.get(id);if(existing){if(groupKey(existing)!==groupKey(row)||count(existing.hour)!==count(row.hour)||count(existing.isOverflow)!==count(row.isOverflow))throw new Error('Bucket hash collision');existing.pageViews=String(count(existing.pageViews)+pv);existing.identifiedPageViews=String(count(existing.identifiedPageViews)+identified);}else merged.set(id,row);for(const visitorHash of hashes){const v={project:row.project,day:row.day,bucketHash:row.bucketHash,visitorHash};newVisitors.set(JSON.stringify(Object.values(v)),v);}}
  for(const b of before.analytics_buckets){
    const id=bucketId(b),events=assigned.get(id)||[],actual=members.get(id)||new Set(),seen=new Set(events.filter(e=>e.visitorHash).map(e=>e.visitorHash));
    if(!scope(b)){merged.set(id,{...b});for(const v of before.analytics_visitors.filter(v=>bucketId(v)===id))newVisitors.set(JSON.stringify(Object.values(v)),{...v});continue;}
    const complete=!count(b.isOverflow)&&!ambiguous.has(id)&&events.length===count(b.pageViews)&&events.every(e=>scope(e)&&results[e.clientIp])&&events.filter(e=>e.visitorHash).length===count(b.identifiedPageViews)&&seen.size===actual.size&&[...seen].every(v=>actual.has(v));
    if(complete){correctedBuckets++;correctedPV+=events.length;for(const e of events)addBucket({...b,...Object.fromEntries(geoFields.map(f=>[f,results[e.clientIp][f]]))},1,e.visitorHash?1:0,e.visitorHash?[e.visitorHash]:[]);}
    else{clearedPV+=count(b.pageViews);addBucket({...b,...unknown},count(b.pageViews),count(b.identifiedPageViews),actual);}
  }
  after.analytics_buckets=[...merged.values()];after.analytics_visitors=[...newVisitors.values()];
  after.analytics_events=after.analytics_events.map(e=>{if(!scope(e))return e;const geo=results[e.clientIp];if(geo)correctedEvents++;else clearedEvents++;return {...e,...(geo||{...unknown,geoSource:'unknown',geoQueriedAt:null})};});
  if(digest(invariants(before))!==digest(invariants(after)))throw new Error('PV/UV or non-geographic dimensions changed');
  const beforeNonGeo=before.analytics_events.map(e=>Object.fromEntries(Object.entries(e).filter(([k])=>![...geoFields,'geoSource','geoQueriedAt'].includes(k))));
  const afterNonGeo=after.analytics_events.map(e=>Object.fromEntries(Object.entries(e).filter(([k])=>![...geoFields,'geoSource','geoQueriedAt'].includes(k))));
  if(digest(beforeNonGeo)!==digest(afterNonGeo))throw new Error('Event identity/order/count changed');
  return {version:1,throughDay,createdAt:new Date().toISOString(),beforeHash:digest(before),afterHash:digest(after),summary:{correctedEvents,clearedEvents,correctedBuckets,correctedPV,clearedPV},before,after};
}
export async function readSnapshot(db, lock=false) {
  const snapshot={};
  for(const table of TABLES){
    // Full primary-index range locks (including supremum gaps) protect concurrent
    // inserts of new projects/days. Never change transaction isolation to READ COMMITTED.
    const [rows]=await db.query(`SELECT * FROM \`${table}\` FORCE INDEX (PRIMARY) ORDER BY ${table==='analytics_event_budgets'?'project,day':table==='page_view_aggregates'?'project,day,dimension,valueHash':table==='analytics_events'?'project,eventHash':table==='analytics_buckets'?'project,day,bucketHash':'project,day,bucketHash,visitorHash'}${lock?' FOR UPDATE':''}`);
    if(rows.length>100000)throw new Error('Repair snapshot exceeds bounded batch size');snapshot[table]=rows;
  }
  return snapshot;
}
export async function applyRepair(db,manifest) {
  if(manifest.version!==1||digest(manifest.before)!==manifest.beforeHash||digest(manifest.after)!==manifest.afterHash)throw new Error('Invalid manifest hashes');
  if(digest(invariants(manifest.before))!==digest(invariants(manifest.after)))throw new Error('Invalid manifest invariants');
  const [[lock]]=await db.query("SELECT GET_LOCK('mofu-analytics-geo-repair',0) acquired");if(Number(lock.acquired)!==1)throw new Error('Another repair is active');
  try{
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');await db.beginTransaction();
    const snapshot=await readSnapshot(db,true),hash=digest(snapshot);
    const [engines]=await db.query("SELECT ENGINE FROM information_schema.TABLES WHERE TABLE_SCHEMA=DATABASE() AND TABLE_NAME IN ("+TABLES.map(name=>"'"+name+"'").join(',')+")");
    if(engines.length!==TABLES.length||engines.some(row=>String(row.ENGINE).toLowerCase()!=='innodb'))throw new Error('Transactional InnoDB tables are required');
    if(hash===manifest.afterHash){await db.rollback();return {alreadyApplied:true};}
    if(hash!==manifest.beforeHash)throw new Error('Snapshot changed; regenerate dry-run before applying');
    for(const table of ['analytics_visitors','analytics_buckets']){
      await db.query(`DELETE FROM \`${table}\``);
      const rows=manifest.after[table];
      for(let offset=0;offset<rows.length;offset+=100){
        const batch=rows.slice(offset,offset+100),keys=Object.keys(batch[0]);
        if(keys.some(k=>!/^[A-Za-z][A-Za-z0-9]*$/.test(k))||batch.some(row=>JSON.stringify(Object.keys(row))!==JSON.stringify(keys)))throw new Error('Unexpected column');
        await db.query(`INSERT INTO \`${table}\` (${keys.map(k=>'`'+k+'`').join(',')}) VALUES ${batch.map(()=>'('+keys.map(()=>'?').join(',')+')').join(',')}`,batch.flatMap(row=>keys.map(k=>row[k])));
      }
    }
    for(const row of manifest.after.analytics_events){const original=manifest.before.analytics_events.find(e=>e.project===row.project&&e.eventHash===row.eventHash);if(digest(row)===digest(original))continue;await db.query('UPDATE analytics_events SET country=?,region=?,city=?,operator=?,geoSource=?,geoQueriedAt=? WHERE project=? AND eventHash=?',[...geoFields.map(f=>row[f]),row.geoSource,row.geoQueriedAt,row.project,row.eventHash]);}
    const after=await readSnapshot(db);
    if(digest(after)!==manifest.afterHash)throw new Error('Post-write verification failed');
    await db.commit();return {alreadyApplied:false};
  }catch(error){await db.rollback();throw error;}finally{await db.query("SELECT RELEASE_LOCK('mofu-analytics-geo-repair')");}
}
