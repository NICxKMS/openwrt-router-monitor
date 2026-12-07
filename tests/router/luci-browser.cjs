/* Run using project Playwright and NICX_CHROMIUM_PATH; no router or cloud access. */
const {chromium}=require('@playwright/test');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..');
const resources=path.join(root,'openwrt/luci-app-nicx-telemetry/htdocs/luci-static/resources');
const source=fs.readFileSync(path.join(resources,'view/nicx-telemetry.js'),'utf8');
const css=fs.readFileSync(path.join(resources,'nicx-telemetry.css'),'utf8');
// Current native status, not a V1 status object relabeled as V2.
const initial={running:true,protocol_version:2,native:true,release_channel:'stable',target_environment:'production',expected_origin:'https://router.nicx.me',channel_state:'configured',router_uptime_s:1000,status_uptime_s:995,last_ack_uptime_ms:980000,successful_uploads:387,failed_uploads:1,queue_bytes:24576,queue_limit_bytes:1572864,queue_record_count:15,queue_oldest_age_ms:98,state_bytes:53248,state_limit_bytes:2097152,policy_revision:7,queue_maintenance_failed:true,scope_discard:{queue_records:3,pending_batch:1,log_spool_files:2,diagnostic_state:0},clock_synced:true,version:'fixture',parent_rss_kb:1644,parent_peak_rss_kb:1644,parent_cpu_pct:.11,adaptive_sampling:false,emergency_protection:false,cloud_diagnostics_enabled:true,boot_id:'fixture'};
async function main(){
 const browser=await chromium.launch({executablePath:process.env.NICX_CHROMIUM_PATH||undefined,headless:true});
 try {
 const viewports=process.env.NICX_LUCI_MATRIX==='1' ? [1440,1024,768,390,360,320].flatMap(width=>[false,true].map(dark=>[width+'-'+(dark?'dark':'light'),width,width<700?844:900,dark])) : [['desktop',1200,900,false],['mobile',390,844,true],['narrow',320,720,false]];
 const evidence=process.env.NICX_LUCI_EVIDENCE;
 if(evidence)fs.mkdirSync(evidence,{recursive:true});
 for(const [name,width,height,dark] of viewports){
  const page=await browser.newPage({viewport:{width,height},colorScheme:dark?'dark':'light'});
  await page.route('**/*',r=>r.abort());
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.setContent('<main id="maincontent"></main>');
  await page.addStyleTag({content:'*{box-sizing:border-box}body{color-scheme:'+(dark?'dark':'light')+';font:15px system-ui,sans-serif;color:'+(dark?'#e5e7eb':'#273240')+';background:'+(dark?'#181b21':'#f4f5f7')+';margin:0;padding:16px}main{max-width:1000px;margin:auto}button,a.cbi-button,input,select{font:inherit;color:inherit;background:transparent;border:1px solid #89919e;border-radius:5px;padding:8px}button:disabled{opacity:.5}a.cbi-button{text-decoration:none}label{display:block;margin:10px 0}input{max-width:100%;display:block;width:100%}.fixture-tabmenu{list-style:none;padding:0;margin:0 0 12px;border-bottom:1px solid #89919e}.fixture-tabmenu button{min-height:44px;max-width:100%;white-space:normal}.fixture-tabmenu [aria-current=page]{font-weight:bold;border-bottom:3px solid currentColor}.fixture-option{display:grid;grid-template-columns:minmax(0,1fr) minmax(0,1fr);gap:12px;padding:8px 0;border-bottom:1px solid #89919e55;align-items:center}.fixture-option small{grid-column:2;overflow-wrap:anywhere}.fixture-option input{min-width:0}@media(max-width:650px){.fixture-option{grid-template-columns:minmax(0,1fr);gap:4px}.fixture-option small{grid-column:1}}h2,h3,p{margin-bottom:8px}dialog{color:inherit;background:'+(dark?'#252933':'white')+';max-width:min(95vw,500px);border:1px solid #89919e;padding:20px}.right{display:flex;gap:8px;justify-content:flex-end}'+css});
  await page.evaluate(async ({source,initial})=>{
   String.prototype.format=function(...args){return this.replace(/%s/g,()=>String(args.shift()));};
   const saved={protocol_version:'2',enabled:'1',endpoint:'https://router.nicx.me',device_id:'10000000-0000-4000-8000-000000000001',diagnostics_enabled:'1',v2_remote_diagnostics:'1',v2_cpu_sample:'10',v2_cpu_publish:'60',v2_cpu_points:'0'};
   window.fixture={status:initial,calls:[],saved,readOnly:false};
   function E(tag,attrs={},children=[]){
    const el=document.createElement(tag);Object.entries(attrs).forEach(([k,v])=>{
     if(k==='click')el.addEventListener('click',v);else el.setAttribute(k,String(v));
    });
    for(const child of Array.isArray(children)?children:[children])if(child!=null)el.append(child instanceof Node?child:document.createTextNode(String(child)));
    return el;
   }
   class Map {
    constructor(){this.options=[];this.tabs=[];}
    section(){return {children:this.options,tab:(key,label)=>this.tabs.push([key,label]),taboption:(_tab,_type,key,label,description)=>{
     const input=E('input',{value:saved[key]||'','aria-label':label});
     const opt={key,label,description,tab:_tab,input,value(){},depends(){},isActive:()=>true,formvalue:()=>input.value,cfgvalue:(_s,v)=>{if(v!==undefined)saved[key]=v;return saved[key]||'';},getUIElement:()=>({setValue:v=>input.value=v})};
     this.options.push(opt);return opt;
    }};}
    lookupOption(key){return this.options.filter(o=>o.key===key);}
    render(){
     // A tabbed synthetic form, not a stock LuCI implementation. Keep all
     // widgets mounted, including the hidden groups, like the real form.
     window.fixture.tabs=Object.fromEntries(this.options.map(o=>[o.key,o.tab]));
     const panes={},buttons={};
     const nav=E('nav',{'aria-label':'Fixture form sections'},[E('ul',{'class':'cbi-tabmenu fixture-tabmenu'},this.tabs.map(([key,label])=>{
      buttons[key]=E('button',{type:'button',click:()=>select(key)},label);
      return E('li',{},buttons[key]);
     }))]);
     const select=key=>this.tabs.forEach(([id])=>{panes[id].hidden=id!==key;panes[id].setAttribute('data-tab-active',id===key?'true':'false');buttons[id].setAttribute('aria-current',id===key?'page':'false');if(id===key)panes[id].dispatchEvent(new CustomEvent('cbi-tab-active'));});
     for(const [key,label] of this.tabs)panes[key]=E('section',{'aria-label':label,'data-tab':key},this.options.filter(o=>o.tab===key).map(o=>{
      o.input.readOnly=!!o.readonly;
      if(!Object.hasOwn(saved,o.key)&&o.default!==undefined){o.input.value=o.default;saved[o.key]=o.default;}
      return E('label',{'class':'fixture-option'},[o.label,o.input,o.description?E('small',{},o.description):null]);
     }));
     select(this.tabs[0][0]);
     return Promise.resolve(E('div',{'class':'cbi-map'},[nav,...Object.values(panes)]));
    }
   }
   const rpc={declare:({method})=>(...args)=>{
    window.fixture.calls.push(method);
    if(method==='status'&&window.fixture.holdStatus)return new Promise(resolve=>window.fixture.releaseStatus=resolve);
    if(method==='status')return window.fixture.status?Promise.resolve(window.fixture.status):Promise.reject(Error('offline'));
    if(method==='snapshot')throw Error('Retired local snapshot RPC must not run');
    if(method==='test'&&window.fixture.testOffline)return Promise.reject(Error('fixture offline'));
    return Promise.resolve({ok:true});
   }};
   const uci={get:(_c,_s,k)=>saved[k],set:(_c,_s,k,v)=>saved[k]=v,load:()=>Promise.resolve(),changes:()=>Promise.resolve(window.fixture.changes||{})};
   let modal;
   const ui={showModal:(title,children)=>{modal=E('dialog',{},[E('h3',{},title),...children]);document.body.append(modal);modal.showModal();},hideModal:()=>{modal?.remove();}};
   // Stock LuCI invokes a newly registered poll callback immediately.
   // Model that eager first tick, including its synchronous render-time path.
   const poll={add:fn=>{window.fixture.poll=fn;return fn();}};
   const view=new Function('view','form','rpc','ui','poll','uci','E','_','L',source)({extend:x=>x},{Map},rpc,ui,poll,uci,E,s=>s,{resource:()=>'',hasViewPermission:()=>!window.fixture.readOnly});
   window.fixture.render=async()=>{document.getElementById('maincontent').replaceChildren(await view.render(await view.load()));};
   await window.fixture.render();
  },{source,initial});
  const capture=async section=>{if(evidence)await page.screenshot({path:path.join(evidence,name+'-'+section+'.png'),fullPage:true});};
  await capture('status');
  const tabs=await page.evaluate(()=>window.fixture.tabs);
  assert.deepEqual(Object.entries(tabs).filter(([key,tab])=>/^v2_(.*)_(enabled|sample|publish|points)$/.test(key)&&['v2core','v2network','v2system'].includes(tab)).reduce((counts,[key,tab])=>({...counts,[tab]:(counts[tab]||0)+1}),{}),{v2core:20,v2network:24,v2system:24});
  assert.equal(tabs.adguard_stats_enabled,'services');
  assert.equal(tabs.autorate_stats_enabled,'services');
  assert.equal(tabs.diagnostics_enabled,'privacy');
  const nav=page.getByRole('navigation',{name:'Monitoring sections'});
  await page.getByRole('heading',{name:'Recent acknowledged upload'}).waitFor();
  // The clock can age a displayed response while a new RPC is outstanding.
  await page.evaluate(async()=>{
    window.fixture.status={...window.fixture.status,device_id:window.fixture.saved.device_id,cloud_diagnostics_enabled:true};
    await window.fixture.render();
  });
  await nav.getByRole('button',{name:'Connection',exact:true}).click();
  await page.getByText(/Matches saved ID/).waitFor();
  await nav.getByRole('button',{name:'Support',exact:true}).click();
  await page.getByText('Reported enabled',{exact:true}).waitFor();
  await page.evaluate(()=>{
    const original=performance.now.bind(performance);
    Object.defineProperty(performance,'now',{configurable:true,value:()=>original()+40000});
    window.fixture.holdStatus=true;
    window.fixture.poll();
  });
  await page.getByText('Current applied permission unavailable',{exact:true}).waitFor();
  await nav.getByRole('button',{name:'Connection',exact:true}).click();
  await page.getByText(/retained; not currently verified/).waitFor();
  await page.evaluate(async()=>{
    delete performance.now;
    window.fixture.holdStatus=false;
    if(window.fixture.releaseStatus)window.fixture.releaseStatus(window.fixture.status);
    await window.fixture.render();
  });

  assert.equal(await page.evaluate(()=>Boolean(document.querySelector('.nicx-status-actions').compareDocumentPosition(document.querySelector('.nicx-section-heading'))&Node.DOCUMENT_POSITION_FOLLOWING)),true);
  assert.equal(await page.getByRole('button',{name:'Test connection',exact:true}).isVisible(),false);
  await nav.getByRole('button',{name:'Connection',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'Test connection',exact:true}).isVisible(),true);
  await nav.getByRole('button',{name:'Status',exact:true}).click();
  assert.equal(await page.getByText('20 s ago',{exact:true}).count(),1);
  assert.equal(await page.getByRole('progressbar',{name:'Allocated spool as share of limit'}).evaluate(el=>el.value),1.5625);
  assert.match(await page.locator('.nicx-buffer').innerText(),/1\.6% of spool allocation/);
  await page.getByText('Runtime counters and agent resources',{exact:true}).click();
  await page.getByText('Admission paused; retrying queue maintenance',{exact:true}).waitFor();
  await page.getByText('3 / 1 / 2 / 0',{exact:true}).waitFor();
  await page.evaluate(()=>{
   window.fixture.holdStatus=true;
   Object.defineProperty(document,'hidden',{configurable:true,value:true});
   document.dispatchEvent(new Event('visibilitychange'));
   Object.defineProperty(document,'hidden',{configurable:true,value:false});
   document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.getByRole('heading',{name:/Refreshing status after returning/}).waitFor();
  await nav.getByRole('button',{name:'Support',exact:true}).click();
  await page.getByRole('heading',{name:'Requested snapshots'}).waitFor();
  await capture('support');
  await page.getByText(/request a snapshot from the dashboard Diagnostics page/).waitFor();
  assert.equal(await page.getByRole('button',{name:/^Snapshot:/}).count(),0);
  await page.evaluate(()=>{window.fixture.holdStatus=false;window.fixture.releaseStatus(window.fixture.status);});
  await nav.getByRole('button',{name:'Status',exact:true}).click();
  await page.getByRole('heading',{name:'Recent acknowledged upload'}).waitFor();

  await nav.getByRole('button',{name:'Collection & privacy',exact:true}).click();
  await capture('collection');
  const formNav=page.getByRole('navigation',{name:'Fixture form sections'});
  await formNav.getByRole('button',{name:'Core schedules'}).click();
  await page.getByRole('button',{name:'Schedule presets & workload estimate'}).click();
  assert.equal(await page.evaluate(()=>document.activeElement.textContent),'V2 schedule estimate');
  if(evidence){
   for(const name of ['Collection','Core schedules','Network schedules','System schedules','Privacy & diagnostics','Reachability','Service statistics']){
    await formNav.getByRole('button',{name,exact:true}).click();
    await capture('settings-'+name.toLowerCase().replace(/[^a-z]+/g,'-'));
    assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
   }
  }
  await formNav.getByRole('button',{name:'Core schedules'}).click();
  const preview=page.getByRole('button',{name:'Preview V2 schedule workload'});
  await preview.click();
  await page.getByText(/Daily item charge:/).waitFor();
  await page.getByText('Per-stream resource estimate',{exact:true}).click();
  assert.equal(await page.getByText(/largest window allocation/).count(),17);
  const pointInput=page.getByRole('textbox',{name:'cpu — points per window (0 = interval)',exact:true});
  const originalPoints=await pointInput.inputValue();
  await pointInput.fill('999');
  await page.getByText('Estimate outdated: draft schedule fields changed. Preview again.',{exact:true}).waitFor();
  await preview.click();
  await page.getByText('Correct invalid schedules: cpu',{exact:true}).waitFor();
  await page.getByText('No current draft estimate.',{exact:true}).waitFor();
  await page.getByRole('textbox',{name:'cpu — points per window (0 = interval)',exact:true}).fill('5');
  await preview.click();
  await page.getByText(/Stored configuration:/).waitFor();
  await page.getByText('Estimate matches these draft schedule fields; not an applied policy.',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await pointInput.fill(originalPoints);
  await page.getByRole('textbox',{name:'cpu — sample seconds',exact:true}).fill('20');
  await formNav.getByRole('button',{name:'Network schedules'}).click();
  assert.equal(await page.getByRole('textbox',{name:'cpu — sample seconds',exact:true}).count(),0);
  await formNav.getByRole('button',{name:'Core schedules'}).click();
  assert.equal(await page.getByRole('textbox',{name:'cpu — sample seconds',exact:true}).inputValue(),'20');
  await nav.getByRole('button',{name:'Connection',exact:true}).click();
  await page.getByText('Enrollment and credential recovery',{exact:true}).click();
  await capture('connection');
  await page.getByRole('button',{name:'Re-enroll router (new identity)'}).click();
  await page.getByText(/Save & Apply or Reset your settings/).waitFor();
  assert.equal(await page.getByRole('dialog').count(),0);
  await nav.getByRole('button',{name:'Collection & privacy',exact:true}).click();
  assert.equal(await page.getByRole('textbox',{name:'cpu — sample seconds',exact:true}).inputValue(),'20');
  await page.getByRole('textbox',{name:'cpu — sample seconds',exact:true}).fill('10');
  await nav.getByRole('button',{name:'Support',exact:true}).click();
  await page.evaluate(()=>{window.fixture.changes={'nicx-telemetry':[['set','main','v2_cpu_sample','20']]};});
  await page.getByRole('button',{name:'Restart telemetry',exact:true}).click();
  await page.getByText(/saved but not applied/).waitFor();
  assert.equal(await page.evaluate(()=>window.fixture.calls.includes('restart')),false);
  await page.evaluate(()=>{window.fixture.changes={};});
  // The old snapshot polling/error oracle is pinned in test_luci.py.
  // Current V2 has no local snapshot submission, even when consent is on.
  await page.getByRole('heading',{name:'Requested snapshots'}).waitFor();
  assert.equal(await page.getByRole('button',{name:/^Snapshot:/}).count(),0);
  await page.getByRole('button',{name:'Restart telemetry',exact:true}).click();
  await page.getByText(/Restart completed. The status above will confirm/).waitFor();
  assert.equal(await page.evaluate(()=>window.fixture.calls.filter(x=>x==='restart').length),1);
  await nav.getByRole('button',{name:'Connection',exact:true}).click();
  await page.evaluate(()=>{window.fixture.testOffline=true;});
  await page.getByRole('button',{name:'Test connection',exact:true}).click();
  await page.getByText(/did not confirm/i).waitFor();
  await page.evaluate(()=>{window.fixture.testOffline=false;});
  await page.getByRole('button',{name:'Test connection',exact:true}).click();
  await page.getByText(/Connection verified: HTTPS and device authentication succeeded/).waitFor();
  await nav.getByRole('button',{name:'Status',exact:true}).click();
  await page.evaluate(()=>{window.fixture.status=null;});
  await page.getByRole('button',{name:'Refresh status'}).click();
  await page.getByRole('heading',{name:'Status refresh failed'}).waitFor();
  await page.getByText('Current local status unavailable.',{exact:true}).waitFor();
  await capture('offline');
  // A native RPC error object is not evidence that the agent stopped.
  if(process.env.NICX_RPC_RECOVERY_FIXTURE){
   const witness=JSON.parse(fs.readFileSync(process.env.NICX_RPC_RECOVERY_FIXTURE,'utf8'));
   const saved=await page.evaluate(status=>{
    const saved={...window.fixture.saved};
    window.fixture.saved.device_id=status.device_id;
    window.fixture.saved.endpoint=status.expected_origin;
    window.fixture.status=status;
    return saved;
   },witness.recovered);
   await page.getByRole('button',{name:'Refresh status'}).click();
   await page.getByRole('heading',{name:'Recent acknowledged upload'}).waitFor();
   const queue=page.locator('.nicx-status-cell').filter({has:page.getByText('Pending records at capture',{exact:true})}).locator('dd');
   assert.equal(await queue.innerText(),'1 record');
   for(const kind of ['missing','corrupt']){
    await page.evaluate(status=>window.fixture.status=status,witness[kind]);
    await page.getByRole('button',{name:'Refresh status'}).click();
    await page.getByRole('heading',{name:'Status refresh failed'}).waitFor();
    await page.getByText('Agent state unconfirmed',{exact:true}).waitFor();
    assert.equal(await queue.innerText(),'1 record');
    await page.getByText('Last successful readings are retained below. They are not live.',{exact:true}).waitFor();
    const ack=page.locator('.nicx-status-cell').filter({has:page.getByText('Last acknowledged upload',{exact:true})}).locator('dd');
    const dest=page.locator('.nicx-status-cell').filter({has:page.getByText('Destination identity',{exact:true})}).locator('dd');
    assert.match(await ack.innerText(),/at last successful read; current age unknown/);
    assert.equal(await dest.innerText(),'Not currently verified; local status unavailable');
    const retainedAck=await ack.innerText();
    await page.waitForTimeout(1100);
    assert.equal(await ack.innerText(),retainedAck);
    await page.getByRole('button',{name:'Refresh status'}).click();
    assert.equal(await ack.innerText(),retainedAck);

    await nav.getByRole('button',{name:'Connection',exact:true}).click();
    await page.getByText('No running native status',{exact:true}).waitFor();
    await nav.getByRole('button',{name:'Support',exact:true}).click();
    await page.getByText('Current applied permission unavailable',{exact:true}).waitFor();
    await nav.getByRole('button',{name:'Status',exact:true}).click();
    await capture('rpc-'+kind);
   }
   await page.evaluate(status=>window.fixture.status=status,witness.recovered);
   await page.getByRole('button',{name:'Refresh status'}).click();
   await page.getByRole('heading',{name:'Recent acknowledged upload'}).waitFor();
   await page.getByText('Agent running',{exact:true}).waitFor();
   await capture('rpc-recovered');
   await page.evaluate(status=>window.fixture.status=status,witness.stopped);
   await page.getByRole('button',{name:'Refresh status'}).click();
   await page.locator('.nicx-service-state').filter({hasText:'Agent stopped'}).waitFor();
   assert.equal(await queue.innerText(),'Agent stopped');
   await capture('rpc-stopped');
   await page.evaluate(saved=>{Object.assign(window.fixture.saved,saved);window.fixture.status=null;},saved);
   await page.getByRole('button',{name:'Refresh status'}).click();
   await page.getByRole('heading',{name:'Status refresh failed'}).waitFor();
  }

  await nav.getByRole('button',{name:'Support',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:/^Snapshot:/}).count(),0);
  // Consent remains two independent local controls plus dashboard permission.
  // Navigating or refreshing must not enable either control or issue a request.
  await page.evaluate(async()=>{window.fixture.status={...window.fixture.status,running:true,protocol_version:2,native:true,cloud_diagnostics_enabled:true};window.fixture.saved.diagnostics_enabled='0';window.fixture.saved.v2_remote_diagnostics='1';await window.fixture.render();});
  await nav.getByRole('button',{name:'Collection & privacy',exact:true}).click();
  await formNav.getByRole('button',{name:'Privacy & diagnostics'}).click();
  assert.equal(await page.getByRole('textbox',{name:'Allow requested snapshots',exact:true}).inputValue(),'0');
  assert.equal(await page.getByRole('textbox',{name:'Allow V2 dashboard diagnostic requests',exact:true}).inputValue(),'1');
  await nav.getByRole('button',{name:'Support',exact:true}).click();
  await page.getByText(/enable Allow requested snapshots and Allow V2 dashboard diagnostic requests/).waitFor();
  assert.equal(await page.getByRole('button',{name:/^Snapshot:/}).count(),0);
  assert.equal(await page.evaluate(()=>window.fixture.saved.diagnostics_enabled),'0');
  assert.equal(await page.evaluate(()=>window.fixture.saved.v2_remote_diagnostics),'1');
  assert.equal(await page.evaluate(()=>window.fixture.calls.includes('snapshot')),false);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.evaluate(async()=>{window.fixture.status=null;window.fixture.readOnly=true;await window.fixture.render();});
  await page.getByRole('heading',{name:'Status unavailable'}).waitFor();
  await capture('readonly');
  await nav.getByRole('button',{name:'Connection',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'Test connection'}).isDisabled(),true);
  await page.getByRole('navigation',{name:'Monitoring sections'}).getByRole('button',{name:'Collection & privacy',exact:true}).click();
  await formNav.getByRole('button',{name:'Core schedules'}).click();
  await page.getByRole('textbox',{name:'cpu — sample seconds',exact:true}).waitFor();
  await page.evaluate(async()=>{
   window.fixture.saved.device_id='';window.fixture.saved.enabled='0';
   window.fixture.status={running:false,protocol_version:2,native:true,enrolled:false,release_channel:'stable',target_environment:'production',expected_origin:'https://router.nicx.me',channel_state:'needs_binding'};
   await window.fixture.render();
  });
  await nav.getByRole('button',{name:'Connection',exact:true}).click();
  const disclosure=page.getByText('Enrollment and credential recovery',{exact:true});
  assert.equal(await disclosure.evaluate(el=>el.parentElement.open),true);
  await disclosure.click();
  assert.equal(await disclosure.evaluate(el=>el.parentElement.open),false);
  await nav.getByRole('button',{name:'Status',exact:true}).click();
  await page.getByRole('button',{name:'Refresh status'}).click();
  await nav.getByRole('button',{name:'Connection',exact:true}).click();
  assert.equal(await disclosure.evaluate(el=>el.parentElement.open),false);
  assert.deepEqual(errors,[]);
  console.log(name+': layout, native health/maintenance, visibility refresh, draft preservation, V2 consent, absent legacy snapshot RPC, RPC failure/recovery and read-only checks passed');
  await page.close();
 }
 } finally {await browser.close();}
}
// Optional real-host test using extracted stock luci-base and Bootstrap assets.
// NICX_LUCI_STOCK_ROOT points at their www directory. No router, HTTP server,
// secrets, package install or real RPC: all requests are intercepted in Chromium.
const config={'.name':'main','.type':'telemetry','.anonymous':false,'.index':0,protocol_version:'2',enabled:'1',endpoint:'https://router.nicx.me',device_id:'10000000-0000-4000-8000-000000000001',adaptive_sampling:'1',logs_enabled:'0',log_severity:'5',diagnostics_enabled:'0',v2_remote_diagnostics:'0',probes_enabled:'1',probe_ipv4:'1.1.1.1',probe_ipv6:'2606:4700:4700::1111',adguard_stats_enabled:'0',adguard_details_enabled:'0',adguard_stats_address:'127.0.0.1',adguard_stats_port:'3000',autorate_stats_enabled:'0',v2_cpu_sample:'10',v2_cpu_publish:'60',v2_cpu_points:'0',uplink_scopes_enabled:'0'};
function rpc(m){
 let result;
 if(m.method==='list')return {jsonrpc:'2.0',id:m.id,result:[]};
 const [,obj,method,args]=m.params||[];
 if(obj==='uci'&&method==='get')result={values:args.config==='nicx-telemetry'?{main:config}:{}};
 else if(obj==='session'&&method==='access')result={access:true};
 else if(obj==='luci'&&method==='getFeatures')result={};
 else if(obj==='file'&&method==='list')result={entries:[]};
 else if(obj==='nicx.telemetry'&&method==='status')result={...initial,queue_limit_bytes:524288};
 else if(obj==='uci'&&method==='changes')result={changes:{}};
 else return {jsonrpc:'2.0',id:m.id,result:[4]};
 return {jsonrpc:'2.0',id:m.id,result:[0,result]};
}
function html(dark,readonly=false){return `<!doctype html><html lang="en" data-darkmode="${dark}"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><link rel="stylesheet" href="/luci-static/bootstrap/cascade.css"><link rel="stylesheet" media="only screen and (max-device-width:854px)" href="/luci-static/bootstrap/mobile.css"><script>window._=s=>s;window.N_=(s,p,n)=>n===1?s:p;</script><script src="/luci-static/resources/cbi.js"></script></head><body class="lang_en" data-page="admin-services-nicx-telemetry"><header><a class="brand" href="/">Fixture OpenWrt</a><ul class="nav" id="topmenu"></ul><div id="indicators" class="pull-right"></div></header><div id="maincontent" class="container"><div id="tabmenu" style="display:none"></div><div id="view"></div></div><script src="/luci-static/resources/luci.js"></script><script>L=new LuCI({media:'/luci-static/bootstrap',resource:'/luci-static/resources',scriptname:'/cgi-bin/luci',pathinfo:'/admin/services/nicx-telemetry',documentroot:'/www',requestpath:['admin','services','nicx-telemetry'],dispatchpath:['admin','services','nicx-telemetry'],pollinterval:60,ubuspath:'/ubus/',sessionid:'00000000000000000000000000000000',token:'fixture',nodespec:{satisfied:true,readonly:${readonly}},apply_rollback:90,apply_holdoff:4,apply_timeout:5,apply_display:1.5});L.require('view.nicx-telemetry').catch(e=>console.error(e));</script></body></html>`;}
async function stockMain(){
const stockRoot=path.resolve(process.env.NICX_LUCI_STOCK_ROOT);
for(const asset of ['luci-static/resources/luci.js','luci-static/resources/form.js','luci-static/bootstrap/cascade.css'])assert.ok(fs.existsSync(path.join(stockRoot,asset)),'Missing stock LuCI asset: '+asset);
const evidence=process.env.NICX_LUCI_EVIDENCE;
if(evidence)fs.mkdirSync(evidence,{recursive:true});
const browser=await chromium.launch({executablePath:process.env.NICX_CHROMIUM_PATH||undefined,headless:true});
try{
const sizes=process.env.NICX_LUCI_MATRIX==='1'?[1440,1024,768,390,360,320]:[1440,390];
for(const width of sizes)for(const dark of [false,true]){
 const tag=width+'-'+(dark?'dark':'light');
 const page=await browser.newPage({viewport:{width,height:900},colorScheme:dark?'dark':'light',deviceScaleFactor:1,isMobile:width<700,hasTouch:width<700});
 const errors=[],rejected=[];page.on('pageerror',e=>errors.push(e.message));page.on('console',m=>{if(m.type()==='error')console.log(tag,m.text().slice(0,250));});
 await page.route('**/*',async route=>{
 const u=new URL(route.request().url());
 if(u.origin!=='http://fixture.invalid'){rejected.push(u.origin);return route.abort();}
 if(u.pathname==='/')return route.fulfill({contentType:'text/html',body:html(dark)});
 if(u.pathname.startsWith('/ubus')){const payload=route.request().postDataJSON();return route.fulfill({json:Array.isArray(payload)?payload.map(rpc):rpc(payload)});}
 if(u.pathname.startsWith('/luci-static/')){
 const relative=u.pathname.slice(1);
 const candidate=relative.startsWith('luci-static/resources/')?path.join(resources,relative.slice('luci-static/resources/'.length)):null;
 const file=candidate&&fs.existsSync(candidate)?candidate:path.join(stockRoot,relative);
 if(fs.existsSync(file)&&fs.statSync(file).isFile())return route.fulfill({path:file});
 }
 return route.fulfill({status:404,body:'Fixture: unhandled request'});
 });
 await page.goto('http://fixture.invalid/');
 await page.getByRole('heading',{name:'Recent acknowledged upload'}).waitFor({timeout:12000});
 const shot=async(name)=>{await page.waitForTimeout(300);assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,tag+' '+name+' page overflow');if(evidence)await page.screenshot({path:path.join(evidence,tag+'-'+name+'.png'),fullPage:true});};
 await shot('status');
 assert.match(await page.locator('.nicx-buffer').innerText(),/4\.7% of spool allocation/);
 const nav=page.getByRole('navigation',{name:'Monitoring sections'});
 if(width===320){
  const connection=nav.getByRole('button',{name:'Connection',exact:true});
  assert.equal(await connection.evaluate(el=>{
   const range=document.createRange();range.selectNodeContents(el);
   return range.getClientRects().length;
  }),1,'Connection label must not break across lines at 320px');
 }
 await nav.getByRole('button',{name:'Connection'}).click();
 await page.getByText('Enrollment and credential recovery',{exact:true}).click();
 await shot('connection');
 await page.evaluate(()=>window.scrollTo(0,0));
 const headerClear=await page.evaluate(()=>{
  const header=document.querySelector('body > header'),title=document.querySelector('.nicx-header h2');
  return header&&title&&title.getBoundingClientRect().top>=header.getBoundingClientRect().bottom-1;
 });
 assert.ok(headerClear,tag+' native page title must clear host header at top');
 if(evidence)await page.screenshot({path:path.join(evidence,tag+'-connection-viewport.png')});
 assert.equal(await page.getByRole('heading',{name:'Package-selected destination'}).count(),1);
 assert.equal(await page.getByRole('heading',{name:'Observed verification'}).count(),1);
 assert.equal(await page.locator('.nicx-connection-test .nicx-action p[role=status]').evaluate(el=>getComputedStyle(el).display!=='none'),true);
 await nav.getByRole('button',{name:'Collection & privacy'}).click();
 await shot('settings');
 if(width===320){
  await page.locator('.cbi-tabmenu').getByText('Core schedules',{exact:true}).click();
  assert.equal(await page.locator('.nicx-preset-controls .nicx-action-grid').evaluate(el=>getComputedStyle(el).gridTemplateColumns.split(' ').length),1,'Preset buttons must stack at 320px');
 }
 for(const label of ['Collection','Core schedules','Network schedules','System schedules','Privacy & diagnostics','Reachability','Service statistics']){
  await page.locator('.cbi-tabmenu').getByText(label,{exact:true}).click();
  await shot('settings-'+label.toLowerCase().replace(/[^a-z]+/g,'-'));
  if(label==='Core schedules'){
   await page.getByRole('button',{name:'Schedule presets & workload estimate'}).click();
   const landing=await page.evaluate(()=>{
    const el=document.activeElement,header=document.querySelector('body > header');
    return {text:el.textContent,top:el.getBoundingClientRect().top,bottom:header.getBoundingClientRect().bottom};
   });
   assert.equal(landing.text,'V2 schedule estimate');
   assert.ok(landing.top>=landing.bottom-1,tag+' focused estimate must clear native header');
   assert.equal(await page.locator('[data-tab="v2core"][data-tab-active="true"] .nicx-stream-heading').count(),5);assert.equal(await page.locator('[data-tab^="v2"][data-tab-active="true"] .nicx-stream-heading').count(),5);assert.equal(await page.locator('#nicx-schedule-estimate').isVisible(),true);const cpu=page.locator('[data-name=v2_cpu_sample] input'); assert.equal(await cpu.isEnabled(),true);await cpu.fill('20'); await page.locator('.cbi-tabmenu').getByText('Network schedules',{exact:true}).click();await page.locator('.cbi-tabmenu').getByText('Core schedules',{exact:true}).click();assert.equal(await cpu.inputValue(),'20');await cpu.fill('20');
   await page.getByRole('button',{name:'Reset',exact:true}).click();
   await page.waitForFunction(()=>document.querySelectorAll('[data-tab="v2core"][data-tab-active="true"] .nicx-stream-heading').length===5&&document.querySelector('[data-name=v2_cpu_sample] input').value==='10');
   assert.equal(await page.locator('#nicx-schedule-estimate').isVisible(),true);
   assert.equal(await page.locator('.nicx-stream-heading').count(),17);
   if(width===320){
    const rootFont=await page.evaluate(()=>parseFloat(getComputedStyle(document.documentElement).fontSize));
    const enlarge=await page.addStyleTag({content:'html{font-size:'+(rootFont*2)+'px !important}'});
    try{
     const text=await page.locator('.nicx-draft-context,[data-tab="v2core"][data-tab-active="true"] .nicx-stream-mode').evaluateAll(elements=>elements.map(el=>{
      const box=el.getBoundingClientRect(),style=getComputedStyle(el),range=document.createRange();
      range.selectNodeContents(el);
      const rects=[...range.getClientRects()].filter(r=>r.width>1&&r.height>1);
      return {font:parseFloat(style.fontSize),leading:parseFloat(style.lineHeight),clipped:rects.some(r=>r.left<box.left-2||r.right>box.right+2||r.top<box.top-2||r.bottom>box.bottom+2)};
     }));
     assert.equal(text.length,6);
     assert.ok(text.every(r=>r.leading>=1.4*r.font&&!r.clipped),tag+' enlarged native draft and stream text must fit without overlap: '+JSON.stringify(text));
     assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
     console.log(tag+' enlarged draft/stream text '+JSON.stringify(text));
    }finally{await enlarge.evaluate(e=>e.remove());}
   }
   assert.equal(await page.locator('[data-tab="v2core"] .nicx-schedule-guide').count(),1);
   assert.match(await page.locator('[data-tab="v2core"] .nicx-schedule-guide').innerText(),/Blank fields use compiled defaults.*Planned windows do not guarantee delivery/);
   assert.match(await page.locator('[data-name=v2_cpu_sample] .cbi-value-description').innerText(),/Range: 5–300 s; default: 10 s/);
   assert.match(await page.locator('[data-name=v2_cpu_points] .cbi-value-description').innerText(),/Range: 0–720; default: 0/);
   assert.equal(await cpu.inputValue(),'10');
   const points=page.locator('[data-name=v2_cpu_points] input');
   const summary=page.locator('[data-tab="v2core"] .nicx-stream-mode').first();
   await points.fill('');
   await page.waitForFunction(()=>document.querySelector('[data-tab="v2core"] .nicx-stream-mode').textContent.includes('Points: 0 (compiled default)'));
   await points.fill('0');
   assert.match(await summary.innerText(),/Points: 0 \(explicit\)/);
   await points.fill('4');
   assert.match(await summary.innerText(),/Draft count mode.*Points: 4 \(explicit\)/);
   await points.fill('721');
   assert.match(await summary.innerText(),/Invalid draft count.*Points: Invalid/);
   await points.fill('0');
   assert.match(await summary.innerText(),/Draft interval mode.*Points: 0 \(explicit\)/);
   await cpu.fill('99999');
   await cpu.blur();
   await page.waitForFunction(()=>!!document.querySelector('.cbi-tabmenu li[data-errors]'));
   await nav.getByRole('button',{name:'Status',exact:true}).click();
   await page.getByText(/Native form reports invalid fields in: Core schedules/).waitFor();
   await page.getByRole('button',{name:'Open section with invalid fields'}).click();
   assert.equal(await page.locator('[data-tab="v2core"][data-tab-active="true"]').count(),1);
   assert.equal(await cpu.inputValue(),'99999');
   assert.equal(await cpu.evaluate(el=>document.activeElement===el),true);
   await cpu.fill('10');await cpu.blur();
   await page.getByRole('button',{name:'Open section with invalid fields'}).waitFor({state:'hidden'});
  }
  if(label==='Privacy & diagnostics'){assert.equal(await page.locator('#nicx-schedule-estimate').isVisible(),false);assert.equal(await page.locator('#nicx-uplink-mapping').isVisible(),false);const log=page.locator('[data-name=logs_enabled] input');assert.equal(await log.isEnabled(),true);assert.equal(await log.isChecked(),false);assert.equal(await page.locator('[data-name=log_severity]').isVisible(),false);await log.check();assert.equal(await page.locator('[data-name=log_severity]').isVisible(),true);await log.uncheck();}
 }
 await nav.getByRole('button',{name:'Accounting'}).click();
 assert.equal(await page.locator('#nicx-uplink-mapping').isVisible(),true);
 assert.equal(await page.locator('#nicx-schedule-estimate').isVisible(),false);
 const navStates=await nav.locator('button').evaluateAll(elements=>elements.map(el=>({
  label:el.textContent,current:el.getAttribute('aria-current'),border:getComputedStyle(el).borderBottomWidth,
  marker:getComputedStyle(el,'::after').content,
 })));
 assert.equal(navStates.filter(x=>x.current==='page').length,1);
 assert.equal(navStates.find(x=>x.current==='page').label,'Accounting');
 assert.ok(navStates.every(x=>x.border==='0px'),tag+' host hover/focus must not draw a second current underline');
 assert.equal(navStates.filter(x=>x.marker!=='none'&&x.marker!=='normal').length,1);
 await shot('accounting');
 await nav.getByRole('button',{name:'Collection & privacy',exact:true}).focus();
 await page.keyboard.press('Tab');
 const focused=await page.evaluate(()=>{
  const el=document.activeElement,style=getComputedStyle(el);
  return {label:el.textContent,current:el.getAttribute('aria-current'),focusVisible:el.matches(':focus-visible'),outline:parseFloat(style.outlineWidth),marker:getComputedStyle(el,'::after').content};
 });
 assert.equal(focused.label,'Support');
 assert.equal(focused.current,'false');
 assert.ok(focused.focusVisible&&focused.outline>=2,tag+' keyboard focus must remain distinct');
 assert.ok(focused.marker==='none'||focused.marker==='normal');
 assert.equal(await nav.locator('[aria-current=page]').innerText(),'Accounting');
 await nav.getByRole('button',{name:'Support'}).click();
 await shot('support');
 assert.match(await page.locator('.nicx-support').innerText(),/Saved local snapshot consent[\s\S]*Disabled in saved settings/);
 assert.match(await page.locator('.nicx-support').innerText(),/Saved dashboard-request opt-in[\s\S]*Disabled in saved settings/);
 await page.getByRole('button',{name:'Open privacy & diagnostics settings'}).click();
 assert.equal(await page.locator('[data-tab="privacy"][data-tab-active="true"]').count(),1);
 assert.equal(await page.locator('[data-name=logs_enabled] input').isChecked(),false);

 assert.deepEqual(errors,[]);assert.deepEqual(rejected,[]);
 console.log(tag+' real LuCI form + Bootstrap theme PASS');
 await page.close();
}
}finally{await browser.close();}
}
(process.env.NICX_LUCI_STOCK_ROOT?stockMain:main)().catch(e=>{console.error(e);process.exitCode=1;});
