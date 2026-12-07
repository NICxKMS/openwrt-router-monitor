import {useEffect,useRef,useState,type ReactNode} from 'react';
import {clientNamesSchema} from '@nicx/shared/v2/labels';
import {db,ownerApi} from '../lib/client';
import {actionError} from '../lib/async';
import {useAction} from './Actions';
import {useV2Query as useQuery} from '../lib/query';
import {Button,Input,QueryState} from './ui/primitives';

export function useClientNames(device:string,refresh:number){
 return useQuery(async signal=>{
  const r=await db!.schema('monitor_v2').from('client_names').select('device_id,client_id,name').eq('device_id',device).order('client_id').limit(257).abortSignal(signal);
  if(r.error)return {data:null,error:r.error};
  // A query filter is not proof that every returned label belongs to this
  // router. Verify the explicit owner source, then parse the exact label
  // schema without adding owner identity to the user-visible data.
  const rows=r.data as unknown;
  if(!Array.isArray(rows)||rows.some(row=>!row||typeof row!=='object'||Array.isArray(row)||
    Object.keys(row).length!==3||row.device_id!==device||!Object.hasOwn(row,'client_id')||!Object.hasOwn(row,'name')))
    throw new Error('Client label owner readback was not verified.');
  return {data:clientNamesSchema.parse(rows.map(row=>({client_id:row.client_id,name:row.name}))),error:null};
 },[device],[refresh]);
}

export function V2RouterName({device,name,disabled,onSaved}:{device:string;name:string;disabled:boolean;onSaved:()=>void}){
 const [draft,setDraft]=useState(name),[editing,setEditing]=useState(false),[expected,setExpected]=useState(name),[error,setError]=useState('');
 const action=useAction('v2-router-name:'+device),busy=action.pending;
 const section=useRef<HTMLElement>(null),restore=useRef(false);
 const [confirmed,setConfirmed]=useState<{device:string;name:string}|null>(null);
 useEffect(()=>{if(editing)section.current?.querySelector<HTMLInputElement>('form input')?.focus();},[editing]);
 useEffect(()=>{if(!editing&&restore.current&&!busy&&!disabled){restore.current=false;section.current?.querySelector<HTMLButtonElement>('button')?.focus();}},[editing,busy,disabled]);
 async function save(){
  if(busy||disabled||!draft.trim()||draft.trim()===expected||expected!==name)return;
  const outcome=await action.run({pending:'Saving router name…',success:'Router name confirmed.'},async({signal})=>{
   setError('');
   const reply=await ownerApi('/api/v2/devices/'+device+'/name',{expected,name:draft.trim()},'PATCH',signal);
   if(reply.device_id!==device||reply.name!==draft.trim())throw new Error('Router name change was not confirmed.');
  });
  if(!outcome)return;
  if(outcome.ok){setConfirmed({device,name:draft.trim()});restore.current=true;setEditing(false);action.dismiss();}
  else setError('Router name change was not confirmed.');
  onSaved();
 }
 return <section ref={section} aria-label="Router display name" className="stack">
  <h3>Router display name</h3><p>{name}</p><p className="small muted">Changes the display label only, not the router identity.</p>
  {!editing?<Button disabled={disabled} onClick={()=>{setDraft(name);setExpected(name);setError('');setConfirmed(null);setEditing(true);}}>Rename router</Button>:
  <form className="stack" onSubmit={e=>{e.preventDefault();void save();}}>
   <label>Router name <Input required maxLength={128} disabled={busy||disabled} value={draft} onChange={e=>setDraft(e.target.value)}/></label>
   {expected!==name&&<p role="status">The latest inventory name differs from the name at edit start. Your draft remains unchanged. Cancel and reopen to review the latest name.</p>}
   <div role="group" aria-label="Router name actions"><Button type="submit" disabled={busy||disabled||!draft.trim()||draft.trim()===expected||expected!==name}>Save router name</Button><Button disabled={busy} onClick={()=>{restore.current=true;setEditing(false);setError('');}}>Cancel rename</Button></div>
  </form>}
  {confirmed?.device===device&&<p role="status">{name===confirmed.name?'Router name confirmed and shown in inventory.':'Router name change confirmed. The latest inventory does not yet show the confirmed name.'}</p>}
  {error&&<p role="alert">{error} {action.state?.status==='error'?action.state.message:''}</p>}
 </section>;
}

