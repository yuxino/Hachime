/** Disposable test database only. Every table and advisory lock uses a random suffix. */
import mysql, { type Connection } from 'mysql2/promise';
import { randomBytes } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ANALYTICS_SCHEMA_SQL } from '../src/migrations/analytics';
import { ANALYTICS_BUCKET_SCHEMA_SQL } from '../src/migrations/analytics-dashboard';
import { ANALYTICS_VISITOR_SCHEMA_SQL } from '../src/migrations/analytics-visitors';
import { ANALYTICS_EVENT_SCHEMA_SQL, ANALYTICS_EVENT_BUDGET_SCHEMA_SQL } from '../src/migrations/analytics-behavior';
// @ts-expect-error Operational scripts are outside the runtime TypeScript build.
import { TABLES, readSnapshot, planRepair, applyRepair, digest, hashBucket } from '../scripts/library/analytics-geo-repair.mjs';
const suffix='_repair_'+randomBytes(4).toString('hex');
const rewrite=(sql:string)=>TABLES.reduce((text:string,name:string)=>text.replaceAll(name,name+suffix),sql).replaceAll('mofu-analytics-geo-repair','mofu-geo-repair'+suffix);
const config={host:'127.0.0.1',port:Number(process.env.MOFU_ANALYTICS_TEST_PORT||3306),user:process.env.MOFU_ANALYTICS_TEST_USER||'mofu_test',password:process.env.MOFU_ANALYTICS_TEST_PASSWORD||'mofu_test_password',database:'mofu_analytics_test',dateStrings:true,supportBigNumbers:true,bigNumberStrings:true};
describe.skipIf(process.env.MOFU_ANALYTICS_TEST_DATABASE!=='1')('MySQL atomic geography repair',()=>{
 let db:Connection;
 const adapter=()=>({query:(sql:string,args?:unknown[])=>db.query(rewrite(sql),args),beginTransaction:()=>db.beginTransaction(),rollback:()=>db.rollback(),commit:()=>db.commit()});
 beforeAll(async()=>{
  db=await mysql.createConnection(config);
  for(const sql of [ANALYTICS_SCHEMA_SQL,ANALYTICS_BUCKET_SCHEMA_SQL,ANALYTICS_VISITOR_SCHEMA_SQL,ANALYTICS_EVENT_SCHEMA_SQL,ANALYTICS_EVENT_BUDGET_SCHEMA_SQL])await db.query(rewrite(sql));
  for(const [table,name,definition] of [['analytics_buckets','identifiedPageViews','bigint unsigned NOT NULL DEFAULT 0'],['analytics_events','geoSource',"varchar(32) CHARACTER SET ascii COLLATE ascii_bin NOT NULL DEFAULT 'unknown'"],['analytics_events','geoQueriedAt','bigint unsigned NULL DEFAULT NULL']]){
   const [columns]:any=await db.query(rewrite('SHOW COLUMNS FROM `'+table+'`'));
   if(!columns.some((c:any)=>c.Field===name))await db.query(rewrite('ALTER TABLE `'+table+'` ADD COLUMN `'+name+'` '+definition));
  }
  const b:any={project:'repair',day:'2026-09-18',hour:12,path:'/',referrer:'direct',country:'CN',region:'CN-JS',city:'Nanjing',operator:'old',device:'desktop',browser:'chrome',os:'linux',language:'zh',isOverflow:0,pageViews:'2',identifiedPageViews:'2'};b.bucketHash=hashBucket(b);
  async function insert(table:string,row:any){const keys=Object.keys(row);await db.query(rewrite('INSERT INTO `'+table+'` ('+keys.map(k=>'`'+k+'`').join(',')+') VALUES ('+keys.map(()=>'?').join(',')+')'),keys.map(k=>row[k]));}
  await insert('analytics_buckets',b);await insert('analytics_visitors',{project:b.project,day:b.day,bucketHash:b.bucketHash,visitorHash:'visitor'});
  for(let i=1;i<=2;i++)await insert('analytics_events',{project:b.project,eventHash:String(i),sessionHash:'session',sequence:i,day:b.day,occurredAt:String(Date.parse('2026-09-18T12:30:00Z')),type:'pageview',eventName:'',path:b.path,referrer:b.referrer,country:b.country,region:b.region,city:b.city,operator:b.operator,device:b.device,browser:b.browser,os:b.os,language:b.language,visitorHash:'visitor',clientIp:'8.8.8.8'});
 });
 afterAll(async()=>{if(db){await db.rollback();for(const table of TABLES)await db.query('DROP TABLE IF EXISTS `'+table+suffix+'`');await db.end();}});
 it('rolls back a write failure, then preserves counters and applies once',async()=>{
  const before=await readSnapshot(adapter());const manifest=planRepair(before,{'8.8.8.8':{country:'CN',region:'CN-SH',city:'Shanghai',operator:'ISP',geoSource:'ipinfo',geoQueriedAt:'2026-09-19T00:00:00.000Z'}},'2026-09-18');
  let failed=false;const faulty={...adapter(),query:async(sql:string,args?:unknown[])=>{const result=await adapter().query(sql,args);if(sql.startsWith('DELETE')&&!failed){failed=true;throw new Error('Injected write interruption');}return result;}};
  await expect(applyRepair(faulty,manifest)).rejects.toThrow('Injected');expect(digest(await readSnapshot(adapter()))).toBe(manifest.beforeHash);
  expect(await applyRepair(adapter(),manifest)).toEqual({alreadyApplied:false});expect(digest(await readSnapshot(adapter()))).toBe(manifest.afterHash);
  expect(await applyRepair(adapter(),manifest)).toEqual({alreadyApplied:true});
 });
 it('locks the entire budget key range, including insertion of a new project/day',async()=>{
  const other=await mysql.createConnection(config);let done=false;let insert:Promise<unknown>|undefined;
  try{
   await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');await db.beginTransaction();await readSnapshot(adapter(),true);
   insert=other.query(rewrite('INSERT INTO analytics_event_budgets (project,day,storedEvents,limited,firstEventAt) VALUES (?,?,?,?,?)'),['new-project','2026-09-19',1,0,Date.now()]).then(()=>{done=true;});
   await new Promise(resolve=>setTimeout(resolve,150));expect(done).toBe(false);
   await db.rollback();await insert;expect(done).toBe(true);
  }finally{await db.rollback();if(insert)await insert;await other.end();}
 });
});
