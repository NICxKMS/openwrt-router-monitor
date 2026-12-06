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
// Native channel35 status includes an explicit cached identity result. Check
// the actual renderer without a live router or another browser scenario.
const channelPrefix=source.slice(0,source.indexOf('return view.extend('));
const channelUi=new Function('rpc','_',channelPrefix+';return {destinationIdentityText,healthState,actionError};')({declare:()=>()=>{}},s=>s);
const identityFixture={protocol_version:2,native:true,running:true,release_channel:'beta',target_environment:'beta',expected_origin:'https://beta.router.nicx.me',channel_state:'configured',router_uptime_s:100,status_uptime_s:95,last_ack_uptime_ms:90000,destination_identity_verified:true};
assert.match(channelUi.destinationIdentityText(identityFixture),/identity only/);
assert.match(channelUi.destinationIdentityText({...identityFixture,destination_identity_verified:false}),/Not verified/);
assert.match(channelUi.destinationIdentityText({...identityFixture,destination_identity_verified:undefined}),/Not reported/);
assert.match(channelUi.destinationIdentityText({...identityFixture,router_uptime_s:150}),/Not currently verified/);
assert.match(channelUi.destinationIdentityText({...identityFixture,running:false}),/Not currently verified/);
assert.match(channelUi.destinationIdentityText({...identityFixture,expected_origin:'https://router.nicx.me'}),/Not currently verified/);
assert.equal(channelUi.healthState({...identityFixture,destination_identity_verified:false},{enabled:'1'}).title,'Destination identity unverified');
assert.match(channelUi.actionError('v2_channel_metadata_unavailable'),/matching telemetry and LuCI/);
assert.match(channelUi.actionError('v2_channel_config_pending'),/Save & Apply or Reset pending changes/);
assert.match(channelUi.actionError('v2_channel_origin_mismatch'),/does not match/);
assert.match(channelUi.actionError('v2_channel_switch_required'),/Preserve the source queue/);
assert.match(channelUi.actionError('v2_channel_source_credential_refused'),/cannot be reused/);
const partialBindingGuidance=channelUi.actionError('v2_binding_recovery_required');
assert.match(partialBindingGuidance,/Reload LuCI to verify the committed settings/);
assert.match(partialBindingGuidance,/If Destination switch required is shown, keep telemetry disabled, preserve the source queue, and use Bind existing V2 device again with the same device ID and a fresh destination credential/);
assert.match(partialBindingGuidance,/Otherwise use Recover saved V2 binding/);
console.log('Native destination identity/status/error presentation PASS');