export default function V2ClientNames({device,clients=[],disabled=false,onSaved,render,compact=false}:{compact?:boolean;device:string;clients?:string[];disabled?:boolean;onSaved?:()=>void;render?:(labels:Record<string,string>)=>ReactNode}){
 const [refresh,setRefresh]=useState(0),[selected,setSelected]=useState(''),[draft,setDraft]=useState(''),[expected,setExpected]=useState<string|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const lock=useRef(false),selector=useRef<HTMLSelectElement>(null),restoreFocus=useRef(false);
 const [receipt,setReceipt]=useState('');
 const q=useClientNames(device,refresh);
 const ids=Array.from(new Set([...clients.filter(id=>/^[a-f0-9]{32}$/.test(id)),...(q.data??[]).map(x=>x.client_id)])).sort();
 const current=q.data?.find(x=>x.client_id===selected)?.name??null;
 const available=ids.includes(selected);
 const observed=clients.includes(selected);
 const trimmed=draft.trim();
 const ready=q.isCurrent&&!q.refreshing&&!q.refreshError&&!q.error;
 useEffect(()=>{if(restoreFocus.current&&ready&&!busy){restoreFocus.current=false;selector.current?.focus();}},[ready,busy]);
 function choose(id:string){const old=q.data?.find(x=>x.client_id===id)?.name??null;setSelected(id);setExpected(old);setDraft(old??'');setError('');setReceipt('');}
 async function save(name:string|null){
  if(lock.current||disabled||!ready||!selected||!available||current!==expected||name===expected||(name!==null&&!name.trim()))return;
  lock.current=true;setBusy(true);setError('');setReceipt('');
  try{
   const r=await ownerApi('/api/v2/devices/'+device+'/client-names/'+selected,{expected,name},'PUT');
   if(r.device_id!==device||r.client_id!==selected||r.name!==name)throw new Error('Client label change was not confirmed.');
   setReceipt(name===null?'Label removal confirmed.':'Label saved and confirmed.');restoreFocus.current=true;setSelected('');setDraft('');setExpected(null);onSaved?.();
  }catch(e){setError(actionError(e));}finally{setRefresh(v=>v+1);lock.current=false;setBusy(false);}
 }
 const saveDisabled=!ready||busy||disabled||!available||current!==expected||!trimmed||trimmed===expected;
 const controls=<section className="stack ops-client-labels" aria-label="Wi-Fi client labels"><h3>Wi-Fi client labels</h3>
  <p className="small muted">Labels apply to a full reported pseudonymous ID on this router, including its radio associations. They are not MAC addresses and do not follow an identity after its privacy salt changes. Up to 256 labels can be retained.</p>
  <Button disabled={busy||disabled||q.loading||q.refreshing||q.retrying} onClick={()=>setRefresh(v=>v+1)}>{q.loading||q.refreshing||q.retrying?"Reading client labels…":"Refresh client labels"}</Button>
  <QueryState {...q}>
   {q.data&&<><p>{q.data.length} of 256 saved labels</p>{ids.length===0&&!selected?<p>No client IDs or saved labels reported.</p>:<form className="stack ops-client-label-form" onSubmit={e=>{e.preventDefault();if(!saveDisabled)void save(trimmed);}}>
    <label>Client to label <select ref={selector} aria-label="Client to label" value={selected} disabled={!ready||busy||disabled} onChange={e=>choose(e.target.value)}><option value="">Choose a client</option>{selected&&!available&&<option value={selected}>Selected ID no longer reported</option>}{ids.map(id=><option key={id} value={id}>{q.data?.find(x=>x.client_id===id)?.name??'Unnamed'} · {id}</option>)}</select></label>
    {selected&&<><dl className="ops-selected-client"><div><dt>Full pseudonymous ID</dt><dd><code>{selected}</code></dd></div><div><dt>Reported scope</dt><dd>{!available?'Unavailable in current observations and saved labels':observed?'Reported association':'Saved label only'}</dd></div><div><dt>Saved label</dt><dd>{current??'Unnamed'}</dd></div></dl><label>Client label <Input maxLength={80} aria-describedby="client-label-guidance" value={draft} disabled={!ready||busy||disabled} onChange={e=>setDraft(e.target.value)}/></label>
     <p id="client-label-guidance">{!available?"Choose an available ID before editing.":!trimmed?"Enter a nonblank label to save. Use Remove client label to delete an existing label.":trimmed===expected?"The draft matches the saved label.":"Save changes only the label for the selected full ID."}</p>
     {current!==expected&&<p role="status">The saved label changed. Reselect the client to review its current label.</p>}
     <div role="group" aria-label="Client label actions"><Button type="submit" variant="default" disabled={saveDisabled}>Save client label</Button><Button disabled={!ready||busy||disabled||!available||current!==expected||current===null} onClick={()=>void save(null)}>Remove client label</Button></div></>}
    </form>}</>}
  </QueryState>
  {receipt&&<p role="status">{receipt}</p>}
  {error&&<p role="alert">{error}</p>}
 </section>;
 return <>{render?.(Object.fromEntries((q.isCurrent?q.data??[]:[]).map(x=>[x.client_id,x.name])))}{compact?<details><summary>Manage Wi-Fi client labels</summary>{controls}</details>:controls}</>;
}
