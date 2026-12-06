"""Validate actionable local UI errors without a router or browser deployment."""
import hashlib
import json
import os
import tempfile
from contextlib import contextmanager
from pathlib import Path
import shutil
import subprocess
import unittest

ROOT = Path(__file__).resolve().parents[2]
VIEW = ROOT/'openwrt/luci-app-nicx-telemetry/htdocs/luci-static/resources/view/nicx-telemetry.js'

# The retired local snapshot UI remains testable as an immutable historical
# oracle, not as a shipped runtime or a V2 compatibility path.
@contextmanager
def historical_view():
    data = subprocess.check_output(
        ['git', '--no-replace-objects', 'show',
         '6af0490758eff5f786550f6dbb7bdbb3aa001006:' + VIEW.relative_to(ROOT).as_posix()],
        cwd=ROOT, env=dict(os.environ, GIT_NO_LAZY_FETCH='1', GIT_TERMINAL_PROMPT='0'), timeout=10,
    )
    if hashlib.sha256(data).hexdigest() != '65cf1abf01c64c09f07474f3f6801591d61db13845d8b068cf4993106cb435d8':
        raise ValueError('historical LuCI source digest mismatch')
    with tempfile.TemporaryDirectory(prefix='nicx-historical-luci-') as directory:
        view = Path(directory) / 'view.js'
        view.write_bytes(data)
        yield view

