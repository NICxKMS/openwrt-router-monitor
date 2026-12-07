import {readFile} from 'node:fs/promises';
import {createHash} from 'node:crypto';
import {test,expect,type Page} from '@playwright/test';
import AxeBuilder from '@axe-core/playwright';

// All fixture network traffic is local or explicitly fulfilled by a page route.
// Unexpected remote HTTP requests never reach a hosted service.
test.beforeEach(async({context,baseURL})=>{
 const origin=new URL(baseURL!).origin;
 await context.route('**/*',route=>new URL(route.request().url()).origin===origin?route.continue():route.abort());
 await context.routeWebSocket('**/*',socket=>socket.close());
});

// Full-page evidence alone hides above-the-fold hierarchy and obscures fixed UI.
async function captureState(page:Page,name:string){
 if(process.env.NICX_SCREENSHOTS){
  // A capture filter changes evidence volume only, never executed assertions.
  if(process.env.NICX_CAPTURE_FILTER&&!new RegExp(process.env.NICX_CAPTURE_FILTER,'i').test(name))return;
  const file=process.env.NICX_SCREENSHOTS+'/'+test.info().project.name+'-'+name.toLowerCase().replace(/[^a-z0-9]+/g,'-').replace(/-$/,'');
  await page.screenshot({path:file+'.png',fullPage:true});
  if(process.env.NICX_VIEWPORT_SCREENSHOTS==='1')await page.screenshot({path:file+'-viewport.png'});
 }
}
async function auditTheme(page:Page,name:string){
 await captureState(page,name);
 const result=await new AxeBuilder({page}).withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']).analyze();
 expect.soft(result.violations.map(v=>({id:v.id,nodes:v.nodes.map(n=>({target:n.target,summary:n.failureSummary}))})),name+' accessibility').toEqual([]);
 expect.soft(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),name+' horizontal overflow').toBe(true);
 const scope=await page.locator('.v2-workspace').count()?'.v2-workspace':'main';
 const tiny=await page.locator(['button:not(:disabled)','select:not(:disabled)','input:not(:disabled):not([type=hidden])','textarea:not(:disabled)','summary'].map(selector=>scope+' '+selector).join(',')).evaluateAll(els=>els.filter(e=>{
 // Closed native disclosures can retain nonzero layout rectangles in Chromium.
 // Their body is not an interactive target; its summary still is.
 for(let n=e.parentElement;n;n=n.parentElement){
  if(n instanceof HTMLDetailsElement&&!n.open&&!n.querySelector(':scope > summary')?.contains(e))return false;
 }
 const r=e.getBoundingClientRect();return r.width>0&&r.height>0&&(r.width<24||r.height<24);
}).map(e=>({label:e.textContent,tag:e.tagName,width:e.getBoundingClientRect().width,height:e.getBoundingClientRect().height})));
 expect.soft(tiny,name+' undersized targets').toEqual([]);
 if(process.env.NICX_PROFILE==='1'){
  const plots=await page.locator('.analytics-plot svg.monitor-history-plot').evaluateAll(svgs=>svgs.map(svg=>{
   const b=svg.getBoundingClientRect();
   const labels=Array.from(svg.querySelectorAll('text.monitor-axis-label,text.monitor-axis-unit')).map(e=>{
    const r=e.getBoundingClientRect();
    return {text:e.textContent,x:r.x-b.x,y:r.y-b.y,width:r.width,height:r.height};
   }).filter(r=>r.width>0&&r.height>0);
   const clipped=labels.filter(r=>r.x< -1||r.y< -1||r.x+r.width>b.width+1||r.y+r.height>b.height+1);
   const overlaps=[];
   for(let i=0;i<labels.length;i++)for(let j=i+1;j<labels.length;j++){
    const a=labels[i],c=labels[j];
    if(Math.min(a.x+a.width,c.x+c.width)-Math.max(a.x,c.x)>1&&Math.min(a.y+a.height,c.y+c.height)-Math.max(a.y,c.y)>1)overlaps.push([a.text,c.text]);
   }
   return {name:svg.getAttribute('aria-label'),width:b.width,height:b.height,labels,clipped,overlaps};
  }));
  if(plots.length)console.log('Axis geometry '+JSON.stringify({viewport:page.viewportSize()?.width,state:name,plots}));
 }

}
// Secondary workspace actions now live behind a native disclosure. Keep all
// interactions as real clicks and restore the closed state for visual evidence.
async function setPreferences(page:Page,open:boolean){
 const details=page.locator('details.ops-preferences');
 await expect(details).toHaveCount(1);
 if((await details.getAttribute('open')!==null)!==open){
  await details.locator(':scope > summary').click();
  await expect(details).toHaveJSProperty('open',open);
 }
}
async function switchTheme(page:Page,theme:'light'|'dark'){
 await setPreferences(page,true);
 await page.getByRole('button',{name:'Switch to '+theme+' theme'}).click();
 await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
 await setPreferences(page,false);
}
async function audit(page:Page,name:string){
 await setPreferences(page,false);
 await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
 await auditTheme(page,name+' (dark)');
 await switchTheme(page,'light');
 await expect(page.locator('html')).toHaveAttribute('data-theme','light');
 await auditTheme(page,name+' (light)');
 await switchTheme(page,'dark');
 await expect(page.locator('html')).toHaveAttribute('data-theme','dark');
}

// A saved theme must apply before the authenticated workspace mounts. An
// unsuccessful sign-in must not retain the entered password or open telemetry.
for(const theme of ['dark','light'] as const){
 test('Sign-in preserves '+theme+' preference and safely reports rejection',async({page})=>{
  let tokenRequests=0;
  await page.addInitScript(value=>localStorage.setItem('nicx-v2:theme',JSON.stringify(value)),theme);
  await page.route('https://fixture.supabase.co/**',async route=>{
   const path=new URL(route.request().url()).pathname;
   expect(path).toBe('/auth/v1/token');
   tokenRequests++;
   await route.fulfill({status:400,contentType:'application/json',body:JSON.stringify({message:'Fixture sign-in refused',error_code:'invalid_credentials'})});
  });
  const documentResponse=await page.goto('/');
  if(process.env.NICX_PROFILE==='1'){
   const headers=documentResponse!.headers();
   expect(headers['cache-control']).toBe('no-cache');
   expect(headers['content-security-policy']).toContain("script-src 'self'");
   expect(headers['content-security-policy']).toContain("font-src 'self'");
   const manifest=JSON.parse(await readFile('apps/dashboard/dist/.vite/manifest.json','utf8'));
   const entry=Object.values(manifest).find((value:any)=>value.isEntry) as {file:string}|undefined;
   expect(entry).toBeDefined();
   const asset=await page.request.head('/'+entry!.file);
   expect(asset.headers()['cache-control']).toBe('public, max-age=31536000, immutable');
   const themeScript=await page.request.head('/theme.js');
   if(themeScript.ok())expect(themeScript.headers()['cache-control']).toBe('no-cache');
  }
  await expect(page.getByLabel('Email address')).toBeVisible();
  await expect.soft(page.locator('html')).toHaveAttribute('data-theme',theme,{timeout:1500});
  await auditTheme(page,'Sign-in '+theme);
  await page.getByLabel('Email address').fill('fixture@example.test');
  const password=page.getByLabel('Password',{exact:true});
  await password.fill('fixture-password');
  await expect(password).toHaveAttribute('type','password');
  await page.getByRole('button',{name:'Show password',exact:true}).click();
  await expect(password).toHaveAttribute('type','text');
  await page.getByRole('button',{name:'Hide password',exact:true}).click();
  await expect(password).toHaveAttribute('type','password');
  await page.getByRole('button',{name:/sign in/i}).click();
  await expect(page.getByText('Fixture sign-in refused',{exact:true}).first()).toBeVisible();
  await expect(password).toHaveValue('');
  await expect(password).toHaveAttribute('type','password');
  await expect(page.getByRole('region',{name:'Home section',exact:true})).toHaveCount(0);
  expect(tokenRequests).toBe(1);
  await auditTheme(page,'Sign-in rejected '+theme);
 });
}

// A stored theme must reach the visible fallback before React can mount.
for(const theme of ['light','dark'] as const)test('Production bootstrap honors the stored '+theme+' theme before the entry bundle executes',async({page})=>{
 test.skip(process.env.NICX_PROFILE!=='1','Requires production headers and emitted assets');
 const manifest=JSON.parse(await readFile('apps/dashboard/dist/.vite/manifest.json','utf8'));
 const entry=Object.values(manifest).find((value:any)=>value.isEntry) as {file:string}|undefined;
 expect(entry).toBeDefined();
  await page.addInitScript(value=>localStorage.setItem('nicx-v2:theme',JSON.stringify(value)),theme);
  // Abort only the fixture's own entry module; no real service is involved.
  await page.route('/'+entry!.file,route=>route.abort());
  const response=await page.goto('/');
  expect(response!.headers()['content-security-policy']).toContain("script-src 'self'");
  await expect(page.locator('html')).toHaveAttribute('data-theme',theme);
  await expect(page.locator('meta[name="theme-color"]')).toHaveAttribute('content',await page.locator('meta[name="theme-color"]').getAttribute('data-'+theme)??'');
  await expect(page.locator('.boot-message')).toBeVisible();
  await expect(page.getByLabel('Email address')).toHaveCount(0);
  await captureState(page,'Boot without entry bundle '+theme);
  await page.unroute('/'+entry!.file);
});

// Exercise retained V2 bookmarks as well as the new product navigation.
async function navigatePrimary(page:Page,name:string){
 const nav=page.getByRole('navigation',{name:'V2 workspace sections'});
 const button=nav.getByRole('button',{name,exact:true});
 if(!await button.isVisible()){
  await nav.locator('.ops-secondary-nav > summary').click();
  await expect(button).toBeVisible();
 }
 await button.click();
}
async function editDisplayTimezone(page:Page){
 await setPreferences(page,true);
 await page.getByRole('button',{name:'Edit display timezone',exact:true}).click();
 await expect(page.getByLabel('Display timezone (IANA)')).toBeVisible();
}
// Wide reported matrices must remain native tables with a readable local
// scroll area. The all-missing fixture distinguishes unavailable from zero.
async function verifyInterruptMatrix(page:Page,context:string,exactCounter:string){
 await expect(page.getByText('IRQ window: Not reported; 0 omitted and 0 invalid rows.',{exact:true})).toBeVisible();
 const disclosure=page.getByText('Exact interrupt interval rows',{exact:true});
 await expect(disclosure).toBeVisible();
 await expect(disclosure.locator('..')).toHaveJSProperty('open',false);
 await disclosure.click();
 const interval=page.getByRole('table',{name:'Network interrupt interval counts',exact:true});
 await expect(interval).toBeVisible();
 await expect(interval.getByRole('row')).toHaveCount(25);
 await expect(interval.getByRole('columnheader')).toHaveCount(10);
 await expect(interval.getByRole('columnheader',{name:'CPU 7',exact:true})).toBeVisible();
 await expect(interval.getByRole('cell',{name:'Not reported',exact:true})).toHaveCount(192);
 const cumulative=page.getByText('Cumulative interrupt counters (exact)',{exact:true});
 await cumulative.click();
 const exact=page.getByRole('table',{name:'Cumulative interrupt counts',exact:true});
 await expect(exact).toBeVisible();
 await expect(exact.getByRole('row')).toHaveCount(25);
 await expect(exact.getByRole('cell',{name:exactCounter,exact:true})).toHaveCount(192);
 const results=[];
 for(const [name,table] of [['interval',interval],['cumulative',exact]] as const){
  const geometry=await table.evaluate(e=>{
   const region=e.parentElement!;
   const headers=[...e.querySelectorAll('thead th')].map(th=>({text:th.textContent,width:th.getBoundingClientRect().width}));
   const cells=[...e.querySelectorAll('tbody td')].slice(0,9).map(cell=>{const range=document.createRange();range.selectNodeContents(cell);return {text:cell.textContent,rects:range.getClientRects().length}});
   return {viewport:innerWidth,documentWidth:document.documentElement.scrollWidth,clientWidth:region.clientWidth,scrollWidth:region.scrollWidth,headers,cells};
  });
  expect.soft(geometry.documentWidth,context+' '+name+' document overflow').toBeLessThanOrEqual(geometry.viewport+1);
  expect.soft(Math.min(...geometry.headers.map(h=>h.width)),context+' '+name+' minimum column width').toBeGreaterThanOrEqual(64);
  expect.soft(geometry.cells.slice(1).every(c=>c.rects<=2),context+' '+name+' readable values').toBe(true);
  if(geometry.viewport<=390)expect.soft(geometry.scrollWidth,context+' '+name+' local scroll').toBeGreaterThan(geometry.clientWidth);
  results.push({name,...geometry});
 }
 console.log('Interrupt matrix geometry '+JSON.stringify({context,results}));
 await cumulative.click();
}
async function verifyNarrowTaskNav(page:Page,name:string){
 const width=page.viewportSize()?.width??0;
 if(width>390)return;
 const nav=page.getByRole('navigation',{name:name+' views',exact:true});
 await expect(nav).toBeVisible();
 const results=[];
 for(const enlarged of [false,true]){
  const style=enlarged?await page.addStyleTag({content:'html{font-size:200% !important}'}):null;
  try{
   const geometry=await nav.evaluate(e=>{
    const b=e.getBoundingClientRect();
    const buttons=[...e.querySelectorAll('button')].map(button=>{
     const r=button.getBoundingClientRect(),range=document.createRange();
     range.selectNodeContents(button);
     const clipped=[...range.getClientRects()].some(t=>t.left<r.left-1||t.right>r.right+1||t.top<r.top-1||t.bottom>r.bottom+1);
     return {label:button.textContent,width:r.width,height:r.height,top:r.top,clipped};
    });
    return {viewport:innerWidth,rootFontPx:parseFloat(getComputedStyle(document.documentElement).fontSize),documentWidth:document.documentElement.scrollWidth,width:b.width,height:b.height,display:getComputedStyle(e).display,buttons,rows:new Set(buttons.map(b=>Math.round(b.top))).size};
   });
   expect(geometry.buttons.every(b=>!b.clipped),name+' label containment').toBe(true);
   expect(Math.min(...geometry.buttons.map(b=>b.height))).toBeGreaterThanOrEqual(44);
   if(!enlarged&&name==='Activity'&&width===390)expect(geometry.rows).toBe(1);
   if(enlarged&&name!=='Activity'&&name!=='Usage'){expect(geometry.rootFontPx).toBeGreaterThanOrEqual(results[0].rootFontPx*1.9);expect(geometry.rows).toBe(4);}
   results.push({enlarged,...geometry});
  }finally{if(style)await style.evaluate(e=>e.remove());}
 }
 console.log('Task nav text geometry '+JSON.stringify({name,results}));
}
async function openLegacyView(page:Page,section:string){
 await page.evaluate(value=>{location.hash='#v2/'+value;},section);
 await expect(page.getByRole('region',{name:section+' section',exact:true})).toBeVisible();
}

