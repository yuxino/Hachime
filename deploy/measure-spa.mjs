// Run inside a disposable, network-isolated Linux cgroup v2 container after setup.
// The load driver shares the service's limits. Numbers include both Node processes.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { get } from 'node:http';

export async function measure(origin, { adminToken, releaseToken }) {
  const read = file => readFileSync('/sys/fs/cgroup/' + file, 'utf8').trim();
  assert.equal(Number(read('memory.max')), 2 * 1024 ** 3);
  const [quota, period] = read('cpu.max').split(' ').map(Number);
  assert.equal(quota / period, 2);
  const usage = () => Number(read('cpu.stat').match(/usage_usec (\d+)/)[1]);
  const baseline = usage();
  const started = performance.now();
  const post = async (path, value, token=releaseToken) => {
    const result = await fetch(origin+'/api/v1/releases/'+path, {
      method:'POST', redirect:'error', signal:AbortSignal.timeout(5000),
      headers:{'Content-Type':'application/json', Authorization:'Bearer '+token},
      body:JSON.stringify(value),
    });
    assert.equal(result.status,200,path);
    return (await result.json()).data;
  };
  const route = (path, expected) => new Promise((resolve,reject) => {
    get(origin+path,{headers:{Host:'sora.localhost'},signal:AbortSignal.timeout(5000)},res=>{
      let text='';
      res.on('data', buf=>{text+=buf;});
      res.on('error',reject);
      res.on('end',()=>res.statusCode===200 && text.includes(expected) ? resolve() : reject(new Error('Unexpected page '+path)));
    }).on('error',reject);
  });
  let bytes=0, current;
  for(const version of [1,2]) {
    const files=[
      {path:'index.html',contentType:'text/html; charset=utf-8',text:'<!doctype html><html><body>sora-'+version+'<script src="/assets/app.js"></script></body></html>'},
      {path:'assets/app.js',contentType:'application/javascript',text:'window.version='+version+';/*'+'x'.repeat(128*1024)+'*/'},
    ];
    const {id}=await post('builds/reserve',{project:'sora',requestKey:'sample:sora:'+version});
    const {urls}=await post('builds/'+id+'/upload-urls',{files:files.map(({path,contentType})=>({path,contentType,cacheControl:'no-store'}))});
    for (const {path,text,contentType} of files) {
      const url=new URL(urls.find(item=>item.path===path).url);
      const result=await fetch(origin+url.pathname+url.search,{method:'PUT',body:text,headers:{'Content-Type':contentType},redirect:'error'});
      assert.equal(result.status,200);
      bytes+=Buffer.byteLength(text);
    }
    current=await post('builds/'+id+'/finalize',{buildInfo:{fileCount:2,deploySource:'cli'}});
    assert.equal(current.isCurrent,true);
    await route('/work/42','sora-'+version);
    await route('/assets/app.js','window.version='+version);
  }
  await Promise.all(Array.from({length:4},async()=>{
    for(let i=0;i<25;i++) await route('/work/42','sora-2');
  }));
  await post('projects/sora/builds/rollback-previous',{expectedCurrentBuildId:current.id},adminToken);
  await route('/work/42','sora-1');
  console.log('SPA sample', JSON.stringify({
    os:readFileSync('/etc/os-release','utf8').match(/PRETTY_NAME="(.+)"/)[1], node:process.version, arch:process.arch,
    cpuLimit:quota/period, memoryLimitBytes:Number(read('memory.max')), swapLimitBytes:read('memory.swap.max'),
    uploads:2, bytes, deepLinkRequests:103, assetRequests:2, concurrency:4, rollbacks:1,
    wallMs:Math.round(performance.now()-started), cpuMs:Math.round((usage()-baseline)/1000),
    peakCgroupBytesSinceBoot:Number(read('memory.peak')),
  }));
}