const initial={release_channel:'stable',target_environment:'production',expected_origin:'https://router.nicx.me',channel_state:'configured',protocol_version:2,native:true,running:true,router_uptime_s:'1000',status_uptime_s:'995',last_ack_uptime_ms:980000,successful_uploads:387,failed_uploads:1,queue_bytes:24576,queue_limit_bytes:1572864,effective_sample_interval:10,effective_upload_interval:30,local_sample_interval:10,local_upload_interval:30,clock_synced:true,version:'fixture',parent_rss_kb:1644,parent_peak_rss_kb:1644,parent_cpu_pct:.11,local_diagnostics_enabled:true,cloud_diagnostics_enabled:true,logs_enabled:true,privacy_addresses:false,boot_id:'fixture'};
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
    constructor(){this.options=[];window.fixture.map=this;}
    save(cb){return Promise.resolve().then(()=>{if(window.fixture.rejectParse)throw Error('fixture parse failure');return cb();}).then(()=>{if(window.fixture.rejectSave)throw Error('fixture save failure');});}
    reset(){return Promise.resolve();}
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
    if(window.fixture.freshBind&&method==='bind_v2'&&!args[3]){
     saved.device_id=args[1];saved.endpoint=args[0];window.fixture.status={...window.fixture.status,channel_state:'configured'};
     if(window.fixture.freshBind==='unexpected-active')saved.enabled='1';
     return Promise.resolve({ok:true,device_id:saved.device_id,endpoint:saved.endpoint});
    }
    if(window.fixture.conflict&&['enroll','set_token','bind_v2','recover_v2'].includes(method))return Promise.resolve({ok:false,error:'v2_active_scope_conflict'});
    if(method==='get'){
     if(window.fixture.remoteMapping)return Promise.resolve(window.fixture.remoteMapping);
     const values={main:{uplink_scopes_enabled:saved.uplink_scopes_enabled}};
     for(const row of mappings)values[row['.name']]={...row,'.type':'uplink'};
     return Promise.resolve(values);
    }
    if(method==='status'&&window.fixture.holdStatus)return new Promise(resolve=>window.fixture.releaseStatus=resolve);
    if(method==='status')return window.fixture.status?Promise.resolve(window.fixture.status):Promise.reject(Error('offline'));
    if(method==='snapshot')throw Error('Retired RPC must not be called');
    return Promise.resolve({ok:true});
   }};
   const mappings=[];
   let sid=0;
   window.fixture.mappings=mappings;
   const uci={unload:()=>{},get:(_c,_s,k)=>saved[k],sections:(_c,type)=>type==='uplink'?mappings:[],
    add:()=>{const id='cfg'+(++sid);mappings.push({'.name':id});window.fixture.writes.push(['add',id]);return id;},
    remove:(_c,id)=>{mappings.splice(mappings.findIndex(r=>r['.name']===id),1);window.fixture.writes.push(['remove',id]);},
    set:(_c,section,k,v)=>{window.fixture.writes.push([k,v]);if(section==='main')saved[k]=v;else mappings.find(r=>r['.name']===section)[k]=v;},
    load:()=>Promise.resolve(),changes:()=>Promise.resolve(window.fixture.changes||{})};
   let modal;
   const ui={showModal:(title,children)=>{modal=E('dialog',{'aria-label':title},[E('h3',{},title),...children]);document.body.append(modal);modal.showModal();},hideModal:()=>{modal?.remove();}};
   const poll={add:fn=>window.fixture.poll=fn};
   const view=new Function('view','form','rpc','ui','poll','uci','E','_','L',source)({extend:x=>x},{Map},rpc,ui,poll,uci,E,s=>s,{resource:()=>'',hasViewPermission:()=>!window.fixture.readOnly});
   window.fixture.render=async()=>{document.getElementById('maincontent').replaceChildren(await view.render(await view.load()));};
   await window.fixture.render();
  },{source,initial});

  const nav=page.getByRole('navigation',{name:'Monitoring sections'});
  if(process.env.NICX_SCREENSHOTS){
   for(const section of ['Status','Connection','Collection & privacy','Support']){
    await nav.getByRole('button',{name:section,exact:true}).click();
    await page.screenshot({path:path.join(process.env.NICX_SCREENSHOTS,'luci-'+name+'-'+section.toLowerCase()+'.png'),fullPage:true});
   }
   await nav.getByRole('button',{name:'Status',exact:true}).click();
  }
  await nav.getByRole('button',{name:'Collection & privacy',exact:true}).click();
  assert.equal(await page.getByLabel('Enrolled protocol',{exact:true}).count(),0);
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
  await page.getByText(/Reference estimates use six 65-second native C target fixture runs/).waitFor();
  await page.getByText('Reference methodology',{exact:true}).click();
  await page.getByText(/Reference sizes are from six 65-second native C target fixture runs/).waitFor();
  await page.getByText('Reference methodology',{exact:true}).click();
  await cpuPub.fill('3600');await cpuPoints.fill('720');
  await page.getByRole('button',{name:'Preview V2 schedule workload'}).click();
  await page.getByText(/reaches the native 128-record queue limit/).waitFor();
  await page.getByText(/reaches the native 384 KiB ordinary queue budget/).waitFor();
  await page.getByText(/reaches the native 512 KiB queue budget/).waitFor();
  await choice.selectOption('live');await load.click();
  await page.getByText(/Live is provisional: native target performance/).waitFor();
  await page.getByText(/more than 1,440 aligned deadline opportunities/).waitFor();
  assert.equal(await cpuSample.inputValue(),'5');
  assert.equal(await cpuPub.inputValue(),'30');
  assert.equal(await input('hardware — sample seconds').inputValue(),'120');
  await cpuSample.fill('7');await undo.click();
  await page.getByText(/Undo would overwrite manual edits/).waitFor();
  assert.equal(await cpuSample.inputValue(),'7');
  await choice.selectOption('economy');await load.click();
  await page.evaluate(()=>{window.fixture.rejectParse=true;});
  await page.evaluate(async()=>{try{await window.fixture.map.save();}catch{}});
  assert.equal(await undo.isEnabled(),true);
  await page.evaluate(()=>{window.fixture.rejectParse=false;});
  await page.evaluate(()=>window.fixture.map.save());assert.equal(await undo.isDisabled(),true);
  await choice.selectOption('live');await load.click();
  await page.evaluate(()=>window.fixture.map.reset());assert.equal(await undo.isDisabled(),true);
  await cpuSample.fill('7');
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
  assert.equal(await dialog.getByLabel('Existing device ID').inputValue(),'10000000-0000-4000-8000-000000000001');
  assert.equal(await dialog.getByLabel('Existing device Worker origin').isEditable(),false);
  await dialog.getByLabel('Replacement V2 token').fill('nxd_'+'a'.repeat(64));
  await dialog.getByRole('button',{name:'Verify and bind'}).click();
  await dialog.getByText(conflict).waitFor();
  assert.equal(await dialog.getByLabel('Replacement V2 token').inputValue(),'');
  await dialog.getByRole('button',{name:'Cancel'}).click();
  await page.getByRole('button',{name:'Replace rotated credential'}).click();
  dialog=page.getByRole('dialog');
  const beforeRotation=await page.evaluate(()=>window.fixture.calls.filter(x=>x==='set_token').length);
  await dialog.getByLabel('New device credential').fill('b'.repeat(64));
  await dialog.getByRole('button',{name:'Replace credential',exact:true}).click();
  await dialog.getByText('Paste the complete new device credential.',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.fixture.calls.filter(x=>x==='set_token').length),beforeRotation);
  await dialog.getByLabel('New device credential').fill('nxd_'+'b'.repeat(64));
  await dialog.getByRole('button',{name:'Replace credential',exact:true}).click();
  await dialog.getByText(conflict).waitFor();
  assert.equal(await dialog.getByLabel('New device credential').inputValue(),'');
  await dialog.getByRole('button',{name:'Cancel'}).click();
  await page.getByRole('button',{name:'Re-enroll router (new identity)'}).click();
  dialog=page.getByRole('dialog');
  assert.equal(await dialog.getByLabel('Telemetry protocol').count(),0);
  const beforeEnroll=await page.evaluate(()=>window.fixture.calls.filter(x=>x==='enroll').length);
  await dialog.getByLabel('Device name').fill('Fixture router');
  await dialog.getByLabel('One-use enrollment token').fill('c'.repeat(64));
  await dialog.getByRole('button',{name:'Enroll',exact:true}).click();
  await dialog.getByText('Enter a valid HTTPS origin and complete enrollment token.',{exact:true}).waitFor();
  assert.equal(await page.evaluate(()=>window.fixture.calls.filter(x=>x==='enroll').length),beforeEnroll);
  await dialog.getByLabel('One-use enrollment token').fill('nxe_'+'c'.repeat(64));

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
  await nav.getByRole('button',{name:'Collection & privacy',exact:true}).click();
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
  await nav.getByRole('button',{name:'Status',exact:true}).click();
  await page.evaluate(()=>{window.fixture.status={...window.fixture.status,protocol_version:1};});
  await page.getByRole('button',{name:'Refresh status',exact:true}).click();
  await nav.getByRole('button',{name:'Support',exact:true}).click();
  await page.getByText(/For V2, enable Allow requested snapshots/).waitFor();
  assert.equal(await page.getByRole('button',{name:/^Snapshot: /}).count(),0);
  await page.evaluate(async()=>{await window.fixture.render();});
  await nav.getByRole('button',{name:'Support',exact:true}).click();
  await page.getByText(/For V2, enable Allow requested snapshots/).waitFor();

  assert.equal(await page.getByRole('button',{name:/^Snapshot: /}).count(),0);
  await page.evaluate(async()=>{window.fixture.status=null;await window.fixture.render();});
  await nav.getByRole('button',{name:'Support',exact:true}).click();
  await page.getByText(/For V2, enable Allow requested snapshots/).waitFor();

  assert.equal(await page.getByRole('button',{name:/^Snapshot: /}).count(),0);
  await openConnection();
  assert.equal(await recover.isDisabled(),true);
  assert.equal(await page.getByRole('link',{name:'Open monitoring dashboard'}).count(),0);
  await page.evaluate(async status=>{window.fixture.status=status;await window.fixture.render();},initial);
  await openConnection();
  await recover.click();dialog=page.getByRole('dialog');
  const a11y=await new AxeBuilder({page}).include('dialog').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();
  assert.deepEqual(a11y.violations.map(v=>v.id),[]);
  await dialog.getByRole('button',{name:'Cancel'}).click();
  await page.evaluate(async()=>{window.fixture.readOnly=true;await window.fixture.render();});
  await openConnection();assert.equal(await replace.isDisabled(),true);assert.equal(await recover.isDisabled(),true);
  await page.getByRole('navigation',{name:'Monitoring sections'}).getByRole('button',{name:'Collection & privacy',exact:true}).click();
  assert.equal(await load.isDisabled(),true);
  assert.equal(await choice.isDisabled(),true);
  await page.evaluate(async()=>{window.fixture.readOnly=false;window.fixture.saved.protocol_version='1';await window.fixture.render();});
  await page.getByRole('navigation',{name:'Monitoring sections'}).getByRole('button',{name:'Collection & privacy',exact:true}).click();
  assert.equal(await load.isDisabled(),true);
  assert.equal(await page.getByLabel('Uplink accounting mode').isVisible(),false);
  // Stale V1 settings are never converted, even when disabled.
  const oldConfigCalls=()=>page.evaluate(()=>window.fixture.calls.filter(x=>['enroll','bind_v2','recover_v2','set_token'].includes(x)).length);
  const beforeStale=await oldConfigCalls();
  for(const enabled of ['1','0']){
   await page.evaluate(async value=>{window.fixture.saved.enabled=value;window.fixture.conflict=false;await window.fixture.render();},enabled);
   await openConnection();
   await page.getByRole('button',{name:'Bind existing V2 device',exact:true}).click();
   await page.getByRole('button',{name:'Recover saved V2 binding',exact:true}).click();
   assert.equal(await page.getByRole('dialog').count(),0);
   assert.equal(await oldConfigCalls(),beforeStale);
   await page.getByText(/Fresh V2 configuration required/).first().waitFor();
   assert.equal(await page.evaluate(()=>window.fixture.writes.length),0);
  }
  // Match the native preflight for an unconfigured V2 device: no identity
  // operation or connection test while enabled, and no credential prompt.
  await page.evaluate(async()=>{window.fixture.saved.protocol_version='2';window.fixture.saved.enabled='1';window.fixture.saved.device_id='';window.fixture.status={...window.fixture.status,channel_state:'needs_binding'};await window.fixture.render();});
  await nav.getByRole('button',{name:'Connection',exact:true}).click();
  const preflightCount=await oldConfigCalls();
  for(const label of ['Bind existing V2 device','Recover saved V2 binding','Enroll router']){
   await page.getByRole('button',{name:label,exact:true}).click();
   assert.equal(await page.getByRole('dialog').count(),0);
  }
  assert.equal(await oldConfigCalls(),preflightCount);
  await page.getByText(/Disable telemetry in Collection & privacy and Save & Apply before initial binding/).first().waitFor();
  await nav.getByRole('button',{name:'Connection',exact:true}).click();
  const testCount=await page.evaluate(()=>window.fixture.calls.filter(x=>x==='test').length);
  await page.getByRole('button',{name:'Test connection',exact:true}).click();
  await page.getByText(/Disable telemetry in Collection & privacy and Save & Apply before initial binding/).first().waitFor();
  assert.equal(await page.evaluate(()=>window.fixture.calls.filter(x=>x==='test').length),testCount);
  assert.equal(await page.evaluate(()=>window.fixture.writes.length),0);
  // Fresh configuration, disabled, binds the original ID without enrollment.
  for(const mode of ['disabled','unexpected-active']){
   await page.evaluate(async value=>{window.fixture.saved.protocol_version='2';window.fixture.saved.enabled='0';window.fixture.saved.device_id='';window.fixture.status={...window.fixture.status,channel_state:'needs_binding'};window.fixture.freshBind=value;await window.fixture.render();},mode);
   await nav.getByRole('button',{name:'Connection',exact:true}).click();
   await page.getByRole('button',{name:'Bind existing V2 device',exact:true}).click();
   dialog=page.getByRole('dialog');
   await dialog.getByLabel('Existing device ID').fill(oldId);
   await dialog.getByLabel('Replacement V2 token').fill('nxd_'+'d'.repeat(64));
   await dialog.getByRole('button',{name:'Verify and bind'}).click();
   await dialog.waitFor({state:'detached'});
   assert.equal(await page.evaluate(()=>window.fixture.saved.device_id),oldId);
   if(mode==='disabled'){
    assert.equal(await page.evaluate(()=>window.fixture.saved.enabled),'0');
    await page.getByText('Existing device binding saved.',{exact:true}).waitFor();
   }else{
    await page.getByText(/Binding saved, but verification of local settings failed/).waitFor();
    assert.equal(await page.getByRole('button',{name:'Bind existing V2 device',exact:true}).isDisabled(),true);
   }
  }
  assert.equal(await page.evaluate(()=>window.fixture.writes.length),0);
  console.log(name+': stale config refusal, same-ID disabled binding and unexpected-active fence PASS');
  // Release-channel switching: saved production connection is not the selected
  // Beta destination, and only explicit same-device binding may proceed.
  await page.evaluate(async id=>{
   Object.assign(window.fixture.saved,{enabled:'1',device_id:id,endpoint:'https://router.nicx.me'});
   window.fixture.status={protocol_version:2,native:true,running:false,release_channel:'alpha',target_environment:'beta',expected_origin:'https://beta.router.nicx.me',channel_state:'switch_required'};
   window.fixture.freshBind='disabled';await window.fixture.render();
  },oldId);
  await nav.getByRole('button',{name:'Status',exact:true}).click();
  await page.getByRole('heading',{name:'Destination switch required'}).waitFor();
  assert.equal(await page.getByRole('link',{name:'Open monitoring dashboard'}).getAttribute('href'),'https://beta.router.nicx.me');
  const beforeSwitch=await oldConfigCalls();
  const beforeSwitchTest=await page.evaluate(()=>window.fixture.calls.filter(x=>x==='test').length);
  await nav.getByRole('button',{name:'Connection',exact:true}).click();
  await page.getByRole('button',{name:'Test connection',exact:true}).click();
  assert.equal(await page.evaluate(()=>window.fixture.calls.filter(x=>x==='test').length),beforeSwitchTest);
  assert.equal(await oldConfigCalls(),beforeSwitch);
  await nav.getByRole('button',{name:'Connection',exact:true}).click();
  await page.getByText('Enrollment and credential recovery',{exact:true}).click();
  await page.getByRole('button',{name:'Bind existing V2 device',exact:true}).click();
  assert.equal(await page.getByRole('dialog').count(),0);
  await page.evaluate(async()=>{window.fixture.saved.enabled='0';await window.fixture.render();});
  await nav.getByRole('button',{name:'Connection',exact:true}).click();
  await page.getByText('Enrollment and credential recovery',{exact:true}).click();
  await page.getByRole('button',{name:'Re-enroll router (new identity)'}).click();
  await page.getByText(/Keep the original device identity/).waitFor();
  await page.getByRole('button',{name:'Replace rotated credential'}).click();
  await page.getByRole('button',{name:'Recover saved V2 binding'}).click();
  assert.equal(await oldConfigCalls(),beforeSwitch);
  await page.getByRole('button',{name:'Bind existing V2 device',exact:true}).click();
  dialog=page.getByRole('dialog');
  assert.equal(await dialog.getByLabel('Existing device Worker origin').inputValue(),'https://beta.router.nicx.me');
  assert.equal(await dialog.getByLabel('Existing device Worker origin').isEditable(),false);
  assert.equal(await dialog.getByLabel('Existing device ID').inputValue(),oldId);
  assert.equal(await dialog.getByLabel('Existing device ID').isEditable(),false);
  await dialog.getByLabel('Replacement V2 token').fill('nxd_'+'e'.repeat(64));
  await dialog.getByRole('button',{name:'Verify and bind'}).click();
  await dialog.waitFor({state:'detached'});
  assert.equal(await page.evaluate(()=>window.fixture.saved.enabled),'0');
  assert.equal(await page.evaluate(()=>window.fixture.saved.device_id),oldId);
  assert.deepEqual(await page.evaluate(()=>window.fixture.bindings.at(-1)),{method:'bind_v2',predecessor:'',destination:oldId,origin:'https://beta.router.nicx.me'});
  // A compatible Alpha-to-Beta update keeps the local binding and selects
  // the same canonical host; Stable then selects Production without redirecting
  // the retained Beta credential or queue.
  const beforeChannelUpdate=await page.evaluate(()=>JSON.stringify(window.fixture.saved));
  await page.evaluate(async()=>{window.fixture.status={...window.fixture.status,release_channel:'beta',channel_state:'configured'};await window.fixture.render();});
  assert.equal(await page.getByRole('link',{name:'Open monitoring dashboard'}).getAttribute('href'),'https://beta.router.nicx.me');
  assert.equal(await page.evaluate(()=>JSON.stringify(window.fixture.saved)),beforeChannelUpdate);
  await page.evaluate(async()=>{window.fixture.status={...window.fixture.status,release_channel:'stable',target_environment:'production',expected_origin:'https://router.nicx.me',channel_state:'switch_required'};await window.fixture.render();});
  await page.getByRole('heading',{name:'Destination switch required'}).waitFor();
  assert.equal(await page.getByRole('link',{name:'Open monitoring dashboard'}).getAttribute('href'),'https://router.nicx.me');
  assert.equal(await page.evaluate(()=>JSON.stringify(window.fixture.saved)),beforeChannelUpdate);
  await page.evaluate(async()=>{window.fixture.status={...window.fixture.status,release_channel:'beta',target_environment:'beta',expected_origin:'https://beta.router.nicx.me',channel_state:'configured'};await window.fixture.render();});
  console.log(name+': selected destination and same-UUID disabled switch UI PASS');

  await page.evaluate(async()=>{window.fixture.freshBind=false;window.fixture.saved.protocol_version='2';window.fixture.saved.enabled='0';window.fixture.saved.uplink_scopes_enabled='0';await window.fixture.render();});
  await nav.getByRole('button',{name:'Collection & privacy',exact:true}).click();
  await nav.getByRole('button',{name:'Accounting',exact:true}).click();
  const mode=page.getByLabel('Uplink accounting mode'), add=page.getByRole('button',{name:'Add uplink identity'});
  const row=i=>page.getByLabel('Logical interface for uplink '+i+' (rename keeps identity)',{exact:true});
  const ids=()=>page.locator('section').filter({has:page.getByRole('heading',{name:'Uplink identity mapping'})}).locator('code').allTextContents();
  const save=()=>page.evaluate(async()=>{try{await window.fixture.map.save();return true;}catch(e){return e.message;}});
  const writes=()=>page.evaluate(()=>window.fixture.writes.length);
  const startWrites=await writes();
  assert.equal(await add.isDisabled(),true);
  await mode.selectOption('1');
  await page.getByText('Draft changes only. Use Save & Apply to activate.',{exact:true}).waitFor();
  assert.equal(await writes(),startWrites);
  await add.click();await row(1).fill('lan');
  assert.match(await save(),/valid netifd/);assert.equal(await writes(),startWrites);
  await row(1).fill('wan');let first=(await ids())[0];assert.match(first,/^uplink:[0-9a-f]{32}$/);
  await add.click();await row(2).fill('wan');
  assert.match(await save(),/unique/);assert.equal(await writes(),startWrites);
  await row(2).fill('lte-backup');let second=(await ids())[1];assert.notEqual(first,second);
  await page.evaluate(()=>{window.fixture.remoteMapping={main:{uplink_scopes_enabled:'1'},external:{'.type':'uplink','.name':'external',interface:'other-wan',scope_id:'uplink:'+'c'.repeat(32)}};});
  assert.match(await save(),/mapping changed/);assert.equal(await writes(),startWrites);
  assert.equal(await row(2).inputValue(),'lte-backup');
  await page.evaluate(()=>{delete window.fixture.remoteMapping;});
  await page.evaluate(()=>{window.fixture.rejectParse=true;});
  assert.match(await save(),/parse failure/);assert.equal(await writes(),startWrites);
  await page.evaluate(()=>{window.fixture.rejectParse=false;});
  assert.equal(await save(),true);
  const savedMap=await page.evaluate(()=>window.fixture.mappings.map(x=>({...x})));
  assert.deepEqual(savedMap.map(x=>[x.interface,x.scope_id]),[['wan',first],['lte-backup',second]]);
  await row(1).fill('wan-renamed');assert.equal((await ids())[0],first);
  await page.evaluate(()=>window.fixture.map.reset());assert.equal(await row(1).inputValue(),'wan');
  await row(1).fill('wan-renamed');assert.equal(await save(),true);
  assert.equal(await page.evaluate(()=>window.fixture.mappings[0].scope_id),first);
  await add.click();await row(3).fill('fiber');
  await add.click();await row(4).fill('wireless');
  assert.equal(await add.isDisabled(),true);
  const mappingA11y=await new AxeBuilder({page}).include('#nicx-uplink-mapping').withTags(['wcag2a','wcag2aa','wcag21a','wcag21aa']).analyze();
  assert.deepEqual(mappingA11y.violations.map(v=>v.id),[]);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=window.innerWidth+1),true);
  await page.evaluate(()=>window.fixture.map.reset());
  const replaceId=page.getByRole('button',{name:'Replace identity for uplink 1',exact:true});
  page.once('dialog',d=>d.dismiss());await replaceId.click();assert.equal((await ids())[0],first);
  page.once('dialog',d=>d.accept());await replaceId.click();
  let replacement=(await ids())[0];assert.notEqual(replacement,first);
  assert.equal(await page.evaluate(()=>window.fixture.mappings[0].scope_id),first);
  assert.equal(await save(),true);assert.equal(await page.evaluate(()=>window.fixture.mappings[0].scope_id),replacement);
  await mode.selectOption('0');assert.equal(await save(),true);
  assert.equal(await page.evaluate(()=>window.fixture.mappings.length),2);
  assert.equal(await row(1).isDisabled(),true);
  await mode.selectOption('1');
  for(let n=0;n<2;n++){page.once('dialog',d=>d.accept());await page.getByRole('button',{name:'Remove uplink identity 1',exact:true}).click();}
  assert.equal(await save(),true);
  assert.equal(await page.evaluate(()=>window.fixture.saved.uplink_scopes_enabled),'1');
  assert.equal(await page.evaluate(()=>window.fixture.mappings.length),0);
  await page.getByText('Explicit empty set: no uplinks configured.',{exact:true}).waitFor();
  await add.click();await row(1).fill('wan');
  await page.evaluate(()=>{window.fixture.rejectSave=true;});
  assert.match(await save(),/save failure/);assert.equal(await mode.isDisabled(),true);
  await page.evaluate(async()=>{window.fixture.rejectSave=false;window.fixture.readOnly=true;await window.fixture.render();});
  await nav.getByRole('button',{name:'Accounting',exact:true}).click();assert.equal(await mode.isDisabled(),true);
  assert.deepEqual(errors,[]);
  console.log(name+': immutable uplink mapping draft, grammar/duplicate reject, parse failure, explicit replacement, rename, reset, dormant default, empty set, ambiguous save and read-only PASS');
  console.log(name+': keyboard preset, preservation, undo, failed preflight, provisional warning, scope-conflict recovery/rotation/bind/enroll, explicit successor/recovery, offline consent, axe, read-only/stale config and reflow PASS');
  await context.close();
 }
 } finally {await browser.close();}
}
function sourceChecks(){
 const prefix=source.slice(0,source.indexOf('return view.extend('));
 const {rows,preset,preview,replace,refs,limits}=new Function('rpc','ui','E','_',prefix+';return {rows:v2ScheduleRows,preset:v2PresetValues,preview:previewV2Cadence,replace:replaceScheduleDraft,refs:v2FixtureSizes,limits:v2SpoolLimits};')({declare:()=>()=>{}},{},()=>{},x=>x);
 // The compiled native table is the current source of truth. The retired
 // shell registry is not needed by V2. Count and order all periodic streams,
 // rather than truncating the registry and missing a newly added stream.
 const native=fs.readFileSync(path.join(root,'openwrt/nicx-telemetry/src/schedule.c'),'utf8');
 const nativeRows=[...native.matchAll(/ROW\((\d+),([a-z_]+),(\d+),(\d+),(\d+),(\d+),(\d+),(\d+),[A-Z_]+\)/g)].filter(m=>Number(m[3])>0);
 assert.deepEqual(nativeRows.map(m=>Number(m[1])),Array.from({length:17},(_,i)=>i+1));
 assert.deepEqual(rows,nativeRows.map(m=>[m[2],...m.slice(3).map(Number)]));
 const spool=fs.readFileSync(path.join(root,'openwrt/nicx-telemetry/src/spool.h'),'utf8');
 assert.match(spool,/#define NV_SPOOL_ITEMS 128/);assert.match(spool,/#define NV_SPOOL_BYTES \(512u\*1024u\)/);assert.match(spool,/#define NV_SPOOL_RESERVE \(128u\*1024u\)/);
 assert.deepEqual(limits,{total:512*1024,ordinary:384*1024,records:128});
 for(const [name,,,,,,cap] of rows){const ref=refs[name];assert.ok(ref[0]<=cap&&ref[3]<=cap);assert.equal(ref[1],Math.ceil(ref[0]/4096)*4096);
  if(ref[2].includes('cap used'))assert.equal(ref[0],cap);else assert.equal(ref[0],ref[3]);
 }
 const overload=preview(rows,k=>k==='v2_cpu_points'?'720':k==='v2_cpu_publish'?'3600':null);
 assert.ok(overload.peakPoints>=limits.records&&overload.peakOrdinaryAllocation>=limits.ordinary&&overload.peakAllocation>=limits.total);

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
 console.log('17 periodic streams / native C registry parity, 3 profile arithmetic, rollback PASS');
}
sourceChecks();main().catch(e=>{console.error(e);process.exitCode=1;});