test('V2 owner workspace keeps data and controls separate from V1',async({page,baseURL})=>{
 test.setTimeout(process.env.NICX_VIEWPORT_SCREENSHOTS==='1'?300000:180000);
 const owner='00000000-0000-4000-8000-000000000001',device='10000000-0000-4000-8000-000000000001',diag='20000000-0000-4000-8000-000000000001';
 const now=new Date().toISOString();
 const diagComplete='20000000-0000-4000-8000-000000000002',diagPackages='20000000-0000-4000-8000-000000000003';
 const packageSnapshot={status:'observed_partial',started_uptime_s:10,finished_uptime_s:11,rows:[{name:'apk-tools',version:'3.0.1-r1'},{name:'busybox',version:'1:1.37.0-r2'}],total_rows:3};
 let packageResultReads=0;let productFixture=false,realisticHome=false;
 const bootA='30000000-0000-4000-8000-000000000001',bootB='40000000-0000-4000-8000-000000000002';
 const producerA='9007199254740993',producerB='9007199254740994';
 let erased=false,eraseAttempts:unknown[]=[];
 const otherDevice='10000000-0000-4000-8000-000000000099';let showOther=false;
 let exportReads=0;let routerName='V2 fixture router';const clientId='a'.repeat(32);let clientName:string|null='Fixture phone';let clientLabelWrites=0;
 const eraseChallenge='50000000-0000-4000-8000-000000000003';
 let compareReads=0,snapshotReads=0,inventoryReads=0,compareEpoch='7',expireComparison=false;
 const maxCounter='18446744073709551615';
 const queueIdentity={interface:'wan',kind:'cake',handle:'1:',attachment:'root'};
 const queueValue={bytes:maxCounter,bandwidth_bps:30000000,rate_mode:'limited',capacity_estimate_bps:32000000,max_tin_avg_delay_ms:null,max_tin_peak_delay_ms:0};
 const queueDetail={qdiscs:[{...queueIdentity,...queueValue,packets:'1',drops:null,overlimits:null,requeues:null,backlog_bytes:null,backlog_packets:null,ecn_marks:null}],qdisc_status:'observed',qdisc_uptime_s:10};
 let selectedReads=0;
 const hardwareDetail={hardware:{irq_rows:Array.from({length:24},(_,i)=>({irq:100+i,action:'DP_EXT_IRQ',counts:Array(8).fill(maxCounter),delta:Array(8).fill(null)})),irq_omitted:0,irq_invalid:0,irq_cpu_count:8,irq_window_s:null,irq_cpu_ids:[0,1,2,3,4,5,6,7]},conntrack_events:null,hardware_uptime_s:10};
 const health={coverage:{version:1,streams:{traffic:[2,1,3,0,4,1]}},local_loss_count:5,skipped_slots:2,server_rejected_count:4,reader_dropped_occurrences:null,uncertain_slow_streams:['wifi','hardware'],queue_allocated_kb:16,adaptive_active:0,source_uptime_s:10};
 const user={id:owner,aud:'authenticated',role:'authenticated',email:'fixture@example.test',app_metadata:{provider:'email'},user_metadata:{},created_at:now};
 const token=['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',Buffer.from(JSON.stringify({sub:owner,role:'authenticated',exp:Math.floor(Date.now()/1000)+3600,iat:Math.floor(Date.now()/1000)})).toString('base64url'),'fixture-signature'].join('.');
 const ruleOne='60000000-0000-4000-8000-000000000001',ruleTwo='60000000-0000-4000-8000-000000000002',quotaIncident='70000000-0000-4000-8000-000000000001';
 const alertBase={metric:'mem_available_kb',enabled:true,operator:'lt',threshold:32000,hysteresis:1000,duration_s:86400,max_gap_s:10800,cooldown_s:604800};
 let alertRules=[{...alertBase,device_id:device,rule_id:ruleOne,default_rule:true},{...alertBase,device_id:device,threshold:16000,rule_id:ruleTwo,default_rule:false}];
 const incidentBase={device_id:device,rule_id:null,billing_scope:null,event_boot_id:null,event_time_quality:null,quota_cycle_start:null,quota_cycle_end:null,quota_policy_revision:null,quota_lower_bound_bytes:null,quota_limit_bytes:null,opened_at:now,resolved_at:null,acknowledged_at:null,value:null};
 let alertIncidents=[{...incidentBase,id:quotaIncident,metric:'billing_quota',billing_scope:'uplink:'+'a'.repeat(32),quota_cycle_start:'2026-11-08T00:00:00Z',quota_cycle_end:'2026-12-08T00:00:00Z',quota_policy_revision:'9007199254740993',quota_lower_bound_bytes:'18446744073709551616',quota_limit_bytes:'18446744073709551615'},{...incidentBase,id:'70000000-0000-4000-8000-000000000002',metric:'oom',event_boot_id:bootB,event_time_quality:'receipt_inferred',resolved_at:now}];
 const closedId=(i:number)=>'70000000-0000-4000-8000-'+String(1000+i).padStart(12,'0');
 const closedRows=Array.from({length:101},(_,i)=>({...incidentBase,id:closedId(i),metric:'cpu',
   opened_at:new Date(Date.parse(now)-(102-i)*60000).toISOString(),
   resolved_at:new Date(Date.parse(now)-(101-i)*60000).toISOString()}));
 const ruleWrites:any[]=[];let ambiguousRule=true;
 const archiveId='80000000-0000-4000-8000-000000000001',sourceId=device;
 const encode=(v:unknown)=>{const content=JSON.stringify(v)+'\n';return {content,bytes:Buffer.byteLength(content),sha256:createHash('sha256').update(content).digest('hex')};};
 const archiveRow={day:'2026-11-30',interface_name:'eth0',role:'wan',rx_bytes:'9007199254740993',tx_bytes:'123.25',coverage_s:null};
 const importedAt='2026-11-30T12:34:56.123456+00:00';
 const originalCommon={boot_id:bootA,seq:1,observed_at:null,received_at:importedAt,uptime_s:1,cpu_pct:0,load1:null,mem_total_kb:1,mem_available_kb:0,temp_c:null,rx_bytes_delta:0,tx_bytes_delta:null,elapsed_s:1,detail:{cpu:{cores:{cpu0:0}}},interfaces:[]};
 const importedRecords={
  raw_samples:{...originalCommon,effective_at:importedAt,mem_free_kb:0,cached_kb:null,slab_kb:null,sreclaimable_kb:null,sunreclaim_kb:null},
  rollups:{resolution_s:60,bucket:importedAt,sample_count:1,cpu_min:0,cpu_max:0,cpu_sum:0,cpu_count:1,mem_available_min:0,mem_available_max:0,mem_available_sum:0,mem_available_count:1,temp_min:null,temp_max:null,temp_sum:null,temp_count:0,rx_bytes:0,tx_bytes:null,coverage_s:1,rx_delta_count:1,tx_delta_count:null},
  logs:{id:diag,boot_id:bootA,seq:1,observed_at:null,received_at:importedAt,uptime_s:1,severity:5,service:'fixture',message:'sanitized log',count:1,first_at:null,last_at:null},
  boots:{boot_id:bootA,first_seen_at:importedAt,last_seen_at:importedAt,inventory:{model:'fixture'},discarded_through_seq:-1,discarded_log_through_seq:-1,uptime_origin_at:null},
  latest:originalCommon,
  diagnostic_observations:{id:diag,boot_id:bootA,created_at:importedAt,payload:{fixture:true}},
 };
 const importedPages=Object.entries(importedRecords).map(([section,value])=>({section,record:JSON.stringify(value).replace('"seq":1','"seq":9007199254740993').replace('"rx_bytes":0','"rx_bytes":12345678901234567890.125')}));
 const pages=[
  ['daily',0,[archiveRow]],['daily',1,[{...archiveRow,day:'2026-12-01',rx_bytes:null,tx_bytes:'0'}]],
  ['historical_imports',0,[{...archiveRow,cutover_at:'2026-12-01 00:00:00.123456+00',recovered_rx_bytes:'9007199254741016',recovered_tx_bytes:'23.25',rx_adjustment:'-23',tx_adjustment:'100.00'}]],
  ['diagnostics',0,[{id:diag,boot_id:bootA,created_at:'2026-11-30 00:00:00+00',object:{state:'verified_private_copy',bytes:128,sha256:'a'.repeat(64)}}]]
  ,...importedPages.map(({section,record})=>[section,0,[{at:importedAt,record}]])
 ].map(([section,index,rows])=>({section,index,...encode({archive_id:archiveId,section,page:index,rows})}));
 const desc=(section:string)=>{const list=pages.filter(x=>x.section===section);return {state:'present',rows:list.length,pages:list.map(x=>({page:x.index,rows:1,bytes:x.bytes,sha256:x.sha256}))};};
 const archiveManifest=encode({version:2,archive_id:archiveId,owner_id:owner,device_id:sourceId,frozen_at:'2026-12-02T08:23:28.797313+00:00',source_lineage:'effective_zone_history_asof_day31',billing_timezone:'Asia/Kolkata',billing_day:8,billing_source_policy:{lineage:'effective_zone_history_asof_day31',raw_day:'8',raw_zone:'Asia/Kolkata'},precision:'original_v1_rows_separate_from_v2_no_automatic_sum',sections:{daily:desc('daily'),buckets:desc('buckets'),historical_imports:desc('historical_imports'),diagnostics:desc('diagnostics'),...Object.fromEntries(importedPages.map(({section})=>[section,desc(section)]))}});
 const archiveBinding={archive_id:archiveId,v2_device_id:device,manifest_sha256:archiveManifest.sha256,manifest_bytes:archiveManifest.bytes};
 let archiveReads=0,archiveMode:'ok'|'corrupt'|'forbidden'|'changed'='ok';

 const paths:string[]=[];const errors:string[]=[];let historyReads=0;let usageReads=0;let catalogReads=0;const opaqueScope='uplink:'+'a'.repeat(32),retainedScope='uplink:'+'b'.repeat(32);let dailyReads=0;let searchFixture=false;let cancelled=false;let settingsWrites=0;let deltaReads=0;let rollupFullReads=0,rollupDeltaReads=0,historyEpoch="0",rollupEpoch="0",historyDeleted=false;let structureRevision=1;let stateRevision=2;let structureZone="Asia/Kolkata";let structureProducer=producerB;let structureBytes=0;let failStructure=false;let credentialRevision=1;const rotationBodies:unknown[]=[];let capacityAvailable=false;let releaseRotation:()=>void=()=>{};const rotationHeld=new Promise<void>(r=>{releaseRotation=r;});const successorBodies:{expected_revision:string;successor_id:string;credential_hash:string}[]=[];
 const modules:string[]=[];
 page.on('request',r=>{const url=new URL(r.url());if(url.origin===new URL(baseURL!).origin)modules.push(url.pathname);});
 const manifest:Record<string,{file:string}>|null=process.env.NICX_PROFILE==='1'?JSON.parse(await readFile('apps/dashboard/dist/.vite/manifest.json','utf8')):null;
 const loaded=(name:string)=>manifest?Object.entries(manifest).some(([source,entry])=>source.endsWith('/'+name+'.tsx')&&modules.includes('/'+entry.file)):modules.some(p=>p.endsWith('/'+name+'.tsx'));
 if(manifest){expect(Object.keys(manifest).some(p=>p.endsWith('/V2Workspace.tsx'))).toBe(true);expect(Object.keys(manifest).some(p=>p.endsWith('/AuthenticatedWorkspace.tsx'))).toBe(false);}

 page.on('pageerror',e=>errors.push(e.message));
 await page.route('https://fixture.supabase.co/**',async route=>{
  const r=route.request(),path=new URL(r.url()).pathname;
  let data:unknown=[];
  if(path.includes('/auth/v1/token'))data={access_token:token,refresh_token:'fixture-refresh-token',token_type:'bearer',expires_in:3600,user};
  else if(path.includes('/auth/v1/user'))data=user;
  else if(path.includes('/rest/v1/')){
   paths.push(path);
   expect(r.headers()[r.method()==='POST'?'content-profile':'accept-profile']).toBe('monitor_v2');
   if(path.endsWith('/devices')){const p=new URL(r.url()).searchParams;data=p.get('id')?(erased?null:{id:device}):erased?[]:[{id:device,name:routerName},...(showOther?[{id:otherDevice,name:'Other fixture router'}]:[])];}
   else if(path.endsWith('/client_names')){
    const params=new URL(r.url()).searchParams;
    expect(params.get('device_id')).toBe('eq.'+device);
    expect(params.get('select')).toBe('device_id,client_id,name');
    data=clientName===null?[]:[{device_id:device,client_id:clientId,name:clientName}];
   }
   else if(path.endsWith('/device_live')){
    const params=new URL(r.url()).searchParams;
    if(params.get('select')==='device_id,commit_revision::text,retention_epoch::text'){
     expect(params.get('device_id')).toBe('eq.'+device);
     snapshotReads++;
     data={device_id:device,commit_revision:'9007199254740995',retention_epoch:compareEpoch};
     if(expireComparison){compareEpoch='8';expireComparison=false;}
    }else throw new Error('Unexpected device_live read');
   }
   else if(path.endsWith('/rpc/owner_overview')){
    const requested=r.postDataJSON().p_device;expect([device,...(showOther?[otherDevice]:[])]).toContain(requested);
    data={device_id:requested,observed_at:now,heartbeat_ms:60000,router_timezone:structureZone&&structureProducer===producerB?{zone:structureZone,producer_key:producerB,source_ms:10000,effective_at:now}:null,live:{structure_revision:String(structureRevision),active_producer_key:producerB,last_active_receipt_at:now,registered_at:now,summary:{cpu:{revision:'2',producer_key:producerB,source_ms:10000,effective_at:now,status:1,clock_quality:2,policy_revision:1,values:{cpu_pct:25+stateRevision-2,load1:1}},memory:{revision:'2',producer_key:producerB,source_ms:10000,effective_at:now,status:2,clock_quality:2,policy_revision:2,values:{mem_total_kb:100,mem_available_kb:100}},
    traffic:{revision:'2',producer_key:producerB,source_ms:10000,effective_at:now,status:1,clock_quality:2,values:{rx_bytes_delta:maxCounter,tx_bytes_delta:'0'},interval_start_ms:9000,policy_revision:1},
    pressure:{revision:'2',producer_key:producerB,source_ms:10000,effective_at:new Date(Date.parse(now)-241000).toISOString(),status:1,clock_quality:2,values:null,policy_revision:1,selective:{psi_some_avg10:0,psi_full_avg10:null}},
    wifi:{revision:'2',producer_key:producerA,source_ms:10000,effective_at:now,status:2,clock_quality:1,values:null},
    sqm:{revision:'2',producer_key:producerB,source_ms:10000,effective_at:now,status:4,clock_quality:2,values:null},
    connectivity:{revision:'2',producer_key:producerB,source_ms:10000,effective_at:now,status:3,clock_quality:2,values:null},
    temperature:{revision:'2',producer_key:producerB,source_ms:10000,effective_at:now,status:5,clock_quality:2,values:null},
    agent_health:{revision:'2',producer_key:producerB,source_ms:10000,effective_at:now,status:2,clock_quality:1,values:null,selective:{queue_record_count:3,queue_oldest_age_ms:123000,queue_allocated_kb:64,adaptive_active:true,local_loss_count:0,skipped_slots:null,server_rejected_count:0}}}},cadence:{revision:1,streams:{cpu:{publish_ms:60000,sample_ms:10000,points:6},memory:{publish_ms:60000,sample_ms:10000,points:0},traffic:{publish_ms:60000,sample_ms:10000,points:6},pressure:{publish_ms:120000,sample_ms:60000,points:0},wifi:{publish_ms:300000,sample_ms:60000,points:0},sqm:{publish_ms:300000,sample_ms:60000,points:0},connectivity:{publish_ms:120000,sample_ms:60000,points:0},temperature:{publish_ms:60000,sample_ms:10000,points:0},filesystem:{publish_ms:300000,sample_ms:60000,points:0},agent_health:{publish_ms:120000,sample_ms:60000,points:2}}},maintenance:{status:'delayed',last_run_at:new Date(Date.parse(now)-360000).toISOString(),gap_started_at:null,gap_detected_at:null}};
    if(realisticHome){
     const summary=(data as any).live.summary;
     Object.assign(summary.traffic,{revision:'3',source_ms:20000,interval_start_ms:10000,values:{rx_bytes_delta:'100000000',tx_bytes_delta:'12500000'}});
     Object.assign(summary.memory,{status:1,policy_revision:1,values:{mem_total_kb:444272,mem_available_kb:144192}});
     Object.assign(summary.temperature,{status:1,values:{temp_c:54}});
    }
    if(productFixture){
     const live=(data as any).live,base=live.summary.cpu;
     Object.assign(live.summary,{wifi:{...base,values:null},process_memory:{...base,values:null},process_cpu:{...base,values:null},hardware:{...base,values:null},filesystem:{...base,values:null},routing:{...base,values:null},conntrack:{...base,values:null},services:{...base,values:null},cake_tins:{...base,values:null},sqm:{...base,values:null},connectivity:{...base,values:null,selective:{ipv4_reachable:true,ipv4_latency_ms:22}}});
    }
   }
   else if(path.endsWith('/structural_versions')){
    const p=new URL(r.url()).searchParams;
    expect(p.get('device_id')).toBe('eq.'+device);expect(p.get('kind')).toBe('eq.inventory');expect(p.get('limit')).toBe('31');
    inventoryReads++;
    data=[{device_id:device,boot_id:bootB,version:'fixture-v2',revision:'r2',kernel:'6.18',agent_version:'2',source_commit:null},{device_id:device,boot_id:bootA,version:'fixture-v1',revision:'r1',kernel:'6.18',agent_version:'2',source_commit:null}];
   }
   else if(path.endsWith('/producers')){
    const p=new URL(r.url()).searchParams;
    expect(p.get('device_id')).toBe('eq.'+device);expect(p.get('select')).toBe('device_id,boot_id,id::text');expect(p.get('limit')).toBe('65');
    data=[{device_id:device,boot_id:p.get('boot_id')!.slice(3),id:p.get('boot_id')==='eq.'+bootA?producerA:producerB}];
   }
   else if(path.endsWith('/observations')){
    const p=new URL(r.url()).searchParams;compareReads++;
    const left=p.get('producer_key')==='in.('+producerA+')',right=p.get('producer_key')==='in.('+producerB+')';
    expect(left||right).toBe(true);expect(p.get('receipt_key')).toBe('lte.9007199254740995');expect(p.get('source_ms')).toBe('gte.300000');expect(p.getAll('source_ms')).toContain('lt.3600000');expect(p.get('limit')).toBe('501');expect(p.get('stream_id')).toBe('eq.1');
    data=[{producer_key:left?producerA:producerB,seq:1,source_ms:310000,interval_start_ms:300000,status:1,cpu_pct:left?0:20},{producer_key:left?producerA:producerB,seq:2,source_ms:320000,interval_start_ms:310000,status:1,cpu_pct:left?10:40}];
   }
   else if(path.endsWith('/collector_latest')){const p=new URL(r.url()).searchParams;expect(p.get('select')).toBe('detail');expect(p.get('commit_revision')).toBe('eq.2');expect(p.get('producer_key')).toBe('eq.'+(!productFixture&&p.get('stream_id')==='eq.7'?producerA:producerB));const stream=p.get('stream_id');
    const client={client_id:clientId,signal_dbm:-52,rx_rate_mbps:433,tx_rate_mbps:300,interval_s:10,rx_bytes:'2000000',tx_bytes:'1000000',rx_bytes_delta:'1000000',tx_bytes_delta:'500000'};
    const resource={name:'nicx-telemetry',usage_usec:100,user_usec:50,system_usec:50,memory_bytes:8192,peak_bytes:16384,swap_bytes:null,anon_bytes:4096,file_bytes:null,kernel_bytes:null,slab_bytes:null,oom:0,oom_kill:0,memory_state:'active',verified_instances:1,memory_instances:1,window_s:null,core_equivalent_pct:null,cpu_pct:null};
    const rich:Record<string,unknown>={
     'eq.6':{connectivity:{ipv4:{available:true,reachable:true,latency_ms:22,packets_sent:2,packets_received:2,loss_pct:0,observation_uptime_s:10}},connectivity_uptime_s:10},
     'eq.7':{wifi:{available:true,radios:[{name:'wlan0',stations_available:true,stations:2,clients:[client],survey:{frequency:5180,window_s:10,interval_busy_pct:12}},{name:'wlan1',stations_available:true,stations:1,clients:[{client_id:clientId,signal_dbm:-65}],survey:{frequency:2412}}]},wifi_uptime_s:10},
     'eq.8':queueDetail,
     'eq.11':{process_accounting:{observed:2,scanned:2,pss_measured:1,omitted:0,rss_kb:100,measured_pss_kb:40},process_groups:[],processes:[],processes_uptime_s:10,service_resources:{scope:'procd_parent',online_cores:4,discovered_services:1,reported_services:1,omitted_or_unverified:0,mapping_limit_reached:false,agent_membership_verified:true,rows:[resource]},service_resources_uptime_s:10},
     'eq.15':hardwareDetail
    };
    data={detail:productFixture&&stream&&rich[stream]?rich[stream]:stream==='eq.17'?health:stream==='eq.7'?{wifi:{available:false,radios:[]},wifi_uptime_s:10}:{cores:[25,26]}};}
   else if(path.endsWith('/rpc/device_export_page')){
    const args=r.postDataJSON(),snap={active_producer:producerA,state_revision:'7',revision:'9007199254740995',retention_epoch:'7'};
    expect(args.p_device).toBe(device);expect(args.p_limit).toBe(100);expect(args.p_after).toBeNull();
    expect(args.p_snapshot).toEqual(exportReads===0?null:snap);exportReads++;
    data={device_id:device,section:args.p_section,snapshot:snap,reset_required:false,observed_at:now,rows:[{rx_bytes:maxCounter,tx_bytes:'0'}],has_more:false,next:null,numeric_encoding:'top-level SQL numbers are decimal strings; nested wire JSON preserves its original encoding',consistency:'telemetry revision guarded; mutable control rows observed per page; not a database backup'};
   }
   else if(path.endsWith('/rpc/observation_detail')){
    const args=r.postDataJSON();
    data=args.p_stream==='sqm'?queueDetail:args.p_stream==='hardware'?hardwareDetail:{wifi:{available:true,radios:[{name:'wlan0',stations_available:true,stations:2,clients_complete:false,clients:[{client_id:'a'.repeat(32),signal_dbm:-45}],survey:{}}]},wifi_uptime_s:10};
   }
   else if(path.endsWith('/rpc/current_structure')){
    if(failStructure){await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({message:'Fixture structure unavailable'})});return;}
    data=structureZone?{timezone:{payload:{zone:structureZone},effective_at:now,producer_key:structureProducer},package_dependencies:{payload:{package_dependencies:[{package:'dnsmasq-1.0',running_dependencies:[],resolved_package_count:2,unresolved_references:1,limited:true}],package_dependency_omitted:5},effective_at:now}}:{};
    structureBytes+=Buffer.byteLength(JSON.stringify(data));
   }
   else if(path.endsWith('/rpc/selected_detail_history')){
    selectedReads++;const args=r.postDataJSON();
    expect(args.p_device).toBe(device);expect(args.p_stream).toBe('sqm');expect(args.p_limit).toBe(120);expect(args.p_selectors).toEqual([queueIdentity]);
    const at=new Date(Date.parse(args.p_from)+1000).toISOString();
    const fence={revision:'12',retention_epoch:'7',generation:producerB};
    if(args.p_after_at){expect(args.p_snapshot).toBe('12');expect(args.p_epoch).toBe('7');expect(args.p_generation).toBe(producerB);expect(args.p_after_at).toBe(at);expect(args.p_after_seq).toBe(1);expect(args.p_after_producer).toBe(producerB);data={reset_required:true,...fence,retention_epoch:'8'};}
    else data={reset_required:false,...fence,stream:'sqm',selectors:[queueIdentity],from:args.p_from,to:args.p_to,has_more:true,cursor:{at,producer:producerB,seq:1},rows:[{producer_key:producerB,seq:1,source_ms:10000,interval_start_ms:null,effective_at:at,observed_at:null,clock_quality:1,status:2,policy_revision:1,revision:'12',values:null,event:null,detail_source_uptime_s:9,selected:[queueValue]}]};
   }
   else if(path.endsWith('/rpc/raw_history')){
    historyReads++;
    const args=r.postDataJSON();
    if(searchFixture&&args.p_stream==='logs'){
     const first=Number(args.p_after_seq??0)+1,last=Math.min(first+99,501);
     if(first>1){expect(args.p_snapshot).toBe('9007199254740995');expect(args.p_epoch).toBe('7');expect(args.p_after_producer).toBe('9007199254740993');}
     const rows=Array.from({length:last-first+1},(_,i)=>{
      const seq=first+i;
      return {producer_key:'9007199254740993',seq,effective_at:new Date(Date.parse(args.p_from)+seq*1000).toISOString(),clock_quality:2,status:1,event:{severity:5,service:'kernel',message:seq===501?'needle beyond first page':'unmatched',count:1000000}};
     });
     data={reset_required:false,revision:'9007199254740995',retention_epoch:'7',has_more:last<501,rows,cursor:{at:rows.at(-1)!.effective_at,producer:rows.at(-1)!.producer_key,seq:last}};
    }else if(args.p_since){deltaReads++;data={reset_required:false,revision:'3',retention_epoch:'0',has_more:false,rows:args.p_stream==='cpu'?[{producer_key:'1',seq:2,effective_at:now,clock_quality:2,status:1,values:{cpu_pct:40}}]:[]};}
    else data={reset_required:false,revision:'2',retention_epoch:'0',has_more:false,rows:[{producer_key:'1',seq:1,effective_at:now,clock_quality:2,status:1,values:args.p_stream==='traffic'?{rx_bytes_delta:'18446744073709551615',tx_bytes_delta:'0'}:args.p_stream==='cpu'?{cpu_pct:25,load1:1}:null,...(args.p_stream==='logs'?{event:{severity:5,service:'kernel',message:'fixture log',count:3}}:{})}]};
   }else if(path.endsWith('/rpc/rollup_history')){
    historyReads++;const args=r.postDataJSON(),b=new Date(args.p_from).toISOString();
    if(args.p_since)rollupDeltaReads++;else rollupFullReads++;
    const reset=!!args.p_since&&(args.p_generation!==producerA||args.p_rollup_epoch!==rollupEpoch);
    data={reset_required:reset,revision:'2',retention_epoch:historyEpoch,rollup_epoch:rollupEpoch,generation:producerA,retention_floor:'2020-01-01T00:00:00Z',rows:reset||args.p_since||historyDeleted?[]:args.p_stream==='wifi'?[
     {bucket:b,mean:-70,min:-80,max:-60,count:2,sample_count:3,valid_status_count:1,secondary_mean:0,secondary_min:0,secondary_max:0,secondary_count:1},
     {bucket:new Date(Date.parse(b)+3600000).toISOString(),mean:null,min:null,max:null,count:0,sample_count:1,valid_status_count:0,secondary_mean:null,secondary_min:null,secondary_max:null,secondary_count:0}
    ]:[{bucket:b,mean:25,min:10,max:40,count:2,sample_count:2,valid_status_count:1,secondary_mean:1,secondary_count:1,cpu_interval_mean:30,cpu_window_ms:10000}]};
    const result=data as {rows?:Record<string,unknown>[]};
    if(!reset)Object.assign(result,{stream:args.p_stream,resolution:args.p_resolution,from:args.p_from,to:args.p_to,range_truncated:false});
    if(args.p_resolution==='hour')result.rows=result.rows?.map(row=>({...row,bucket_end:new Date(Date.parse(String(row.bucket))+3600000).toISOString(),...(args.p_stream==='traffic'?{rx_bytes:'1000000',rx_count:1,tx_bytes:'0',tx_count:1}: {})}));
   }
   else if(path.endsWith('/alert_rules')){const p=new URL(r.url()).searchParams;expect(p.get('device_id')).toBe('eq.'+device);expect(p.get('limit')).toBe('65');expect(p.get('select')).toContain('rule_id,default_rule');data=alertRules;}
   else if(path.endsWith('/alert_incidents')){const p=new URL(r.url()).searchParams;expect(p.get('device_id')).toBe('eq.'+device);expect(['100','5']).toContain(p.get('limit'));if(p.get('limit')==='100')expect(p.get('select')).toContain('quota_lower_bound_bytes');expect(p.get('order')).toBe('resolved_at.desc.nullsfirst,opened_at.desc,id.asc');data=[...alertIncidents,...closedRows].sort((a,b)=>a.resolved_at===null?(b.resolved_at===null?b.opened_at.localeCompare(a.opened_at):-1):b.resolved_at===null?1:b.resolved_at.localeCompare(a.resolved_at)||b.opened_at.localeCompare(a.opened_at)||a.id.localeCompare(b.id)).slice(0,Number(p.get('limit')));}
  }
  await route.fulfill({status:200,contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*'},body:JSON.stringify(data)});
 });
 await page.route('**/api/v2/**',async route=>{
  const r=route.request(),url=new URL(r.url()),path=url.pathname;let data:unknown={ok:true};
  if(path.includes('/legacy-archive')){
   archiveReads++;expect(r.method()).toBe('GET');expect(r.headers().authorization).toBe('Bearer '+token);
   const base='/api/v2/devices/'+device+'/legacy-archive';
   expect(path.startsWith(base)).toBe(true);
   if(archiveMode==='forbidden'||archiveMode==='changed'){await route.fulfill({status:archiveMode==='forbidden'?403:409,contentType:'application/json',body:JSON.stringify({error:'fixture_private_body'})});return;}
   if(path===base){data={...archiveBinding,content:archiveManifest.content};}
   else{
    expect(url.searchParams.get('manifest_sha256')).toBe(archiveManifest.sha256);
    const [archive,section,index]=path.slice(base.length+1).split('/');expect(archive).toBe(archiveId);
    const item=pages.find(x=>x.section===section&&x.index===Number(index))!;
    expect(item).toBeTruthy();
    data={...archiveBinding,section,page:Number(index),page_bytes:item.bytes,page_sha256:item.sha256,next_page:pages.some(x=>x.section===section&&x.index===Number(index)+1)?Number(index)+1:null,content:archiveMode==='corrupt'?item.content.replace('9007199254740993','9007199254740994'):item.content};
   }
  }else if(path.endsWith('/alert-rule')&&r.method()==='PUT'){
   expect(path).toBe('/api/v2/devices/'+device+'/alert-rule');
   const body=r.postDataJSON();expect(body.rule_id).toMatch(/^[0-9a-f-]{36}$/);ruleWrites.push(body);
   const old=alertRules.find(x=>x.rule_id===body.rule_id);
   if(old)expect(body.metric).toBe(old.metric);
   alertRules=alertRules.filter(x=>x.rule_id!==body.rule_id).concat({...body,device_id:device,default_rule:old?.default_rule??false});
   if(ambiguousRule){ambiguousRule=false;await route.fulfill({status:503,contentType:'application/json',body:JSON.stringify({error:'backend_unavailable'})});return;}
   data={ok:true,rule_id:body.rule_id};
  }else if(path.includes('/alert-rule/')&&r.method()==='DELETE'){
   const rid=path.split('/').at(-1);expect(rid).toBe(ruleTwo);alertRules=alertRules.filter(x=>x.rule_id!==rid);data={ok:true};
  }else if(path.endsWith('/alerts/'+quotaIncident+'/ack')){
   expect(r.method()).toBe('POST');expect(path).toBe('/api/v2/devices/'+device+'/alerts/'+quotaIncident+'/ack');
   alertIncidents=alertIncidents.map(x=>x.id===quotaIncident?{...x,acknowledged_at:now}:x);data={ok:true};
  }else if(path.endsWith('/billing-scopes')){
   catalogReads++;expect(url.searchParams.get('limit')).toBe('100');expect(url.searchParams.get('after')).toBeNull();
   const row=(scope:string,configured:boolean)=>({scope,first_received_at:now,configured,policy_revision:'3',policy_scope:scope,start_day:25,timezone:'UTC',quota_gb:75,policy_effective_at:now});
   data={device_id:device,observed_at:now,reported_membership:{producer_key:producerB,source_ms:10000,effective_at:now,scope_ids:[opaqueScope]},scopes:[row(opaqueScope,true),row(retainedScope,false)],next:null,has_more:false};
  }else if(path.endsWith('/monthly-usage')){
   usageReads++;
   const mode=url.searchParams.get('mode'),billing=mode==='billing_cycle';
   if(path.includes(otherDevice)){expect(url.searchParams.get('scope')).toBe('combined');expect(url.searchParams.get('reference')).toBeNull();expect(url.searchParams.get('revision')).toBeNull();}
   const totals={rx_bytes_exact:'1000000000',tx_bytes_exact:'500000000',rx_possible_additional:null,tx_possible_additional:null,unallocated_all_retained:{rx_bytes:null,tx_bytes:null},rx_reported_interval_ms:'7200000',tx_reported_interval_ms:'3600000',rx_count:120,tx_count:60,wall_coverage:{elapsed_ms:'14400000',rx_observed_wall_ms:'7200000',tx_observed_wall_ms:'3600000',rx_unconfirmed_ms:'7200000',tx_unconfirmed_ms:'10800000',rx_fragment_limit:false,tx_fragment_limit:false,retention_limited:false}};
   const periodDates=(day:string,offset:string)=>({start_date:'2026-11-'+day,end_date:'2026-12-'+day,previous_start_date:'2026-10-'+day,start_at:'2026-11-'+day+'T00:00:00'+offset,end_at:'2026-12-'+day+'T00:00:00'+offset});
   data={mode,scope:url.searchParams.get('scope')??'combined',...periodDates(billing?'08':'01','+05:30'),timezone:'Asia/Kolkata',billing_start_day:8,policy_revision:'1',quota_gb:1000,current:totals,previous:totals};
   if((usageReads===1||realisticHome)&&billing){
    const local=new Date(Date.parse(now)+19800000),y=local.getUTCFullYear(),m=local.getUTCMonth()-(local.getUTCDate()<8?1:0);
    const day=(offset:number)=>new Date(Date.UTC(y,m+offset,8)).toISOString().slice(0,10);
    data={...data as object,start_date:day(0),end_date:day(1),start_at:day(0)+'T00:00:00+05:30',end_at:day(1)+'T00:00:00+05:30',previous_start_date:day(-1)};
   }
   if(url.searchParams.get('scope')===retainedScope)data={...data as object,...periodDates(billing?'25':'01','Z'),policy_scope:retainedScope,policy_revision:'3',timezone:'UTC',billing_start_day:25,quota_gb:75,current:{...totals,rx_bytes_exact:maxCounter,tx_bytes_exact:'0'}};
  }else if(path.endsWith('/daily-usage')){
   dailyReads++;
   const from=url.searchParams.get('from')!,to=url.searchParams.get('to')!,scope=url.searchParams.get('scope')!,timezone=url.searchParams.get('timezone')!;
   expect(scope).toBe(productFixture?'combined':'usbwan');expect(timezone).toBe('Asia/Kolkata');
   const rows=Array.from({length:(Date.parse(to)-Date.parse(from))/86400000},(_,i)=>{
    const day=new Date(Date.parse(from)+i*86400000).toISOString().slice(0,10),start=Date.parse(day)-19800000;
    return {day,start_at:new Date(start).toISOString(),end_at:new Date(start+86400000).toISOString(),totals:{rx_bytes_exact:i===0?maxCounter:null,tx_bytes_exact:i===0?'0':null,rx_possible_additional:null,tx_possible_additional:null,wall_coverage:{elapsed_ms:'86400000',rx_observed_wall_ms:'0',tx_observed_wall_ms:'0',rx_unconfirmed_ms:'86400000',tx_unconfirmed_ms:'86400000',rx_fragment_limit:false,tx_fragment_limit:false,retention_limited:false}}};
   });
   data={device_id:device,scope,timezone,from,to,computed_at:now,rows};
  }else if(path.endsWith('/name')){
   const body=r.postDataJSON();expect(r.method()).toBe('PATCH');expect(body.expected).toBe(routerName);routerName=body.name;
   data={device_id:device,name:routerName};
  }else if(path.endsWith('/client-names/'+clientId)){
   clientLabelWrites++;const body=r.postDataJSON();expect(body.expected).toBe(clientName);clientName=body.name;data={device_id:device,client_id:clientId,name:clientName};
  }else if(path.endsWith('/billing-policy'))settingsWrites++;
  else if(path.endsWith('/diagnostic-requests'))data={requests:[{id:diag,kind:'system',expires_at:now,created_at:now,status:cancelled?'cancelled':'claimed',completed_at:null,producer_key:'1',result_seq:null},{id:diagComplete,kind:'system',expires_at:now,created_at:now,status:'completed',completed_at:now,producer_key:'1',result_seq:2},{id:diagPackages,kind:'packages',expires_at:now,created_at:now,status:'completed',completed_at:now,producer_key:'1',result_seq:3}]};
  else if(path.endsWith('/diagnostic-requests/'+diagPackages)){packageResultReads++;data={result:{kind:'packages',request_id:diagPackages,snapshot:packageSnapshot}};}
  else if(path.endsWith('/diagnostic-requests/'+diagComplete))data={result:{kind:'system',request_id:diagComplete,snapshot:hardwareDetail}};
  else if(path.endsWith('/cancel'))cancelled=true;
  else if(path.endsWith('/registration-status'))data={daily_used:64,daily_limit:64,lifetime_used:32768,lifetime_limit:32768,next_day_at:now,storage_status:capacityAvailable?'available':'hard_limit',revoked:false};
  else if(path.endsWith('/credential-status'))data={revision:String(credentialRevision),revoked:false};
  else if(path.endsWith('/successor')){
   const body=r.postDataJSON();successorBodies.push(body);
   expect(body.expected_revision).toBe('2');expect(body.credential_hash).toMatch(/^[0-9a-f]{64}$/);
   if(successorBodies.length===1){await route.abort();return;}
   expect(body).toEqual(successorBodies[0]);data={ok:true,predecessor_id:device,successor_id:body.successor_id};
  }
  else if(path.endsWith('/rotate')){
   const body=r.postDataJSON();rotationBodies.push(body);
   expect(body.expected_revision).toBe('1');
   expect(body.credential_hash).toMatch(/^[0-9a-f]{64}$/);
   expect(Object.keys(body).sort()).toEqual(['credential_hash','expected_revision']);
   if(rotationBodies.length===1){credentialRevision=2;await rotationHeld;await route.abort();return;}
   expect(body).toEqual(rotationBodies[0]);data={ok:true,revision:'2'};
  }
  else if(path.endsWith('/prepare-history-erase'))data={device_id:device,scope:'history',challenge:eraseChallenge,revision:String(credentialRevision),expires_at:new Date(Date.now()+300000).toISOString()};
  else if(path.endsWith('/erase-history')){
   expect(r.postDataJSON()).toEqual({scope:'history',challenge:eraseChallenge,expected_revision:String(credentialRevision),confirmation:device});
   data={ok:true,device_id:device,scope:'history',retention_epoch:'1'};
  }
  else if(path.endsWith('/prepare-erase'))data={device_id:device,challenge:eraseChallenge,revision:String(credentialRevision),expires_at:new Date(Date.now()+300000).toISOString()};
  else if(path.endsWith('/erase')){
   eraseAttempts.push(r.postDataJSON());
   expect(r.postDataJSON()).toEqual({challenge:eraseChallenge,expected_revision:String(credentialRevision),confirmation:device});
   erased=true;data={ok:true,device_id:device};
  }
  else if(path.endsWith('/enrollment')){
   // The owner test can outlive the initial snapshot; issue one-use credentials
   // against the browser clock when requested, not the stale fixture start time.
   const issuedAt=await page.evaluate(()=>Date.now());
   data={token:'nxe_'+'a'.repeat(64),expires_at:new Date(issuedAt+600000).toISOString()};
  }
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
 });
 await page.route('**/api/v1/**',async route=>{throw new Error('Unexpected V1 API '+route.request().url());});
 await page.routeWebSocket('wss://fixture.supabase.co/**',socket=>socket.close());
 await page.goto('/');
 await page.getByLabel('Email address').fill('fixture@example.test');
 await page.getByLabel('Password',{exact:true}).fill('fixture-password');
 await page.getByRole('button',{name:/sign in/i}).click();
 await expect(page.getByRole('heading',{name:'Home',level:1,exact:true})).toBeVisible();
 await expect(page.getByRole('region',{name:'Home section',exact:true})).toBeVisible();
 await expect(page.getByRole('region',{name:'Connection and reporting health'})).toBeVisible();
 await expect(page.getByRole('region',{name:'Current billing cycle',exact:true})).toBeVisible();
 await expect(page.getByRole('region',{name:'Current measurements',exact:true})).toContainText('Available RAM');
 await expect(page.getByRole('button',{name:'Load recent incidents'})).toBeVisible();
 await expect.poll(()=>paths.filter(p=>p.includes('/rpc/owner_overview')).length).toBe(1);
 await expect.poll(()=>usageReads).toBe(1);
 await expect(page.getByRole('region',{name:'Current billing cycle',exact:true})).toContainText('1.5 GB');
 expect(paths.filter(p=>p.endsWith('/alert_incidents')).length).toBe(0);
 await page.getByRole('button',{name:'Load recent incidents'}).click();
 await expect.poll(()=>paths.filter(p=>p.endsWith('/alert_incidents')).length).toBe(1);
 await expect(page.getByRole('button',{name:'Open incident activity'})).toBeVisible();
 await expect(page.getByRole('region',{name:'CPU collector',exact:true})).toHaveCount(0);
 const exactHomeRegions=[['Download',maxCounter+' B'],['Upload','0 B']] as const;
 for(const [name,value] of exactHomeRegions){
  const region=page.getByRole('region',{name:name+' exact interval bytes',exact:true});
  const token=region.locator('.ops-exact-byte-token');
  await expect(region).toHaveAttribute('tabindex','0');
  await expect(token).toHaveText(value);
  const geometry=await region.evaluate(e=>{
   const token=e.querySelector('.ops-exact-byte-token')!,range=document.createRange();
   range.selectNodeContents(token);
   const rects=[...range.getClientRects()].filter(r=>r.width>0&&r.height>0).map(r=>({x:r.x,y:r.y,width:r.width,height:r.height,bottom:r.bottom}));
   // React's numeric string and unit can be distinct text nodes. Rect count
   // alone is not a line count: require their vertical extents to intersect.
   const singleLine=rects.length>0&&Math.max(...rects.map(r=>r.y))<Math.min(...rects.map(r=>r.bottom));
   return {viewport:innerWidth,documentWidth:document.documentElement.scrollWidth,clientWidth:e.clientWidth,scrollWidth:e.scrollWidth,rects,singleLine,parentWidth:e.parentElement!.clientWidth};
  });
  console.log('Exact Home byte geometry '+JSON.stringify({name,...geometry}));
  expect(geometry.singleLine).toBe(true);
  expect(geometry.documentWidth).toBeLessThanOrEqual(geometry.viewport+1);
  expect(geometry.clientWidth).toBeLessThanOrEqual(geometry.parentWidth+1);
 }
 await audit(page,'Product Home');
 const originalViewport=page.viewportSize();
 if(originalViewport&&originalViewport.width<=800){
  const nav=page.getByRole('navigation',{name:'V2 workspace sections'});
  const more=nav.locator('.ops-secondary-nav > summary');
  const activity=nav.getByRole('button',{name:'Activity',exact:true});
  const beforeResize=paths.length,originalHash=await page.evaluate(()=>location.hash);
  await more.focus();
  await expect(more).toBeFocused();
  await page.setViewportSize({width:1024,height:768});
  await expect(activity).toBeFocused();
  await page.setViewportSize(originalViewport);
  await expect(more).toBeFocused();
  const refresh=page.getByRole('button',{name:'Refresh',exact:true});
  await refresh.focus();
  await page.setViewportSize({width:1024,height:768});
  await expect(refresh).toBeFocused();
  await page.setViewportSize(originalViewport);
  await expect(refresh).toBeFocused();
  expect(await page.evaluate(()=>location.hash)).toBe(originalHash);
  await expect(page.getByRole('heading',{name:'Home',level:1,exact:true})).toBeVisible();
  expect(paths.length).toBe(beforeResize);
  console.log('Responsive focus geometry '+JSON.stringify({viewport:originalViewport.width,moreToActivity:true,activityToMore:true,unrelatedRefreshPreserved:true,readDelta:paths.length-beforeResize}));
 }

 if((page.viewportSize()?.width??0)>800){
  const rails=await page.getByRole('navigation',{name:'V2 workspace sections'}).getByRole('button').evaluateAll(es=>es.map(e=>{const r=e.getBoundingClientRect();return {name:e.textContent,left:r.left,right:r.right,width:r.width};}).filter(r=>r.width>0));
  expect(rails).toHaveLength(8);
  expect(Math.max(...rails.map(r=>r.left))-Math.min(...rails.map(r=>r.left))).toBeLessThanOrEqual(1);
  expect(Math.max(...rails.map(r=>r.right))-Math.min(...rails.map(r=>r.right))).toBeLessThanOrEqual(1);
  console.log('Desktop rail geometry '+JSON.stringify({viewport:page.viewportSize()?.width,rails}));
 }

 const homeHealth=page.getByRole('region',{name:'Connection and reporting health'});
 await expect(homeHealth.getByRole('button',{name:/Inspect probes/})).toBeVisible();
 await expect(homeHealth.getByRole('button',{name:/Check reporting/})).toBeVisible();
 const healthDisclosure=homeHealth.locator('details.ops-health-disclosure');
 const healthSummary=healthDisclosure.locator('summary');
 await healthSummary.focus();
 await page.keyboard.press('Enter');
 await expect(healthDisclosure).toHaveJSProperty('open',true);
 await expect(healthDisclosure).toContainText('Latency unknown');
 await expect(healthDisclosure).toContainText('Last upload:');
 await expect(healthDisclosure).toContainText('Last completion:');
 await auditTheme(page,'Home health evidence open (dark)');
 await healthSummary.focus();
 await page.keyboard.press('Space');
 await expect(healthDisclosure).toHaveJSProperty('open',false);

 // Preserve the uint64 boundary fixture above; also render a typical home router
 // with a realistic 10-second observation. Restore the original data for legacy
 // exact-counter and accounting assertions.
 realisticHome=true;
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 const measurements=page.getByRole('region',{name:'Current measurements',exact:true});
 await expect(measurements).toContainText('80 Mbps');
 await expect(measurements).toContainText('10 Mbps');
 await expect(measurements).toContainText('54 °C');
 await expect(measurements).toContainText('140.81 MiB');
 const firstVital=measurements.locator('.product-vital').first();
 const geometry=await firstVital.locator('strong').evaluate(el=>({viewport:innerWidth,viewportHeight:innerHeight,firstValueY:Math.round(el.getBoundingClientRect().top+scrollY),firstValueBottom:Math.round(el.getBoundingClientRect().bottom+scrollY)}));
 console.log('Home layout',test.info().project.name,geometry);
 if(geometry.viewport<=390){
  expect.soft(geometry.firstValueBottom,'first throughput value must fit initial viewport').toBeLessThanOrEqual(geometry.viewportHeight);
  if(geometry.viewport===390)expect.soft(geometry.firstValueY,'390px home measurement hierarchy').toBeLessThanOrEqual(600);
 }
 await audit(page,'Product Home realistic');
 const preferences=page.locator('details.ops-preferences'),summary=preferences.locator(':scope > summary');
 await expect(preferences).toHaveJSProperty('open',false);
 await summary.focus();
 await page.keyboard.press('Enter');
 await expect(preferences).toHaveJSProperty('open',true);
 await page.keyboard.press('Tab');
 await expect(preferences.getByRole('button',{name:'Edit display timezone',exact:true})).toBeFocused();
 await auditTheme(page,'Home preferences open (dark)');
 await page.keyboard.press('Escape');
 await expect(preferences).toHaveJSProperty('open',false);
 await expect(summary).toBeFocused();

 realisticHome=false;

 await openLegacyView(page,'Overview');
 await page.reload();

 await expect(page.getByText('25%',{exact:true})).toBeVisible();
 const skip=page.getByRole('link',{name:'Skip to section content'});
 await page.evaluate(()=>{if(document.activeElement instanceof HTMLElement)document.activeElement.blur();window.scrollTo(0,0);});
 await page.keyboard.press('Tab');
 await expect(skip).toBeFocused();
 await page.keyboard.press('Enter');
 await expect(page.getByRole('region',{name:'Overview section'})).toBeFocused();
 await page.keyboard.press('Tab');
 await expect(page.getByRole('button',{name:'View internet usage'})).toBeFocused();
 await page.keyboard.press('Tab');
 await expect(page.getByRole('button',{name:'Key measurements',exact:true})).toBeFocused();
 await page.keyboard.press('Shift+Tab');
 await expect(page.getByRole('button',{name:'View internet usage'})).toBeFocused();
 await page.keyboard.press('Shift+Tab');
 if(await page.locator('.ops-secondary-nav > summary').isVisible())await expect(page.locator('.ops-secondary-nav > summary')).toBeFocused();
 else await expect(page.getByRole('button',{name:'Settings',exact:true})).toBeFocused();
 for(const name of ['AuthenticatedWorkspace','V2CollectorDetail','V2Diagnostics','V2MonthlyUsage','V2History','V2FirmwareCompare','V2LogSearch','Chart'])expect(loaded(name)).toBe(false);
 expect(paths.some(p=>p.endsWith('/collector_latest'))).toBe(false);
 // The initial view is compact; the full inventory and category views are local filters.
 await audit(page,'Overview default');
 const categoryReads=paths.length;
 await expect(page.getByRole('region',{name:'Internet probe',exact:true})).toContainText('Not established');
 await expect(page.getByRole('region',{name:'Router reporting',exact:true})).toContainText('Recently connected');
 await expect(page.getByRole('region',{name:'Cloud maintenance',exact:true})).toContainText('Delayed');
 await expect(page.getByRole('button',{name:'Key measurements',exact:true})).toHaveAttribute('aria-pressed','true');
 await expect(page.getByRole('region',{name:'Filesystem collector',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'Network & clients',exact:true}).click();
 await expect(page.getByRole('region',{name:'Routing collector',exact:true})).toBeVisible();
 await expect(page.getByRole('region',{name:'CPU collector',exact:true})).toHaveCount(0);
 await expect(page.getByRole('region',{name:'CPU measurement',exact:true})).toHaveCount(0);
 await page.getByRole('button',{name:'All collectors',exact:true}).click();
 await expect(page.getByRole('region',{name:'Filesystem collector',exact:true})).toBeVisible();
 expect(paths.length).toBe(categoryReads);
 const collector=(name:string)=>page.getByRole('region',{name:name+' collector',exact:true});
 await expect(collector('CPU')).toContainText('6 points / 60 s · nominal spacing 10 s');
 await expect(collector('Memory')).toContainText('Partial');
 await expect(collector('Memory')).toContainText('Applied cadence unknown');
 await expect(collector('Memory pressure & softnet')).toContainText('stale');
 await expect(collector('Wi-Fi')).toContainText('prior producer observation');
 await expect(collector('SQM')).toContainText('Unsupported');
 await expect(collector('Connectivity')).toContainText('Unavailable');
 await expect(collector('Temperature')).toContainText('Skipped');
 await expect(collector('Filesystem')).toContainText('Never observed');
 await expect(collector('Routing')).toContainText('Disabled by reported policy');
 await expect(page.getByText(maxCounter+' bytes (exact)',{exact:true})).toBeVisible();
 await expect(page.getByText('0 bytes (exact)',{exact:true})).toBeVisible();
 await expect(page.getByText('≈147.57 Ebps (measured interval)',{exact:true})).toBeVisible();
 await expect(page.getByText('0 Mbps (measured interval)',{exact:true})).toBeVisible();
 await expect(page.getByText('Some: 0 % · Full: Unknown',{exact:true})).toBeVisible();
 await expect(page.getByText(/3 queued records \(including pinned\)/)).toBeVisible();
 await expect(page.getByText(/Oldest queued record at capture: 123 s/)).toBeVisible();
 await expect(collector('Memory')).toContainText('different policy revision');
 await expect(page.locator('.ops-zone-summary')).toContainText('Asia/Kolkata (reported router timezone)');
 expect(paths.some(p=>p.endsWith('/rpc/current_structure'))).toBe(false);

 // The timezone preference changes rendering only, without another read.
 await editDisplayTimezone(page);
 const beforeZone=paths.length;
 const zoneInput=page.getByLabel('Display timezone (IANA)');
 const zoneAlert=page.getByRole('alert').filter({hasText:'Enter a valid IANA timezone'});
 await zoneInput.fill('invalid/zone');
 await page.getByRole('button',{name:'Apply display timezone'}).click();
 await expect(zoneAlert).toBeVisible();
 const zoneErrorId=await zoneAlert.getAttribute('id');
 expect(zoneErrorId).toBeTruthy();
 await expect(zoneInput).toHaveAttribute('aria-invalid','true');
 await expect(zoneInput).toHaveAttribute('aria-describedby',zoneErrorId!);
 await expect(zoneInput).toHaveAccessibleDescription('Enter a valid IANA timezone, for example Asia/Kolkata or UTC.');
 await zoneInput.fill('America/New_York');
 await page.getByRole('button',{name:'Apply display timezone'}).click();
 await expect(zoneAlert).toHaveCount(0);
 await expect(zoneInput).not.toHaveAttribute('aria-invalid',/./);
 await expect(zoneInput).not.toHaveAttribute('aria-describedby',/./);
 await expect(page.locator('.ops-zone-summary')).toContainText('America/New_York (browser preference)');
 expect(paths.length).toBe(beforeZone);
 await openLegacyView(page,'Overview');
 await page.getByRole('button',{name:'All collectors',exact:true}).click();
 await expect(collector('CPU')).toContainText(new Intl.DateTimeFormat('en-GB',{timeZone:'America/New_York',timeZoneName:'shortOffset'}).formatToParts(new Date(now)).find(p=>p.type==='timeZoneName')!.value);
 await editDisplayTimezone(page);
 await page.getByRole('button',{name:'Use reported router timezone'}).click();
 await expect(zoneAlert).toHaveCount(0);
 await expect(zoneInput).not.toHaveAttribute('aria-invalid',/./);
 await expect(zoneInput).not.toHaveAttribute('aria-describedby',/./);
 await expect(page.locator('.ops-zone-summary')).toContainText('Asia/Kolkata (reported router timezone)');
 await openLegacyView(page,'Overview');
 await page.getByRole('button',{name:'All collectors',exact:true}).click();
 await page.getByRole('button',{name:/^View details:/}).first().click();
 await page.getByText('Raw retained detail',{exact:true}).click();
 await expect(page.getByText(/"cores"/)).toBeVisible();
 await expect(page.getByRole('button',{name:'View CPU history',exact:true})).toBeVisible();
 expect(loaded('V2CollectorDetail')).toBe(true);
 await expect(page.getByRole('region',{name:'Cloud maintenance',exact:true})).toContainText('Delayed (more than seven minutes)');
 await expect(page.getByText(/Recently connected/)).toBeVisible();
 await expect(page.getByText(/Disabled by reported policy/).first()).toBeVisible();
 await page.getByRole('button',{name:/^View details:/}).last().click();
 await expect(page.getByRole('heading',{name:'Reported data loss'})).toBeVisible();
 await expect(page.getByText(/Collection interrupted during a prior agent session/)).toBeVisible();
 await expect(page.getByRole('row',{name:/WAN traffic/})).toBeVisible();
 expect(paths.some(p=>p.endsWith('/rpc/current_structure'))).toBe(false);
 await page.getByRole('button',{name:'View router configuration and inventory'}).click();
 await expect(page.getByText('Router timezone: Asia/Kolkata. Billing calendar is independently configurable.')).toBeVisible();
 await expect(page.locator('.ops-zone-summary')).toContainText('Asia/Kolkata (reported router timezone)');
 await expect(page.getByText('1 reported running packages · 5 omitted.')).toBeVisible();
 await expect(page.getByRole('table',{name:'Reported running package dependencies'})).toBeVisible();
 await audit(page,'Overview with configuration');
 const structureReadCount=()=>paths.filter(p=>p.endsWith('/rpc/current_structure')).length;
 const initialStructureBytes=structureBytes;
 const initialReads=structureReadCount();
 // Change only general state revision and wait for a distinct live
 // response, not an arbitrary sleep or a request that is still pending.
 for(let i=0;i<3;i++){
  stateRevision++;
  const live=page.waitForResponse(r=>r.url().includes('/rpc/owner_overview')&&r.status()===200);
  await page.getByRole('button',{name:'Refresh',exact:true}).click();
  await live;
  await expect(page.getByText((25+stateRevision-2)+'%',{exact:true})).toBeVisible();
  await expect(page.getByText('Router timezone: Asia/Kolkata. Billing calendar is independently configurable.')).toBeVisible();
 }
 expect(structureReadCount()).toBe(initialReads);
 expect(structureBytes).toBe(initialStructureBytes);
 structureRevision++;stateRevision++;structureZone='UTC';
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByText('Router timezone: UTC. Billing calendar is independently configurable.')).toBeVisible();
 await expect(page.locator('.ops-zone-summary')).toContainText('UTC (reported router timezone)');
 expect(structureReadCount()).toBe(initialReads+1);
 // A retained structural record from an earlier producer is visible as history,
 // but cannot silently become the current router display zone.
 structureRevision++;structureProducer=producerA;
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByText(/not confirmed by active producer/).first()).toBeVisible();
 await expect(page.locator('.ops-zone-summary')).toContainText('fallback; router timezone unavailable');
 structureRevision++;stateRevision++;structureZone='';failStructure=true;
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByRole('alert').filter({hasText:'Fixture structure unavailable'})).toBeVisible();
 await expect(page.getByText('Router timezone: UTC. Billing calendar is independently configurable.')).toHaveCount(0);
 failStructure=false;
 await page.getByRole('button',{name:'Refresh configuration'}).click();
 await expect(page.getByRole('heading',{name:'Router timezone'})).toBeVisible();
 await expect(page.getByText('Not received.',{exact:true})).toHaveCount(6);
 console.log('Structure fixture: '+initialStructureBytes+' bytes per full initial snapshot; three unrelated refreshes used zero structural bytes.');
 await openLegacyView(page,'History');
 await expect(page.getByRole('heading',{name:'Historical telemetry'})).toBeVisible();
 await expect(page.getByRole('region',{name:'History section'})).toBeFocused();
 await expect(page.getByText(/cpu pct: 25/)).toBeVisible();
 const chart=page.getByRole('img',{name:'Historical Observed CPU utilization · Full resolution scatter chart'});
 await expect(chart).toHaveAccessibleDescription(/1 numeric observations.*table below/);
 await expect(page.getByRole('region',{name:'Selected chart observation'})).toContainText('25 %');
 const localReads=historyReads;
 await page.getByText('Chart view controls',{exact:true}).click();
 const viewport=page.getByRole('group',{name:'Chart viewport'});
 await viewport.getByRole('button',{name:'Zoom in',exact:true}).click();
 await expect(viewport.getByRole('button',{name:'Zoom out',exact:true})).toBeEnabled();
 await viewport.getByRole('button',{name:'Pan earlier',exact:true}).click();
 await viewport.getByRole('button',{name:'Reset chart zoom',exact:true}).click();
 await expect(chart).toHaveAccessibleDescription(/1 numeric observations.*table below/);
 await page.getByRole('button',{name:'Bookmark this history range'}).click();
 await expect(page).toHaveURL(/#v2\/History\?stream=cpu&from=/);
 expect(historyReads).toBe(localReads);
 await expect(page.getByRole('table',{name:'Retained observations in this page'})).toBeVisible();
 expect(loaded('V2History')).toBe(true);
 const scroll=page.getByRole('region',{name:'History records table scroll area'});
 await scroll.focus();await expect(scroll).toBeFocused();
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByText(/cpu pct: 40/)).toBeVisible();
 const inspect=page.getByRole('slider',{name:'Inspect observation'});
 await expect(inspect).toBeVisible();
 const beforeInspect=historyReads;
 await inspect.focus();await page.keyboard.press('Home');
 await expect(inspect).toHaveAttribute('aria-valuetext',/25 %/);
 await page.keyboard.press('End');
 await expect(inspect).toHaveAttribute('aria-valuetext',/40 %/);
 expect(historyReads).toBe(beforeInspect);
 await expect(page.getByText(/cpu pct: 25/)).toBeVisible();
 expect(deltaReads).toBeGreaterThan(0);
 await page.getByLabel('Resolution',{exact:true}).selectOption('month');
 await expect(page.getByText(/Mean 25/)).toBeVisible();
 await expect(page.getByText(/Interval-weighted CPU: 30/)).toBeVisible();
 const beforeMetric=historyReads;
 await page.getByLabel('Chart metric').selectOption('weighted');
 await expect(page.getByRole('img',{name:'Historical Interval-weighted CPU utilization · Monthly scatter chart'})).toHaveAccessibleDescription(/Plot range 30 to 30/);
 expect(historyReads).toBe(beforeMetric);
 const fullBefore=rollupFullReads,deltaBefore=rollupDeltaReads;
 await page.getByRole('button',{name:'Earlier',exact:true}).click();
 await expect(page.getByText(/Mean 25/)).toBeVisible();
 await expect.poll(()=>rollupFullReads).toBe(fullBefore+1);
 await page.getByRole('button',{name:'Later',exact:true}).click();
 await expect(page.getByText(/Mean 25/)).toBeVisible();
 await expect.poll(()=>rollupDeltaReads).toBe(deltaBefore+1);
 expect(rollupFullReads).toBe(fullBefore+1);
 historyEpoch='1';
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect.poll(()=>rollupDeltaReads).toBe(deltaBefore+2);
 await expect(page.getByText(/Mean 25/)).toBeVisible();
 expect(rollupFullReads).toBe(fullBefore+1);
 historyEpoch='2';rollupEpoch='1';historyDeleted=true;
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByText('No retained observations in this range.')).toBeVisible();
 expect(rollupFullReads).toBe(fullBefore+2);
 historyEpoch='3';rollupEpoch='2';historyDeleted=false;
 await page.getByLabel('History period').selectOption('168');
 await expect(page.getByText(/Automatically selected hourly/)).toBeVisible();
 await expect(page.getByText(/Mean 25/)).toBeVisible();
 const beforeInvalidRange=historyReads;
 await page.getByLabel('Resolution',{exact:true}).selectOption('raw');
 await expect(page.getByText(/Choose a positive supported UTC range/)).toBeVisible();
 expect(historyReads).toBe(beforeInvalidRange);
 await page.getByLabel('History period').selectOption('custom');
 const oldStart=new Date(Date.now()-12*86400000);
 oldStart.setUTCMinutes(0,0,0);
 const oldEnd=new Date(+oldStart+3600000);
 await page.getByLabel('Start (UTC)',{exact:true}).fill(oldStart.toISOString().slice(0,16));
 await page.getByLabel('End (UTC, exclusive)',{exact:true}).fill(oldEnd.toISOString().slice(0,16));
 await page.getByRole('button',{name:'Apply range',exact:true}).click();
 await expect(page.getByText(/Past range snapshot: automatic reads paused/)).toBeVisible();
 await expect(page.getByText(/Mean 25/)).toBeVisible();
 await audit(page,'Custom UTC history range');
 const beforePastRefresh=historyReads;
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect.poll(()=>historyReads).toBe(beforePastRefresh+1);
 const beforeDraftResolution=historyReads;
 await page.getByLabel('Resolution',{exact:true}).selectOption('raw');
 expect(historyReads).toBe(beforeDraftResolution);
 await expect(page.getByText(/Loaded: Hourly/)).toBeVisible();
 await page.getByRole('button',{name:'Apply range',exact:true}).click();
 await expect(page.getByText(/Selected full resolution/)).toBeVisible();
 await expect(page.getByText(/cpu pct: 25/)).toBeVisible();
 await page.getByLabel('History period').selectOption('window');
 await page.getByLabel('Resolution',{exact:true}).selectOption('raw');
 await page.getByLabel('Metric',{exact:true}).selectOption('traffic');
 const trafficTable=page.getByRole('table',{name:'Retained observations in this page'});
 await expect(trafficTable.getByText('Download 18446744073709551615 B',{exact:true})).toBeVisible();
 await expect(trafficTable.getByText('Upload 0 B',{exact:true})).toBeVisible();
 await expect(page.getByRole('img',{name:'Historical Recorded download bytes · Full resolution scatter chart'})).toHaveAccessibleDescription(/Exact recorded range 18446744073709551615 to 18446744073709551615 B/);
 const beforeUpload=historyReads;
 await page.getByLabel('Chart metric').selectOption('secondary');
 await expect(page.getByRole('img',{name:'Historical Recorded upload bytes · Full resolution scatter chart'})).toHaveAccessibleDescription(/Exact recorded range 0 to 0 B/);
 expect(historyReads).toBe(beforeUpload);
 const downloaded=page.waitForEvent('download');
 await page.getByRole('button',{name:'Export page JSON'}).click();
 const exported=JSON.parse(await readFile((await (await downloaded).path())!,'utf8'));
 expect(exported.scope.timezone).toBe('UTC');
 expect(exported.scope.metadata.stream).toBe('traffic');
 expect(exported.records[0].values).toEqual({rx_bytes_delta:'18446744073709551615',tx_bytes_delta:'0'});
 expect(historyReads).toBe(beforeUpload);
 await audit(page,'History upload and exact export');
 await page.getByLabel('Metric',{exact:true}).selectOption('wifi');
 await page.getByLabel('Resolution',{exact:true}).selectOption('hour');
 await expect(page.getByRole('img',{name:'Historical Weakest reported radio mean signal · Hourly scatter chart'})).toHaveAccessibleDescription(/Plot range -70 to -70 dBm.*1 numeric observations/);
 await expect(page.getByText(/2 \/ 3 accepted observations with numeric value/)).toBeVisible();
 await expect(page.getByText(/1 \/ 3 accepted observations with numeric value/)).toBeVisible();
 await expect(page.getByText(/1 \/ 3 observations marked valid/)).toBeVisible();
 const richReads=historyReads;
 await page.getByLabel('Chart metric').selectOption('secondary');
 await expect(page.getByRole('img',{name:'Historical Highest reported channel busy interval · Hourly scatter chart'})).toHaveAccessibleDescription(/Plot range 0 to 0 %.*1 numeric observations/);
 const wifiPlot=page.getByRole('img',{name:'Historical Highest reported channel busy interval · Hourly scatter chart'});
 await expect(wifiPlot.locator('text.monitor-axis-label').filter({hasText:/^[-−]/})).toHaveCount(0);
 if((page.viewportSize()?.width??0)<=600)await expect(page.getByText('Selected measure: Highest reported channel busy interval (%)',{exact:true})).toBeVisible();
 expect(historyReads).toBe(richReads);
 await audit(page,'Wi-Fi historical summaries with independent coverage');
 await page.getByLabel('Resolution',{exact:true}).selectOption('raw');
 await expect(page.getByLabel('Chart metric')).toHaveCount(0);
 await page.getByRole('button',{name:/^View detail:/}).click();
 await expect(page.getByRole('table',{name:'Wireless interfaces'})).toBeVisible();
 await expect(page.getByText('Client list incomplete: 1 of 2 stations reported individually.')).toBeVisible();
 const beforeRadio=historyReads;
 await page.getByLabel('Search wireless interfaces').fill('no-match');
 await expect(page.getByText('No matching reported wireless interfaces.')).toBeVisible();
 await page.getByLabel('Search wireless interfaces').fill('wlan0');
 await expect(page.getByRole('table',{name:'Wireless interfaces'})).toBeVisible();
 expect(historyReads).toBe(beforeRadio);
 const collectorA11y=await new AxeBuilder({page}).include('[aria-label="Wireless interfaces table scroll area"]').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa','wcag22aa']).analyze();
 expect(collectorA11y.violations).toEqual([]);
 await audit(page,'History with collector detail');
 await page.getByLabel('Metric',{exact:true}).selectOption('hardware');
 await page.getByRole('button',{name:/^View detail:/}).click();
 await verifyInterruptMatrix(page,'Retained history',maxCounter);
 await page.getByText('Raw retained detail',{exact:true}).click();
 const raw=page.getByRole('region',{name:'Raw retained detail scroll area'});
 await expect(raw).toContainText(maxCounter);
 await raw.focus();
 await expect(raw).toBeFocused();
 expect(await raw.evaluate(e=>e.scrollHeight>e.clientHeight)).toBe(true);
 await page.keyboard.press('End');
 await expect.poll(()=>raw.evaluate(e=>e.scrollTop)).toBeGreaterThan(0);
 await audit(page,'Populated hardware history and raw detail');
 await page.getByLabel('Metric',{exact:true}).selectOption('sqm');
 await page.getByRole('button',{name:/^View detail:/}).click();
 await expect(page.getByRole('table',{name:'Kernel queue disciplines'})).toBeVisible();
 await page.getByRole('checkbox',{name:'wan · cake · 1: · root'}).check();
 const beforeSelected=historyReads;
 await page.getByRole('button',{name:'Inspect selected history'}).click();
 await expect(page.getByRole('heading',{name:'Selected SQM history'})).toBeVisible();
 expect(selectedReads).toBe(0);
 await page.getByRole('button',{name:'Read first comparison page'}).click();
 const exactQueueBytes=page.getByRole('table',{name:'Selected retained observations in this page'}).locator('.analytics-exact-token',{hasText:maxCounter});
 await expect(exactQueueBytes).toHaveText(maxCounter);
 await expect(exactQueueBytes).toBeVisible();
 expect(await exactQueueBytes.evaluate(e=>{const r=document.createRange();r.selectNodeContents(e);return r.getClientRects().length;})).toBe(1);
 await expect(exactQueueBytes.locator('..')).toContainText('Cumulative bytes: '+maxCounter+' (exact)');
 await expect(page.getByRole('img',{name:'Reported applied bandwidth scatter chart'})).toBeVisible();
 await page.getByLabel('Comparison metric').selectOption('capacity');
 await expect(page.getByRole('img',{name:'Separate capacity estimate scatter chart'})).toBeVisible();
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 expect(selectedReads).toBe(1);expect(historyReads).toBe(beforeSelected);
 await audit(page,'Selected SQM history');
 await page.getByRole('button',{name:'Next comparison page'}).click();
 await expect(page.getByText('Retention or producer generation changed. Read the first page again.')).toBeVisible();
 expect(selectedReads).toBe(2);await expect(page.getByRole('table',{name:'Selected retained observations in this page'})).toHaveCount(0);
 await page.getByRole('button',{name:'Back to collector details'}).click();
 await openLegacyView(page,'History');
 await expect(page.getByRole('heading',{name:'Historical telemetry'})).toBeVisible();
 await expect(page.getByText(/cpu pct: 25/)).toBeVisible();
 const beforeCompare=historyReads;
 expect(inventoryReads).toBe(0);
 await page.getByRole('button',{name:'Compare firmware boots'}).click();
 await expect(page.getByRole('heading',{name:'Firmware comparison',exact:true})).toBeVisible();
 await page.getByRole('combobox',{name:'Baseline boot',exact:true}).selectOption(bootA,{timeout:5000});
 await page.getByRole('combobox',{name:'Comparison boot',exact:true}).selectOption(bootB,{timeout:5000});
 expect(inventoryReads).toBe(1);expect(compareReads).toBe(0);expect(historyReads).toBe(beforeCompare);
 await page.getByRole('button',{name:'Compare boots',exact:true}).click();
 await expect(page.getByRole('img',{name:'Matched uptime bin comparison chart'})).toBeVisible();
 await expect(page.getByText(/1 of 55 one-minute uptime bins/)).toBeVisible();
 await expect(page.getByRole('heading',{name:'5 %',exact:true})).toBeVisible();
 await expect(page.getByRole('heading',{name:'30 %',exact:true})).toBeVisible();
 expect(compareReads).toBe(2);expect(snapshotReads).toBe(2);
 const comparisonFile=page.waitForEvent('download');
 await page.getByRole('button',{name:'Export comparison JSON'}).click();
 const comparisonExport=JSON.parse(await readFile((await (await comparisonFile).path())!,'utf8'));
 expect(comparisonExport.scope.metadata).toMatchObject({revision:'9007199254740995',retention_epoch:'7',metric:'cpu',matched_bins:1,possible_bins:55});
 expect(comparisonExport.records).toEqual([{start_s:300,end_s:360,a:5,b:30,a_count:2,b_count:2}]);
 expect(compareReads).toBe(2);expect(snapshotReads).toBe(2);
 await audit(page,'Firmware comparison');
 expireComparison=true;
 await page.getByRole('button',{name:'Compare boots',exact:true}).click();
 await expect(page.getByText(/Retention changed while comparing boots/)).toBeVisible();
 await expect(page.getByRole('img',{name:'Matched uptime bin comparison chart'})).toHaveCount(0);
 await page.getByRole('button',{name:'Browse telemetry history'}).click();
 await expect(page.getByRole('heading',{name:'Historical telemetry'})).toBeVisible();
 await openLegacyView(page,'Logs');
 await expect(page.getByText(/fixture log/)).toBeVisible();
 await expect(page.getByRole('table',{name:'Retained events in this page'}).getByRole('button',{name:'Copy message'})).toBeVisible();
 await audit(page,'Logs');
 const beforeSearch=historyReads;
 await page.getByRole('button',{name:'Search retained range'}).click();
 await expect(page.getByRole('heading',{name:'Search retained events'})).toBeVisible();
 expect(historyReads).toBe(beforeSearch);
 await page.getByRole('button',{name:'Warning (4)',exact:true}).click();
 await expect(page.getByLabel('Severity',{exact:true})).toHaveValue('4');
 expect(historyReads).toBe(beforeSearch);
 searchFixture=true;
 await page.getByLabel('Message contains').fill('needle');
 await page.getByLabel('Service contains').fill('kernel');
 await page.getByRole('combobox',{name:'Severity',exact:true}).selectOption('5',{timeout:5000});
 await page.getByRole('button',{name:'Start new scan',exact:true}).click();
 await expect(page.getByText(/500 groups scanned in total.*More retained records remain/)).toBeVisible();
 expect(historyReads-beforeSearch).toBe(5);
 await page.getByLabel('Message contains').fill('edited draft');
 await expect(page.getByText(/Draft filters changed/)).toBeVisible();
 await expect(page.getByLabel('Applied search filters')).toContainText('needle');
 expect(historyReads-beforeSearch).toBe(5);
 await page.getByRole('button',{name:'Continue previous search'}).click();
 await expect(page.getByText('needle beyond first page',{exact:true})).toBeVisible();
 await expect(page.getByRole('table',{name:'Matching retained event groups'})).toContainText('Notice');
 await expect(page.getByRole('table',{name:'Matching retained event groups'}).getByRole('button',{name:'Copy message'})).toBeVisible();
 await expect(page.getByText(/501 groups scanned in total.*Reached the end/)).toBeVisible();
 expect(historyReads-beforeSearch).toBe(6);
 const logFile=page.waitForEvent('download');
 await page.getByRole('button',{name:'Export this scan (JSON)'}).click();
 const logExport=JSON.parse(await readFile((await (await logFile).path())!,'utf8'));
 expect(logExport.scope.metadata).toMatchObject({revision:'9007199254740995',retention_epoch:'7',scanned:1,total_scanned:501,has_more:false});
 expect(logExport.scope.metadata.filter).toMatchObject({text:'needle',service:'kernel',severity:'5'});
 expect(logExport.records).toHaveLength(1);
 expect(logExport.records[0]).toMatchObject({producer_key:'9007199254740993',seq:501,event:{count:1000000}});
 expect(historyReads-beforeSearch).toBe(6);
 // Real production CSS must scale workflow metadata along with root text.
 if((page.viewportSize()?.width??0)<=390){
  const scopeSummary=page.getByText('Search scope and limits',{exact:true});
  const copy=page.getByRole('table',{name:'Matching retained event groups'}).getByRole('button',{name:'Copy message'});
  const results=[];
  for(const enlarged of [false,true]){
   const style=enlarged?await page.addStyleTag({content:'html{font-size:200% !important}'}):null;
   try{
    const dimensions=[];
    for(const [name,control] of [['scope',scopeSummary],['copy',copy]] as const){
     const r=await control.evaluate(e=>{
      const b=e.getBoundingClientRect(),range=document.createRange();
      range.selectNodeContents(e);
      const clipped=[...range.getClientRects()].filter(r=>r.width>0&&r.height>0).some(r=>r.left<b.left-1||r.right>b.right+1||r.top<b.top-1||r.bottom>b.bottom+1);
      return {fontPx:parseFloat(getComputedStyle(e).fontSize),rootPx:parseFloat(getComputedStyle(document.documentElement).fontSize),viewport:innerWidth,documentWidth:document.documentElement.scrollWidth,width:b.width,height:b.height,clipped};
     });
     expect(r.fontPx).toBeCloseTo(enlarged?26:13,1);
     expect(r.rootPx).toBe(enlarged?32:16);
     expect(r.clipped,name+' metadata label containment').toBe(false);
     dimensions.push({name,...r});
    }
    results.push({enlarged,dimensions});
   }finally{if(style)await style.evaluate(e=>e.remove());}
  }
  console.log('Workflow meta text geometry '+JSON.stringify(results));
 }
 await audit(page,'Retained range log search');
 await page.getByLabel('Event stream',{exact:true}).selectOption('critical');
 await expect(page.getByLabel('Message contains')).toHaveValue('');
 expect(historyReads-beforeSearch).toBe(6);
 await page.getByLabel('Event stream',{exact:true}).selectOption('logs');
 searchFixture=false;
 await page.getByRole('button',{name:'Browse event pages'}).click();
 await expect(page.getByText(/fixture log/)).toBeVisible();
 await openLegacyView(page,'Usage');
 await page.getByText('Change period type or ledger',{exact:true}).click();
 await page.getByRole('button',{name:'Billing cycle',exact:true}).click();
 await expect(page.locator('.analytics-range').filter({hasText:/2026-11-08 → 2026-12-08/})).toBeVisible();
 await expect(page.getByText('2.0 h',{exact:true})).toBeVisible();
 await expect(page.getByText('Download: 50.00% of elapsed wall time reported')).toBeVisible();
 await expect(page.getByText('Upload: 25.00% of elapsed wall time reported')).toBeVisible();
 await page.getByLabel('Traffic scope').selectOption('usbwan');
 await expect(page.getByText('2.0 h',{exact:true})).toBeVisible();
 await expect(page.getByText(/ISP quota:/)).toHaveCount(0);
 expect(settingsWrites).toBe(0);
 expect(loaded('V2MonthlyUsage')).toBe(true);
 const beforeUsageExport=usageReads;
 const usageFile=page.waitForEvent('download');
 await page.getByRole('button',{name:'Export usage JSON'}).click();
 const usageExport=JSON.parse(await readFile((await (await usageFile).path())!,'utf8'));
 expect(usageExport.scope.metadata).toMatchObject({scope:'usbwan',mode:'billing_cycle',calendar_timezone:'Asia/Kolkata',policy_revision:'1'});
 expect(usageExport.records).toHaveLength(2);
 expect(usageExport.records[0]).toMatchObject({period:'selected',rx_bytes_exact:'1000000000',tx_bytes_exact:'500000000',wall_coverage:{rx_observed_wall_ms:'7200000'}});
 expect(usageExport.records[1].period).toBe('previous');
 expect(usageReads).toBe(beforeUsageExport);
 await audit(page,'Usage');
 expect(catalogReads).toBe(0);
 await page.getByRole('button',{name:'Browse retained uplink identities'}).click();
 await expect(page.getByText('Not in last reported topology (retained)',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'View ledger '+retainedScope}).click();
 await expect(page.getByText('ISP quota: 75 GB',{exact:true})).toBeVisible();
 await expect(page.getByText(maxCounter+' B (exact)',{exact:true})).toBeVisible();
 await expect(page.getByLabel('Traffic scope')).toHaveValue(retainedScope);
 await audit(page,'Arbitrary retained uplink catalog');
 expect(catalogReads).toBe(1);
 const opaqueFile=page.waitForEvent('download');
 await page.getByRole('button',{name:'Export usage JSON'}).click();
 const opaqueExport=JSON.parse(await readFile((await (await opaqueFile).path())!,'utf8'));
 expect(opaqueExport.scope.metadata).toMatchObject({scope:retainedScope,policy_revision:'3',calendar_timezone:'UTC'});
 expect(opaqueExport.records[0]).toMatchObject({rx_bytes_exact:maxCounter,tx_bytes_exact:'0'});
 await page.getByRole('button',{name:'Hide retained uplink identities'}).click();
 await page.getByLabel('Traffic scope').selectOption('usbwan');
 await expect(page.getByText('2.0 h',{exact:true})).toBeVisible();
 expect(dailyReads).toBe(0);
 await page.getByRole('button',{name:'Show daily usage'}).click();
 await expect(page.getByText(maxCounter+' B',{exact:true})).toBeVisible();
 await expect(page.getByRole('table',{name:'Retained daily usage by local calendar date'}).getByRole('row')).toHaveCount(8);
 expect(dailyReads).toBe(1);
 await page.getByLabel('Daily history start (inclusive)',{exact:true}).fill('2026-11-01');
 await page.getByLabel('Daily history end (exclusive)',{exact:true}).fill('2026-11-03');
 await page.getByRole('button',{name:'Apply daily range'}).click();
 await expect(page.getByRole('rowheader',{name:'2026-11-02',exact:true})).toBeVisible();
 const inspectedDay=page.getByRole('table',{name:'Retained daily usage by local calendar date'}).locator('tr[aria-current="true"]');
 await expect(inspectedDay).toHaveCount(1);
 await expect(inspectedDay).toContainText('Inspected');
 await expect(inspectedDay).toContainText('2026-11-02');
 await expect(page.getByText('Applied: 2 calendar dates, last included 2026-11-02. Actual elapsed time can vary.',{exact:true})).toBeVisible();
 await expect(page.getByRole('table',{name:'Retained daily usage by local calendar date'}).getByRole('row')).toHaveCount(3);
 const beforeDaily=dailyReads;
 const dailyFile=page.waitForEvent('download');
 await page.getByRole('button',{name:'Export daily JSON'}).click();
 const dailyExport=JSON.parse(await readFile((await (await dailyFile).path())!,'utf8'));
 expect(dailyExport.scope.metadata).toMatchObject({calendar_timezone:'Asia/Kolkata',scope:'usbwan',from:'2026-11-01',to:'2026-11-03'});
 expect(dailyExport.records[0].totals.rx_bytes_exact).toBe(maxCounter);
 expect(dailyExport.records[1].totals.rx_bytes_exact).toBeNull();
 expect(dailyReads).toBe(beforeDaily);
 await audit(page,'Daily usage');
 await page.getByRole('button',{name:'Hide daily usage'}).click();

 await page.getByRole('button',{name:'Edit billing settings'}).click();
 await expect(page.getByLabel('Billing start day')).toBeVisible();
 await expect(page.getByLabel('Billing timezone')).toBeVisible();
 await expect(page.getByLabel('ISP billing quota (GB, optional)')).toBeVisible();
 await audit(page,'Usage billing editor');
 await page.getByRole('button',{name:'Cancel',exact:true}).click();
 expect(settingsWrites).toBe(0);
 expect(archiveReads).toBe(0);
 const legacy=page.getByRole('region',{name:'Imported telemetry archive view'});
 await legacy.getByRole('button',{name:'Open imported telemetry archive'}).click();
 await expect(legacy.getByText(/Original telemetry frozen boundary/)).toBeVisible();
 await expect(legacy.getByText(/Effective timezone with as-of historical import accounting/)).toBeVisible();
 expect(archiveReads).toBe(1); // root only, no prefetch
 const cutover=page.getByRole('region',{name:'V1 to V2 cutover context'});
 await expect(cutover).toContainText('Selected period crosses the V1 frozen boundary.');
 const calendarButton=page.getByRole('button',{name:'Calendar month',exact:true});
 if(!await calendarButton.isVisible())await page.getByText('Change period type or ledger',{exact:true}).click();
 await calendarButton.click();
 await expect(cutover).toContainText('Selected period ends at or before the V1 frozen boundary.');
 await page.getByRole('button',{name:'Billing cycle',exact:true}).click();
 await expect(cutover).toContainText('Selected period crosses the V1 frozen boundary.');
 await expect(cutover).toContainText('first trusted V2 interval and any gap at cutover are not reported');

 await expect(legacy.getByText(/2026-12-02T08:23:28.797313/)).toBeVisible();
 await legacy.getByRole('combobox',{name:'Original archive section'}).selectOption('buckets');
 await expect(legacy.getByText(/known empty/)).toBeVisible();expect(archiveReads).toBe(1);
 await legacy.getByRole('combobox',{name:'Original archive section'}).selectOption('daily');
 await legacy.getByRole('button',{name:'Read first archive page'}).click();
 await expect(legacy.getByRole('table')).toContainText('9007199254740993');
 await expect(legacy.getByRole('table')).toContainText('123.25');
 await expect(legacy.getByRole('table')).toContainText('Unknown (null)');
 expect(archiveReads).toBe(2);
 await legacy.getByRole('button',{name:'Next archive page'}).click();
 await expect(legacy.getByRole('table')).toContainText('2026-12-01');
 await expect(legacy.getByRole('table')).not.toContainText('9007199254740993');
 expect(archiveReads).toBe(3);
 await legacy.getByRole('combobox',{name:'Original archive section'}).selectOption('historical_imports');
 await legacy.getByRole('button',{name:'Read first archive page'}).click();
 await expect(legacy.getByRole('table')).toContainText('-23');
 await expect(legacy.getByRole('table')).toContainText('100.00');
 const archiveGeometry=await legacy.getByRole('region',{name:'Imported records scroll area'}).evaluate(e=>{
  const table=e.querySelector('table')!;
  const headers=[...table.querySelectorAll('thead th')].map(th=>({text:th.textContent,width:th.getBoundingClientRect().width,height:th.getBoundingClientRect().height}));
  return {viewport:innerWidth,clientWidth:e.clientWidth,scrollWidth:e.scrollWidth,documentWidth:document.documentElement.scrollWidth,headers};
 });
 expect(archiveGeometry.headers).toHaveLength(11);
 expect(archiveGeometry.documentWidth).toBeLessThanOrEqual(archiveGeometry.viewport+1);
 expect(Math.min(...archiveGeometry.headers.map(h=>h.width))).toBeGreaterThanOrEqual(64);
 if(archiveGeometry.viewport<=390)expect(archiveGeometry.scrollWidth).toBeGreaterThan(archiveGeometry.clientWidth);
 console.log('Archive geometry '+JSON.stringify(archiveGeometry));
 await audit(page,'Legacy archive exact original precision');
 await legacy.getByRole('combobox',{name:'Original archive section'}).selectOption('diagnostics');
 await legacy.getByRole('button',{name:'Read first archive page'}).click();
 await expect(legacy.getByRole('table')).toContainText('No browser payload');
 for(const {section,record} of importedPages){
  const before=archiveReads;
  await legacy.getByRole('combobox',{name:'Original archive section'}).selectOption(section);
  expect(archiveReads).toBe(before);
  await legacy.getByRole('button',{name:'Read first archive page'}).click();
  await legacy.getByRole('button',{name:'Inspect record 1',exact:true}).click();
  const literal=legacy.getByLabel('Exact original telemetry record, row 1');
  await expect(literal).toBeVisible();
  await expect.poll(() => literal.textContent()).toBe(record);
  expect(archiveReads).toBe(before+1);
 }
 await audit(page,'Imported telemetry exact literal records');
 const archiveDownload=page.waitForEvent('download');
 await legacy.getByRole('button',{name:'Start imported archive export'}).click();
 const archiveLines=(await readFile((await (await archiveDownload).path())!,'utf8')).trimEnd().split('\n').map(line=>JSON.parse(line));
 expect(archiveLines[0].content).toBe(archiveManifest.content);
 expect(archiveLines.slice(1,-1).map(x=>x.content)).toEqual(pages.map(x=>x.content));
 expect(archiveLines.at(-1)).toMatchObject({complete:true,next_page_offset:pages.length});
 await expect(legacy.getByText(/All listed archive pages verified/)).toBeVisible();
 archiveMode='corrupt';
 await legacy.getByRole('combobox',{name:'Original archive section'}).selectOption('daily');
 await legacy.getByRole('button',{name:'Read first archive page'}).click();
 await expect(legacy.getByRole('alert')).toContainText('Archive verification failed');
 await expect(legacy.getByRole('table')).toHaveCount(0);
 await expect(cutover).toHaveCount(0);
 archiveMode='ok';
 await legacy.getByRole('button',{name:'Open imported telemetry archive'}).click();
 await expect(legacy.getByText(/Original telemetry frozen boundary/)).toBeVisible();
 archiveMode='forbidden';
 await legacy.getByRole('button',{name:'Read first archive page'}).click();
 await expect(legacy.getByRole('alert')).toContainText('no longer authorized');
 await expect(legacy.getByText(/Original telemetry frozen boundary/)).toHaveCount(0);
 await expect(cutover).toHaveCount(0);
 await expect(legacy.getByText('fixture_private_body')).toHaveCount(0);
 archiveMode='ok';
 await openLegacyView(page,'Diagnostics');
 await page.getByRole('button',{name:'Cancel request'}).click();
 await expect(page.getByRole('region',{name:/^System diagnostic /}).filter({hasText:'Cancelled'})).toBeVisible();
 expect(loaded('V2Diagnostics')).toBe(true);
 await page.getByRole('region',{name:'System diagnostic '+diagComplete}).getByRole('button',{name:'Inspect retained result',exact:true}).click();
 await verifyInterruptMatrix(page,'Retained diagnostic',maxCounter);
 await page.getByText('Raw retained detail',{exact:true}).click();
 const diagnosticScroll=page.getByRole('region',{name:'Raw retained detail scroll area'});
 await expect(diagnosticScroll).toContainText(maxCounter);
 await diagnosticScroll.focus();
 await expect(diagnosticScroll).toBeFocused();
 expect(await diagnosticScroll.evaluate(e=>e.scrollHeight>e.clientHeight)).toBe(true);
 await page.keyboard.press('End');
 await expect.poll(()=>diagnosticScroll.evaluate(e=>e.scrollTop)).toBeGreaterThan(0);
 const diagDownload=page.waitForEvent('download');
 await page.getByRole('button',{name:'Export selected snapshot JSON'}).click();
 const diagExport=JSON.parse(await readFile((await (await diagDownload).path())!,'utf8'));
 expect(diagExport.records[0].request_id).toBe(diagComplete);
 expect(diagExport.records[0].snapshot).toEqual(hardwareDetail);
 await audit(page,'Diagnostics with populated result');
 expect(packageResultReads).toBe(0);
 const packageJob=page.getByRole('region',{name:'Installed packages diagnostic '+diagPackages});
 await packageJob.getByRole('button',{name:'Inspect retained result',exact:true}).click();
 const packageView=packageJob.getByRole('region',{name:'Installed-package inventory'});
 await expect(packageView.getByText('2 reported of 3 installed packages.')).toBeVisible();
 await expect(packageView.getByText('1:1.37.0-r2',{exact:true})).toBeVisible();
 expect(packageResultReads).toBe(1);
 await packageView.getByLabel('Search reported names or versions').fill('busybox');
 await expect(packageView.getByText('apk-tools',{exact:true})).toHaveCount(0);
 await expect(packageView.getByText('1 of 2 reported rows match.',{exact:false})).toBeVisible();
 const packageDownload=page.waitForEvent('download');
 await packageJob.getByRole('button',{name:'Export selected snapshot JSON'}).click();
 const packageExport=JSON.parse(await readFile((await (await packageDownload).path())!,'utf8'));
 expect(packageExport.records[0].snapshot).toEqual(packageSnapshot);
 expect(packageResultReads).toBe(1);
 const requestGeometry=await page.getByRole('form',{name:'New diagnostic request'}).evaluate(e=>{
  const r=e.getBoundingClientRect(),style=getComputedStyle(e),select=e.querySelector('select');
  return {viewport:innerWidth,width:r.width,height:r.height,borderWidth:style.borderLeftWidth,paddingLeft:style.paddingLeft,paddingRight:style.paddingRight,selectWidth:select?.getBoundingClientRect().width??0};
 });
 expect(requestGeometry.borderWidth).toBe('0px');
 expect(requestGeometry.paddingLeft).toBe('0px');
 expect(requestGeometry.paddingRight).toBe('0px');
 expect(requestGeometry.selectWidth).toBeGreaterThan(0);
 console.log('Diagnostic request geometry '+JSON.stringify(requestGeometry));
 await audit(page,'Diagnostics with installed-package inventory');
 await openLegacyView(page,'Alerts');
 await expect(page.getByRole('heading',{name:'Threshold rules'})).toBeVisible();
 await expect(page.getByText('2 of 64 rules')).toBeVisible();
 expect(loaded('V2Alerts')).toBe(true);
 await expect(page.getByText(/Proven lower bound: 18446744073709551616 bytes/)).toBeVisible();
 await expect(page.getByRole('region',{name:'Incident 70000000-0000-4000-8000-000000000002'})).toContainText('Recorded');
 await expect(page.getByRole('region',{name:'Incident '+closedId(100),exact:true})).toBeVisible();
 await expect(page.getByRole('region',{name:'Incident '+closedId(0),exact:true})).toHaveCount(0);
 await expect(page.getByRole('region',{name:/^Incident /})).toHaveCount(100);
 await expect(page.getByRole('region',{name:/^Incident /}).first()).toHaveAttribute('aria-label','Incident '+quotaIncident);
 await expect(page.getByText(/Kernel OOM report/)).toBeVisible();
 await expect(page.getByText(/Receipt-inferred time/)).toBeVisible();
 const incidentRegion=page.getByRole('region',{name:'Incident 70000000-0000-4000-8000-000000000002'});
 await incidentRegion.getByRole('button',{name:'Investigate incident'}).click();
 await expect(page.getByRole('heading',{name:'Historical telemetry'})).toBeVisible();
 await expect(page.getByLabel('Metric',{exact:true})).toHaveValue('pressure');
 await page.getByRole('button',{name:'Return to incident'}).click();
 await expect(incidentRegion).toBeFocused();
 // The original incident may no longer be retained in the bounded list.
 await incidentRegion.getByRole('button',{name:'Investigate incident'}).click();
 const originalIncidents=alertIncidents;
 alertIncidents=alertIncidents.filter(x=>x.id!=='70000000-0000-4000-8000-000000000002');
 await page.getByRole('button',{name:'Return to incident'}).click();
 const unavailable=page.getByText('The original incident is no longer in the latest 100 retained incidents for this router.');
 await expect(unavailable).toBeFocused();
 alertIncidents=originalIncidents;
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(incidentRegion).toBeVisible();
 // A router change must clear both the quota selection and its explanatory notice.
 await page.getByRole('region',{name:'Incident '+quotaIncident}).getByRole('button',{name:'Investigate incident'}).click();
 await expect(page.getByText(/Selected the incident billing scope, cycle and policy revision/)).toBeVisible();
 showOther=true;
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 const routerPicker=page.getByRole('combobox',{name:'Router',exact:true});
 await expect(routerPicker).toContainText('Other fixture router');
 const otherUsage=page.waitForRequest(r=>r.url().includes(otherDevice+'/monthly-usage'));
 await routerPicker.selectOption(otherDevice);await otherUsage;
 await expect(page.getByText(/Selected the incident billing scope, cycle and policy revision/)).toHaveCount(0);
 await expect(page.getByRole('region',{name:'Original incident billing context'})).toHaveCount(0);
 await expect(page.getByRole('button',{name:'Return to incident'})).toHaveCount(0);
 // The selected collector bookmark is router-specific too. Switching
 // away from it retains the section, but not its expanded detail.
 await page.evaluate(()=>{location.hash='#v2/Overview?detail=cpu';});
 await expect(page).toHaveURL(/#v2\/Overview\?detail=cpu$/);
 await expect(page.getByRole('heading',{name:'Router live state'})).toBeVisible();
 await routerPicker.selectOption(device);
 await expect(page).toHaveURL(/#v2\/Overview$/);
 showOther=false;
 await openLegacyView(page,'Alerts');
 // Native bookmarks and browser back/forward operate on view context only.
 await page.evaluate(()=>{location.hash='#v2/History?stream=memory';});
 await expect(page.getByLabel('Metric',{exact:true})).toHaveValue('memory');
 await page.goBack();await expect(page.getByRole('heading',{name:'Incidents'})).toBeVisible();
 await page.goForward();await expect(page.getByLabel('Metric',{exact:true})).toHaveValue('memory');
 await openLegacyView(page,'Alerts');
 await page.getByRole('button',{name:'Acknowledge',exact:true}).first().click();
 await expect(page.getByText('Acknowledged',{exact:true})).toBeVisible();
 await page.getByRole('button',{name:'Add threshold rule'}).click();
 page.setDefaultTimeout(10000);
 let editor=page.getByRole('form',{name:'Create threshold rule'});
 await editor.getByRole('combobox',{name:'Metric',exact:true}).selectOption('loss_pct');
 await editor.getByRole('combobox',{name:'Trigger when',exact:true}).selectOption('lt');
 await editor.getByLabel('Threshold (%)',{exact:true}).fill('0.5');
 await editor.getByLabel('Recovery margin (%)').fill('1.5');
 await editor.getByLabel('Sustained seconds').fill('86400');
 await editor.getByLabel('Maximum observation gap (s)').fill('10800');
 await editor.getByLabel('Cooldown seconds').fill('604800');
 await editor.getByLabel('Enable this rule when saved',{exact:true}).check();
 await editor.getByRole('button',{name:'Save rule',exact:true}).click();
 await expect(editor.getByText(/Save not confirmed/)).toBeVisible();
 await expect(editor.getByRole('combobox',{name:'Metric',exact:true})).toBeDisabled();
 await editor.getByRole('button',{name:'Close editor'}).click();
 await expect(editor).toHaveCount(0);
 await page.getByRole('button',{name:'Resume unconfirmed rule'}).click();
 await expect(editor.getByRole('button',{name:'Retry same rule'})).toBeVisible();
 await editor.getByRole('button',{name:'Retry same rule'}).click();
 await expect(editor).toHaveCount(0);
 expect(ruleWrites).toHaveLength(2);expect(ruleWrites[0]).toEqual(ruleWrites[1]);
 await expect(page.getByText('3 of 64 rules')).toBeVisible();
 const secondRule=page.getByRole('region',{name:'Rule '+ruleTwo,exact:true});
 await secondRule.getByRole('button',{name:'Edit rule',exact:true}).click();
 editor=page.getByRole('form',{name:'Edit threshold rule'});
 await expect(editor.getByRole('combobox',{name:'Metric',exact:true})).toHaveCount(0);
 await expect(editor.getByText('Metric: Available memory (KiB)',{exact:true})).toBeVisible();
 await editor.getByLabel('Threshold (KiB)',{exact:true}).fill('15000');
 await editor.getByRole('button',{name:'Save rule',exact:true}).click();
 await expect(editor).toHaveCount(0);
 expect(ruleWrites[2].rule_id).toBe(ruleTwo);
 await expect(secondRule.getByText(/Less than 15000 KiB/)).toBeVisible();
 await secondRule.getByRole('button',{name:'Delete rule'}).click();
 await secondRule.getByRole('button',{name:'Cancel deletion'}).click();
 await expect(page.getByText('3 of 64 rules')).toBeVisible();
 await secondRule.getByRole('button',{name:'Delete rule'}).click();
 await secondRule.getByRole('button',{name:'Confirm delete rule'}).click();
 await expect(page.getByText('2 of 64 rules')).toBeVisible();
 await audit(page,'Alerts');
 page.setDefaultTimeout(10000);
 await openLegacyView(page,'Settings');
 await page.getByRole('button',{name:'Rename router',exact:true}).click();
 await page.getByLabel('Router name',{exact:true}).fill('Renamed fixture router');
 await page.getByRole('button',{name:'Save router name',exact:true}).click();
 await expect(page.getByRole('combobox',{name:'Router',exact:true})).toContainText('Renamed fixture router');
 await page.getByLabel('Client to label',{exact:true}).selectOption(clientId);
 await expect(page.getByText('Full pseudonymous ID',{exact:true})).toBeVisible();
 await page.getByLabel('Client label',{exact:true}).fill('   ');
 await expect(page.getByRole('button',{name:'Save client label',exact:true})).toBeDisabled();
 await page.getByLabel('Client label',{exact:true}).press('Enter');
 expect(clientLabelWrites).toBe(0);
 expect(clientName).toBe('Fixture phone');
 await page.getByLabel('Client label',{exact:true}).fill('Renamed fixture phone');
 await page.getByRole('button',{name:'Save client label',exact:true}).click();
 await expect(page.getByLabel('Client to label',{exact:true})).toContainText('Renamed fixture phone');
 await page.getByLabel('Client to label',{exact:true}).selectOption(clientId);
 await expect(page.getByLabel('Client label',{exact:true})).toHaveValue('Renamed fixture phone');
 await page.getByRole('button',{name:'Remove client label',exact:true}).click();
 await expect(page.getByText('0 of 256 saved labels')).toBeVisible();
 expect(clientName).toBeNull();
 expect(clientLabelWrites).toBe(2);
 await page.getByRole('button',{name:'Check registration capacity'}).click();
 await expect(page.getByText('Lifetime: 32768 / 32768.')).toBeVisible();
 await expect(page.getByText(/Rotating the token does not reset this limit/)).toBeVisible();
 await page.getByLabel('New router name').fill('Test router');
 await page.getByRole('button',{name:'Create V2 enrollment code'}).click();
 await expect(page.getByLabel('Enrollment code')).toHaveValue('nxe_'+'a'.repeat(64));
 await audit(page,'Settings');
 await page.getByRole('button',{name:'Clear displayed credential'}).click();
 await expect(page.getByLabel('Enrollment code')).toHaveCount(0);
 expect(exportReads).toBe(0);expect(loaded('V2DeviceExport')).toBe(false);
 await page.getByRole('button',{name:'Open retained data export'}).click();
 await expect(page.getByRole('heading',{name:'Export retained router data'})).toBeVisible();
 expect(exportReads).toBe(0);
 const retainedFile=page.waitForEvent('download');
 await page.getByRole('button',{name:'Download first export part'}).click();
 const records=(await readFile((await (await retainedFile).path())!,'utf8')).trim().split('\n').map(line=>JSON.parse(line));
 expect(records[0]).toMatchObject({type:'manifest',device,part:1});
 expect(records.at(-1)).toMatchObject({type:'footer',complete:true,continuation:null});
 expect(records[1].rows[0]).toEqual({rx_bytes:maxCounter,tx_bytes:'0'});
 expect(exportReads).toBe(records[0].sections.length);
 await expect(page.getByText(/verify that your browser saved it/)).toBeVisible();
 await audit(page,'Retained export');
 await page.getByRole('button',{name:'Close retained data export'}).click();
 const rotate=page.getByRole('button',{name:'Rotate device token',exact:true});
 await rotate.focus();
 await page.keyboard.press('Enter');
 const rotateConfirm=page.getByRole('region',{name:'Confirm rotate device credential'});
 await expect(rotateConfirm).toBeFocused();
 await page.keyboard.press('Tab');
 await expect(page.getByRole('button',{name:'Confirm rotate',exact:true})).toBeFocused();
 await page.keyboard.press('Tab');
 await expect(rotateConfirm.getByRole('button',{name:'Cancel',exact:true})).toBeFocused();
 await page.keyboard.press('Enter');
 await expect(rotate).toBeFocused();
 expect(rotationBodies).toHaveLength(0);
 await page.keyboard.press('Enter');
 await page.keyboard.press('Tab');
 await page.keyboard.press('Enter');
 await expect.poll(()=>rotationBodies.length).toBe(1);
 await page.getByRole('button',{name:'Home',exact:true}).click();
 await expect(page.getByRole('alert').filter({hasText:'A credential action is still in progress'})).toBeVisible();
 await setPreferences(page,true);
 await page.getByRole('button',{name:'Sign out',exact:true}).click();
 await expect(page.locator('details.ops-preferences')).toHaveJSProperty('open',false);
 expect(await page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})))).toBe(true);
 releaseRotation();
 await expect(page.getByRole('button',{name:'Retry credential change'})).toBeEnabled();
 await expect(page.getByRole('region',{name:'Credential change status'})).toBeFocused();
 await expect(page.getByRole('alert').filter({hasText:'A credential action is still in progress'})).toHaveCount(0);
 const confirmDismiss=async(action:()=>Promise<unknown>)=>{
  const prompt=page.waitForEvent('dialog',{timeout:10000});const pending=action();const dialog=await Promise.race([prompt,pending.then(()=>prompt)]);
  expect(dialog.type()).toBe('confirm');await dialog.dismiss();await pending;
 };
 await confirmDismiss(()=>page.getByRole('button',{name:'Home',exact:true}).click());
 await setPreferences(page,true);
 await confirmDismiss(()=>page.getByRole('button',{name:'Sign out',exact:true}).click());
 await setPreferences(page,false);
 await confirmDismiss(()=>page.getByRole('button',{name:'Discard unconfirmed attempt'}).click());
 await expect(page.getByRole('button',{name:'Retry credential change'})).toBeEnabled();
 await expect(page.getByLabel('Replacement device token')).toHaveCount(0);
 await audit(page,'Unconfirmed credential change');
 await page.getByRole('button',{name:'Retry credential change'}).click();
 await expect(page.getByLabel('Replacement device token')).toHaveValue(/^nxd_[a-f0-9]{64}$/);
 await expect(page.getByLabel('Replacement device token')).toBeFocused();
 const replacement=await page.getByLabel('Replacement device token').inputValue();
 const hash=await page.evaluate(async t=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(t))),x=>x.toString(16).padStart(2,'0')).join(''),replacement);
 expect(rotationBodies).toEqual([{expected_revision:'1',credential_hash:hash},{expected_revision:'1',credential_hash:hash}]);
 await confirmDismiss(()=>page.getByRole('button',{name:'Home',exact:true}).click());
 await expect(page.getByLabel('Replacement device token')).toHaveValue(replacement);
 await page.getByRole('button',{name:'Clear displayed credential'}).click();
 expect(await page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})))).toBe(false);
 capacityAvailable=true;
 await page.getByRole('button',{name:'Check registration capacity'}).click();
 await page.getByRole('button',{name:'Retire exhausted device and create successor'}).click();
 await expect(page.getByRole('region',{name:'Confirm permanent retirement'})).toBeFocused();
 await page.getByRole('button',{name:'Confirm permanent retirement'}).click();
 await expect(page.getByRole('button',{name:'Retry successor creation'})).toBeEnabled();
 await confirmDismiss(()=>page.getByRole('button',{name:'Home',exact:true}).click());
 await confirmDismiss(()=>page.getByRole('button',{name:'Discard unconfirmed successor attempt'}).click());
 expect(await page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})))).toBe(true);
 await expect(page.getByRole('button',{name:'Check registration capacity'})).toBeDisabled();
 await expect(page.getByRole('button',{name:'Rotate device token',exact:true})).toBeDisabled();
 await page.getByRole('button',{name:'Retry successor creation'}).click();
 await expect(page.getByLabel('Successor replacement token')).toHaveValue(/^nxd_[a-f0-9]{64}$/);
 await expect(page.getByLabel('Successor replacement token')).toBeFocused();
 const successorToken=await page.getByLabel('Successor replacement token').inputValue();
 const successorHash=await page.evaluate(async t=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(t))),x=>x.toString(16).padStart(2,'0')).join(''),successorToken);
 expect(successorBodies).toHaveLength(2);expect(successorBodies[0].credential_hash).toBe(successorHash);
 await expect(page.getByText(successorBodies[0].successor_id,{exact:true})).toBeVisible();
 await audit(page,'Successor recovery');
 await page.getByRole('button',{name:'Clear displayed successor credential'}).click();
 expect(await page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})))).toBe(false);
 await expect(page.getByRole('button',{name:'Rotate device token',exact:true})).toBeDisabled();
 expect(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth)).toBe(true);
 // Reflow: 320 CSS px approximates a 1280px desktop at 400% zoom.
 // CSS zoom is a reproducible enlarged-content stress test, not manual browser zoom.
 // Product navigation and data budgets are exercised separately from legacy bookmarks.
 productFixture=true;
 const primary=page.getByRole('navigation',{name:'V2 workspace sections'});
 const more=primary.locator('.ops-secondary-nav > summary');
 if(await more.isVisible()){
  await more.focus();await page.keyboard.press('Enter');
  await expect(primary.getByRole('button',{name:'Activity',exact:true})).toBeVisible();
  await auditTheme(page,'More navigation open (dark)');
  await primary.getByRole('button',{name:'Activity',exact:true}).focus();
  await page.keyboard.press('Escape');
  await expect(more).toBeFocused();
  await expect(primary.getByRole('button',{name:'Activity',exact:true})).toHaveCount(0);
 }
 await navigatePrimary(page,'Home');
 await expect(page.getByRole('region',{name:'Current measurements',exact:true})).toBeVisible();
 await page.getByRole('button',{name:'View Upload history',exact:true}).click();
 await expect(page.getByLabel('Metric',{exact:true})).toHaveValue('traffic');
 await expect(page.getByLabel('Chart metric')).toHaveValue('secondary');
 await expect(page).toHaveURL(/metric=secondary/);
 await navigatePrimary(page,'Home');
 await expect(page.getByRole('region',{name:'Current measurements',exact:true})).toBeVisible();
 const sharedOverviewReads=paths.filter(p=>p.includes('/rpc/owner_overview')).length;
 await navigatePrimary(page,'Network');
 await expect(page.getByRole('navigation',{name:'Network views'})).toBeVisible();
 await expect(page.getByRole('region',{name:'Connectivity evidence'})).toBeVisible();
 await expect(page.getByRole('table',{name:'Connectivity probes (not proof of internet availability)'})).toBeVisible();
 await expect(page.getByLabel('Reported probe outcomes')).toContainText('Reached target');
 await page.getByText('Probe sample counts and capture details',{exact:true}).click();
 await expect(page.getByRole('table',{name:'Probe sample quality'})).toBeVisible();
 await page.getByText('Probe sample counts and capture details',{exact:true}).click();
 await audit(page,'Product Network internet');
 await setPreferences(page,true);
 await auditTheme(page,'Network preferences open (dark)');
 await setPreferences(page,false);

 await page.getByRole('button',{name:'Wi-Fi',exact:true}).click();
 await expect(page.getByText(/bounded association snapshot/)).toBeVisible();
 await expect(page.getByRole('region',{name:'Wi-Fi evidence'})).toBeVisible();
 await expect(page.getByRole('table',{name:'Pseudonymous clients (reported subset)'})).toBeVisible();
 await page.getByLabel('Sort Wi-Fi clients').selectOption('rx');
 await expect(page.getByText('Comparable interval rates reported: Rx 1/2 · Tx 1/2. Unknown rates sort last.')).toBeVisible();
 await expect(page.getByText('Client list incomplete: 1 of 2 stations reported individually.')).toBeVisible();
 await verifyNarrowTaskNav(page,'Network');
 await audit(page,'Product Network Wi-Fi');
 await page.getByRole('button',{name:'Traffic management',exact:true}).click();
 await expect(page.getByRole('region',{name:'Reported queue delay'})).toBeVisible();
 await expect(page.getByRole('table',{name:'Reported queue snapshot'})).toBeVisible();
 await page.getByText('Exact queue counters and attachment details',{exact:true}).click();
 await expect(page.getByRole('table',{name:'Kernel queue disciplines'})).toBeVisible();
 await page.getByText('Exact queue counters and attachment details',{exact:true}).click();
 await audit(page,'Product Network SQM');
 await page.getByRole('button',{name:'Interfaces & services',exact:true}).click();
 await audit(page,'Product Network interfaces');
 await navigatePrimary(page,'System');
 await expect(page.getByRole('region',{name:'Current measurements'})).toContainText('Available RAM');
 await audit(page,'Product System resources');
 await page.getByRole('button',{name:'Tasks & services',exact:true}).click();
 await expect(page.getByRole('region',{name:'Process memory evidence'})).toBeVisible();
 await expect(page.getByRole('table',{name:'Service cgroup resources'})).toBeVisible();
 await page.getByRole('button',{name:'Process groups',exact:true}).click();
 await expect(page.getByLabel('Search process groups')).toBeVisible();
 await page.getByRole('button',{name:'Individual tasks',exact:true}).click();
 await expect(page.getByLabel('Search memory tasks')).toBeVisible();
 await page.getByRole('button',{name:'Service cgroups',exact:true}).click();
 await audit(page,'Product System tasks');
 await page.getByRole('button',{name:'Kernel & hardware',exact:true}).click();
 await audit(page,'Product System kernel');
 await page.getByRole('button',{name:'Firmware & packages',exact:true}).click();
 await audit(page,'Product System firmware');
 expect(paths.filter(p=>p.includes('/rpc/owner_overview')).length).toBe(sharedOverviewReads);
 await navigatePrimary(page,'Usage');
 await expect(page.locator('.product-usage-leading .billing-total')).toBeVisible();
 await expect(page.getByText('Change period type or ledger',{exact:true})).toBeVisible();
 await expect(page.getByRole('region',{name:'Billing period and ledger controls'})).toBeHidden();
 await audit(page,'Product Usage period');
 await page.getByRole('button',{name:'Daily history',exact:true}).click();
 await expect(page.getByRole('region',{name:'Daily usage history'})).toBeVisible();
 await expect(page.getByRole('region',{name:'Daily usage table scroll area'})).toBeVisible();
 await expect(page.getByRole('region',{name:'Selected daily usage'})).toBeVisible();
 const days=page.locator('.product-daily-row');
 if(await page.getByRole('button',{name:'Show last seven days'}).count()){
  const fullDays=await days.count();
  expect(fullDays).toBeGreaterThan(7);
  await page.getByRole('button',{name:'Show last seven days'}).click();
  await expect(days).toHaveCount(7);
  await page.getByRole('button',{name:/^Show all \d+ days$/}).click();
  await expect(days).toHaveCount(fullDays);
 }
 if((page.viewportSize()?.width??0)===390){
  const rowCount=await page.getByRole('navigation',{name:'Usage views'}).getByRole('button').evaluateAll(es=>new Set(es.map(e=>Math.round(e.getBoundingClientRect().top))).size);
  console.log('Three-task nav geometry '+JSON.stringify({name:'Usage',width:390,rows:rowCount}));
 }
 await audit(page,'Product Usage daily');
 await page.getByRole('button',{name:'Imported archive',exact:true}).click();
 await expect(page.getByRole('region',{name:'Imported telemetry archive view'})).toBeVisible();
 await audit(page,'Product Usage archive');
 await navigatePrimary(page,'Activity');
 await expect(page.getByRole('heading',{name:'Incidents',exact:true})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Threshold rules',exact:true})).toHaveCount(0);
 await expect(page.getByLabel('Returned incident counts')).toBeVisible();
 await page.getByLabel('Incident filter').selectOption('unacknowledged');
 await page.getByLabel('Incident filter').selectOption('all');
 if((page.viewportSize()?.width??0)===390){
  const rowCount=await page.getByRole('navigation',{name:'Activity views'}).getByRole('button').evaluateAll(es=>new Set(es.map(e=>Math.round(e.getBoundingClientRect().top))).size);
  console.log('Three-task nav geometry '+JSON.stringify({name:'Activity',width:390,rows:rowCount}));
  expect(rowCount).toBe(1);
 }
 await audit(page,'Product Activity incidents');
 await page.getByRole('button',{name:'Logs & critical events',exact:true}).click();
 await audit(page,'Product Activity logs');
 await page.getByRole('button',{name:'Diagnostics',exact:true}).click();
 await expect(page.getByRole('group',{name:'Diagnostic request filter'})).toBeVisible();
 await page.getByRole('group',{name:'Diagnostic request filter'}).getByRole('button',{name:'Active',exact:true}).click();
 await page.getByRole('group',{name:'Diagnostic request filter'}).getByRole('button',{name:'All returned',exact:true}).click();
 await audit(page,'Product Activity diagnostics');
 await navigatePrimary(page,'Settings');
 await verifyNarrowTaskNav(page,'Settings');
 await audit(page,'Product Settings connection');
 await page.getByRole('button',{name:'Display & account',exact:true}).click();
 await expect(page.getByRole('group',{name:'Display theme'})).toBeVisible();
 await page.getByRole('group',{name:'Display theme'}).getByRole('button',{name:'Light',exact:true}).click();
 await expect(page.locator('html')).toHaveAttribute('data-theme','light');
 await page.getByRole('group',{name:'Display theme'}).getByRole('button',{name:'Dark',exact:true}).click();
 await page.getByLabel('Display timezone (IANA)').fill('UTC');
 await page.getByRole('button',{name:'Apply display timezone'}).click();
 await expect(page.getByText('Current: UTC (browser preference)',{exact:false})).toBeVisible();
 await page.getByRole('button',{name:'Use reported router timezone'}).click();
 await audit(page,'Product Settings display');
 await page.getByRole('button',{name:'Alert rules & notifications',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Threshold rules',exact:true})).toBeVisible();
 await expect(page.getByRole('heading',{name:'Incidents',exact:true})).toHaveCount(0);
 await audit(page,'Product Settings alerts');
 await page.getByRole('button',{name:'Data & privacy',exact:true}).click();
 await expect(page.getByRole('region',{name:'Data deletion',exact:true})).toBeVisible();
 await expect(page.getByRole('region',{name:'Existing device access',exact:true})).toHaveCount(0);
 await audit(page,'Product Settings privacy');
 await navigatePrimary(page,'Reporting');
 await expect(page.getByRole('heading',{name:'Reporting evidence',exact:true})).toBeVisible();
 await expect(page.getByRole('region',{name:'Reporting status summary'})).toBeVisible();
 await page.getByRole('group',{name:'Collector state filters'}).getByRole('button',{name:/Needs inspection/}).click();
 await expect(page.getByRole('group',{name:'Collector state filters'}).getByRole('button',{name:/Needs inspection/})).toHaveAttribute('aria-pressed','true');
 await page.getByRole('group',{name:'Measurement categories'}).getByRole('button',{name:'System resources',exact:true}).click();
 await expect(page.locator('.ops-applied-report-filter')).toContainText('Category: System resources. Reported state: Needs inspection.');
 await page.getByRole('button',{name:'Reset collector filters',exact:true}).click();
 await expect(page.locator('.ops-applied-report-filter')).toContainText('Category: All collectors. Reported state: All reported states.');
 await expect(page.getByRole('group',{name:'Collector state filters'}).getByRole('button',{name:/^All reported states/})).toHaveAttribute('aria-pressed','true');
 const beforeDirectHistoryDetails=paths.filter(p=>p.endsWith('/collector_latest')).length;
 await expect(collector('CPU').getByRole('button',{name:/^View details:/})).toHaveAttribute('aria-expanded','false');
 await collector('CPU').getByRole('button',{name:'View CPU history',exact:true}).click();
 await expect(page.getByLabel('Metric',{exact:true})).toHaveValue('cpu');
 expect(paths.filter(p=>p.endsWith('/collector_latest')).length).toBe(beforeDirectHistoryDetails);
 await navigatePrimary(page,'Reporting');
 await expect(collector('CPU')).toContainText(/\d+ (s|min|h) before snapshot/);
 await expect(collector('CPU')).not.toContainText(/\d+ (s|min|h) ago/);
 await audit(page,'Product Reporting evidence');
 await expect(primary.getByRole('button',{name:'Reporting',exact:true,includeHidden:true})).toHaveAttribute('aria-current','page');
 await navigatePrimary(page,'Home');
 await navigatePrimary(page,'Reporting');
 await expect(page.getByRole('region',{name:'Reporting status summary'})).toBeVisible();
 await expect(primary.getByRole('button',{name:'Reporting',exact:true,includeHidden:true})).toHaveAttribute('aria-current','page');
 await expect(primary.locator('[aria-current=page]')).toHaveCount(1);

 await navigatePrimary(page,'Explore');
 await page.getByRole('button',{name:'Slow internet',exact:true}).click();
 const beforeRangeChange=historyReads;
 await page.getByRole('group',{name:'Set draft comparison time range'}).getByRole('button',{name:'6 hours',exact:true}).click();
 const fromInput=page.getByLabel('Comparison start (UTC)'),toInput=page.getByLabel('Comparison end (UTC, exclusive)');
 expect(Date.parse((await toInput.inputValue())+'Z')-Date.parse((await fromInput.inputValue())+'Z')).toBe(6*3600000);
 await page.getByRole('group',{name:'Set draft comparison time range'}).getByRole('button',{name:'24 hours',exact:true}).click();
 expect(historyReads).toBe(beforeRangeChange);
 await page.getByRole('button',{name:'Load comparison',exact:true}).click();
 await expect(page.getByRole('heading',{name:'Comparison · fixed requested range'})).toBeVisible();
 await expect(page.getByRole('region',{name:'WAN traffic per bucket comparison track'})).toBeVisible();
 await expect(page.getByRole('region',{name:'Successful IPv4 probe latency comparison track'})).toBeVisible();
 const wanTrack=page.getByRole('region',{name:'WAN traffic per bucket comparison track'});
 await expect(wanTrack.getByRole('img',{name:'WAN traffic per bucket chart'})).toBeVisible();
 await expect(wanTrack.getByText('Upload (dashed)',{exact:true})).toBeVisible();
 await wanTrack.locator('summary').filter({hasText:'exact retained records'}).click();
 await expect(wanTrack.getByRole('columnheader',{name:'Upload (B)',exact:true})).toBeVisible();
 await wanTrack.locator('summary').filter({hasText:'exact retained records'}).click();
 const pairedReads=historyReads;
 await page.getByRole('button',{name:'Zoom in',exact:true}).click();
 await page.getByRole('button',{name:'Reset zoom',exact:true}).click();
 await page.getByRole('slider',{name:'Inspect common time'}).press('ArrowRight');
 expect(historyReads).toBe(pairedReads);
 await page.getByText('Edit comparison range or metrics',{exact:true}).click();
 await page.getByRole('checkbox',{name:'CPU sample mean',exact:true}).check();
 await page.getByRole('button',{name:'Load comparison'}).click();
 await expect(page.getByRole('region',{name:'CPU sample mean comparison track'})).toBeVisible();
 await expect.poll(()=>historyReads).toBe(pairedReads+1);
 await expect(page.locator('details.product-comparison-edit')).toHaveJSProperty('open',false);
 await audit(page,'Product Explore comparison');
 await navigatePrimary(page,'Network');
 await page.getByRole('button',{name:'Traffic management',exact:true}).click();
 await page.getByRole('checkbox',{name:'wan · cake · 1: · root'}).check();
 const selectedBeforeReturn=selectedReads;
 await page.getByRole('button',{name:'Inspect selected history'}).click();
 await expect(page.getByRole('heading',{name:'Selected SQM history'})).toBeVisible();
 expect(selectedReads).toBe(selectedBeforeReturn);
 await page.getByRole('button',{name:'Back to collector details'}).click();
 await expect(page.getByRole('region',{name:'Network section',exact:true})).toBeFocused();
 await expect(page.getByRole('button',{name:'Traffic management',exact:true})).toHaveAttribute('aria-pressed','true');
 await expect(page.getByRole('table',{name:'Reported queue snapshot'})).toBeVisible();
 productFixture=false;
 const original=page.viewportSize()!;
 const headings:Record<string,string>={Overview:'Router live state',History:'Historical telemetry',Logs:'System events',Usage:'Monthly internet usage',Diagnostics:'Diagnostic requests',Alerts:'Threshold rules',Settings:'Router credentials'};
 await page.setViewportSize({width:320,height:900});
 for(const section of ['Overview','History','Logs','Usage','Diagnostics','Alerts','Settings']){
  await openLegacyView(page,section);
  await expect(page.getByRole('region',{name:section+' section'})).toBeFocused();
  await expect(page.getByRole('heading',{name:headings[section],exact:true})).toBeVisible();
  await expect(page.getByText('Loading observations…',{exact:true})).toHaveCount(0);
  expect.soft(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),section+' 320px reflow').toBe(true);
 }
 await page.setViewportSize({width:640,height:1000});
 await page.evaluate(()=>{document.documentElement.style.zoom='2';});
 for(const section of ['Overview','History','Logs','Usage','Diagnostics','Alerts','Settings']){
  await openLegacyView(page,section);
  await expect(page.getByRole('region',{name:section+' section'})).toBeFocused();
  await expect(page.getByRole('heading',{name:headings[section],exact:true})).toBeVisible();
  await expect(page.getByText('Loading observations…',{exact:true})).toHaveCount(0);
  expect.soft(await page.evaluate(()=>document.documentElement.scrollWidth<=document.documentElement.clientWidth),section+' enlarged content reflow').toBe(true);
 }
 await page.evaluate(()=>{document.documentElement.style.zoom='';});
 await page.setViewportSize(original);
 // Actual destructive operation is mocked against disposable fixture only.
 await openLegacyView(page,'Settings');
 const historyErase=page.getByRole('button',{name:'Review history deletion'});
 await historyErase.click();
 await expect(page.getByRole('region',{name:'Confirm history deletion'})).toBeFocused();
 await expect(page.getByRole('button',{name:'Review router deletion'})).toBeDisabled();
 await expect(page.getByRole('button',{name:'Permanently delete telemetry history'})).toBeDisabled();
 await audit(page,'History deletion confirmation');
 await page.getByRole('button',{name:'Cancel history deletion'}).click();
 await expect(historyErase).toBeFocused();
 await historyErase.click();
 await page.getByLabel('Type the full device ID to confirm history deletion').fill(device);
 await page.getByRole('button',{name:'Permanently delete telemetry history'}).click();
 await expect(page.getByText(/Exact billing, device access and alert records were retained/)).toBeVisible();
 await expect(page.getByRole('combobox',{name:/^Router/})).toContainText('Renamed fixture router');
 const erase=page.getByRole('button',{name:'Review router deletion'});
 await erase.click();
 const erasePanel=page.getByRole('region',{name:'Confirm router deletion'});
 await expect(erasePanel).toBeFocused();
 await expect(page.getByRole('button',{name:'Permanently delete selected router'})).toBeDisabled();
 await audit(page,'Deletion confirmation');
 await page.getByRole('button',{name:'Cancel deletion'}).click();
 await expect(erase).toBeFocused();
 expect(eraseAttempts).toHaveLength(0);
 await erase.click();
 await page.getByLabel('Type the full device ID to confirm').fill(device);
 await page.getByRole('button',{name:'Permanently delete selected router'}).click();
 await expect(page.getByText('The selected router and its retained V2 database history were deleted.')).toBeVisible();
 await expect(page.getByRole('combobox',{name:/^Router/})).toContainText('No V2 routers');
 await expect(page.getByRole('button',{name:'Home',exact:true})).toBeDisabled();
 expect(eraseAttempts).toHaveLength(1);
 expect(errors).toEqual([]);
});

