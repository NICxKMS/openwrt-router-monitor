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
 for(const [name,width,height,dark] of [['desktop',1200,900,false],['mobile',390,844,true],['narrow',320,720,false]]){
  const page=await browser.newPage({viewport:{width,height},colorScheme:dark?'dark':'light'});
  await page.route('**/*',r=>r.abort());
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.setContent('<main id="maincontent"></main>');
  await page.addStyleTag({content:'*{box-sizing:border-box}body{font:15px system-ui,sans-serif;color:'+(dark?'#e5e7eb':'#273240')+';background:'+(dark?'#181b21':'#f4f5f7')+';margin:0;padding:16px}main{max-width:1000px;margin:auto}button,a.cbi-button,input{font:inherit;color:inherit;background:transparent;border:1px solid #89919e;border-radius:5px;padding:8px}button:disabled{opacity:.5}a.cbi-button{text-decoration:none}label{display:block;margin:10px 0}input{max-width:100%;display:block;width:100%}h2,h3,p{margin-bottom:8px}dialog{color:inherit;background:'+(dark?'#252933':'white')+';max-width:min(95vw,500px);border:1px solid #89919e;padding:20px}.right{display:flex;gap:8px;justify-content:flex-end}'+css});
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
    constructor(){this.options=[];}
    section(){return {children:this.options,tab(){},taboption:(_tab,_type,key,label)=>{
     const input=E('input',{value:saved[key]||'','aria-label':label});
     const opt={key,label,input,value(){},depends(){},isActive:()=>true,formvalue:()=>input.value,cfgvalue:(_s,v)=>{if(v!==undefined)saved[key]=v;return saved[key]||'';},getUIElement:()=>({setValue:v=>input.value=v})};
     this.options.push(opt);return opt;
    }};}
    lookupOption(key){return this.options.filter(o=>o.key===key);}
    render(){return Promise.resolve(E('div',{'class':'cbi-map'},this.options.map(o=>{o.input.readOnly=!!o.readonly;if(!Object.hasOwn(saved,o.key)&&o.default!==undefined){o.input.value=o.default;saved[o.key]=o.default;}return E('label',{},[o.label,o.input]);})));}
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
   const poll={add:fn=>window.fixture.poll=fn};
   const view=new Function('view','form','rpc','ui','poll','uci','E','_','L',source)({extend:x=>x},{Map},rpc,ui,poll,uci,E,s=>s,{resource:()=>'',hasViewPermission:()=>!window.fixture.readOnly});
   window.fixture.render=async()=>{document.getElementById('maincontent').replaceChildren(await view.render(await view.load()));};
   await window.fixture.render();
  },{source,initial});
  const nav=page.getByRole('navigation',{name:'Monitoring sections'});
  await page.getByRole('heading',{name:'Recent acknowledged upload'}).waitFor();
  assert.equal(await page.evaluate(()=>Boolean(document.querySelector('.nicx-status-actions').compareDocumentPosition(document.querySelector('.nicx-section-heading'))&Node.DOCUMENT_POSITION_FOLLOWING)),true);
  assert.equal(await page.getByRole('button',{name:'Test connection',exact:true}).isVisible(),true);
  assert.equal(await page.getByText('20 s ago',{exact:true}).count(),1);
  assert.equal(await page.getByRole('progressbar',{name:'Allocated spool as share of limit'}).evaluate(el=>el.value),1.5625);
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
  await page.getByText(/request a snapshot from the dashboard Diagnostics page/).waitFor();
  assert.equal(await page.getByRole('button',{name:/^Snapshot:/}).count(),0);
  await page.evaluate(()=>{window.fixture.holdStatus=false;window.fixture.releaseStatus(window.fixture.status);});
  await nav.getByRole('button',{name:'Status',exact:true}).click();
  await page.getByRole('heading',{name:'Recent acknowledged upload'}).waitFor();

  await nav.getByRole('button',{name:'Collection & privacy',exact:true}).click();
  const preview=page.getByRole('button',{name:'Preview V2 schedule workload'});
  await preview.click();
  await page.getByText(/Daily item charge:/).waitFor();
  await page.getByText('Per-stream resource estimate',{exact:true}).click();
  assert.equal(await page.getByText(/largest window allocation/).count(),17);
  const pointInput=page.getByRole('textbox',{name:'cpu — points per window (0 = interval)',exact:true});
  const originalPoints=await pointInput.inputValue();
  await pointInput.fill('999');
  await preview.click();
  await page.getByText('Correct invalid schedules: cpu',{exact:true}).waitFor();
  await page.getByRole('textbox',{name:'cpu — points per window (0 = interval)',exact:true}).fill('5');
  await preview.click();
  await page.getByText(/Stored configuration:/).waitFor();
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await pointInput.fill(originalPoints);
  await page.getByRole('textbox',{name:'cpu — sample seconds',exact:true}).fill('20');
  await nav.getByRole('button',{name:'Connection',exact:true}).click();
  await page.getByText('Enrollment and credential recovery',{exact:true}).click();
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
  await nav.getByRole('button',{name:'Status',exact:true}).click();
  await page.evaluate(()=>{window.fixture.testOffline=true;});
  await page.getByRole('button',{name:'Test connection',exact:true}).click();
  await page.getByText(/did not confirm/i).waitFor();
  await page.evaluate(()=>{window.fixture.testOffline=false;});
  await page.getByRole('button',{name:'Test connection',exact:true}).click();
  await page.getByText(/Connection verified: HTTPS and device authentication succeeded/).waitFor();
  await page.evaluate(()=>{window.fixture.status=null;});
  await page.getByRole('button',{name:'Refresh status'}).click();
  await page.getByRole('heading',{name:'Status refresh failed'}).waitFor();
  await nav.getByRole('button',{name:'Support',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:/^Snapshot:/}).count(),0);
  // Consent remains two independent local controls plus dashboard permission.
  // Navigating or refreshing must not enable either control or issue a request.
  await page.evaluate(async()=>{window.fixture.status={...window.fixture.status,running:true,protocol_version:2,native:true,cloud_diagnostics_enabled:true};window.fixture.saved.diagnostics_enabled='0';window.fixture.saved.v2_remote_diagnostics='1';await window.fixture.render();});
  await nav.getByRole('button',{name:'Collection & privacy',exact:true}).click();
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
  assert.equal(await page.getByRole('button',{name:'Test connection'}).isDisabled(),true);
  await page.getByRole('navigation',{name:'Monitoring sections'}).getByRole('button',{name:'Collection & privacy',exact:true}).click();
  await page.getByRole('textbox',{name:'cpu — sample seconds',exact:true}).waitFor();
  assert.deepEqual(errors,[]);
  console.log(name+': layout, native health/maintenance, visibility refresh, draft preservation, V2 consent, absent legacy snapshot RPC, RPC failure/recovery and read-only checks passed');
  await page.close();
 }
 } finally {await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
