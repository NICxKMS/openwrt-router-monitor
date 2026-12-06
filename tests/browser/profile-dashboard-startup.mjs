// Local unauthenticated cold/warm startup; no page routing (which disables HTTP cache).
// Usage: node tests/browser/profile-dashboard-startup.mjs /absolute/comparison-dir
import {chromium} from '@playwright/test';
import {spawn} from 'node:child_process';
import {once} from 'node:events';
import {resolve,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {writeFile} from 'node:fs/promises';

if(!process.argv[2])throw Error('Specify measured fixture build directory');
const dir=resolve(process.argv[2]);
const serverPath=fileURLToPath(new URL('./production-fixture.mjs',import.meta.url));
const browser=await chromium.launch({
 executablePath:process.env.NICX_CHROMIUM_PATH||undefined,headless:true,
 // No non-loopback hostname can resolve in this isolated browser.
 args:['--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1, EXCLUDE localhost']
});
const result={browser:browser.version(),notes:'Local Chromium sign-in only, 3 fresh contexts per variant, cold then warm document reload. No actual authenticated requests or remote timing. CDP encodedDataLength includes protocol overhead; local server does not gzip.',variants:{}};
try{
 for(const variant of ['current','automatic']){
  const child=spawn(process.execPath,[serverPath,join(dir,variant),'0'],{stdio:['ignore','pipe','inherit']});
  try{
   const port=await new Promise((resolve,reject)=>{
    let output='';const timer=setTimeout(()=>reject(Error('Fixture startup timed out')),5000);
    child.once('error',e=>{clearTimeout(timer);reject(e);});
    child.once('exit',code=>{clearTimeout(timer);reject(Error('Fixture exited '+code));});
    child.stdout.on('data',data=>{output+=data;const match=output.match(/loopback port (\d+)/);if(match){clearTimeout(timer);resolve(Number(match[1]));}});
   });
   const origin='http://127.0.0.1:'+port;
   const trials=[];
   for(let i=0;i<3;i++){
    const context=await browser.newContext({viewport:{width:390,height:844}});
    try{
     const page=await context.newPage();
     const cdp=await context.newCDPSession(page);
     await cdp.send('Network.enable');
     const remote=[];
     let requests=new Map();
     page.on('request',r=>{if(new URL(r.url()).origin!==origin)remote.push(new URL(r.url()).origin);});
     cdp.on('Network.requestWillBeSent',({requestId,request})=>{if(request.url.startsWith(origin+'/'))requests.set(requestId,{path:new URL(request.url).pathname,encodedBytes:0,cached:false});});
     cdp.on('Network.requestServedFromCache',({requestId})=>{const r=requests.get(requestId);if(r)r.cached=true;});
     cdp.on('Network.responseReceived',({requestId,response})=>{const r=requests.get(requestId);if(r)r.cached||=response.fromDiskCache||response.fromPrefetchCache||false;});
     cdp.on('Network.loadingFinished',({requestId,encodedDataLength})=>{const r=requests.get(requestId);if(r)r.encodedBytes=encodedDataLength;});
     const samples=[];
     for(const phase of ['cold','warm']){
      requests=new Map();
      const start=performance.now();
      if(phase==='cold')await page.goto(origin);else await page.reload();
      await page.getByLabel('Email address').waitFor({state:'visible'});
      const readyMs=performance.now()-start;
      await page.waitForLoadState('load');
      const rows=[...requests.values()];
      samples.push({phase,readyMs:Math.round(readyMs*10)/10,requests:rows.length,cacheHits:rows.filter(r=>r.cached).length,encodedBytes:rows.reduce((sum,r)=>sum+r.encodedBytes,0),resources:rows});
     }
     if(remote.length)throw Error('Unexpected remote page requests in startup fixture');
     trials.push(samples);
    }finally{await context.close();}
   }
   result.variants[variant]=trials;
  }finally{if(child.exitCode===null){child.kill('SIGTERM');await once(child,'exit');}}
 }
}finally{await browser.close();}
await writeFile(join(dir,'startup-profile.json'),JSON.stringify(result,null,2)+'\n');
for(const [name,trials] of Object.entries(result.variants))console.log(name,trials.map(t=>t.map(({phase,readyMs,cacheHits,encodedBytes,requests})=>({phase,readyMs,cacheHits,encodedBytes,requests}))));