// Deterministic polling/recovery workload: no real sleeps across minute intervals,
// no hosted requests. Separate from the accessibility/feature walkthrough.
test('inventory and live polling recover without hidden-tab reads or stale selection',async({page})=>{
 test.setTimeout(60000);
 const owner='00000000-0000-4000-8000-000000000001',id='10000000-0000-4000-8000-000000000001';
 const now=new Date('2026-11-30T12:30:00Z');
 const user={id:owner,aud:'authenticated',role:'authenticated',email:'fixture@example.test',app_metadata:{provider:'email'},user_metadata:{},created_at:now.toISOString()};
 const token=['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',Buffer.from(JSON.stringify({sub:owner,role:'authenticated',exp:+now/1000+86400,iat:+now/1000})).toString('base64url'),'fixture-signature'].join('.');
 const secondId='10000000-0000-4000-8000-000000000002';
 let inventory:'empty'|'error'|'one'|'two'='empty',deviceReads=0,liveReads=0;
 let logoutReads=0,failLogout=true,releaseLogout:()=>void=()=>{};const logoutHeld=new Promise<void>(r=>{releaseLogout=r;});
 let liveMode:'normal'|'error'|'disconnected'|'unregistered'|'awaiting'|'wrong-device'='normal';
 let holdLive:Promise<void>|null=null,releaseLive:()=>void=()=>{};
 function holdNext(){holdLive=new Promise<void>(resolve=>{releaseLive=resolve;});}
 function release(){const done=releaseLive;holdLive=null;done();}
 const errors:string[]=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.addInitScript(()=>{
  let visibility:DocumentVisibilityState='visible';
  Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>visibility});
  Object.defineProperty(document,'fixtureVisibility',{value:(next:DocumentVisibilityState)=>{visibility=next;document.dispatchEvent(new Event('visibilitychange'));}});
  const nativeFetch=window.fetch.bind(window);
  const counters={liveAborts:0};
  Object.defineProperty(window,'fixtureReadCounters',{value:counters});
  window.fetch=(input,init)=>{
   const url=typeof input==='string'?input:input instanceof URL?input.href:input.url;
   const signal=init?.signal;
   if(!url.includes('/rpc/owner_overview')||!signal)return nativeFetch(input,init);
   const aborted=()=>{counters.liveAborts++;};
   signal.addEventListener('abort',aborted,{once:true});
   return nativeFetch(input,init).finally(()=>signal.removeEventListener('abort',aborted));
  };
 });
 await page.route('https://fixture.supabase.co/**',async route=>{
  const p=new URL(route.request().url()).pathname;
  const reply=(data:unknown,status=200)=>route.fulfill({status,contentType:'application/json',headers:{'Access-Control-Allow-Origin':'*'},body:JSON.stringify(data)});
  if(p.endsWith('/token'))return reply({access_token:token,refresh_token:'fixture-refresh-token',token_type:'bearer',expires_in:86400,user});
  if(p.endsWith('/user'))return reply(user);
  if(p.endsWith('/logout')){expect(new URL(route.request().url()).searchParams.get('scope')).toBe('local');logoutReads++;if(failLogout){await logoutHeld;return reply({message:'Fixture sign-out refused',error_code:'validation_failed'},400);}return reply({});}
  if(p.endsWith('/devices')){
   deviceReads++;
   return inventory==='error'?reply({message:'Fixture inventory unavailable'},400):reply(inventory==='two'?[{id,name:'Polling fixture'},{id:secondId,name:'Second fixture'}]:inventory==='one'?[{id,name:'Polling fixture'}]:[]);
  }
  if(p.endsWith('/alert_rules')||p.endsWith('/alert_incidents')||p.endsWith('/client_names'))return reply([]);
  if(p.endsWith('/rpc/owner_overview')){
   const requested=route.request().postDataJSON().p_device;expect([id,secondId]).toContain(requested);
   const n=++liveReads;
   const pending=holdLive;
   if(pending)await pending;
   try{
    if(liveMode==='error')return await reply({message:'Fixture cloud overview unavailable'},503);
    return await reply({device_id:liveMode==='wrong-device'?'10000000-0000-4000-8000-000000000003':requested,observed_at:now.toISOString(),heartbeat_ms:60000,router_timezone:liveMode==='unregistered'?null:{zone:requested===secondId?'America/New_York':'UTC',producer_key:'1',source_ms:1000,effective_at:now.toISOString()},live:liveMode==='unregistered'?null:{structure_revision:'1',active_producer_key:'1',registered_at:now.toISOString(),last_active_receipt_at:liveMode==='awaiting'?null:liveMode==='disconnected'?new Date(+now-181000).toISOString():now.toISOString(),summary:{cpu:{revision:String(n),producer_key:'1',source_ms:n*1000,effective_at:now.toISOString(),status:1,clock_quality:2,values:{cpu_pct:n,load1:0}}}},cadence:null,maintenance:{status:'never_run',last_run_at:null,gap_started_at:null,gap_detected_at:null}});
   }catch(error){if(!pending)throw error;/* deliberate client cancellation */}
  }
  throw new Error('Unexpected fixture read '+p);
 });
 await page.route('**/api/v2/**',async route=>{
  const path=new URL(route.request().url()).pathname;
  // This fixture advances its simulated clock beyond the original issue time.
  // Issue a new one-use code relative to the clock AT THIS REQUEST.
  const issuedAt=path.endsWith('/enrollment')?await page.evaluate(()=>Date.now()):null;
  const data=issuedAt!==null?{token:'nxe_'+'a'.repeat(64),expires_at:new Date(issuedAt+600000).toISOString()}:
   {daily_used:0,daily_limit:64,lifetime_used:1,lifetime_limit:32768,next_day_at:now.toISOString(),storage_status:'available',revoked:false,revision:'1'};
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
 });
 await page.routeWebSocket('wss://fixture.supabase.co/**',socket=>socket.close());
 await page.clock.install({time:now});
 await page.goto('/#v2/Overview');
 await page.getByLabel('Email address').fill('fixture@example.test');
 await page.getByLabel('Password',{exact:true}).fill('fixture-password');
 await page.getByRole('button',{name:/sign in/i}).click();
 await expect(page.getByRole('combobox',{name:/^Router/})).toContainText('No V2 routers');
 expect(deviceReads).toBe(1);expect(liveReads).toBe(0);
 const nav=page.getByRole('navigation',{name:'V2 workspace sections'});
 await expect(nav.getByRole('button',{name:'Settings',exact:true,includeHidden:true})).toHaveAttribute('aria-current','page');
 await expect(nav.getByRole('button',{name:'Reporting',exact:true,includeHidden:true})).toBeDisabled();
 await expect(nav.locator('[aria-current=page]')).toHaveCount(1);
 await captureState(page,'No routers');

 inventory='error';
 await page.clock.fastForward(61000);
 await expect(page.getByText('Fixture inventory unavailable')).toBeVisible();
 expect(deviceReads).toBe(2);expect(liveReads).toBe(0);
 await captureState(page,'Inventory failure');

 inventory='one';
 await page.clock.fastForward(61000);
 await expect(page.getByRole('combobox',{name:/^Router/})).toContainText('Polling fixture');
 await expect(page.getByRole('region',{name:'CPU measurement',exact:true}).getByText('1%',{exact:true})).toBeVisible();
 const before=deviceReads,liveBefore=liveReads;
 await page.clock.fastForward(61000);
 await expect(page.getByRole('region',{name:'CPU measurement',exact:true}).getByText((liveBefore+1)+'%',{exact:true})).toBeVisible();
 expect(deviceReads).toBe(before);

 const visible=(next:DocumentVisibilityState)=>page.evaluate(v=>(document as Document&{fixtureVisibility:(s:DocumentVisibilityState)=>void}).fixtureVisibility(v),next);
 await visible('hidden');
 const hiddenDevices=deviceReads,hiddenLive=liveReads;
 await page.clock.fastForward(15*60000);
 expect(deviceReads).toBe(hiddenDevices);expect(liveReads).toBe(hiddenLive);
 await visible('visible');
 await expect(page.getByRole('region',{name:'CPU measurement',exact:true}).getByText((hiddenLive+1)+'%',{exact:true})).toBeVisible();
 await expect.poll(()=>deviceReads).toBe(hiddenDevices+1);

 inventory='error';
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByText('Fixture inventory unavailable')).toBeVisible();
 await expect(page.getByRole('combobox',{name:/^Router/})).toContainText('Polling fixture');
 const failed=deviceReads;
 inventory='empty';
 await page.clock.fastForward(61000);
 await expect(page.getByRole('combobox',{name:/^Router/})).toContainText('No V2 routers');
 expect(deviceReads).toBe(failed+1);
 await expect(page.getByRole('button',{name:'Home',exact:true})).toBeDisabled();

 await page.getByRole('button',{name:'Pause auto-refresh'}).click();
 const paused=deviceReads;
 inventory='one';
 await page.clock.fastForward(180000);
 expect(deviceReads).toBe(paused);
 const resumeLive=liveReads;
 await page.getByRole('button',{name:'Resume auto-refresh'}).click();
 await expect(page.getByRole('combobox',{name:/^Router/})).toContainText('Polling fixture');
 expect(deviceReads).toBe(paused+1);
 // An off-grid manual refresh should not delay the next live poll by
 // nearly two minutes. Run the simulated clock through timer deadlines.
 await expect(page.getByRole('heading',{name:'Router live state'})).toBeVisible();
 await expect.poll(()=>liveReads).toBe(resumeLive+1);
 await expect(page.getByRole('region',{name:'CPU measurement',exact:true}).getByText((resumeLive+1)+'%',{exact:true})).toBeVisible();
 expect(liveReads).toBe(resumeLive+1);
 await page.clock.fastForward(30000);
 const manual=liveReads;
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByRole('region',{name:'CPU measurement',exact:true}).getByText((manual+1)+'%',{exact:true})).toBeVisible();
 const afterManual=liveReads;
 await page.clock.runFor(61000);
 await expect(page.getByRole('region',{name:'CPU measurement',exact:true}).getByText((afterManual+1)+'%',{exact:true})).toBeVisible();
 expect(liveReads).toBe(afterManual+1);
 // Observe the real browser Fetch AbortSignal while the response is held,
 // not just the absence of new requests after hiding or pausing.
 const aborts=()=>page.evaluate(()=>(window as Window&{fixtureReadCounters:{liveAborts:number}}).fixtureReadCounters.liveAborts);
 const firstAbort=await aborts();
 holdNext();
 await page.clock.fastForward(61000);
 await expect.poll(()=>liveReads).toBe(afterManual+2);
 await visible('hidden');
 await expect.poll(aborts).toBe(firstAbort+1);
 release();
 await visible('visible');
 await expect(page.getByRole('region',{name:'CPU measurement',exact:true}).getByText((afterManual+3)+'%',{exact:true})).toBeVisible();
 expect(liveReads).toBe(afterManual+3);
 await expect(page.getByText('Could not refresh observations',{exact:true})).toHaveCount(0);

 holdNext();
 await page.clock.fastForward(61000);
 await expect.poll(()=>liveReads).toBe(afterManual+4);
 await page.getByRole('button',{name:'Pause auto-refresh'}).click();
 await expect.poll(aborts).toBe(firstAbort+2);
 release();
 await visible('hidden');
 await page.clock.fastForward(180000);
 await visible('visible');
 expect(liveReads).toBe(afterManual+4);
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByRole('region',{name:'CPU measurement',exact:true}).getByText((afterManual+5)+'%',{exact:true})).toBeVisible();
 expect(liveReads).toBe(afterManual+5);
 await expect(page.getByText(/Auto-refresh paused. Displayed freshness/)).toBeVisible();
 await captureState(page,'Auto-refresh paused');
 // Cloud read failure must not be mistaken for a new disconnected receipt.
 liveMode='error';
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByText(/Cached view; refresh failed. Cloud read degraded/)).toBeVisible();
 await captureState(page,'Cached view refresh failure');
 await expect(page.getByRole('region',{name:'CPU measurement',exact:true}).getByText((afterManual+5)+'%',{exact:true})).toBeVisible();
 await expect(page.getByText(/Transport disconnected or delayed/)).toHaveCount(0);
 liveMode='disconnected';
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByText(/Transport disconnected or delayed/)).toBeVisible();
 await captureState(page,'Transport disconnected');
 await expect(page.getByText(/Cached view; refresh failed/)).toHaveCount(0);
 liveMode='unregistered';
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByText(/No accepted live snapshot/)).toBeVisible();
 await expect(page.getByText(/Transport disconnected or delayed/)).toHaveCount(0);
 liveMode='awaiting';
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByText(/Awaiting first active upload/)).toBeVisible();
 await captureState(page,'Awaiting first upload');
 liveMode='wrong-device';
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByText('Unexpected overview device')).toBeVisible();
 await expect(page.getByText(/Awaiting first active upload/)).toBeVisible();
 liveMode='normal';
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByText(/Recently connected/)).toBeVisible();
 await expect(page.getByText('Unexpected overview device')).toHaveCount(0);
 const zoneSummary=page.locator('.ops-zone-summary');
 await expect(zoneSummary).toContainText('UTC (reported router timezone)');
 inventory='two';
 await page.getByRole('button',{name:'Refresh',exact:true}).click();
 await expect(page.getByRole('combobox',{name:/^Router/})).toContainText('Second fixture');
 await expect(page.getByText(/Recently connected/)).toBeVisible();
 await openLegacyView(page,'Alerts');
 await expect(page.getByRole('heading',{name:'Incidents'})).toBeVisible();
 const seedBefore=liveReads;
 // A held read on the other page must not expose the previous router zone,
 // and changing back aborts that exact in-flight request.
 holdNext();
 await page.getByRole('combobox',{name:/^Router/}).selectOption(secondId);
 await expect.poll(()=>liveReads).toBe(seedBefore+1);
 await expect(zoneSummary).toContainText('fallback; router timezone unavailable');
 const beforeSeedAbort=await aborts();
 await page.getByRole('combobox',{name:/^Router/}).selectOption(id);
 await expect.poll(aborts).toBe(beforeSeedAbort+1);
 release();
 await expect(zoneSummary).toContainText('UTC (reported router timezone)');
 liveMode='wrong-device';
 await page.getByRole('combobox',{name:/^Router/}).selectOption(secondId);
 await expect(page.getByText('Router timezone could not be read. Using the fallback timezone.')).toBeVisible();
 await expect(zoneSummary).toContainText('fallback; router timezone unavailable');
 liveMode='normal';
 await page.getByRole('button',{name:'Retry router timezone'}).click();
 await expect(zoneSummary).toContainText('America/New_York (reported router timezone)');
 const seeded=liveReads;
 await page.clock.fastForward(10*60000);
 expect(liveReads).toBe(seeded);
 await page.getByRole('button',{name:'Resume auto-refresh'}).click();
 await page.clock.fastForward(10*60000);
 expect(liveReads).toBe(seeded);
 // A browser preference applies regardless of selected router, and reset
 // seeds only the newly selected router if necessary.
 await editDisplayTimezone(page);
 await page.getByLabel('Display timezone (IANA)').fill('Asia/Tokyo');
 await page.getByRole('button',{name:'Apply display timezone'}).click();
 await page.getByRole('combobox',{name:/^Router/}).selectOption(id);
 await expect(zoneSummary).toContainText('Asia/Tokyo (browser preference)');
 expect(liveReads).toBe(seeded);
 if(!await page.getByLabel('Display timezone (IANA)').isVisible())await editDisplayTimezone(page);
 await page.getByRole('button',{name:'Use reported router timezone'}).click();
 await expect(zoneSummary).toContainText('UTC (reported router timezone)');
 expect(liveReads).toBe(seeded+1);
 await setPreferences(page,false);
 await openLegacyView(page,'Settings');
 await page.getByLabel('New router name').fill('Fixture enrollment');
 await page.getByRole('button',{name:'Create V2 enrollment code'}).click();
 const code=page.getByLabel('Enrollment code');
 await expect(code).toBeVisible();
 const picker=page.getByRole('combobox',{name:/^Router/});
 const ask=async(action:()=>Promise<unknown>,accept=false)=>{
  const prompted=page.waitForEvent('dialog');const pending=action();const dialog=await prompted;
  expect(dialog.type()).toBe('confirm');if(accept)await dialog.accept();else await dialog.dismiss();await pending;
 };
 await ask(()=>picker.selectOption(secondId));await expect(picker).toHaveValue(id);await expect(code).toBeVisible();
 await ask(()=>picker.selectOption(secondId),true);await expect(picker).toHaveValue(secondId);await expect(code).toHaveCount(0);
 expect(await page.evaluate(()=>!window.dispatchEvent(new Event('beforeunload',{cancelable:true})))).toBe(false);
 await setPreferences(page,true);
 const signout=page.getByRole('button',{name:'Sign out',exact:true});
 // Local sign-out clears the browser session before the server revocation
 // request settles. A rejected server response must not restore that session.
 await signout.evaluate(el=>{(el as HTMLButtonElement).click();(el as HTMLButtonElement).click();});
 await expect.poll(()=>logoutReads).toBe(1);
 await expect(page.getByRole('button',{name:/sign in/i})).toBeVisible();
 await expect(code).toHaveCount(0);
 releaseLogout();
 failLogout=false;
 await page.getByLabel('Email address').fill('fixture@example.test');
 await page.getByLabel('Password',{exact:true}).fill('fixture-password');
 await page.getByRole('button',{name:/sign in/i}).click();
 await openLegacyView(page,'Settings');
 await expect(code).toHaveCount(0);
 await setPreferences(page,true);
 await signout.click();await expect(page.getByRole('button',{name:/sign in/i})).toBeVisible();
 expect(errors).toEqual([]);
});

