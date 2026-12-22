import { describe, expect, it, vi } from 'vitest';
// @ts-expect-error Operational scripts are deliberately outside the runtime TypeScript build.
import { planRepair, hashBucket, digest, applyRepair } from '../scripts/library/analytics-geo-repair.mjs';
const geo = { country: 'CN', region: 'CN-SH', city: 'Shanghai', operator: 'ISP', geoSource: 'ipinfo', geoQueriedAt: '2026-09-19T00:00:00.000Z' };
const unknown = { country: 'ZZ', region: 'unknown', city: 'unknown', operator: 'unknown' };
function fixture() {
  const b:any={project:'site',day:'2026-09-18',hour:12,path:'/',referrer:'direct',country:'CN',region:'CN-JS',city:'Nanjing',operator:'old',device:'desktop',browser:'chrome',os:'linux',language:'zh',isOverflow:0,pageViews:'2',identifiedPageViews:'2'};b.bucketHash=hashBucket(b);
  const e:any={project:'site',day:b.day,sessionHash:'session',type:'pageview',sequence:1,occurredAt:String(Date.parse('2026-09-18T12:30:00Z')),path:b.path,referrer:b.referrer,country:b.country,region:b.region,city:b.city,operator:b.operator,device:b.device,browser:b.browser,os:b.os,language:b.language,visitorHash:'visitor',clientIp:'8.8.8.8',geoSource:'unknown',geoQueriedAt:null};
  return {analytics_event_budgets:[],page_view_aggregates:[],analytics_buckets:[b],analytics_visitors:[{project:b.project,day:b.day,bucketHash:b.bucketHash,visitorHash:'visitor'}],analytics_events:[{...e,eventHash:'one'},{...e,eventHash:'two',sequence:2}]};
}
describe('geography repair plans',()=>{
 it('repairs provable full buckets and preserves counts, identities, memberships and unrelated tables',()=>{
  const before=fixture(),plan=planRepair(before,{'8.8.8.8':geo},'2026-09-18');
  expect(plan.summary).toMatchObject({correctedEvents:2,correctedBuckets:1,correctedPV:2,clearedPV:0});
  expect(plan.after.analytics_buckets[0]).toMatchObject({city:'Shanghai',pageViews:'2',identifiedPageViews:'2'});
  expect(plan.after.analytics_events[0]).toMatchObject({eventHash:'one',visitorHash:'visitor',geoSource:'ipinfo',geoQueriedAt:String(Date.parse(geo.geoQueriedAt))});
  expect(plan.after.analytics_visitors[0].bucketHash).toBe(plan.after.analytics_buckets[0].bucketHash);
  expect(before.analytics_buckets[0].city).toBe('Nanjing');
 });
 it('clears incomplete buckets without losing legacy PV/UV, and clears events without IP',()=>{
  const before=fixture();before.analytics_buckets[0].pageViews='3';before.analytics_events[0].clientIp='';
  const plan=planRepair(before,{'8.8.8.8':geo},'2026-09-18');
  expect(plan.after.analytics_buckets[0]).toMatchObject({...unknown,pageViews:'3',identifiedPageViews:'2'});
  expect(plan.after.analytics_events[0]).toMatchObject({...unknown,geoSource:'unknown',geoQueriedAt:null});
  expect(plan.after.analytics_events[1].city).toBe('Shanghai');expect(plan.after.analytics_visitors).toHaveLength(1);
 });
 it('splits complete buckets then merges collisions with unioned visitor memberships',()=>{
  const before=fixture();before.analytics_events[1].clientIp='1.1.1.1';
  const plan=planRepair(before,{'8.8.8.8':geo,'1.1.1.1':{...geo,city:'Beijing',region:'CN-BJ'}},'2026-09-18');
  expect(plan.after.analytics_buckets).toHaveLength(2);expect(plan.after.analytics_visitors).toHaveLength(2);
  expect(plan.after.analytics_buckets.map((b:any)=>b.pageViews)).toEqual(['1','1']);
  const second=fixture();const b={...second.analytics_buckets[0],city:'Other',pageViews:'1',identifiedPageViews:'1'};b.bucketHash=hashBucket(b);second.analytics_buckets.push(b);second.analytics_visitors.push({...second.analytics_visitors[0],bucketHash:b.bucketHash});
  const cleared=planRepair(second,{},'2026-09-18');expect(cleared.after.analytics_buckets).toHaveLength(1);expect(cleared.after.analytics_buckets[0].pageViews).toBe('3');expect(cleared.after.analytics_visitors).toHaveLength(1);
 });
 it('does not invent an arrival hour for a client timestamp on a bucket boundary',()=>{
  const before=fixture();const b={...before.analytics_buckets[0],hour:13};b.bucketHash=hashBucket(b);before.analytics_buckets.push(b);before.analytics_visitors.push({...before.analytics_visitors[0],bucketHash:b.bucketHash});
  before.analytics_events.forEach(e=>{e.occurredAt=String(Date.parse('2026-09-18T12:58:00Z'));});
  const plan=planRepair(before,{'8.8.8.8':geo},'2026-09-18');expect(plan.summary.correctedBuckets).toBe(0);expect(plan.summary.clearedPV).toBe(4);expect(plan.after.analytics_buckets.every((b:any)=>b.city==='unknown')).toBe(true);
 });
 it.each([
  ['2026-09-18',12,'2026-09-18T12:58:00Z','2026-09-18',13],
  ['2026-09-18',12,'2026-09-18T12:55:00Z','2026-09-18',13],
  ['2026-09-18',12,'2026-09-18T12:02:00Z','2026-09-18',11],
  ['2026-09-18',23,'2026-09-18T23:58:00Z','2026-09-19',0],
 ])('clears the only matching normal bucket when receipt could be an adjacent overflow bucket: %s hour %s, %s', (day,hour,timestamp,overflowDay,overflowHour)=>{
  const before=fixture();
  const b=before.analytics_buckets[0];Object.assign(b,{day,hour,pageViews:'1',identifiedPageViews:'1'});b.bucketHash=hashBucket(b);
  // The normal bucket's PV is a legacy request; the retained event actually
  // arrived in the adjacent hour's overflow bucket. Their same visitor must not
  // let coincident counts manufacture a correspondence that was never stored.
  const overflow={...b,day:overflowDay,hour:overflowHour,path:'/:other',referrer:'other',...unknown,device:'other',browser:'other',os:'other',language:'other',isOverflow:1};overflow.bucketHash=hashBucket(overflow);
  before.analytics_buckets.push(overflow);
  before.analytics_visitors=[b,overflow].map(row=>({project:row.project,day:row.day,bucketHash:row.bucketHash,visitorHash:'visitor'}));
  before.analytics_events=[{...before.analytics_events[0],day,occurredAt:String(Date.parse(timestamp))}];
  const plan=planRepair(before,{'8.8.8.8':geo},'2026-09-19');
  expect(plan.summary).toMatchObject({correctedEvents:1,correctedBuckets:0,correctedPV:0,clearedPV:2});
  expect(plan.after.analytics_buckets).toHaveLength(2);
  expect(plan.after.analytics_buckets.every((row:any)=>row.city==='unknown'&&row.pageViews==='1'&&row.identifiedPageViews==='1')).toBe(true);
  expect(plan.after.analytics_visitors).toHaveLength(2);
  expect(plan.after.analytics_events[0]).toMatchObject({city:'Shanghai',eventHash:'one',visitorHash:'visitor'});
 });
 it('refuses online-provenance scope, malformed inputs and retains rows outside cutoff',()=>{
  const before=fixture();before.analytics_events[0].geoSource='ipinfo';expect(()=>planRepair(before,{},'2026-09-18')).toThrow('online');
  expect(digest(planRepair(before,{},'2026-09-17').after)).toBe(digest(before));
  expect(()=>planRepair(fixture(),{'8.8.8.8':{...geo,geoSource:'dbip'}},'2026-09-18')).toThrow();
 });
 it('refuses stale beforeimages and rolls back without deletes',async()=>{
  const before=fixture(),manifest=planRepair(before,{},'2026-09-18');
  const changed=fixture();changed.analytics_buckets[0].pageViews='99';
  const query=vi.fn(async(sql:string)=>{if(sql.includes('GET_LOCK'))return [[{acquired:1}]];if(sql.includes('information_schema'))return [Array(5).fill({ENGINE:'InnoDB'})];if(sql.startsWith('SELECT *'))return [(changed as any)[sql.match(/`([^`]+)`/)![1]]];return [[]];});
  const db={query,beginTransaction:vi.fn(),rollback:vi.fn(),commit:vi.fn()};await expect(applyRepair(db,manifest)).rejects.toThrow('Snapshot changed');expect(db.rollback).toHaveBeenCalled();expect(db.commit).not.toHaveBeenCalled();expect(query.mock.calls.some(([sql])=>sql.startsWith('DELETE'))).toBe(false);
 });
});
