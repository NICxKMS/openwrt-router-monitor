/* Matched production browser workload. All external endpoints are fixtures.
 * Measures local interaction time, response body bytes and request counts,
 * not real cloud egress. Run under exclusive tree/browser/build locks for final acceptance; preliminary current-only runs can use a hashed private build under shared tree and resource locks. */
const {chromium}=require('@playwright/test');
const fs=require('node:fs');
const path=require('node:path');
const http=require('node:http');
const assert=require('node:assert/strict');
const {gzipSync}=require('node:zlib');
const {performance}=require('node:perf_hooks');

const id='10000000-0000-4000-8000-000000000001',owner='00000000-0000-4000-8000-000000000001';
const stamp=new Date('2026-11-30T12:30:00Z');
const streamNames=['cpu','memory','traffic','pressure','temperature','connectivity','wifi','sqm','cake_tins','process_cpu','process_memory','conntrack','routing','services','hardware','filesystem','agent_health'];
const mime={'.js':'application/javascript','.css':'text/css','.html':'text/html','.svg':'image/svg+xml','.woff2':'font/woff2'};
const stats=values=>{const x=[...values].sort((a,b)=>a-b);return {n:x.length,median_ms:+x[Math.floor(x.length/2)].toFixed(2),p95_ms:+x[Math.ceil(x.length*.95)-1].toFixed(2)};};
async function serve(root){
 const files=new Map();
 const server=http.createServer((req,res)=>{
  const u=new URL(req.url,'http://localhost'),file=path.resolve(root,'.'+(u.pathname==='/'?'/index.html':u.pathname));
  if(!file.startsWith(root+path.sep)||!fs.existsSync(file)||!fs.statSync(file).isFile()){res.writeHead(404).end();return;}
  const body=fs.readFileSync(file);files.set(u.pathname,body.length);
  const encoded=process.env.NICX_VIEWER_GZIP==='1'&&/gzip/.test(req.headers['accept-encoding']??'')&&['.js','.css','.html','.svg'].includes(path.extname(file));
  res.writeHead(200,{'Content-Type':mime[path.extname(file)]||'application/octet-stream','Cache-Control':'public,max-age=3600',...(encoded?{'Content-Encoding':'gzip','Vary':'Accept-Encoding'}:{})});res.end(encoded?gzipSync(body,{level:6}):body);
 });
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 return {server,files,url:'http://127.0.0.1:'+server.address().port};
}
async function run(browser,root,product=null){
 const {server,files,url}=await serve(path.resolve(root));
 const context=await browser.newContext({viewport:product?.mobile?{width:390,height:844}:{width:1280,height:900},serviceWorkers:'block'});
 const page=await context.newPage(),errors=[],counts={};
 page.setDefaultTimeout(15000);
 let currentOverviewReads=0,legacyLiveReads=0;
 const user={id:owner,aud:'authenticated',role:'authenticated',email:'fixture@example.test',app_metadata:{provider:'email'},user_metadata:{},created_at:stamp.toISOString()};
 const token=['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',Buffer.from(JSON.stringify({sub:owner,role:'authenticated',iat:+stamp/1000,exp:+stamp/1000+86400})).toString('base64url'),'fixture-signature'].join('.');
 let revision=1;
 function record(name,data){
  const body=JSON.stringify(data),entry=counts[name]??={requests:0,json_bytes:0,gzip_bytes:0};
  entry.requests++;entry.json_bytes+=Buffer.byteLength(body);entry.gzip_bytes+=gzipSync(body,{level:6}).length;
  return body;
 }
 const readCount=name=>counts[name]?.requests??0;
 const response=async(name,route,data)=>route.fulfill({status:200,contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*'},body:record(name,data)});
 try{
  if(product){
   await page.addInitScript(()=>{
    const metrics={lcp:null,cls:0,shift_sum:0,shift_sources:[]};
    let sessionStart=0,lastShift=0,sessionScore=0;
    Object.defineProperty(window,'__fixtureVitals',{value:metrics});
    new PerformanceObserver(list=>{for(const e of list.getEntries())metrics.lcp=e.startTime;}).observe({type:'largest-contentful-paint',buffered:true});
    new PerformanceObserver(list=>{for(const e of list.getEntries())if(!e.hadRecentInput){
     if(!sessionScore||e.startTime-lastShift>=1000||e.startTime-sessionStart>=5000){sessionStart=e.startTime;sessionScore=0;}
     lastShift=e.startTime;sessionScore+=e.value;metrics.cls=Math.max(metrics.cls,sessionScore);metrics.shift_sum+=e.value;
     metrics.shift_sources.push({at:e.startTime,value:e.value,sources:e.sources.map(s=>({node:s.node?.nodeName+':'+(s.node?.className??''),before:{x:s.previousRect.x,y:s.previousRect.y,w:s.previousRect.width,h:s.previousRect.height},after:{x:s.currentRect.x,y:s.currentRect.y,w:s.currentRect.width,h:s.currentRect.height}}))});
    }}).observe({type:'layout-shift',buffered:true});
   });
   const session=await context.newCDPSession(page);
   await session.send('Network.enable');
   await session.send('Network.setCacheDisabled',{cacheDisabled:true});
   await session.send('Emulation.setCPUThrottlingRate',{rate:product.mobile?4:2});
   await session.send('Network.emulateNetworkConditions',{offline:false,latency:product.mobile?100:40,downloadThroughput:product.mobile?200000:1000000,uploadThroughput:100000});
  }
  page.on('pageerror',e=>errors.push(e.message));
  await page.route('**/*',async route=>{
   const u=new URL(route.request().url());
   if(u.origin===url)return route.continue();
   if(product&&u.origin==='https://fixture-api.example.test'&&u.pathname.endsWith('/monthly-usage')){
    const totals={rx_bytes_exact:'1000000000',tx_bytes_exact:'500000000',rx_possible_additional:null,tx_possible_additional:null,unallocated_all_retained:{rx_bytes:null,tx_bytes:null}};
    return response('billing',route,{mode:'billing_cycle',scope:'combined',start_date:'2026-11-08',end_date:'2026-12-08',start_at:'2026-11-08T00:00:00Z',end_at:'2026-12-08T00:00:00Z',previous_start_date:'2026-10-08',timezone:'UTC',billing_start_day:8,policy_revision:'1',current:totals,previous:totals});
   }
   if(u.origin!=='https://fixture.supabase.co')return route.abort();
   const p=u.pathname;
   if(p.endsWith('/token'))return response('auth',route,{access_token:token,refresh_token:'fixture-refresh-token',token_type:'bearer',expires_in:86400,user});
   if(p.endsWith('/user'))return response('auth',route,user);
   if(p.endsWith('/devices'))return response('devices',route,[{id,name:'V2 fixture router'}]);
   if(p.endsWith('/rpc/owner_overview')){
    currentOverviewReads++;
    assert.deepEqual(route.request().postDataJSON(),{p_device:id});
    const now=new Date(+stamp+(revision-1)*60000).toISOString(),producer='9007199254740993';
    const values={cpu:{cpu_pct:25+revision%20,load1:1.2},memory:{mem_total_kb:444272,mem_available_kb:150000},traffic:{rx_bytes_delta:'123456789',tx_bytes_delta:'123456'},temperature:{temp_c:45}};
    const selective={pressure:{psi_some_avg10:0,psi_full_avg10:null},connectivity:{ipv4_reachable:true,ipv4_latency_ms:22},sqm:{cake_peak_delay_ms:3,cake_avg_delay_ms:1},agent_health:{queue_allocated_kb:16,queue_record_count:0,queue_oldest_age_ms:null,adaptive_active:false,local_loss_count:0,skipped_slots:0,server_rejected_count:0}};
    const summary=Object.fromEntries(streamNames.map(stream=>[stream,{revision:String(revision),producer_key:producer,source_ms:revision*60000,interval_start_ms:revision*60000-10000,policy_revision:1,effective_at:now,status:1,clock_quality:2,values:values[stream]??null,selective:selective[stream]??null}]));
    const streams=Object.fromEntries(streamNames.map(stream=>[stream,{publish_ms:60000,sample_ms:10000,points:0}]));
    return response('live',route,{device_id:id,observed_at:now,heartbeat_ms:60000,live:{structure_revision:'1',active_producer_key:producer,last_active_receipt_at:now,registered_at:stamp.toISOString(),summary},cadence:{revision:1,streams},router_timezone:{zone:'UTC',producer_key:producer,source_ms:1000,effective_at:stamp.toISOString()},maintenance:{status:'current',last_run_at:now,gap_started_at:null,gap_detected_at:null}});
   }
   if(p.endsWith('/device_live')){
    legacyLiveReads++;
    const values={cpu:{cpu_pct:25+revision%20,load1:1.2},memory:{mem_total_kb:444272,mem_available_kb:150000},traffic:{rx_bytes_delta:'123456789',tx_bytes_delta:'123456'},temperature:{temp_c:45}};
    const summary=Object.fromEntries(streamNames.map(stream=>[stream,{revision:String(revision),source_ms:revision*60000,effective_at:stamp.toISOString(),status:1,clock_quality:2,values:values[stream]??null}]));
    return response('live',route,{structure_revision:1,last_active_receipt_at:stamp.toISOString(),summary});
   }
   if(p.endsWith('/rpc/raw_history')){
    const a=route.request().postDataJSON(),start=Date.parse(a.p_from);
    // 360 ten-second CPU observations, with exact provenance fields.
    const all=Array.from({length:360},(_,i)=>({producer_key:'1',seq:i+1,source_ms:10000*(i+1),interval_start_ms:10000*i,effective_at:new Date(start+i*10000).toISOString(),observed_at:new Date(start+i*10000).toISOString(),clock_quality:2,status:1,policy_revision:1,revision:'1',event:null,values:{cpu_pct:i%100,load1:(i%20)/10}}));
    return response('raw',route,{reset_required:false,revision:String(revision),retention_epoch:'0',stream:'cpu',from:a.p_from,to:a.p_to,has_more:false,rows:a.p_since?[]:all,cursor:null});
   }
   if(p.endsWith('/rpc/rollup_history')){
    const a=route.request().postDataJSON(),start=Date.parse(a.p_from);
    const rows=Array.from({length:48},(_,i)=>({bucket:new Date(start+i*3600000).toISOString(),bucket_end:new Date(start+(i+1)*3600000).toISOString(),mean:i%100,min:0,max:100,count:360,sample_count:360,valid_status_count:350,secondary_mean:1,secondary_count:360,cpu_interval_mean:i%100,cpu_window_ms:3600000}));
    return response('hour',route,{reset_required:false,revision:String(revision),retention_epoch:'0',generation:'1',rollup_epoch:'0',retention_floor:'2026-10-31T00:00:00Z',rows:a.p_since?[]:rows});
   }
   throw new Error('Unexpected fixture read '+p);
  });
  await page.routeWebSocket('wss://fixture.supabase.co/**',socket=>socket.close());
  await page.clock.install({time:stamp});
  // Keep the identical legacy Overview workload on both builds. Product Home has a different read budget.
  await page.goto(url+(product?'':'/#v2/Overview'));
  await page.getByLabel('Email address').fill('fixture@example.test');
  await page.getByLabel('Password',{exact:true}).fill('fixture-password');
  const login=performance.now();
  await page.getByRole('button',{name:/sign in/i}).click();
  if(product){
   const ready=product.candidate?page.getByRole('region',{name:'Current measurements',exact:true}):page.getByText('26%',{exact:true});
   await ready.waitFor();
   if(product.candidate)await page.getByRole('region',{name:'Current billing cycle'}).getByText('1.50 GB',{exact:true}).waitFor();
   // Authenticated cold navigation. Do not measure the login form as Home LCP.
   const before={live:readCount('live'),billing:readCount('billing'),devices:readCount('devices')};
   const started=performance.now();
   await page.reload({waitUntil:'domcontentloaded'});
   await ready.waitFor();
   if(product.candidate)await page.getByRole('region',{name:'Current billing cycle'}).getByText('1.50 GB',{exact:true}).waitFor();
   const ready_ms=performance.now()-started;
   await new Promise(resolve=>setTimeout(resolve,1000));
   const vitals=await page.evaluate(()=>window.__fixtureVitals);
   const reads=Object.fromEntries(Object.keys(before).map(k=>[k,readCount(k)-before[k]]));
   assert.equal(reads.live,1);assert.equal(reads.billing,product.candidate?1:0);assert.deepEqual(errors,[]);
   return {ready_ms:+ready_ms.toFixed(2),...vitals,reads,profile:product.mobile?'390px 4x CPU 1.6Mbps 100ms RTT':'1280px 2x CPU 8Mbps 40ms RTT'};
  }
  await page.getByText('26%',{exact:true}).waitFor();
  const overview_ms=performance.now()-login,initialFiles=[...files.keys()];
  const chartStart=performance.now();
  await page.evaluate(()=>{location.hash='#v2/History';});
  await page.getByRole('img',{name:'Historical % scatter chart'}).waitFor();
  await page.getByText('360 records on this page',{exact:false}).waitFor();
  const chart_ms=performance.now()-chartStart,chartFiles=[...files.keys()];
  assert.equal(await page.locator('svg[aria-label="Historical % scatter chart"] circle').count(),360);
  const before=readCount('raw'),durations=[];
  for(let i=0;i<30;i++){
   const t=performance.now(),secondary=i%2===0;
   await page.getByLabel('Chart metric').selectOption(secondary?'secondary':'primary');
   await page.getByRole('img',{name:secondary?'Historical load average scatter chart':'Historical % scatter chart'}).waitFor();
   durations.push(performance.now()-t);
  }
  assert.equal(readCount('raw'),before,'chart metric changes must not fetch');
  await page.getByLabel('Resolution').selectOption('hour');
  await page.getByText('48 records on this page',{exact:false}).waitFor();
  await page.evaluate(()=>{location.hash='#v2/Overview';});
  await page.getByText('26%',{exact:true}).waitFor();
  const beforePoll={devices:readCount('devices'),live:readCount('live')};
  for(let i=0;i<10;i++){
   revision++;
   await page.clock.fastForward(60000);
   await page.getByText((25+revision%20)+'%',{exact:true}).waitFor();
  }
  const poll={devices:readCount('devices')-beforePoll.devices,live:readCount('live')-beforePoll.live};
  assert.equal(poll.live,10);
  await page.getByRole('button',{name:'Pause auto-refresh'}).click();
  const paused=readCount('live'),pausedInventory=readCount('devices');
  await page.clock.fastForward(180000);
  assert.equal(readCount('live'),paused);
  assert.equal(readCount('devices'),pausedInventory);
  const manualLive=page.waitForResponse(r=>r.url().includes('/device_live')||r.url().includes('/rpc/owner_overview'));
  const manualInventory=page.waitForResponse(r=>r.url().includes('/devices'));
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await Promise.all([manualLive,manualInventory]);
  assert.equal(readCount('live'),paused+1);
  assert.equal(readCount('devices'),pausedInventory+1);
  assert.deepEqual(errors,[]);
  const assets=list=>list.reduce((n,f)=>n+(files.get(f)||0),0);
  return {overview_ms:+overview_ms.toFixed(2),chart_ms:+chart_ms.toFixed(2),metric_switch:stats(durations),metric_switch_samples:durations,overview_assets_raw_bytes:assets(initialFiles),overview_and_chart_assets_raw_bytes:assets(chartFiles),initial_files:initialFiles,chart_files:chartFiles,ten_visible_minutes:poll,overview_api:{current:currentOverviewReads,legacy:legacyLiveReads},responses:counts};
 }finally{await context.close();await new Promise(resolve=>server.close(resolve));}
}
(async()=>{
 const browser=await chromium.launch({headless:true,executablePath:process.env.NICX_CHROMIUM_PATH||undefined});
 try{
  const summary=rows=>({...rows[0],overview_ms:stats(rows.map(x=>x.overview_ms)).median_ms,chart_ms:stats(rows.map(x=>x.chart_ms)).median_ms,metric_switch:stats(rows.flatMap(x=>x.metric_switch_samples))});
  if(process.env.NICX_PRODUCT_VIEWER==='1'){
   assert.equal(process.argv[2],'--native-pair');
   const profiles={desktop:{baseline:[],candidate:[]},mobile:{baseline:[],candidate:[]}};
   for(const [profile,variants] of Object.entries(profiles))for(let i=0;i<5;i++)for(const variant of i%2?['candidate','baseline']:['baseline','candidate']){
    variants[variant].push(await run(browser,process.argv[variant==='baseline'?3:4],{candidate:variant==='candidate',mobile:profile==='mobile'}));
   }
   console.log(JSON.stringify({profiles,scope:'Five alternating authenticated cold reloads per variant/profile; synthetic only; CLS uses maximum session window, not field CLS. Static assets '+(process.env.NICX_VIEWER_GZIP==='1'?'gzip encoded':'uncompressed')+'.'}));
  }else if(process.argv[2]==='--single'){
   assert.ok(process.argv[3],'usage: --single <production dist>');
   const runs=[];
   for(let i=0;i<3;i++){
    const x=await run(browser,process.argv[3]);assert.equal(x.overview_api.legacy,0);assert.ok(x.overview_api.current>=12);
    assert.ok(x.ten_visible_minutes.devices<=1);runs.push(x);
   }
   console.log(JSON.stringify({candidate:summary(runs),runs,scope:'current production localhost, three independent synthetic 360-row runs; no matched baseline or real hosted/router measurement'}));
  }else{
   const current=process.argv[2]==='--native-pair',offset=current?3:2;
   assert.ok(process.argv[offset]&&process.argv[offset+1],'usage: [--native-pair] <baseline dist> <candidate dist>');
   const pairs={baseline:[],candidate:[]};
   for(let i=0;i<3;i++)for(const variant of i%2?['candidate','baseline']:['baseline','candidate']){
    pairs[variant].push(await run(browser,process.argv[offset+(variant==='baseline'?0:1)]));
   }
   if(current){for(const x of [...pairs.baseline,...pairs.candidate]){assert.equal(x.overview_api.legacy,0);assert.ok(x.overview_api.current>=12);assert.ok(x.ten_visible_minutes.devices<=1);}}
   else {for(const x of pairs.baseline)assert.equal(x.ten_visible_minutes.devices,10);for(const x of pairs.candidate)assert.ok(x.ten_visible_minutes.devices<=1);}
   console.log(JSON.stringify({baseline:summary(pairs.baseline),candidate:summary(pairs.candidate),pairs,scope:(current?'Current native owner overview on both sides; ':'Historical V2 comparison; ')+'production localhost, equivalent retained Overview/History routes (not default product Home), three matched alternating runs of synthetic 360-row history; body bytes only; no hosted or real-router evidence'}));
  }
 }finally{await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