test('router renames preserve initial selection and do not undo a later selection',async({page})=>{
 const owner='00000000-0000-4000-8000-000000000001',a='10000000-0000-4000-8000-000000000001',b='10000000-0000-4000-8000-000000000002';
 const now=new Date().toISOString();
 const user={id:owner,aud:'authenticated',role:'authenticated',email:'fixture@example.test',app_metadata:{provider:'email'},user_metadata:{},created_at:now};
 const token=['eyJhbGciOiJIUzI1NiIsInR5cCI6IkpXVCJ9',Buffer.from(JSON.stringify({sub:owner,role:'authenticated',exp:Math.floor(Date.now()/1000)+3600,iat:Math.floor(Date.now()/1000)})).toString('base64url'),'fixture-signature'].join('.');
 const devices=[{id:a,name:'Alpha'},{id:b,name:'Beta'}];
 let hold:Promise<void>|null=null,release=()=>{},renames=0,reads=0;
 await page.route('https://fixture.supabase.co/**',async route=>{
  const p=new URL(route.request().url()).pathname;
  let data:unknown=[];
  if(p.endsWith('/token'))data={access_token:token,refresh_token:'fixture-refresh-token',token_type:'bearer',expires_in:3600,user};
  else if(p.endsWith('/user'))data=user;
  else if(p.endsWith('/devices')){reads++;data=[...devices].sort((x,y)=>x.name.localeCompare(y.name));}
  else if(p.endsWith('/rpc/owner_overview'))data={device_id:route.request().postDataJSON().p_device,observed_at:now,heartbeat_ms:60000,live:null,cadence:null,maintenance:{status:'never_run',last_run_at:null,gap_started_at:null,gap_detected_at:null}};
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
 });
 await page.route('**/api/v2/**',async route=>{
  const request=route.request(),path=new URL(request.url()).pathname;
  let data:unknown={daily_used:0,daily_limit:64,lifetime_used:1,lifetime_limit:32768,next_day_at:now,storage_status:'available',revoked:false,revision:'1'};
  if(path.endsWith('/name')){
   const row=devices.find(d=>path.endsWith('/'+d.id+'/name'))!;
   const body=request.postDataJSON();expect(body.expected).toBe(row.name);
   renames++;if(hold)await hold;
   row.name=body.name;data={device_id:row.id,name:row.name};
  }
  await route.fulfill({status:200,contentType:'application/json',body:JSON.stringify(data)});
 });
 await page.routeWebSocket('wss://fixture.supabase.co/**',socket=>socket.close());
 await page.goto('/');
 await page.getByLabel('Email address').fill('fixture@example.test');
 await page.getByLabel('Password',{exact:true}).fill('fixture-password');
 await page.getByRole('button',{name:/sign in/i}).click();
 const router=page.getByRole('combobox',{name:'Router',exact:true});
 await expect(router).toHaveValue(a);
 await openLegacyView(page,'Settings');
 async function rename(name:string){
  await page.getByRole('button',{name:'Rename router',exact:true}).click();
  await page.getByLabel('Router name',{exact:true}).fill(name);
  await page.getByRole('button',{name:'Save router name',exact:true}).click();
 }
 await rename('Zulu');
 await expect(router).toContainText('Zulu');
 await expect(router).toHaveValue(a);
 await expect(router.locator('option').first()).toHaveAttribute('value',b);
 hold=new Promise<void>(resolve=>{release=resolve;});
 await rename('Aaron');
 await expect.poll(()=>renames).toBe(2);
 await router.selectOption(b);
 const previousReads=reads;
 release();hold=null;
 await expect.poll(()=>reads).toBeGreaterThan(previousReads);
 await expect(router).toContainText('Aaron');
 await expect(router).toHaveValue(b);
});
