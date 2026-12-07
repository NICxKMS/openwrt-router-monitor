import {useDisplayTime} from '../lib/v2-timezone';
import {validOffsetInstant} from '../lib/v2-date-guard';
import {useLayoutEffect,useRef,useState} from 'react';
import {ownerApi} from '../lib/client';
import {useAction} from './Actions';
import {Button,Input} from './ui/primitives';

type Intent={device_id:string;scope:'history';challenge:string;revision:string;expires_at:string};
const positive=(v:unknown):v is string=>typeof v==='string'&&/^[1-9][0-9]{0,18}$/.test(v)&&BigInt(v)<=9223372036854775807n;
function validIntent(v:unknown,id:string):v is Intent{
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==5)return false;
 const i=v as Intent;
 return i.device_id===id&&i.scope==='history'&&typeof i.challenge==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(i.challenge)&&positive(i.revision)&&validOffsetInstant(i.expires_at);
}
export default function V2HistoryErase({id,name,disabled,onLock,onRefresh}:{id:string;name:string;disabled:boolean;onLock:(v:boolean)=>void;onRefresh:()=>void}){
 const when=useDisplayTime();
 const [intent,setIntent]=useState<Intent|null>(null),[confirmation,setConfirmation]=useState(''),[uncertain,setUncertain]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const action=useAction("v2-history-erase:"+id),busy=action.pending;
 const opener=useRef<HTMLButtonElement>(null),panel=useRef<HTMLElement>(null),restore=useRef(false);
 useLayoutEffect(()=>{if(restore.current){restore.current=false;opener.current?.focus();}else if(intent&&!busy)panel.current?.focus();},[intent,busy]);
 async function prepare(){
  if(busy||disabled)return;
  const outcome=await action.run({pending:'Preparing history deletion…',success:'History deletion confirmation prepared.'},async({signal})=>{
   setError('');setNotice('');onLock(true);
   const v:unknown=await ownerApi('/api/v2/devices/'+id+'/prepare-history-erase',{},'POST',signal);
   if(!validIntent(v,id))throw new Error('History deletion confirmation was not received for this device.');
   return v;
  });
  if(!outcome)return;
  if(outcome.ok){setIntent(outcome.value);setConfirmation('');setUncertain(false);action.dismiss();}
  else {setError('History deletion preparation failed.');onLock(false);}
 }
 function close(){restore.current=true;setIntent(null);setConfirmation('');setUncertain(false);onLock(false);}
 async function erase(){
  if(!intent||confirmation!==id||busy)return;
  if(!uncertain&&Date.parse(intent.expires_at)<=Date.now()){setError('This confirmation has expired. Cancel it and review a new confirmation.');return;}
  const outcome=await action.run({pending:'Confirming history deletion…',success:'History deletion confirmed.'},async({signal})=>{
   setError('');
   const v=await ownerApi('/api/v2/devices/'+id+'/erase-history',{scope:'history',challenge:intent.challenge,expected_revision:intent.revision,confirmation},'POST',signal);
   if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==4||v.ok!==true||v.device_id!==id||v.scope!=='history'||!positive(v.retention_epoch))throw new Error('History deletion was not confirmed.');
   return v;
  });
  if(!outcome)return;
  if(outcome.ok){action.dismiss();close();setNotice('Telemetry history was deleted at the confirmed boundary. Exact billing, device access and alert records were retained. New uploads may now appear.');onRefresh();}
  else {setError('History deletion was not confirmed.');setUncertain(true);}
 }
 return <section className="stack ui04-danger-operation" aria-label="Delete telemetry history only">
  <h3>Delete telemetry history only</h3><dl className="ui04-delete-scope"><dt className="ui04-removes">Removes</dt><dd>Retained measurements, logs, diagnostics, structural snapshots, live collector details and rollups</dd><dt>Keeps</dt><dd>Router, credentials, exact billing totals, alert records, notification settings and replay protection</dd></dl>
  <p className="small muted">Irreversible. Export first and stop the router agent to avoid new uploads. Previously unaccepted queued data may still arrive later. This is not secure physical disk wiping.</p>
  {!intent&&<button ref={opener} type="button" className="button" disabled={disabled||busy} onClick={()=>void prepare()}>{busy?'Preparing history deletion…':'Review history deletion'}</button>}
  {intent&&<section ref={panel} tabIndex={-1} aria-label="Confirm history deletion" className="notice warn ui04-confirmation">
   <p>Delete telemetry history for <strong>{name}</strong>? This cannot be undone. Billing and device access will remain.</p>
   <div className="ui04-confirmation-target"><span className="small">Selected device ID</span><code>{id}</code></div><p className="small ui04-expiration">Confirmation expires <time dateTime={intent.expires_at}>{when(intent.expires_at)}</time>.</p>
   <form className="stack" onSubmit={e=>{e.preventDefault();void erase();}}>
    <label>Type the full device ID to confirm history deletion <Input value={confirmation} maxLength={36} autoComplete="off" spellCheck={false} disabled={busy||uncertain} onChange={e=>setConfirmation(e.target.value)}/></label>
    {!uncertain&&<p className="small" role="status">{busy?'Working…':confirmation===id?'The entered device ID matches. Review the scope before confirming.':'Enter the full selected device ID exactly to enable confirmation.'}</p>}
    <Button type="submit" variant="destructive" disabled={busy||uncertain||confirmation!==id}>Permanently delete telemetry history</Button>
   </form>
   {uncertain&&<><p role="status">Deletion is not confirmed. Retry the exact same confirmation to recover a committed result without deleting newer uploads again.</p><Button disabled={busy} onClick={()=>void erase()}>Retry history deletion confirmation</Button></>}
   <Button disabled={busy} onClick={()=>{close();setError('');if(uncertain){setNotice('Previous history deletion may have committed. Review current history before another deletion.');onRefresh();}}}>{uncertain?'Discard unconfirmed history deletion':'Cancel history deletion'}</Button>
  </section>}
  {notice&&<p role="status">{notice}</p>}
  {error&&<p role="alert" className="notice danger">{error} {action.state?.status==='error'?action.state.message:''}</p>}
 </section>;
}