@unittest.skipUnless(shutil.which('node'), 'requires host Node for LuCI source evaluation')
class LuciCopy(unittest.TestCase):
    def test_stock_configuration_allows_fresh_disabled_v2_setup(self):
        import shlex
        config = ROOT/'openwrt/nicx-telemetry/files/etc/config/nicx-telemetry'
        options = {}
        for line in config.read_text().splitlines():
            fields = shlex.split(line, comments=True)
            if fields and fields[0] == 'option':
                self.assertEqual(len(fields), 3)
                self.assertNotIn(fields[1], options)
                options[fields[1]] = fields[2]
        self.assertEqual({key: options.get(key) for key in (
            'protocol_version', 'enabled', 'endpoint', 'device_id', 'logs_enabled', 'diagnostics_enabled', 'v2_remote_diagnostics')},
            {'protocol_version': '2', 'enabled': '0', 'endpoint': '', 'device_id': '', 'logs_enabled': '0', 'diagnostics_enabled': '0', 'v2_remote_diagnostics': '0'})

    def test_v2_schedule_preview_counts_distinct_deadlines(self):
        script=r'''
const source=require('fs').readFileSync(process.argv[1],'utf8');
const prefix=source.slice(0,source.indexOf('return view.extend('));
const {preview,rows:all}=new Function('rpc','ui','E','_',prefix+';return {preview:previewV2Cadence,rows:v2ScheduleRows};')({declare:()=>()=>{}},{},()=>{},s=>s);
const rows=all.filter(r=>['cpu','wifi','memory'].includes(r[0]));
let values={v2_memory_enabled:'0',v2_cpu_points:'5'};
let x=preview(rows,k=>values[k]);
if(x.enabled!==2||x.attempts!==10080||x.deadlines!==1440||x.invalid.length)throw Error(JSON.stringify(x));
values.v2_cpu_publish='61';x=preview(rows,k=>values[k]);
if(x.deadlines<=1440)throw Error('unaligned deadlines not counted');
values.v2_cpu_points='999';x=preview(rows,k=>values[k]);
if(x.invalid.join()!=='cpu')throw Error('invalid schedule not detected');
for(const bad of ['08','8.5','+8',' 8']){
 values.v2_cpu_points=bad;x=preview(rows,k=>values[k]);
 if(x.invalid.join()!=='cpu')throw Error('noncanonical point count accepted: '+bad);
}
values.v2_cpu_points='0';values.v2_cpu_sample='10.5';x=preview(rows,k=>values[k]);
if(x.invalid.join()!=='cpu')throw Error('fractional sample accepted');
values.v2_cpu_sample='10';values.v2_cpu_publish='060';x=preview(rows,k=>values[k]);
if(x.invalid.join()!=='cpu')throw Error('noncanonical publication accepted');

values={v2_cpu_sample:'5',v2_cpu_publish:'120',v2_memory_enabled:'0',v2_wifi_enabled:'0'};
x=preview(rows,k=>values[k]);
if(x.attempts!==17280||x.published!==17280||x.perStream[0].splitWindows!==720||x.capBatches<=x.deadlines||x.peakAllocation!==24*4096)throw Error(JSON.stringify(x));
values.v2_cpu_publish='61';values.v2_cpu_points='7';
x=preview(rows,k=>values[k]);
if(x.attempts<x.published||x.attempts-x.published>7||x.fixtureCharge>x.charge)throw Error(JSON.stringify(x));
values.v2_cpu_points='0';values.v2_cpu_sample='17';
x=preview(rows,k=>values[k]);
if(x.attempts!==Math.ceil(86400/17)||x.published!==Math.ceil(Math.floor(86400/61)*61/17))throw Error(JSON.stringify(x));
'''
        subprocess.check_call(['node','-e',script,str(VIEW)])

    def test_local_status_does_not_treat_partial_service_memory_as_full(self):
        script=r"""
const source=require('fs').readFileSync(process.argv[1],'utf8');
const prefix=source.slice(0,source.indexOf('return view.extend('));
String.prototype.format=function(...args){return this.replace(/%s/g,()=>String(args.shift()));};
const fields=new Function('rpc','ui','E','_',prefix+';return serviceStatusFields;')({declare:()=>()=>{}},{},()=>{},s=>s);
let result=fields({running:true,service_cpu_pct:0,service_memory_bytes:4096,service_memory_state:'partial',service_usage_age_s:20});
if(result.serviceCpu!=='0.00%'||result.serviceMemory!=='Unavailable as a total: partial coverage'||result.serviceCoverage!=='Partial coverage'||result.serviceAge!=='20 s at capture; current age unknown')throw Error('partial accounting misreported');
result=fields({running:true,service_memory_bytes:4096,service_memory_state:'active'});
if(result.serviceMemory!=='4 KiB')throw Error('verified charge missing');
const identity=new Function('rpc','ui','E','_',prefix+';return observedDeviceText;')({declare:()=>()=>{}},{},()=>{},s=>s);
const id='11111111-1111-4111-8111-111111111111';
const observed={running:true,native:true,protocol_version:2,device_id:id,router_uptime_s:1000,status_uptime_s:995};
if(!identity(observed,id).endsWith('Matches saved ID'))throw Error('match not shown');
if(!identity(observed,'22222222-2222-4222-8222-222222222222').endsWith('Does not match saved ID'))throw Error('mismatch not shown');
if(!identity({...observed,router_uptime_s:1100},id).includes('not currently verified'))throw Error('stale identity treated as current');
if(identity({...observed,device_id:null},id)!=='Device ID not reported')throw Error('saved ID substituted for missing evidence');

"""
        subprocess.check_call(['node','-e',script,str(VIEW)])

    def test_scope_discard_and_maintenance_are_visible(self):
        script=r"""
const source=require('fs').readFileSync(process.argv[1],'utf8');
const prefix=source.slice(0,source.indexOf('return view.extend('));
const fields=new Function('rpc','ui','E','_',prefix+';return scopeStatusFields;')({declare:()=>()=>{}},{},()=>{},s=>s);
const running=fields({running:true,queue_maintenance_failed:true,scope_discard:{queue_records:3,pending_batch:1,log_spool_files:2,diagnostic_state:0}});
if(running.scopeDiscard!=='3 / 1 / 2 / 0'||!running.queueMaintenance.includes('paused'))throw Error('local discard/maintenance not visible');
const health=new Function('rpc','ui','E','_',prefix+';return healthState;')({declare:()=>()=>{}},{},()=>{},s=>s);
const stopped=health({running:false,legacy_snapshot_lock:true,enrolled:true},{});
if(stopped.title!=='Native V2 status unavailable')throw Error('stale legacy status accepted');
const disabled=health({running:false,protocol_version:2,native:true,enrolled:true},{enabled:'0'});
if(disabled.title!=='Monitoring disabled')throw Error('native disabled state missing');
"""
        subprocess.check_call(['node','-e',script,str(VIEW)])

    def test_actions_show_pending_block_duplicates_and_keep_result(self):
        script=r'''
const source=require('fs').readFileSync(process.argv[1],'utf8');
const prefix=source.slice(0,source.indexOf('return view.extend('));
const run=new Function('rpc','ui','E','_',prefix+';return runAction;')({declare:()=>()=>{}},{},()=>{},s=>s);
(async()=>{
  const classes=new Set(),attrs={},button={disabled:false,classList:{add:x=>classes.add(x),remove:x=>classes.delete(x)},setAttribute:(k,v)=>attrs[k]=v,removeAttribute:k=>delete attrs[k]};
  const feedback={textContent:'',dataset:{}},modal={textContent:'',dataset:{}};
  let release,calls=0;const request=new Promise(resolve=>release=resolve);
  const first=run(button,[feedback,modal],()=>{calls++;return request},'Working…','Confirmed complete');
  if(!button.disabled || feedback.textContent!=='Working…' || !classes.has('spinning') || attrs['aria-busy']!=='true')throw Error('pending feedback missing');
  await run(button,feedback,()=>{calls++;return Promise.resolve({ok:true})},'duplicate','bad');
  await Promise.resolve();if(calls!==1)throw Error('duplicate request dispatched');
  release({ok:true});await first;
  if(button.disabled || feedback.textContent!=='Confirmed complete' || modal.textContent!=='Confirmed complete' || classes.size || attrs['aria-busy'])throw Error('completion missing');
  await run(button,feedback,()=>Promise.reject(Error('offline')),'Working…','not confirmed');
  if(button.disabled || feedback.dataset.state!=='error' || !feedback.textContent.includes('did not confirm'))throw Error('uncertain failure hidden');
})().catch(error=>{console.error(error);process.exitCode=1});
'''
        subprocess.check_call(['node','-e',script,str(VIEW)])

    def test_historical_snapshot_polling_reconciles_new_requests_without_regression(self):
        script=r'''
const source=require('fs').readFileSync(process.argv[1],'utf8');
const prefix=source.slice(0,source.indexOf('return view.extend('));
const accept=new Function('rpc','ui','E','_',prefix+';return acceptSnapshotStatus;')({declare:()=>()=>{}},{},()=>{},s=>s);
const oldDone={request_id:'a',state:'uploaded',requested_uptime_s:10,updated_uptime_s:20};
const otherBrowser={request_id:'b',state:'queued',requested_uptime_s:30,updated_uptime_s:30};
if(!accept(oldDone,otherBrowser,false))throw Error('terminal ID pins another browser forever');
if(!accept(oldDone,otherBrowser,false))throw Error('unconfirmed RPC cannot reconcile server request');
const ownNew={request_id:'c',state:'queued',requested_uptime_s:40,updated_uptime_s:40};
if(accept(ownNew,oldDone,true))throw Error('old polling overwrites owned pending request');
if(!accept(ownNew,{...otherBrowser,request_id:'d',requested_uptime_s:50,updated_uptime_s:50},true))throw Error('newer server slot cannot reconcile a missed terminal update');
if(accept(oldDone,{...oldDone,state:'retrying',updated_uptime_s:19},false))throw Error('old polling regresses acknowledged upload');
if(!accept({...ownNew,boot_id:'before'}, {...oldDone,boot_id:'after'}, true))throw Error('router reboot must reset uptime ordering');
if(accept({...ownNew,boot_id:'before'}, {...oldDone,boot_id:'before'}, true))throw Error('older status in the same boot must be ignored');
'''
        with historical_view() as view:
            subprocess.check_call(['node','-e',script,str(view)])

    def test_historical_enrollment_and_snapshot_actions_track_submitted_origin_and_router_boot(self):
        script=r'''
const source=require('fs').readFileSync(process.argv[1],'utf8');
String.prototype.format=function(...values){return this.replace(/%s/g,()=>values.shift());};
const elements=[], saved={}, displayed={};
function element(tag,attrs,contents){
  const node={tag,attrs,contents,textContent:contents,value:attrs.value,disabled:false,dataset:{},style:{},
    classList:new Set(),setAttribute(){},removeAttribute(){}};
  node.classList.remove=node.classList.delete;
  elements.push(node);
  return node;
}
class FormMap {
  section(){return {tab(){},taboption:()=>({value(){},depends(){}})};}
  lookupOption(key){return [{getUIElement:()=>({setValue:value=>displayed[key]=value})}];}
  render(){return Promise.resolve({});}
}
let respond, sent, nextStatus, pollStatus;
const rpc={declare:({method})=>(...args)=>{
  if(method==='enroll'){sent=args;return new Promise(resolve=>respond=resolve);}
  if(method==='status')return Promise.resolve(nextStatus);
}};
const uci={get:(_config,_section,key)=>saved[key]||({diagnostics_enabled:'1',enabled:'1'}[key]||''),set:()=>{throw Error('Unexpected staged identity write');},unload(){},load:()=>Promise.resolve(),changes:()=>Promise.resolve({})};
const ui={showModal(){},hideModal(){}};
const poll={add:callback=>pollStatus=callback};
const view=new Function('view','form','rpc','ui','poll','uci','E','_','L','window',source)(
  {extend:x=>x},{Map:FormMap},rpc,ui,poll,uci,element,text=>text,{resource:path=>path},{confirm:()=>true});
(async()=>{
  const old={boot_id:'old',request_id:'a',kind:'memory',state:'retrying',requested_uptime_s:1000};
  await view.render([null,{running:true,cloud_diagnostics_enabled:true,boot_id:'old',snapshot:old}]);
  const memory=elements.find(node=>node.contents==='Snapshot: Memory');
  if(!memory.disabled)throw Error('running old snapshot should disable the button');
  nextStatus={running:true,cloud_diagnostics_enabled:true,boot_id:'new'};
  await pollStatus();
  if(memory.disabled)throw Error('reboot without a new snapshot should re-enable the button');
  nextStatus={running:true,cloud_diagnostics_enabled:true,boot_id:'new',snapshot:{boot_id:'new',request_id:'b',kind:'memory',state:'uploaded',requested_uptime_s:2}};
  await pollStatus(); await pollStatus();
  if(!elements.some(node=>node.title==='b' && node.dataset.state==='uploaded'))
    throw Error('post-reboot snapshot was not displayed');
  elements.find(node=>node.contents==='Enroll router').attrs.click();
  const origin=elements.find(node=>node.attrs.type==='url');
  origin.value='https://before.workers.dev';
  const submit=elements.find(node=>node.contents==='Enroll');
  await submit.attrs.click();
  if(sent||!elements.some(node=>node.textContent==='Enter a device name before enrolling.'))throw Error('empty name submitted or feedback absent');
  elements.find(node=>node.attrs['aria-label']==='Device name').value='Fixture router';
  elements.find(node=>node.attrs['aria-label']==='One-use enrollment token').value='a'.repeat(40);
  const enrollment=submit.attrs.click();
  await Promise.resolve();await Promise.resolve();
  origin.value='https://edited.workers.dev';
  saved.endpoint=sent[0];saved.device_id='device';respond({ok:true,device_id:'device'});
  await enrollment;
  if(sent[2]!=='Fixture router'||sent[0]!=='https://before.workers.dev' || saved.endpoint!==sent[0] || displayed.endpoint!==sent[0])
    throw Error('submitted, committed and displayed origins differ');
})().catch(error=>{console.error(error);process.exitCode=1});
'''
        with historical_view() as view:
            subprocess.check_call(['node','-e',script,str(view)])

    def test_native_enrollment_retains_submitted_origin_and_action_state(self):
        script=r'''
const source=require('fs').readFileSync(process.argv[1],'utf8');
String.prototype.format=function(...values){return this.replace(/%s/g,()=>values.shift());};
const elements=[], saved={protocol_version:'2',enabled:'0'}, displayed={};
function element(tag,attrs,contents){
  const node={tag,attrs,contents,textContent:contents,value:attrs.value,disabled:false,dataset:{},style:{},
    classList:new Set(),setAttribute(){},removeAttribute(){},addEventListener(){},appendChild(child){this.contents=Array.isArray(this.contents)?this.contents.concat(child):[this.contents,child];return child;}};
  node.classList.remove=node.classList.delete;
  elements.push(node);
  return node;
}
class FormMap {
  section(){return {tab(){},taboption:()=>({value(){},depends(){}})};}
  lookupOption(key){return [{getUIElement:()=>({setValue:value=>displayed[key]=value})}];}
  render(){return Promise.resolve({querySelector:()=>null,querySelectorAll:()=>[],addEventListener(){}});}
}
let respond, sent, nextStatus, pollStatus;
const rpc={declare:({method})=>(...args)=>{
  if(method==='enroll'){sent=args;return new Promise(resolve=>respond=resolve);}
  if(method==='status')return Promise.resolve(nextStatus);
}};
const uci={get:(_config,_section,key)=>saved[key]||({diagnostics_enabled:'1',enabled:'1'}[key]||''),set:()=>{throw Error('Unexpected staged identity write');},unload(){},load:()=>Promise.resolve(),changes:()=>Promise.resolve({})};
const ui={showModal(){},hideModal(){}};
const poll={add:callback=>pollStatus=callback};
const view=new Function('view','form','rpc','ui','poll','uci','E','_','L','window',source)(
  {extend:x=>x},{Map:FormMap},rpc,ui,poll,uci,element,text=>text,{resource:path=>path},{confirm:()=>true});
(async()=>{
  nextStatus={running:false,protocol_version:2,native:true,enrolled:false,release_channel:'beta',target_environment:'beta',expected_origin:'https://beta.router.nicx.me',channel_state:'needs_binding',destination_identity_verified:false};
  await view.render([null,nextStatus]);
  if(elements.some(node=>node.contents==='Snapshot: Memory'))throw Error('retired snapshot action still rendered');
  const enroll=elements.find(node=>node.contents==='Enroll router');
  if(enroll.disabled)throw Error('fresh disabled V2 enrollment unavailable');
  enroll.attrs.click();
  const origin=elements.find(node=>node.attrs.type==='url');
  if(!origin||origin.attrs.readonly!=='readonly'||origin.value!=='https://beta.router.nicx.me')throw Error('canonical readonly Beta origin missing');
  const submit=elements.find(node=>node.contents==='Enroll');
  await submit.attrs.click();
  if(sent||!elements.some(node=>node.textContent==='Enter a device name before enrolling.'))throw Error('empty name submitted or feedback absent');
  elements.find(node=>node.attrs['aria-label']==='Device name').value='Fixture router';
  elements.find(node=>node.attrs['aria-label']==='One-use enrollment token').value='nxe_'+'a'.repeat(64);
  origin.value='https://router.nicx.me';
  await submit.attrs.click();
  if(sent)throw Error('tampered destination submitted');
  origin.value='https://beta.router.nicx.me';
  const enrollment=submit.attrs.click();
  await Promise.resolve();await Promise.resolve();
  if(!sent||!enroll.disabled||!origin.disabled)throw Error('enrollment did not lock actions while pending');
  origin.value='https://edited.workers.dev';
  saved.endpoint=sent[0];saved.device_id='device';
  nextStatus={...nextStatus,enrolled:true,channel_state:'configured'};
  respond({ok:true,device_id:'device'});
  await enrollment;
  if(sent[3]!==2||sent[2]!=='Fixture router'||sent[0]!=='https://beta.router.nicx.me' || saved.endpoint!==sent[0] || displayed.endpoint!==sent[0])
    throw Error('submitted, committed and displayed origins differ');
  if(enroll.disabled)throw Error('verified enrollment did not restore registered action');
})().catch(error=>{console.error(error);process.exitCode=1});
'''
        subprocess.check_call(['node','-e',script,str(VIEW)])

    def test_native_origin_and_credential_grammar(self):
        script=r"""
const source=require('fs').readFileSync(process.argv[1],'utf8');
const prefix=source.slice(0,source.indexOf('return view.extend('));
const {origin,enroll,token,error}=new Function('rpc','ui','E','_',prefix+';return {origin:validOrigin,enroll:validEnrollmentToken,token:validDeviceToken,error:actionError};')({declare:()=>()=>{}},{},()=>{},s=>s);
for(const x of ['https://router.nicx.me','https://a-b.example','https://a.123.x','https://'+('a'.repeat(63))+'.com'])if(!origin(x))throw Error('valid origin rejected');
for(const x of ['http://router.nicx.me','https://router.nicx.me/','https://router.nicx.me:443','https://a.-b.com','https://a.b-.com','https://a..com','https://a.com.','https://a.123','https://a.localhost','https://'+('a'.repeat(64))+'.com','https://a.com\n'])if(origin(x))throw Error('invalid origin accepted');
const a='a'.repeat(64);
if(!enroll('nxe_'+a)||!token('nxd_'+a))throw Error('valid V2 token rejected');
for(const x of [a,'nxe_'+a.toUpperCase(),'nxe_'+a+'\n','nxd_'+a])if(enroll(x))throw Error('invalid enrollment accepted');
for(const x of [a,'nxd_'+a.toUpperCase(),'nxd_'+a+'\n','nxe_'+a])if(token(x))throw Error('invalid device token accepted');
if(!error('v2_fresh_configuration_required').includes('Fresh V2 configuration required'))throw Error('native stale-config error not mapped');
"""
        subprocess.check_call(['node','-e',script,str(VIEW)])

    def test_health_uses_monotonic_freshness_and_never_invents_success(self):
        script=r"""
const source=require('fs').readFileSync(process.argv[1],'utf8');
String.prototype.format=function(...values){return this.replace(/%s/g,()=>values.shift());};
const prefix=source.slice(0,source.indexOf('return view.extend('));
const {healthState:health,agedStatus}=new Function('rpc','ui','E','_',prefix+';return {healthState,agedStatus};')({declare:()=>()=>{}},{},()=>{},s=>s);
const good={running:true,protocol_version:2,native:true,router_uptime_s:'1000.5',status_uptime_s:'995',last_ack_uptime_ms:980000,successful_uploads:4,effective_upload_interval:30,clock_synced:true,queue_bytes:1024,queue_limit_bytes:1048576};
function check(status,tone,title,config={}){
 const result=health(status,config);
 if(result.tone!==tone||result.title!==title)throw Error(JSON.stringify(result));
}
check(good,'good','Recent acknowledged upload');
check({...good,device_id:'11111111-1111-4111-8111-111111111111'},'warn','Reported device does not match saved ID',{device_id:'22222222-2222-4222-8222-222222222222'});
check({...good,device_id:'11111111-1111-4111-8111-111111111111'},'good','Recent acknowledged upload',{device_id:'11111111-1111-4111-8111-111111111111'});

check(agedStatus(good,1000,121000),'warn','Agent status is stale');
if(good.router_uptime_s!=='1000.5')throw Error('mutated original status');
check({...good,status_uptime_s:'900'},'warn','Agent status is stale');
check({...good,last_ack_uptime_ms:800000},'warn','Uploads are overdue');
check({...good,last_error:'authentication_rejected'},'bad','Credential attention required');
check({...good,queue_bytes:900000},'warn','Upload buffer under pressure');
check({...good,adaptive_sampling:true},'warn','Collection reduced');
check({...good,last_ack_uptime_ms:0,successful_uploads:0},'unknown','Waiting for first acknowledgment');
check({...good,router_uptime_s:undefined},'unknown','Agent running · freshness unverified');
check({running:false,protocol_version:2,native:true,enrolled:true},'unknown','Monitoring disabled',{enabled:'0'});
check({running:false,protocol_version:2,enrolled:true},'unknown','Monitoring disabled',{enabled:'0'});
check({running:false,protocol_version:2,enrolled:false},'unknown','Not connected yet');
check({running:false,protocol_version:2,native:false,enrolled:false},'unknown','Native V2 status unavailable');
check({running:true,protocol_version:2},'unknown','Native V2 status unavailable');

check(null,'unknown','Status unavailable');
check({...good,protocol_version:1,native:false},'unknown','Native V2 status unavailable');
check({...good,last_ack_uptime_ms:0,last_success_uptime_s:'980'},'unknown','Waiting for first acknowledgment');
if(health(good,{}).age!==20.5)throw Error('wrong monotonic age');
"""
        subprocess.check_call(['node','-e',script,str(VIEW)])

    def test_snapshot_errors_explain_both_permissions_and_collection(self):
        script = r'''
const source = require('fs').readFileSync(process.argv[1], 'utf8');
const prefix = source.slice(0, source.indexOf('return view.extend('));
const texts = [];
const notify = new Function('rpc','ui','E','_', prefix + ';return notify;')(
  {declare:()=>()=>{}}, {addNotification:(_,text)=>texts.push(text)}, (_,attrs,text)=>text, text=>text
);
for (const error of ['diagnostics_disabled','cloud_diagnostics_disabled','snapshot_not_yet_available','future_unknown_error']) notify({ok:false,error}, '');
process.stdout.write(JSON.stringify(texts));
'''
        messages=json.loads(subprocess.check_output(['node','-e',script,str(VIEW)],text=True))
        self.assertIn('Allow requested snapshots',messages[0]);self.assertIn('Save & Apply',messages[0])
        self.assertIn('Settings',messages[1]);self.assertIn('Permit locally enabled diagnostics',messages[1]);self.assertIn('30 seconds',messages[1])
        self.assertIn('next collection',messages[2])
        self.assertIn('future_unknown_error',messages[3])

if __name__=='__main__':unittest.main()
