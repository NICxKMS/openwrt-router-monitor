/* Run using project Playwright and NICX_CHROMIUM_PATH; no router or cloud access. */
const {chromium}=require('@playwright/test');
const fs=require('node:fs');
const path=require('node:path');
const assert=require('node:assert/strict');
const root=path.resolve(__dirname,'../..');
const resources=path.join(root,'openwrt/luci-app-nicx-telemetry/htdocs/luci-static/resources');
const source=fs.readFileSync(path.join(resources,'view/nicx-telemetry.js'),'utf8');
const css=fs.readFileSync(path.join(resources,'nicx-telemetry.css'),'utf8');
const initial={running:true,router_uptime_s:'1000',status_uptime_s:'995',last_success_uptime_s:'980',successful_uploads:387,failed_uploads:1,queue_bytes:24576,queue_limit_bytes:1572864,effective_sample_interval:10,effective_upload_interval:30,local_sample_interval:10,local_upload_interval:30,clock_synced:true,version:'fixture',parent_rss_kb:1644,parent_peak_rss_kb:1644,parent_cpu_pct:.11,local_diagnostics_enabled:true,cloud_diagnostics_enabled:true,logs_enabled:true,privacy_addresses:false,boot_id:'fixture'};
async function main(){
 const browser=await chromium.launch({executablePath:process.env.NICX_CHROMIUM_PATH||undefined,headless:true});
 try {
 for(const [name,width,height,dark] of [['desktop',1200,900,false],['mobile',390,844,true],['narrow',320,720,false]]){
  const page=await browser.newPage({viewport:{width,height},colorScheme:dark?'dark':'light'});
  const errors=[];page.on('pageerror',e=>errors.push(e.message));
  await page.setContent('<main id="maincontent"></main>');
  await page.addStyleTag({content:'*{box-sizing:border-box}body{font:15px system-ui,sans-serif;color:'+(dark?'#e5e7eb':'#273240')+';background:'+(dark?'#181b21':'#f4f5f7')+';margin:0;padding:16px}main{max-width:1000px;margin:auto}button,a.cbi-button,input{font:inherit;color:inherit;background:transparent;border:1px solid #89919e;border-radius:5px;padding:8px}button:disabled{opacity:.5}a.cbi-button{text-decoration:none}label{display:block;margin:10px 0}input{max-width:100%;display:block;width:100%}h2,h3,p{margin-bottom:8px}dialog{color:inherit;background:'+(dark?'#252933':'white')+';max-width:min(95vw,500px);border:1px solid #89919e;padding:20px}.right{display:flex;gap:8px;justify-content:flex-end}'+css});
  await page.evaluate(async ({source,initial})=>{
   String.prototype.format=function(...args){return this.replace(/%s/g,()=>String(args.shift()));};
   const saved={enabled:'1',endpoint:'https://router.nicx.me',device_id:'fixture-id',diagnostics_enabled:'1',sample_interval:'10',upload_interval:'30'};
   window.fixture={status:initial,calls:[],readOnly:false};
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
    if(method==='snapshot'&&window.fixture.snapshotFailure)return Promise.resolve({ok:false,error:'snapshot_too_large'});
    if(method==='snapshot')return Promise.resolve({ok:true,kind:args[0],request_id:'fixture-request',state:'queued',boot_id:'fixture',requested_uptime_s:1000});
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
  assert.equal(await page.getByText('20 s ago',{exact:true}).count(),1);
  assert.equal(await page.locator('.nicx-queue').evaluate(el=>el.value),1.5625);
  await page.evaluate(()=>{
   window.fixture.holdStatus=true;
   Object.defineProperty(document,'hidden',{configurable:true,value:true});
   document.dispatchEvent(new Event('visibilitychange'));
   Object.defineProperty(document,'hidden',{configurable:true,value:false});
   document.dispatchEvent(new Event('visibilitychange'));
  });
  await page.getByRole('heading',{name:/Refreshing status after returning/}).waitFor();
  await nav.getByRole('button',{name:'Diagnostics',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'Snapshot: Memory'}).isDisabled(),true);
  await page.evaluate(()=>{window.fixture.holdStatus=false;window.fixture.releaseStatus(window.fixture.status);});
  await nav.getByRole('button',{name:'Overview',exact:true}).click();
  await page.getByRole('heading',{name:'Recent acknowledged upload'}).waitFor();

  await page.screenshot({path:'/tmp/nicx-luci-'+name+'-overview.png',fullPage:true});
  await nav.getByRole('button',{name:'Settings',exact:true}).click();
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
  await page.getByRole('textbox',{name:'System samples (seconds)'}).fill('20');
  await nav.getByRole('button',{name:'Connection',exact:true}).click();
  await page.getByText('Enrollment and credential recovery',{exact:true}).click();
  await page.getByRole('button',{name:'Re-enroll router (new identity)'}).click();
  await page.getByText(/Save & Apply or Reset your settings/).waitFor();
  assert.equal(await page.getByRole('dialog').count(),0);
  await nav.getByRole('button',{name:'Settings',exact:true}).click();
  assert.equal(await page.getByRole('textbox',{name:'System samples (seconds)'}).inputValue(),'20');
  await page.getByRole('textbox',{name:'System samples (seconds)'}).fill('10');
  await nav.getByRole('button',{name:'Diagnostics',exact:true}).click();
  await page.evaluate(()=>{window.fixture.changes={'nicx-telemetry':[['set','main','sample_interval','20']]};});
  await page.getByRole('button',{name:'Restart telemetry',exact:true}).click();
  await page.getByText(/saved but not applied/).waitFor();
  assert.equal(await page.evaluate(()=>window.fixture.calls.includes('restart')),false);
  await page.evaluate(()=>{window.fixture.changes={};});
  await page.evaluate(async()=>{
    window.fixture.status={...window.fixture.status,snapshot:{request_id:'older-request',kind:'memory',state:'uploaded',boot_id:'fixture',requested_uptime_s:900}};
    await window.fixture.poll();await window.fixture.poll();
    window.fixture.snapshotFailure=true;
  });
  await page.getByRole('button',{name:'Snapshot: Wi-Fi',exact:true}).click();
  await page.getByText(/cached snapshot exceeds the safe upload limit/).waitFor();
  await page.evaluate(async()=>{await window.fixture.poll();await window.fixture.poll();});
  await page.getByText(/cached snapshot exceeds the safe upload limit/).waitFor();
  await page.evaluate(()=>{window.fixture.snapshotFailure=false;});
  await page.getByRole('button',{name:'Snapshot: Memory',exact:true}).click();
  await page.getByText('fixture-request',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Snapshot: Wi-Fi',exact:true}).isDisabled(),true);
  await page.screenshot({path:'/tmp/nicx-luci-'+name+'-diagnostics.png',fullPage:true});
  await nav.getByRole('button',{name:'Overview',exact:true}).click();
  await page.evaluate(()=>{window.fixture.status=null;});
  await page.getByRole('button',{name:'Refresh status'}).click();
  await page.getByRole('heading',{name:'Status refresh failed'}).waitFor();
  await nav.getByRole('button',{name:'Diagnostics',exact:true}).click();
  assert.equal(await page.getByRole('button',{name:'Snapshot: Memory',exact:true}).isDisabled(),true);
  await page.evaluate(()=>{window.fixture.status={...window.fixture.status,running:true,local_diagnostics_enabled:false,cloud_diagnostics_enabled:true};});
  await nav.getByRole('button',{name:'Overview',exact:true}).click();
  await page.getByRole('button',{name:'Refresh status'}).click();
  await nav.getByRole('button',{name:'Diagnostics',exact:true}).click();
  await page.getByText(/Local permission off/).waitFor();
  assert.equal(await page.getByRole('button',{name:'Snapshot: Memory',exact:true}).isDisabled(),true);
  assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
  await page.evaluate(async()=>{window.fixture.status=null;window.fixture.readOnly=true;await window.fixture.render();});
  await page.getByRole('heading',{name:'Status unavailable'}).waitFor();
  assert.equal(await page.getByRole('button',{name:'Test connection'}).isDisabled(),true);
  await page.getByRole('navigation',{name:'Monitoring sections'}).getByRole('button',{name:'Settings',exact:true}).click();
  await page.getByRole('textbox',{name:'System samples (seconds)'}).waitFor();
  assert.deepEqual(errors,[]);
  console.log(name+': layout, health, draft preservation, snapshot gating, RPC failure and read-only checks passed');
  await page.close();
 }
 } finally {await browser.close();}
}
main().catch(e=>{console.error(e);process.exitCode=1;});
