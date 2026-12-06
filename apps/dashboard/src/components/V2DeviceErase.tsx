import {useDisplayTime} from '../lib/v2-timezone';
import {validOffsetInstant} from '../lib/v2-date-guard';
import {useLayoutEffect,useRef,useState} from 'react';
import {db,ownerApi} from '../lib/client';
import {actionError} from '../lib/async';
import {Button,Input} from './ui/primitives';

type Intent={device_id:string;challenge:string;revision:string;expires_at:string};
const validUuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(v);
function validIntent(v:unknown,id:string):v is Intent{
 if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==4)return false;
 const i=v as Intent;
 return i.device_id===id&&validUuid(i.challenge)&&typeof i.revision==='string'&&/^[1-9][0-9]{0,18}$/.test(i.revision)&&BigInt(i.revision)<=9223372036854775807n&&validOffsetInstant(i.expires_at);
}
export default function V2DeviceErase({id,name,onRemoved,onLock,disabled}:{id:string;name:string;onRemoved:(message:string)=>void;onLock:(v:boolean)=>void;disabled:boolean}){
 const when=useDisplayTime();
 const [intent,setIntent]=useState<Intent|null>(null),[confirm,setConfirm]=useState(''),[busy,setBusy]=useState(false),[uncertain,setUncertain]=useState(false),[error,setError]=useState('');
 const opener=useRef<HTMLButtonElement>(null),panel=useRef<HTMLElement>(null),restore=useRef(false);
 useLayoutEffect(()=>{if(restore.current){restore.current=false;opener.current?.focus();}else if(intent&&!busy)panel.current?.focus();},[intent,busy]);
 async function prepare(){
  if(busy||disabled)return;
  setBusy(true);setError('');onLock(true);
  try{
   const v:unknown=await ownerApi('/api/v2/devices/'+id+'/prepare-erase',{});
   if(!validIntent(v,id))throw new Error('Erase confirmation was not received for this device.');
   setIntent(v);setConfirm('');setUncertain(false);
  }catch(e){setError(actionError(e));onLock(false);}
  finally{setBusy(false);}
 }
 async function erase(){
  if(!intent||confirm!==id||busy)return;
  if(Date.parse(intent.expires_at)<=Date.now()){setError('This confirmation has expired. Check the current inventory before preparing another erase.');setUncertain(true);return;}
  setBusy(true);setError('');
  try{
   const v:unknown=await ownerApi('/api/v2/devices/'+id+'/erase',{challenge:intent.challenge,expected_revision:intent.revision,confirmation:confirm});
   if(!v||typeof v!=='object'||Array.isArray(v)||Object.keys(v).length!==2||!('ok' in v)||v.ok!==true||!('device_id' in v)||v.device_id!==id)throw new Error('The selected device erase was not confirmed.');
   onLock(false);onRemoved('The selected router and its retained V2 database history were deleted.');
  }catch(e){setError(actionError(e));setUncertain(true);}
  finally{setBusy(false);}
 }
 async function reconcile(){
  if(busy)return;
  setBusy(true);setError('');
  try{
   const r=await db!.schema('monitor_v2').from('devices').select('id').eq('id',id).maybeSingle();
   if(r.error)throw new Error(r.error.message);
   if(r.data===null){onLock(false);onRemoved('The selected router is no longer present in your current inventory. The previous erase response was not confirmed.');return;}
   if(r.data.id!==id)throw new Error('Unexpected router inventory response.');
   setError('This router is still in your inventory. You may retry the same confirmation if it has not expired, or cancel it and review a new confirmation.');
   setUncertain(false);
  }catch(e){setError(actionError(e));}
  finally{setBusy(false);}
 }
 function cancel(){restore.current=true;setIntent(null);setConfirm('');setError('');setUncertain(false);onLock(false);}
 return <section className="stack ui04-danger-operation" aria-label="Delete router and retained history">
  <h3>Delete router and retained history</h3><dl className="ui04-delete-scope"><dt className="ui04-removes">Removes</dt><dd>Selected router, its credential, history and exact billing records</dd><dt>Keeps</dt><dd>Other routers and separately preserved V1 archives</dd></dl>
  <p className="small muted">Irreversible, unlike revoking access. Export anything you need and stop the router agent first.</p>
  {!intent&&<button ref={opener} type="button" className="button" disabled={disabled||busy} onClick={()=>void prepare()}>{busy?'Preparing deletion…':'Review router deletion'}</button>}
  {intent&&<section ref={panel} tabIndex={-1} aria-label="Confirm router deletion" className="notice warn ui04-confirmation">
   <p>Delete <strong>{name}</strong>? This cannot be undone. Stop the router agent first; linked devices remain separate. If its successor is deleted, an already retired predecessor remains retired.</p>
   <div className="ui04-confirmation-target"><span className="small">Selected device ID</span><code>{id}</code></div><p className="small ui04-expiration">Confirmation expires <time dateTime={intent.expires_at}>{when(intent.expires_at)}</time>.</p>
   <form className="stack" onSubmit={e=>{e.preventDefault();void erase();}}>
    <label>Type the full device ID to confirm <Input value={confirm} maxLength={36} autoComplete="off" spellCheck={false} disabled={busy||uncertain} onChange={e=>setConfirm(e.target.value)}/></label>
    {!uncertain&&<p className="small" role="status">{busy?'Working…':confirm===id?'The entered device ID matches. Review the scope before confirming.':'Enter the full selected device ID exactly to enable confirmation.'}</p>}
    <Button type="submit" variant="destructive" disabled={busy||uncertain||confirm!==id}>Permanently delete selected router</Button>
   </form>
   {uncertain&&<><p role="status">Deletion is not confirmed. Check the current owner inventory before retrying or preparing another confirmation.</p><Button disabled={busy} onClick={()=>void reconcile()}>Check current router inventory</Button></>}
   <Button disabled={busy||uncertain} onClick={cancel}>Cancel deletion</Button>
  </section>}
  {error&&<p role="alert" className="notice danger">{error}</p>}
 </section>;
}
