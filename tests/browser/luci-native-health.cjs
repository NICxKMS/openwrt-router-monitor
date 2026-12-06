/* Local Chrome fixture of the actual LuCI status renderer; never contacts a router. */
const {chromium}=require('@playwright/test');
const {default:AxeBuilder}=require('@axe-core/playwright');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..');
const resources=path.join(root,'openwrt/luci-app-nicx-telemetry/htdocs/luci-static/resources');
const source=fs.readFileSync(path.join(resources,'view/nicx-telemetry.js'),'utf8');
const prefix=source.slice(0,source.indexOf('return view.extend('));
const css=fs.readFileSync(path.join(resources,'nicx-telemetry.css'),'utf8');
const fixture={
 running:true,protocol_version:2,native:true,router_uptime_s:'1000',status_uptime_s:995,
 last_ack_uptime_ms:980000,queue_bytes:16384,queue_limit_bytes:1048576,state_bytes:53248,state_limit_bytes:2097152,
 policy_revision:7,adaptive_sampling:false,pressure_reason:'none',emergency_protection:false,
 session_gap_uncertain:true,reader_backlog_discard_uncertain:false,uncertain_streams:['traffic'],last_receipt_encoding:'gzip',last_http:200,last_error:'',
 applied_policies:{cpu:{enabled:true,mode:'count',sample_s:10,publish_s:60,points:6},memory:{enabled:true,mode:'interval',sample_s:10,publish_s:60,points:0},traffic:{enabled:false,mode:'interval',sample_s:10,publish_s:60,points:0},alien:{enabled:true,mode:'count',sample_s:1,publish_s:60,points:1}},
 collector_attempts:{cpu:{finished_ms:990000,lag_ms:0,duration_ms:23,published:true},memory:{finished_ms:994000,lag_ms:30,duration_ms:4,published:false},traffic:{finished_ms:996000,lag_ms:12,duration_ms:1,published:true}}
};
async function run(){
 const browser=await chromium.launch({executablePath:process.env.NICX_CHROMIUM_PATH||undefined,headless:true});
 try{
 for(const [name,width,height,dark] of [['desktop',1200,900,false],['mobile',390,844,true],['narrow',320,720,false]]){
  const context=await browser.newContext({viewport:{width,height},colorScheme:dark?'dark':'light'});
  const page=await context.newPage();
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.setContent('<html lang="en"><head><title>Native status fixture</title></head><body><main class="nicx-monitor"><h1>Router Monitor</h1></main></body></html>');
  await page.addStyleTag({content:'*{box-sizing:border-box}body{font:15px system-ui,sans-serif;color:'+(dark?'#e5e7eb':'#273240')+';background:'+(dark?'#181b21':'#f4f5f7')+';margin:0;padding:12px}main{max-width:1000px;margin:auto}'+css});
  await page.evaluate(({prefix,fixture})=>{
   String.prototype.format=function(...args){return this.replace(/%s/g,()=>String(args.shift()));};
   function E(tag,attrs={},children=[]){const el=document.createElement(tag);for(const [k,v] of Object.entries(attrs))el.setAttribute(k,String(v));for(const child of Array.isArray(children)?children:[children])if(child!=null)el.append(child instanceof Node?child:document.createTextNode(String(child)));return el;}
   const make=new Function('rpc','ui','E','_',prefix+';return makeStatusPanel;')({declare:()=>()=>{}},{},E,s=>s);
   window.statusFixture=fixture;window.panel=make(fixture,{enabled:'1'});document.querySelector('main').append(window.panel.node);
  },{prefix,fixture});
  await page.getByRole('heading',{name:'Recent acknowledged upload'}).waitFor();
  await page.getByText(/spool allocation limit used; pending count not inferred/).waitFor();
  const pending=page.locator('.nicx-status-cell').filter({hasText:'Pending records at capture'});
  const oldest=page.locator('.nicx-status-cell').filter({hasText:'Oldest pending record at capture'});
  assert.equal(await pending.locator('dd').innerText(),'Unknown');
  assert.equal(await oldest.locator('dd').innerText(),'Unknown');
  await page.evaluate(()=>window.panel.update({...window.statusFixture,queue_record_count:7,queue_oldest_age_ms:2500}));
  assert.equal(await pending.locator('dd').innerText(),'7 records');
  assert.equal(await oldest.locator('dd').innerText(),'2 s');
  await page.evaluate(()=>window.panel.update(window.statusFixture));
  if(process.env.NICX_SCREENSHOTS)await page.screenshot({path:path.join(process.env.NICX_SCREENSHOTS,'luci-health-'+name+'.png'),fullPage:true});
  assert.equal(await page.getByRole('progressbar',{name:'Allocated spool as share of limit'}).evaluate(el=>el.value),1.5625);
  const summary=page.getByText('Applied native schedules and collector timing',{exact:true});
  await summary.focus();await page.keyboard.press('Enter');
  const table=page.getByRole('table',{name:'Last reported native stream schedules and attempts'});
  await table.waitFor();
  assert.equal(await table.getByRole('row').count(),18);
  assert.equal(await table.getByRole('row',{name:/^cpu /}).innerText().then(x=>x.includes('6 points / 60 s')&&x.includes('0 ms')&&x.includes('23 ms')&&x.includes('Published')),true);
  assert.equal(await table.getByRole('row',{name:/^memory /}).innerText().then(x=>x.includes('Sample 10 s; publish 60 s')&&x.includes('Not published')),true);
  assert.equal(await table.getByRole('row',{name:/^traffic /}).innerText().then(x=>x.includes('Disabled')&&x.includes('Unknown')&&x.includes('Reported')),true);
  assert.equal(await table.getByText('alien',{exact:true}).count(),0);
  await page.getByText(/Applied revision: 7 · Last HTTP response: 200 · Last acknowledged encoding: gzip/).waitFor();
  await page.getByText(/Session gap uncertainty: Yes/).waitFor();
  await page.evaluate(()=>window.panel.update({...window.statusFixture,router_uptime_s:995.01,status_uptime_s:995.019}));
  await page.getByText(/Last local status is recent/).waitFor();
  assert.match(await table.getByRole('row',{name:/^cpu /}).innerText(),/Published/);
  assert.match(await table.getByRole('row',{name:/^traffic /}).innerText(),/Unknown/);
  await page.evaluate(()=>window.panel.update(window.statusFixture));
  await page.getByText(/Last captured queue: Unknown · Oldest record at capture: Unknown/).waitFor();
  await page.evaluate(()=>window.panel.update({...window.statusFixture,queue_record_count:15,queue_oldest_age_ms:98}));
  await page.getByText(/Last captured queue: 15 records · Oldest record at capture: 98 ms/).waitFor();
  await page.evaluate(()=>window.panel.update({...window.statusFixture,queue_record_count:0,queue_oldest_age_ms:null}));
  await page.getByText(/Last captured queue: No pending records · Oldest record at capture: Not applicable/).waitFor();
  assert.equal(await pending.locator('dd').innerText(),'No pending records');
  assert.equal(await oldest.locator('dd').innerText(),'Not applicable');
  await page.evaluate(()=>window.panel.update({...window.statusFixture,queue_record_count:0,queue_oldest_age_ms:99}));
  await page.getByText(/Last captured queue: No pending records · Oldest record at capture: Not applicable/).waitFor();
  assert.equal(await pending.locator('dd').innerText(),'No pending records');
  assert.equal(await oldest.locator('dd').innerText(),'Not applicable');
  await page.evaluate(()=>window.panel.update({...window.statusFixture,queue_record_count:129,queue_oldest_age_ms:98}));
  await page.getByText(/Last captured queue: Unknown · Oldest record at capture: Unknown/).waitFor();
  await page.evaluate(()=>window.panel.update({...window.statusFixture,queue_record_count:15,queue_oldest_age_ms:995001}));
  await page.getByText(/Last captured queue: 15 records · Oldest record at capture: Unknown/).waitFor();
  await page.evaluate(()=>window.panel.update({...window.statusFixture,queue_record_count:15,queue_oldest_age_ms:98,router_uptime_s:1100}));
  await page.getByText(/Last captured queue: 15 records · Oldest record at capture: 98 ms/).waitFor();
  await page.getByText(/Retained or stale status; not live/).waitFor();
  await page.evaluate(()=>window.panel.update({...window.statusFixture,queue_bytes:1,queue_limit_bytes:1048576}));
  await page.getByText(/Less than 0.1% of spool allocation/).waitFor();
  assert.equal(await page.locator('.nicx-allocation-readout dd').innerText(),'1 B / 1048576 B');
  await page.evaluate(()=>window.panel.update({...window.statusFixture,queue_bytes:1048575,queue_limit_bytes:1048576}));
  await page.getByText(/Less than 100% of spool allocation/).waitFor();
  await page.evaluate(()=>window.panel.update({...window.statusFixture,queue_bytes:1048577,queue_limit_bytes:1048576}));
  await page.getByText(/More than 100% of spool allocation/).waitFor();
  assert.equal(await page.getByRole('progressbar',{name:'Allocated spool as share of limit'}).evaluate(el=>el.value),100);
  await page.evaluate(()=>window.panel.update({...window.statusFixture,last_error:'credentials_rejected',emergency_protection:true,adaptive_sampling:true,clock_synced:false}));
  await page.getByRole('heading',{name:'Credential attention required'}).waitFor();
  const independent=page.locator('.nicx-independent-readouts');
  assert.match(await independent.locator('.nicx-status-cell').filter({hasText:'Emergency protection'}).innerText(),/Reported active/);
  assert.match(await independent.locator('.nicx-status-cell').filter({hasText:'Adaptive collection reduction'}).innerText(),/Reported active/);
  assert.match(await independent.locator('.nicx-status-cell').filter({hasText:'Reported clock state'}).innerText(),/Unverified/);
  assert.match(await independent.locator('.nicx-status-cell').filter({hasText:'Last acknowledged upload'}).innerText(),/20 s ago/);
  await page.evaluate(()=>window.panel.update(window.statusFixture));

  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.getByRole('region',{name:'Native collector schedule table'}).focus();
  assert.equal(await page.getByRole('region',{name:'Native collector schedule table'}).evaluate(el=>el===document.activeElement),true);
  const axe=await new AxeBuilder({page}).include('main').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();
  assert.deepEqual(axe.violations.map(x=>({id:x.id,nodes:x.nodes.map(n=>n.target)})),[]);
  await page.evaluate(()=>window.panel.update({...window.statusFixture,emergency_protection:true,adaptive_sampling:true,pressure_reason:'psi'}));
  await page.getByRole('heading',{name:'Emergency protection active'}).waitFor();
  await page.getByText(/Emergency protection: Yes/).waitFor();
  await page.evaluate(()=>window.panel.update({...window.statusFixture,last_error:'credentials_rejected'}));
  await page.getByRole('heading',{name:'Credential attention required'}).waitFor();
  await page.evaluate(()=>window.panel.update({...window.statusFixture,router_uptime_s:1100}));
  await page.getByRole('heading',{name:'Agent status is stale'}).waitFor();
  await page.getByText(/Retained or stale status; not live/).waitFor();
  await page.evaluate(()=>window.panel.unavailable());
  await page.getByText('Local status unavailable. Last successful readings are retained; they are not live.',{exact:true}).waitFor();
  await page.evaluate(()=>window.panel.update({...window.statusFixture,protocol_version:1,native:false,last_success_uptime_s:980,successful_uploads:1}));
  assert.equal(await summary.isVisible(),false);
  await page.getByRole('heading',{name:'Native V2 status unavailable'}).waitFor();
  assert.equal(await page.getByRole('progressbar',{name:'Allocated spool as share of limit'}).isVisible(),false);
  // Exact minimal native RPC stopped payload does not carry a native flag.
  await page.evaluate(()=>window.panel.update({running:false,protocol_version:2,boot_id:'fixture',enrolled:false,queue_bytes:16384,queue_limit_bytes:1048576}));
  await page.getByRole('heading',{name:'Not connected yet'}).waitFor();
  await page.getByText('Agent stopped',{exact:true}).waitFor();
  assert.equal(await summary.isVisible(),false);
  assert.equal(await page.getByRole('progressbar',{name:'Allocated spool as share of limit'}).isVisible(),false);
  await page.evaluate(()=>window.panel.update({running:false,protocol_version:2,boot_id:'fixture',enrolled:true}));
  await page.getByRole('heading',{name:'Agent stopped'}).waitFor();
  await page.evaluate(()=>window.panel.update({running:true,protocol_version:2,queue_bytes:16384,queue_limit_bytes:1048576}));
  await page.getByRole('heading',{name:'Native V2 status unavailable'}).waitFor();
  assert.equal(await page.getByRole('progressbar',{name:'Allocated spool as share of limit'}).isVisible(),false);
  await page.evaluate(()=>window.panel.update({running:false,protocol_version:2,native:false,enrolled:false}));
  await page.getByRole('heading',{name:'Native V2 status unavailable'}).waitFor();
  assert.deepEqual(errors,[]);
  console.log(name+': bounded native queue metadata and policy/timing, unknown/future attempts, pressure, credential, stale, offline, keyboard, axe and legacy status rejected PASS');
  await context.close();
 }
 }finally{await browser.close();}
}
run().catch(e=>{console.error(e);process.exitCode=1;});
