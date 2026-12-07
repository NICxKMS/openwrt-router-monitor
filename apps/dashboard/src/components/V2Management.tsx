import {lazy,Suspense,useLayoutEffect,useRef,useState} from 'react';
import {ownerApi} from '../lib/client';
import {actionError,copyText} from '../lib/async';
import {useViewCompletion} from '../lib/v2-view-completion';
import {useDisplayTime} from '../lib/v2-timezone';
import {validOffsetInstant} from '../lib/v2-date-guard';
import {Button,Card} from './ui/primitives';
import {EnvironmentGuidance,useEnvironmentVerification} from './EnvironmentGuidance';
import V2ClientNames,{V2RouterName} from './V2ClientNames';
const V2DeviceExport=lazy(()=>import('./V2DeviceExport'));
const V2HistoryErase=lazy(()=>import('./V2HistoryErase'));
const V2DeviceErase=lazy(()=>import('./V2DeviceErase'));

// The dashboard deliberately has no direct Zod dependency. Require the exact
// server-issued shape before displaying a one-use secret; no partial receipt
// can prove the token or its expiry was issued correctly.
function confirmedEnrollment(value:unknown):{token:string;expires_at:string}|null{
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const v=value as Record<string,unknown>;
 if(Object.keys(v).length!==2||typeof v.token!=='string'||!/^nxe_[a-f0-9]{64}$/.test(v.token)||typeof v.expires_at!=='string')return null;
 if(!validOffsetInstant(v.expires_at))return null;
 const instant=Date.parse(v.expires_at);
 // Browser time is not authoritative, but already-past local expiry is not
 // proof of a usable code. Fail closed and point to possible clock skew.
 if(instant<=Date.now())return null;
 return {token:v.token,expires_at:v.expires_at};
}
// Credential mutation and successor creation both require the complete
// Worker-verified owner status, not merely a plausible revision string.
function confirmedCredentialStatus(value:unknown):{revision:string;revoked:boolean}|null{
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const v=value as Record<string,unknown>,revision=v.revision;
 if(Object.keys(v).length!==2||typeof revision!=='string'||
    !/^[1-9][0-9]{0,18}$/.test(revision)||
    (revision.length===19&&revision>'9223372036854775807')||
    typeof v.revoked!=='boolean')return null;
 return {revision,revoked:v.revoked};
}
type RegistrationStatus={daily_used:number;daily_limit:number;lifetime_used:number;lifetime_limit:number;next_day_at:string;storage_status:'available'|'unavailable'|'hard_limit';revoked:boolean;predecessor_id?:string|null;successor_id?:string|null;permanently_retired?:true};
// Registration status drives a one-way retirement lock. Never infer that
// state from arbitrary HTTP200 JSON or coerce unknown capacity to zero.
function confirmedRegistrationStatus(value:unknown):RegistrationStatus|null{
 if(!value||typeof value!=='object'||Array.isArray(value))return null;
 const v=value as Record<string,unknown>;
 const required=['daily_used','daily_limit','lifetime_used','lifetime_limit','next_day_at','storage_status','revoked'];
 const optional=['predecessor_id','successor_id','permanently_retired'];
 if(!required.every(k=>Object.hasOwn(v,k))||Object.keys(v).some(k=>!required.includes(k)&&!optional.includes(k)))return null;
 const validCount=(x:unknown,max:number)=>typeof x==='number'&&Number.isInteger(x)&&x>=0&&x<=max;
 if(!validCount(v.daily_used,64)||v.daily_limit!==64||!validCount(v.lifetime_used,32768)||v.lifetime_limit!==32768)return null;
 if(!validOffsetInstant(v.next_day_at)||(typeof v.storage_status!=='string'||!['available','unavailable','hard_limit'].includes(v.storage_status))||typeof v.revoked!=='boolean')return null;
 const validId=(id:unknown)=>typeof id==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(id);
 for(const key of ['predecessor_id','successor_id']){
  if(Object.hasOwn(v,key)&&v[key]!==null&&!validId(v[key]))return null;
 }
 // The SQL retirement-without-successor marker is created only when the
 // linked successor is erased and the device_successors row is deleted.
 if(Object.hasOwn(v,'permanently_retired')&&
    (v.permanently_retired!==true||v.successor_id!=null))return null;
 // SQL creates every successor by atomically revoking the predecessor, and
 // forbids credential reactivation while linked or retired without successor.
 // A malformed owner status cannot claim retirement while not revoked.
 if((v.successor_id!=null||v.permanently_retired===true)&&v.revoked!==true)return null;
 return v as RegistrationStatus;
}
type SuccessorAttempt={revision:string;id:string;token:string;hash:string};
export type LeaveState={inFlight:boolean;reason:string};
export type RegisterLeaveCheck=(check:()=>LeaveState|null)=>()=>void;
// Generic owner-action errors recommend reloading to reconcile. An exact
// credential retry instead needs the in-memory request and must stay mounted.
function retainedCredentialError(message:string):string{
 return message
  .replace(/Wait a minute, then refresh to check the result before retrying\./gi,'Wait a minute, then retry the same request here.')
  .replace(/; refresh to check the result before trying again\./i,'. Check your connection before retrying here.')
  .replace(/Refresh to check (?:the result|whether the action completed) before (?:trying again|retrying)\./gi,'Keep this page open and retry the same request here.')
  .replace(/Check your connection and refresh before trying again\./gi,'Check your connection before retrying here.');
}
function SuccessorRecovery({id,onRefresh,onLock,onRetired,onInFlight}:{id:string;onRefresh:()=>void;onLock:(v:boolean)=>void;onRetired:()=>void;onInFlight:(v:boolean)=>void}){
 const [confirm,setConfirm]=useState(false),[pending,setPending]=useState<SuccessorAttempt|null>(null);
 const [done,setDone]=useState(false),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const completed=useRef<HTMLParagraphElement>(null),start=useRef<HTMLButtonElement>(null),confirmation=useRef<HTMLElement>(null),retry=useRef<HTMLElement>(null),revealed=useRef<HTMLTextAreaElement>(null);
 const restoreFocus=useRef(false),running=useRef(false);
 useLayoutEffect(()=>{if(restoreFocus.current){restoreFocus.current=false;start.current?.focus();}else if(confirm&&!pending&&!busy)confirmation.current?.focus();else if(pending&&!done&&!busy)retry.current?.focus();else if(done&&pending)revealed.current?.focus();else if(done&&!pending)completed.current?.focus();},[confirm,!!pending,done,busy]);

 async function create(){
  if(running.current)return;
  running.current=true;onInFlight(true);setBusy(true);setError('');onLock(true);
  try{
   let a=pending;
   if(!a){
    const status=confirmedCredentialStatus(await ownerApi('/api/v2/devices/'+id+'/credential-status',undefined,'GET'));
    if(!status)throw new Error('Credential status was not verified. No credential change was requested; refresh before retrying.');
    const token='nxd_'+Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join('');
    const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))),x=>x.toString(16).padStart(2,'0')).join('');
    a={revision:status.revision,id:crypto.randomUUID(),token,hash};setPending(a);
   }
   const reply=await ownerApi('/api/v2/devices/'+id+'/successor',{expected_revision:a.revision,successor_id:a.id,credential_hash:a.hash});
   if(reply.ok!==true||reply.predecessor_id!==id||reply.successor_id!==a.id)throw new Error('Successor creation was not confirmed');
   setDone(true);onRetired();onRefresh();
  }catch(e){setError(actionError(e));}finally{running.current=false;onInFlight(false);setBusy(false);}
 }
 return <div className="stack">
 {!confirm&&!pending&&!done&&<button ref={start} type="button" className="button destructive" onClick={()=>setConfirm(true)}>Retire exhausted device and create successor</button>}
 {confirm&&!pending&&<section ref={confirmation} tabIndex={-1} aria-label="Confirm permanent retirement" className="notice warn ui04-confirmation"><p>Stop telemetry on the router first. Confirming permanently retires this device credential and creates a new linked device. Old history remains subject to normal retention. The successor starts with a separate empty ledger, not a combined billing total. Both identities count toward the five-device limit.</p><Button variant="destructive" disabled={busy} onClick={()=>void create()}>Confirm permanent retirement</Button><Button disabled={busy} onClick={()=>{restoreFocus.current=true;setConfirm(false);onLock(false);}}>Cancel</Button></section>}
 {pending&&!done&&<section ref={retry} tabIndex={-1} aria-label="Successor creation status" className="notice warn ui04-confirmation"><p role="status">{busy?'Confirming successor…':'Successor not confirmed. Keep this page open and retry the same request.'}</p><Button disabled={busy} onClick={()=>void create()}>Retry successor creation</Button><Button disabled={busy} onClick={()=>{if(!window.confirm('Discard this unconfirmed successor attempt? Its in-memory replacement token will be lost.'))return;restoreFocus.current=true;setPending(null);setConfirm(false);onLock(false);setError('Previous creation may have committed. Check registration capacity before another attempt; rotate the linked successor if its token was lost.');}}>Discard unconfirmed successor attempt</Button></section>}
 {pending&&done&&<div className="stack"><p>Successor created. Bind the replacement credential and this new device ID in LuCI; do not reuse the retired binding.</p><p>Successor device ID: <code>{pending.id}</code></p><Button onClick={()=>void copyText(pending.id).catch(e=>setError(actionError(e)))}>Copy successor ID</Button><label>Successor replacement token<textarea ref={revealed} readOnly value={pending.token}/></label><Button onClick={()=>void copyText(pending.token).catch(e=>setError(actionError(e)))}>Copy successor token</Button><Button onClick={()=>{setPending(null);setConfirm(false);onLock(false);onRefresh();}}>Clear displayed successor credential</Button></div>}
 {done&&!pending&&<p ref={completed} tabIndex={-1}>Successor created. Select it in the router list to manage its credential.</p>}
 {error&&<p role="alert" className="notice danger">{pending&&!done?retainedCredentialError(error):error}</p>}
 </div>;
}
function RegistrationCapacity({id,onRefresh,onLock,onRetired,locked,disabled,onInFlight}:{id:string;onRefresh:()=>void;onLock:(v:boolean)=>void;onRetired:()=>void;locked:boolean;disabled:boolean;onInFlight:(v:boolean)=>void}){
 const when=useDisplayTime();
 const [result,setResult]=useState<RegistrationStatus|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 async function read(){
  setBusy(true);setError('');setResult(null);
  try{
   const status=confirmedRegistrationStatus(await ownerApi('/api/v2/devices/'+id+'/registration-status',undefined,'GET'));
   if(!status)throw new Error('Registration capacity response was not verified. No device retirement was inferred; retry the status read.');
   setResult(status);
   if(status.successor_id||status.permanently_retired)onRetired();
  }
  catch(e){setError(actionError(e));}finally{setBusy(false);}
 }
 return <div className="stack"><Button disabled={busy||locked||disabled} onClick={()=>void read()}>{busy?'Checking registration capacity…':'Check registration capacity'}</Button>
 {error&&<p role="alert" className="notice danger">{error}</p>}
 {result&&<div className="notice" role="status"><strong>New registration capacity (snapshot)</strong>
 <p>Today: {result.daily_used} / {result.daily_limit}. Daily allowance resets {when(result.next_day_at)}.</p>
 <p>Lifetime: {result.lifetime_used} / {result.lifetime_limit}.</p>
 <p>Storage admission: {result.storage_status==='available'?'Available':result.storage_status==='unavailable'?'Waiting for fresh storage measurement':'Hard storage limit reached'}. {result.revoked?'Device access revoked.':''}</p>
 {result.predecessor_id&&<p>Previous device: <code>{result.predecessor_id}</code>. Its retained history is separate.</p>}
 {result.successor_id&&<p>This device is permanently retired. Linked successor: <code>{result.successor_id}</code>.</p>}
 {result.permanently_retired&&<p>This device is permanently retired. Its former successor was erased.</p>}
 {result.lifetime_used>=result.lifetime_limit&&<p>Existing identities remain protected. Rotating the token does not reset this limit. A linked successor starts a separate accounting history.</p>}
 {result.lifetime_used>=result.lifetime_limit&&!result.successor_id&&!result.permanently_retired&&result.storage_status==='available'&&!disabled&&<SuccessorRecovery key={id} id={id} onRefresh={onRefresh} onLock={onLock} onRetired={onRetired} onInFlight={onInFlight}/>}
 </div>}</div>;
}
// Copy feedback belongs to the currently mounted value, not the overall
// credential mutation. Unmounting a reveal discards its feedback.
function CredentialCopy({value,label,success,expiresAt}:{value:string;label:string;success:string;expiresAt?:string}){
 const [status,setStatus]=useState<'idle'|'pending'|'copied'|'error'>('idle'),[error,setError]=useState('');
 const running=useRef(false);
 async function copy(){
  if(running.current)return;
  running.current=true;setStatus('pending');setError('');
  try{
   // A one-use enrollment code can expire while this page remains open. Do
   // not copy it or imply usability after the browser-clock expiry check.
   // Device IDs and rotated device tokens do not have this expiration rule.
   if(expiresAt&&Date.parse(expiresAt)<=Date.now())
    throw new Error('Enrollment code expiry has passed according to this browser clock. Check the clock and request a new code; this code may no longer work.');
   await copyText(value);setStatus('copied');
  }
  catch(e){setError(actionError(e));setStatus('error');}
  finally{running.current=false;}
 }
 return <><Button disabled={status==='pending'} onClick={()=>void copy()}>{label}</Button>{status==='pending'&&<p role="status" className="small">Copying…</p>}{status==='copied'&&<p role="status" className="small">{success}</p>}{status==='error'&&<p role="alert" className="small notice danger">{error}</p>}</>;
}
type CredentialChange={kind:'rotate'|'revoke';revision:string;token?:string;hash?:string};
export function Credentials({id,deviceName,onRefresh,onRemoved,onRenamed,registerLeaveCheck,onLock,section}:{id:string;deviceName:string;onRefresh:()=>void;onRemoved:(message:string)=>void;onRenamed:()=>void;registerLeaveCheck:RegisterLeaveCheck;onLock:(locked:boolean)=>void;section?:string}){
 const when=useDisplayTime();
 const connection=section!=='data',dataControls=!section||section==='data';
 const environmentVerification=useEnvironmentVerification();
 const credentialBlocked=environmentVerification.credentialsBlocked;
 // A section error or forced teardown may detach this keyed Settings view.
 // Detached completions may revalidate data, but must not redirect or unlock
 // another view. Ordinary mounted completions keep their original behavior.
 const completeRemoval=useViewCompletion(onRemoved,onRefresh);
 const [errorFor,setErrorFor]=useState<'enrollment'|'credential'>('credential');
 const [name,setName]=useState(''),[secret,setSecret]=useState<{token:string;expires_at?:string;kind:string}|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[confirm,setConfirm]=useState<'rotate'|'revoke'|null>(null);
 const [pending,setPending]=useState<CredentialChange|null>(null);
 const [successorLocked,setSuccessorLocked]=useState(false),[retired,setRetired]=useState(false),[eraseLocked,setEraseLocked]=useState(false),[historyLocked,setHistoryLocked]=useState(false),[exportLocked,setExportLocked]=useState(false),[exportOpen,setExportOpen]=useState(false);
 useLayoutEffect(()=>{onLock(busy||!!pending||!!secret||!!confirm||successorLocked||eraseLocked||historyLocked||exportLocked);},[onLock,busy,pending,secret,confirm,successorLocked,eraseLocked,historyLocked,exportLocked]);
 const enrollmentName=useRef<HTMLInputElement>(null),rotate=useRef<HTMLButtonElement>(null),revoke=useRef<HTMLButtonElement>(null),confirmPanel=useRef<HTMLElement>(null),retryPanel=useRef<HTMLElement>(null),secretField=useRef<HTMLTextAreaElement>(null);
 const restoreFocus=useRef<{current:HTMLElement|null}|null>(null);
 const running=useRef(false),successorRunning=useRef(false),successorHeld=useRef(false);
 const [successorBusy,setSuccessorBusy]=useState(false);
 // As with the legacy leave guard, register only the reason, never the secret.
 // In-flight work is blocked, whereas settled/unconfirmed recovery can be
 // deliberately abandoned. Browser/forced auth teardown is never prevented.
 const holdSuccessor=(value:boolean)=>{successorHeld.current=value;setSuccessorLocked(value);};
 const successorInFlight=(value:boolean)=>{successorRunning.current=value;setSuccessorBusy(value);};
 useLayoutEffect(()=>{
  const check=():LeaveState|null=>{
   if(running.current||successorRunning.current||eraseLocked||historyLocked||exportLocked)return {inFlight:true,reason:'A credential action is still in progress. Wait for its result before leaving.'};
   if(pending||successorHeld.current||secret)return {inFlight:false,reason:'Leaving discards the in-memory credential or unconfirmed recovery attempt. You may need to rotate or recover the device again.'};
   return null;
  };
  const unregister=registerLeaveCheck(check);
  const beforeUnload=(event:BeforeUnloadEvent)=>{if(check()){event.preventDefault();event.returnValue='';}};
  window.addEventListener('beforeunload',beforeUnload);
  return()=>{unregister();window.removeEventListener('beforeunload',beforeUnload);};
 },[registerLeaveCheck,pending,secret,busy,successorBusy,eraseLocked,historyLocked,exportLocked]);
 useLayoutEffect(()=>{if(restoreFocus.current){const target=restoreFocus.current;restoreFocus.current=null;target.current?.focus();}else if(confirm&&!pending&&!busy)confirmPanel.current?.focus();else if(pending&&!busy)retryPanel.current?.focus();else if(secret)secretField.current?.focus();},[confirm,!!pending,busy,secret]);
 function cancelConfirmation(){restoreFocus.current=confirm==='rotate'?rotate:revoke;setConfirm(null);}

 async function act(kind:'enrollment'|'rotate'|'revoke'){
  if(credentialBlocked||running.current||successorHeld.current||(pending&&pending.kind!==kind)||(!pending&&secret))return;
  running.current=true;setBusy(true);setError('');setErrorFor(kind==='enrollment'?'enrollment':'credential');
  try{
   if(kind==='enrollment'){
    const reply=confirmedEnrollment(await ownerApi('/api/v2/enrollment',{name}));
    if(!reply)throw new Error('Enrollment code or expiry was not verified against this browser clock. No credential was displayed. Check the browser clock and registration limits before requesting another code.');
    setSecret({token:reply.token,expires_at:reply.expires_at,kind});
   }else{
    let change=pending;
    if(!change){
     const status=confirmedCredentialStatus(await ownerApi('/api/v2/devices/'+id+'/credential-status',undefined,'GET'));
     if(!status)throw new Error('Credential status was not verified. No credential change was requested; refresh before retrying.');
     change={kind,revision:status.revision};
     if(kind==='rotate'){
      const token='nxd_'+Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join('');
      const hash=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',new TextEncoder().encode(token))),x=>x.toString(16).padStart(2,'0')).join('');
      change={...change,token,hash};
     }
     setPending(change);
     if(secret?.kind==='rotate')setSecret(null);
    }
    const result=await ownerApi('/api/v2/devices/'+id+'/'+change.kind,{expected_revision:change.revision,...(change.hash?{credential_hash:change.hash}:{})});
    if(result.ok!==true||result.revision!==(BigInt(change.revision)+1n).toString())throw new Error('Credential change was not confirmed');
    setSecret(change.token?{token:change.token,kind:'rotate'}:null);
    setPending(null);
   }
   setConfirm(null);onRefresh();
  }catch(e){setError(actionError(e));}finally{running.current=false;setBusy(false);}
 }
 return <Card className="monitor-settings ui04-management" title={connection?"Router credentials":"Data and privacy"} description={connection?"Manage existing router access separately from registering a new router.":"Manage client labels, retained data exports and deletion for the selected router."}>
  {connection&&<EnvironmentGuidance state={environmentVerification}/>}
  {connection&&<div className="monitor-settings-intro"><strong>{id?'Keep the existing device identity when reconnecting':'Connect your first router'}</strong><p className="small muted">{id?'Use a replacement credential with the same device ID to keep its existing history. Only enroll if this is a different router.':'Create a one-use enrollment code, then open Enrollment and credential recovery in LuCI. The code expires after ten minutes.'}</p></div>}
  {id&&!section&&<div className="monitor-settings-nav" role="group" aria-label="Settings shortcuts">{[['access','Router access'],['clients','Client names'],['export','Export data'],['delete','Delete data'],['enroll','Add router']].map(([key,label])=><Button key={key} onClick={()=>document.getElementById('monitor-setting-'+key)?.focus()}>{label}</Button>)}</div>}

  {id&&connection&&<section className="monitor-band ui04-settings-section" id="monitor-setting-access" tabIndex={-1} aria-label="Existing device access"><h3>Selected router</h3><p><strong>{deviceName}</strong></p><div className="product-device-identity"><div><span className="small muted">Existing device ID</span><code>{id}</code></div><CredentialCopy key={id} value={id} label="Copy device ID" success="Device ID copied."/></div><V2RouterName key={id} device={id} name={deviceName} disabled={busy||!!pending||!!confirm||successorLocked||eraseLocked||historyLocked||exportLocked||!!secret} onSaved={onRenamed}/><h4>Reconnect or manage access</h4><details className="product-recovery-steps"><summary>How to reconnect this router</summary><ol><li>Confirm the package and dashboard environment match.</li><li>Rotate the device token only if a replacement is needed.</li><li>In LuCI, use Bind existing V2 device with this ID and the new token. Enable collection and confirm an acknowledged upload.</li></ol><p className="small muted">History remains attached to this device. Do not create a new enrollment for ordinary recovery.</p></details><div className="ui04-credential-actions"><div><h4>Replace a credential</h4><p className="small muted">Keep this router and its history. The old token stops working.</p><button ref={rotate} className="button btn-outline" type="button" disabled={credentialBlocked||busy||!!pending||!!secret||successorLocked||retired||eraseLocked||historyLocked||exportLocked} onClick={()=>setConfirm('rotate')}>Rotate device token</button></div><div><h4 className="ui04-danger-title">Stop router access</h4><p className="small muted">Stop uploads without deleting retained history.</p><button ref={revoke} className="button destructive" type="button" disabled={credentialBlocked||busy||!!pending||!!secret||successorLocked||retired||eraseLocked||historyLocked||exportLocked} onClick={()=>setConfirm('revoke')}>Revoke device access</button></div></div>{confirm&&!pending&&<section ref={confirmPanel} tabIndex={-1} aria-label={'Confirm '+confirm+' device credential'} className="notice warn ui04-confirmation"><h4>Review access change for {deviceName}</h4><p>{confirm==='rotate'?'This immediately invalidates the current token. Copy the replacement into LuCI.':'This stops all uploads until a new token is installed.'}</p>{error&&errorFor==='credential'&&<p role="alert" className="ui04-inline-error">{error}</p>}<Button variant="destructive" disabled={credentialBlocked||busy} onClick={()=>void act(confirm)}>Confirm {confirm}</Button><Button disabled={busy} onClick={cancelConfirmation}>Cancel</Button></section>}{!confirm&&!pending&&error&&errorFor==='credential'&&<p role="alert" className="notice danger">{error}</p>}<section className="ui04-advanced-identity" aria-label="Advanced identity and registration"><h4>Advanced identity and registration limits</h4><p className="small muted">Separate from routine reconnection. Review the current reported limits before using exceptional identity recovery.</p><RegistrationCapacity key={id} id={id} onRefresh={onRefresh} onLock={holdSuccessor} onInFlight={successorInFlight} onRetired={()=>setRetired(true)} locked={successorLocked} disabled={credentialBlocked||busy||!!pending||!!confirm||!!secret||eraseLocked||historyLocked||exportLocked}/></section></section>}
  {pending&&<section ref={retryPanel} tabIndex={-1} aria-label="Credential change status" className="notice warn ui04-confirmation"><p role="status">{busy?'Confirming credential change…':'Credential change not confirmed. Retry the same operation; it cannot overwrite a newer credential revision.'} Keep this page open until confirmed. {pending.kind==='rotate'?'Leaving this page loses the in-memory replacement.':'Leaving this page discards the unconfirmed revocation attempt.'}</p>{error&&errorFor==='credential'&&<p role="alert" className="ui04-inline-error">{retainedCredentialError(error)}</p>}<Button disabled={credentialBlocked||busy} onClick={()=>void act(pending.kind)}>Retry credential change</Button><Button disabled={busy} onClick={()=>{if(!window.confirm(pending.kind==='rotate'?'Discard this unconfirmed credential attempt? Any in-memory replacement will be lost.':'Discard this unconfirmed revocation attempt? The previous change may have committed.'))return;restoreFocus.current=pending.kind==='rotate'?rotate:revoke;setPending(null);setConfirm(null);setError('Previous change may have committed. Read the latest revision before making another change.');}}>Discard unconfirmed attempt</Button></section>}
  {secret&&<div className="secret ui04-secret"><label>{secret.kind==='enrollment'?'Enrollment code':'Replacement device token'}<textarea ref={secretField} readOnly value={secret.token}/></label>{secret.expires_at&&<p>Expires {when(secret.expires_at)}</p>}<CredentialCopy value={secret.token} label="Copy" success="Credential copied." expiresAt={secret.kind==='enrollment'?secret.expires_at:undefined}/><Button onClick={()=>{restoreFocus.current=secret.kind==='enrollment'?enrollmentName:rotate;setSecret(null);}}>Clear displayed credential</Button></div>}
  {connection&&<section className="monitor-band ui04-settings-section" id="monitor-setting-enroll" tabIndex={-1} aria-label="New device enrollment"><h3>{id?'Add another router':'Add a router'}</h3><p className="small muted">New devices only. Do not use enrollment to reconnect an existing router. Use the code within ten minutes in LuCI → Enrollment and credential recovery → Enroll router.</p><form className="monitor-form-row" onSubmit={e=>{e.preventDefault();void act('enrollment');}}><label>New router name <input ref={enrollmentName} className="input" required maxLength={128} value={name} onChange={e=>setName(e.target.value)}/></label><Button variant={id?'outline':'default'} type="submit" disabled={credentialBlocked||busy||!!pending||!!confirm||!!secret||successorLocked||eraseLocked||historyLocked||exportLocked}>Create V2 enrollment code</Button></form>{error&&errorFor==='enrollment'&&<p role="alert" className="notice danger">{error}</p>}</section>}
  {id&&dataControls&&<section className="monitor-band ui04-settings-section" id="monitor-setting-clients" tabIndex={-1} aria-label="Client names"><Suspense fallback={<p role="status">Loading client labels…</p>}><V2ClientNames key={id} device={id} disabled={busy||!!pending||!!confirm||successorLocked||eraseLocked||historyLocked||exportLocked||!!secret}/></Suspense></section>}
  {id&&dataControls&&<section className="monitor-band ui04-settings-section" id="monitor-setting-export" tabIndex={-1} aria-label="Data export"><h3>Export retained data</h3><p className="small muted">Download retained data and owner-visible settings for the selected router. This is not a transactional restore backup.</p><Button aria-expanded={exportOpen} disabled={exportLocked||eraseLocked||historyLocked||successorLocked||busy||!!pending||!!confirm} onClick={()=>setExportOpen(v=>!v)}>{exportOpen?'Close retained data export':'Open retained data export'}</Button>
  {exportOpen&&<Suspense fallback={<p role="status">Loading export controls…</p>}><V2DeviceExport key={id} id={id} disabled={busy||!!pending||!!confirm||successorLocked||eraseLocked||historyLocked||!!secret} onLock={setExportLocked}/></Suspense>}</section>}
  {id&&dataControls&&<section className="monitor-band monitor-danger-zone ui04-settings-section" id="monitor-setting-delete" tabIndex={-1} aria-label="Data deletion"><h3>Data deletion</h3><p className="small">These are distinct irreversible tasks. Review the Removes and Keeps scope for the selected router before confirming either.</p><Suspense fallback={<p role="status">Loading history deletion controls…</p>}><V2HistoryErase key={id} id={id} name={deviceName} disabled={busy||!!pending||!!confirm||successorLocked||!!secret||exportLocked||eraseLocked} onLock={setHistoryLocked} onRefresh={onRefresh}/></Suspense><Suspense fallback={<p role="status">Loading router deletion controls…</p>}><V2DeviceErase key={id} id={id} name={deviceName} disabled={busy||!!pending||!!confirm||successorLocked||!!secret||exportLocked||historyLocked} onLock={setEraseLocked} onRemoved={completeRemoval}/></Suspense></section>}
 </Card>;
}
