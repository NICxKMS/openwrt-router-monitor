/* Local LuCI draft preset fixture, including native registry and rollback checks. */
const {chromium}=require('@playwright/test');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const {default:AxeBuilder}=require('@axe-core/playwright');
const root=path.resolve(__dirname,'../..');
const resources=path.join(root,'openwrt/luci-app-nicx-telemetry/htdocs/luci-static/resources');
const source=fs.readFileSync(path.join(resources,'view/nicx-telemetry.js'),'utf8');
const css=fs.readFileSync(path.join(resources,'nicx-telemetry.css'),'utf8');
const initial={protocol_version:2,native:true,running:true,router_uptime_s:'1000',status_uptime_s:'995',last_success_uptime_s:'980',successful_uploads:387,failed_uploads:1,queue_bytes:24576,queue_limit_bytes:1572864,effective_sample_interval:10,effective_upload_interval:30,local_sample_interval:10,local_upload_interval:30,clock_synced:true,version:'fixture',parent_rss_kb:1644,parent_peak_rss_kb:1644,parent_cpu_pct:.11,local_diagnostics_enabled:true,cloud_diagnostics_enabled:true,logs_enabled:true,privacy_addresses:false,boot_id:'fixture'};
async function main(){
 const browser=await chromium.launch({executablePath:process.env.NICX_CHROMIUM_PATH||undefined,headless:true});
 try {
 for(const [name,width,height,dark] of [['desktop',1200,900,false],['mobile',390,844,true],['narrow',320,720,false]]){
  const context=await browser.newContext({viewport:{width,height},colorScheme:dark?'dark':'light'});
  const page=await context.newPage();
  await page.route('**/*',r=>r.abort());
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.setContent('<main id="maincontent"></main>');
  await page.addStyleTag({content:'*{box-sizing:border-box}body{font:15px system-ui,sans-serif;color:'+(dark?'#e5e7eb':'#273240')+';background:'+(dark?'#181b21':'#f4f5f7')+';margin:0;padding:16px}main{max-width:1000px;margin:auto}button,a.cbi-button,input{font:inherit;color:inherit;background:transparent;border:1px solid #89919e;border-radius:5px;padding:8px}button:disabled{opacity:.5}a.cbi-button{text-decoration:none}label{display:block;margin:10px 0}input{max-width:100%;display:block;width:100%}h2,h3,p{margin-bottom:8px}dialog{color:inherit;background:'+(dark?'#252933':'white')+';max-width:min(95vw,500px);border:1px solid #89919e;padding:20px}.right{display:flex;gap:8px;justify-content:flex-end}'+css});
  await page.evaluate(async ({source,initial})=>{
   String.prototype.format=function(...args){return this.replace(/%s/g,()=>String(args.shift()));};
   const saved={protocol_version:'2',v2_traffic_enabled:'0',v2_cpu_sample:'20',v2_cpu_publish:'80',v2_cpu_points:'4',logs_enabled:'0',adaptive_sampling:'1',enabled:'1',endpoint:'https://router.nicx.me',device_id:'10000000-0000-4000-8000-000000000001',diagnostics_enabled:'1',sample_interval:'10',upload_interval:'30'};
   window.fixture={status:initial,calls:[],writes:[],bindings:[],readOnly:false,saved,missingWidget:null};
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
     const opt={key,label,input,value(){},depends(){},isActive:()=>true,formvalue:()=>input.value,cfgvalue:(_s,v)=>{if(v!==undefined)saved[key]=v;return saved[key]||'';},getUIElement:()=>window.fixture.missingWidget===key?null:({setValue:v=>input.value=v})};
     this.options.push(opt);return opt;
    }};}
    lookupOption(key){return this.options.filter(o=>o.key===key);}
    render(){return Promise.resolve(E('div',{'class':'cbi-map'},this.options.map(o=>{o.input.readOnly=!!o.readonly;if(!Object.hasOwn(saved,o.key)&&o.default!==undefined){o.input.value=o.default;saved[o.key]=o.default;}return E('label',{},[o.label,o.input]);})));}
   }
   const rpc={declare:({method})=>(...args)=>{
    window.fixture.calls.push(method);
    if(method==='bind_v2'||method==='recover_v2'){
     // Record only predecessor and destination, never token text.
     window.fixture.bindings.push({method,predecessor:method==='bind_v2'?args[3]:args[0],destination:method==='bind_v2'?args[1]:null,origin:method==='bind_v2'?args[0]:null});
     if(window.fixture.replacement&&((method==='bind_v2'&&args[3])||(method==='recover_v2'&&args[0]))){
      if(window.fixture.replacement==='commit-ambiguous'){
       saved.device_id=args[1];window.fixture.replacement='await-recovery';
       return Promise.resolve({ok:false,error:'v2_binding_recovery_required'});
      }
      if(window.fixture.replacement==='await-recovery'&&method==='recover_v2'){
       window.fixture.replacement='already-recovered';
       return Promise.resolve({ok:true,scope_replaced:true,device_id:saved.device_id,endpoint:saved.endpoint});
      }
      if(window.fixture.replacement==='already-recovered'&&method==='recover_v2')return Promise.resolve({ok:true,scope_replaced:false,device_id:saved.device_id,endpoint:saved.endpoint});
      return Promise.resolve({ok:false,error:'v2_active_scope_conflict'});
     }
    }
    if(window.fixture.conflict&&['enroll','set_token','bind_v2','recover_v2'].includes(method))return Promise.resolve({ok:false,error:'v2_active_scope_conflict'});
    if(method==='status'&&window.fixture.holdStatus)return new Promise(resolve=>window.fixture.releaseStatus=resolve);
    if(method==='status')return window.fixture.status?Promise.resolve(window.fixture.status):Promise.reject(Error('offline'));
    if(method==='snapshot'&&window.fixture.snapshotFailure)return Promise.resolve({ok:false,error:'snapshot_too_large'});
    if(method==='snapshot')return Promise.resolve({ok:true,kind:args[0],request_id:'fixture-request',state:'queued',boot_id:'fixture',requested_uptime_s:1000});
    return Promise.resolve({ok:true});
   }};
   const uci={unload:()=>{},get:(_c,_s,k)=>saved[k],set:(_c,_s,k,v)=>{window.fixture.writes.push([k,v]);saved[k]=v;},load:()=>Promise.resolve(),changes:()=>Promise.resolve(window.fixture.changes||{})};
   let modal;
   const ui={showModal:(title,children)=>{modal=E('dialog',{'aria-label':title},[E('h3',{},title),...children]);document.body.append(modal);modal.showModal();},hideModal:()=>{modal?.remove();}};
   const poll={add:fn=>window.fixture.poll=fn};
   const view=new Function('view','form','rpc','ui','poll','uci','E','_','L',source)({extend:x=>x},{Map},rpc,ui,poll,uci,E,s=>s,{resource:()=>'',hasViewPermission:()=>!window.fixture.readOnly});
   window.fixture.render=async()=>{document.getElementById('maincontent').replaceChildren(await view.render(await view.load()));};
   await window.fixture.render();
  },{source,initial});

  const nav=page.getByRole('navigation',{name:'Monitoring sections'});
  await nav.getByRole('button',{name:'Settings',exact:true}).click();
  const choice=page.getByLabel('Collection preset',{exact:true});
  const load=page.getByRole('button',{name:'Load preset into draft'});
  const undo=page.getByRole('button',{name:'Undo last loaded preset'});
  const input=key=>page.getByRole('textbox',{name:key,exact:true});
  const cpuSample=input('cpu — sample seconds'),cpuPub=input('cpu — publish seconds'),cpuPoints=input('cpu — points per window (0 = interval)');
  const disabledStream=input('traffic — enabled'),consent=input('Export redacted system logs');
  const initialCalls=await page.evaluate(()=>window.fixture.calls.length);
  const initialSaved=await page.evaluate(()=>JSON.stringify(window.fixture.saved));
  const oldConsent=await consent.inputValue();
  assert.equal(await undo.isDisabled(),true);
  await choice.selectOption('economy');
  await load.focus();await page.keyboard.press('Enter');
  await page.getByText(/Preset loaded into draft only/).waitFor();
  assert.equal(await cpuSample.inputValue(),'30');
  assert.equal(await cpuPub.inputValue(),'120');
  assert.equal(await cpuPoints.inputValue(),'0');
  assert.equal(await disabledStream.inputValue(),'0');
  assert.equal(await consent.inputValue(),oldConsent);
  await page.getByText(/Budget warning: .*aligned deadlines require multiple batches/).waitFor();
  assert.equal(await page.evaluate(()=>window.fixture.calls.length),initialCalls);
  assert.equal(await page.evaluate(()=>JSON.stringify(window.fixture.saved)),initialSaved);
  await undo.click();
  await page.getByText('Previous draft schedule restored. Nothing saved.',{exact:true}).waitFor();
  assert.equal(await cpuSample.inputValue(),'20');
  assert.equal(await cpuPub.inputValue(),'80');
  assert.equal(await cpuPoints.inputValue(),'4');
  await choice.selectOption('balanced');await load.click();
  assert.equal(await cpuSample.inputValue(),'10');
  assert.equal(await cpuPub.inputValue(),'60');
  await choice.selectOption('live');await load.click();
  await page.getByText(/Live is provisional: native target performance/).waitFor();
  await page.getByText(/more than 1,440 aligned deadline opportunities/).waitFor();
  assert.equal(await cpuSample.inputValue(),'5');
  assert.equal(await cpuPub.inputValue(),'30');
  assert.equal(await input('hardware — sample seconds').inputValue(),'120');
  await cpuSample.fill('7');await undo.click();
  await page.getByText(/Undo would overwrite manual edits/).waitFor();
  assert.equal(await cpuSample.inputValue(),'7');
  await page.evaluate(()=>window.fixture.missingWidget='v2_filesystem_publish');
  await choice.selectOption('economy');await load.click();
  await page.getByText('Schedule fields unavailable. No preset was applied.',{exact:true}).waitFor();
  assert.equal(await cpuSample.inputValue(),'7');
  await page.evaluate(()=>window.fixture.missingWidget=null);
  assert.equal(await page.evaluate(()=>window.fixture.writes.length),0);
  assert.equal(await page.evaluate(()=>JSON.stringify(window.fixture.saved)),initialSaved);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  // Start fresh so the guard is tested independently of draft gating.
  await page.evaluate(async()=>{window.fixture.conflict=true;await window.fixture.render();});
  await page.getByRole('navigation',{name:'Monitoring sections'}).getByRole('button',{name:'Connection',exact:true}).click();
  await page.getByText('Enrollment and credential recovery',{exact:true}).click();
  const conflict=/The retained native producer journal does not match this connection/;
  await page.getByRole('button',{name:'Recover saved V2 binding',exact:true}).click();
  await page.getByText(conflict).waitFor();
  await page.getByRole('button',{name:'Bind existing V2 device',exact:true}).click();
  let dialog=page.getByRole('dialog');
  await dialog.getByLabel('Existing device ID').fill('10000000-0000-4000-8000-000000000001');
  await dialog.getByLabel('Replacement V2 token').fill('nxd_'+'a'.repeat(64));
  await dialog.getByRole('button',{name:'Verify and bind'}).click();
  await dialog.getByText(conflict).waitFor();
  assert.equal(await dialog.getByLabel('Replacement V2 token').inputValue(),'');
  await dialog.getByRole('button',{name:'Cancel'}).click();
  await page.getByRole('button',{name:'Replace rotated credential'}).click();
  dialog=page.getByRole('dialog');
  await dialog.getByLabel('New device credential').fill('nxd_'+'b'.repeat(64));
  await dialog.getByRole('button',{name:'Replace credential',exact:true}).click();
  await dialog.getByText(conflict).waitFor();
  assert.equal(await dialog.getByLabel('New device credential').inputValue(),'');
  await dialog.getByRole('button',{name:'Cancel'}).click();
  await page.getByRole('button',{name:'Re-enroll router (new identity)'}).click();
  dialog=page.getByRole('dialog');
  await dialog.getByLabel('Telemetry protocol').selectOption('2');
  await dialog.getByLabel('One-use enrollment token').fill('nxe_'+'c'.repeat(64));
  await dialog.getByLabel('Device name').fill('Fixture router');
  page.once('dialog',d=>d.accept());
  await dialog.getByRole('button',{name:'Enroll',exact:true}).click();
  await dialog.getByText(conflict).waitFor();
  assert.equal(await dialog.getByLabel('One-use enrollment token').inputValue(),'');
  await dialog.getByRole('button',{name:'Cancel'}).click();
  assert.equal(await page.evaluate(()=>window.fixture.writes.length),0);
  assert.equal(await page.evaluate(()=>JSON.stringify(window.fixture.saved)),initialSaved);
  const oldId='10000000-0000-4000-8000-000000000001',newId='20000000-0000-4000-8000-000000000002';
  assert.deepEqual(await page.evaluate(()=>window.fixture.bindings.map(x=>x.predecessor)),['','']);
  const openConnection=async()=>{
   await nav.getByRole('button',{name:'Connection',exact:true}).click();
   await page.getByText('Enrollment and credential recovery',{exact:true}).click();
   await page.getByText('Advanced: replace or recover a predecessor scope',{exact:true}).click();
  };
  await page.getByText('Advanced: replace or recover a predecessor scope',{exact:true}).click();
  const replace=page.getByRole('button',{name:'Replace local V2 scope',exact:true});
  const recover=page.getByRole('button',{name:'Recover interrupted V2 replacement',exact:true});
  assert.equal(await replace.isDisabled(),true);assert.equal(await recover.isDisabled(),true);
  // Unsaved disable is insufficient.
  await nav.getByRole('button',{name:'Settings',exact:true}).click();
  await input('Enable telemetry').fill('0');
  await nav.getByRole('button',{name:'Connection',exact:true}).click();
  assert.equal(await replace.isDisabled(),true);
  await page.evaluate(async()=>{window.fixture.saved.enabled='0';window.fixture.replacement='commit-ambiguous';await window.fixture.render();});
  await openConnection();
  assert.equal(await replace.isEnabled(),true);
  const bindCount=()=>page.evaluate(()=>window.fixture.bindings.length);
  const before=await bindCount();
  await replace.click();dialog=page.getByRole('dialog');
  const predecessor=dialog.getByLabel('Confirm predecessor device ID'),successor=dialog.getByLabel('Successor device ID'),secret=dialog.getByLabel('Successor V2 credential');
  const confirm=dialog.getByRole('checkbox',{name:/I understand/}),verify=dialog.getByRole('button',{name:'Verify and replace local scope'});
  assert.equal(await predecessor.inputValue(),'');assert.equal(await confirm.isChecked(),false);
  await predecessor.fill(oldId);await successor.fill(newId);await secret.fill('nxd_'+'d'.repeat(64));
  await verify.click();await dialog.getByText(/confirm abandonment/).waitFor();assert.equal(await bindCount(),before);
  await confirm.check();await predecessor.fill('30000000-0000-4000-8000-000000000003');
  await verify.click();assert.equal(await bindCount(),before);
  await predecessor.fill(oldId);
  await page.evaluate(()=>window.fixture.changes={'nicx-telemetry':[['set','main','enabled','0']]});
  await verify.click();await dialog.getByText(/saved but not applied/).waitFor();assert.equal(await bindCount(),before);
  assert.equal(await secret.inputValue(),'');
  await page.evaluate(()=>window.fixture.changes={});
  await secret.fill('nxd_'+'d'.repeat(64));
  await verify.focus();await page.keyboard.press('Enter');
  await dialog.getByText(/same predecessor ID/).waitFor();
  assert.equal(await predecessor.inputValue(),oldId);assert.equal(await secret.inputValue(),'');
  assert.equal(await bindCount(),before+1);
  assert.deepEqual(await page.evaluate(()=>window.fixture.bindings.at(-1)),{method:'bind_v2',predecessor:oldId,destination:newId,origin:'https://router.nicx.me'});
  await dialog.getByRole('button',{name:'Cancel'}).click();
  await recover.click();dialog=page.getByRole('dialog');
  assert.equal(await dialog.getByLabel('Confirm predecessor device ID').inputValue(),'');
  assert.equal(await dialog.getByLabel('Successor V2 credential').count(),0);
  await dialog.getByLabel('Confirm predecessor device ID').fill(oldId);await dialog.getByRole('checkbox',{name:/I understand/}).check();
  // The exact previously confirmed predecessor is submitted even when the
  // saved configuration already shows the successor after ambiguous commit.
  await dialog.getByRole('button',{name:'Verify and recover replacement'}).click();
  await dialog.waitFor({state:'detached'});
  await page.getByText(/Predecessor RAM scope retired/).waitFor();
  assert.equal(await page.evaluate(()=>window.fixture.saved.enabled),'0');
  assert.equal(await page.evaluate(()=>window.fixture.saved.device_id),newId);
  assert.deepEqual(await page.evaluate(()=>window.fixture.bindings.at(-1)),{method:'recover_v2',predecessor:oldId,destination:null,origin:null});
  await recover.click();dialog=page.getByRole('dialog');
  await dialog.getByLabel('Confirm predecessor device ID').fill(oldId);await dialog.getByRole('checkbox',{name:/I understand/}).check();
  await dialog.getByRole('button',{name:'Verify and recover replacement'}).click();
  await dialog.waitFor({state:'detached'});
  await page.getByText(/no predecessor scope retirement reported/).waitFor();
  assert.equal(await page.evaluate(()=>window.fixture.writes.length),0);
  // Saved V2 never enables V1 snapshot controls even with old V1 status.
  await page.evaluate(async()=>{window.fixture.status={...window.fixture.status,protocol_version:1};await window.fixture.render();});
  await nav.getByRole('button',{name:'Diagnostics',exact:true}).click();
  await page.getByText(/V2 snapshots are requested from the dashboard/).waitFor();
  await page.evaluate(async()=>{window.fixture.status=null;await window.fixture.render();});
  await nav.getByRole('button',{name:'Diagnostics',exact:true}).click();
  await page.getByText(/V2 snapshots are requested from the dashboard/).waitFor();
  await openConnection();
  await recover.click();dialog=page.getByRole('dialog');
  const a11y=await new AxeBuilder({page}).include('dialog').withTags(['wcag2a','wcag2aa','wcag21aa']).analyze();
  assert.deepEqual(a11y.violations.map(v=>v.id),[]);
  await dialog.getByRole('button',{name:'Cancel'}).click();
  await page.evaluate(async()=>{window.fixture.readOnly=true;await window.fixture.render();});
  await openConnection();assert.equal(await replace.isDisabled(),true);assert.equal(await recover.isDisabled(),true);
  await page.getByRole('navigation',{name:'Monitoring sections'}).getByRole('button',{name:'Settings',exact:true}).click();
  assert.equal(await load.isDisabled(),true);
  assert.equal(await choice.isDisabled(),true);
  await page.evaluate(async()=>{window.fixture.readOnly=false;window.fixture.saved.protocol_version='1';await window.fixture.render();});
  await page.getByRole('navigation',{name:'Monitoring sections'}).getByRole('button',{name:'Settings',exact:true}).click();
  assert.equal(await load.isDisabled(),true);
  assert.deepEqual(errors,[]);
  console.log(name+': keyboard preset, preservation, undo, failed preflight, provisional warning, scope-conflict recovery/rotation/bind/enroll, explicit successor/recovery, offline consent, axe, read-only/V1 and reflow PASS');
  await context.close();
 }
 } finally {await browser.close();}
}
function sourceChecks(){
 const prefix=source.slice(0,source.indexOf('return view.extend('));
 const {rows,preset,preview,replace}=new Function('rpc','ui','E','_',prefix+';return {rows:v2ScheduleRows,preset:v2PresetValues,preview:previewV2Cadence,replace:replaceScheduleDraft};')({declare:()=>()=>{}},{},()=>{},x=>x);
 const registry=fs.readFileSync(path.join(root,'openwrt/nicx-telemetry/files/usr/lib/nicx-telemetry/v2-streams.tsv'),'utf8').trim().split('\n').map(x=>x.split(/\s+/).slice(0,7).map((v,i)=>i===0?v:Number(v)));
 assert.deepEqual(rows,registry);
 const native=fs.readFileSync(path.join(root,'openwrt/nicx-telemetry/src/schedule.c'),'utf8');
 const nativeRows=[...native.matchAll(/ROW\(\d+,([a-z_]+),(\d+),(\d+),(\d+),(\d+),(\d+),(\d+),[A-Z_]+\)/g)].slice(0,17).map(m=>[m[1],...m.slice(2).map(Number)]);
 assert.deepEqual(rows,nativeRows);
 let prev=0;
 for(const [profile,attempts,deadlines] of [['economy',19584,1440],['balanced',56016,1440],['live',94320,2880]]){
  const values=preset(profile,rows);assert.equal(Object.keys(values).length,51);
  const p=preview(rows,k=>values[k]);assert.deepEqual(p.invalid,[]);assert.equal(p.attempts,attempts);assert.equal(p.deadlines,deadlines);
  assert.ok(p.charge>prev);prev=p.charge;
  for(const [name,sample,pub,min,max] of rows){
   const key='v2_'+name+'_';assert.ok(+values[key+'sample']>=min&&+values[key+'sample']<=max);
   assert.ok(+values[key+'publish']>=15&&+values[key+'publish']<=3600);
   if(profile==='balanced'){assert.equal(+values[key+'sample'],sample);assert.equal(+values[key+'publish'],pub);}
  }
  assert.equal(p.charge,p.perStream.reduce((n,r)=>n+r.charge,0));
  assert.ok(p.charge>p.fixtureCharge);
  console.log(profile+': '+JSON.stringify({attempts:p.attempts,deadlines:p.deadlines,charge:p.charge,fixtureCharge:p.fixtureCharge,peakAllocation:p.peakAllocation}));
 }
 assert.equal(preset('unknown',rows),null);
 const current={a:'1',b:'2',c:'3'};
 const failed=replace({a:'4',b:'5',c:'6'},key=>({value:current[key],set:v=>{if(key==='b'&&v==='5')throw Error('fixture setter');current[key]=v;}}));
 assert.deepEqual(failed,{ok:false,restored:true});assert.deepEqual(current,{a:'1',b:'2',c:'3'});
 console.log('17-row registry/C parity, 3 profile arithmetic, rollback PASS');
}
sourceChecks();main().catch(e=>{console.error(e);process.exitCode=1;});
