#!/usr/bin/env node
import mysql from 'mysql2/promise';
import { readFileSync, writeFileSync, mkdirSync } from 'node:fs';
import { resolve, join } from 'node:path';
import { applyRepair, digest, planRepair, readSnapshot } from './library/analytics-geo-repair.mjs';
const args=process.argv.slice(2);
const flag=name=>args.includes(name);
const value=name=>{const i=args.indexOf(name);return i<0?undefined:args[i+1];};
async function main(){
  let db;
  try{
    if(flag('--help')){console.log('Dry run: --results results.json --through-day YYYY-MM-DD --out private-directory [--allow-current-day]\nApply: --apply manifest.json --expected-digest SHA256\nDB_HOST/DB_PORT/DB_USER/DB_PASSWORD/DB_NAME are read only from the environment. Never pass credentials as arguments.');return;}
    for(const key of ['DB_HOST','DB_USER','DB_PASSWORD','DB_NAME'])if(!process.env[key])throw new Error('Required database environment is missing');
    db=await mysql.createConnection({host:process.env.DB_HOST,port:Number(process.env.DB_PORT||3306),user:process.env.DB_USER,password:process.env.DB_PASSWORD,database:process.env.DB_NAME,dateStrings:true,supportBigNumbers:true,bigNumberStrings:true,connectTimeout:10000});
    await db.query('SET SESSION innodb_lock_wait_timeout=10');
    if(flag('--apply')){
      const path=value('--apply'), expected=value('--expected-digest');if(!path||!expected)throw new Error('Apply requires a manifest and its reviewed digest');
      const manifest=JSON.parse(readFileSync(path,'utf8'));if(digest(manifest)!==expected)throw new Error('Manifest digest differs from reviewed dry-run');
      const result=await applyRepair(db,manifest);console.log(JSON.stringify({mode:'apply',...result,summary:manifest.summary,afterHash:manifest.afterHash}));return;
    }
    const throughDay=value('--through-day'),resultsFile=value('--results'),out=value('--out'),today=new Date().toISOString().slice(0,10);
    if(!throughDay||!resultsFile||!out||throughDay>today||(!flag('--allow-current-day')&&throughDay===today))throw new Error('Dry-run needs results, UTC through-day and output directory; today requires --allow-current-day');
    const results=JSON.parse(readFileSync(resultsFile,'utf8'));
    await db.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');await db.query('START TRANSACTION READ ONLY');
    const before=await readSnapshot(db);await db.rollback();
    const manifest=planRepair(before,results,throughDay),directory=resolve(out);mkdirSync(directory,{mode:0o700,recursive:true});
    // Both files contain sensitive original addresses. Exclusive writes prevent replacing an earlier backup.
    writeFileSync(join(directory,'backup.json'),JSON.stringify(before),{mode:0o600,flag:'wx'});
    writeFileSync(join(directory,'manifest.json'),JSON.stringify(manifest),{mode:0o600,flag:'wx'});
    console.log(JSON.stringify({mode:'dry-run',manifest:join(directory,'manifest.json'),digest:digest(manifest),summary:manifest.summary,beforeHash:manifest.beforeHash,afterHash:manifest.afterHash}));
  }finally{if(db)await db.end();}
}
main().catch(error=>{const safe=['Snapshot changed; regenerate dry-run before applying','Scope already contains online geography; choose an earlier day','Post-write verification failed','Another repair is active','Run geography provenance migration first','Manifest digest differs from reviewed dry-run'];console.error(safe.includes(error?.message)?error.message:'Geography repair failed. No database or lookup details emitted; check arguments, schema and connectivity.');process.exitCode=1;});
