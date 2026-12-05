import {useRef,useState,type ReactNode} from 'react';
import {clientNamesSchema} from '@nicx/shared/v2/labels';
import {db,ownerApi} from '../lib/client';
import {actionError} from '../lib/async';
import {useAction} from './Actions';
import {useV2Query as useQuery} from '../lib/query';
import {Button,Input,QueryState} from './ui/primitives';

export function useClientNames(device:string,refresh:number){
 return useQuery(async signal=>{
  const r=await db!.schema('monitor_v2').from('client_names').select('client_id,name').eq('device_id',device).order('client_id').limit(257).abortSignal(signal);
  return {data:r.error?null:clientNamesSchema.parse(r.data),error:r.error};
 },[device],[refresh]);
}

export function V2RouterName({device,name,disabled,onSaved}:{device:string;name:string;disabled:boolean;onSaved:()=>void}){
 const [draft,setDraft]=useState(name),[editing,setEditing]=useState(false),[expected,setExpected]=useState(name),[error,setError]=useState('');
 const action=useAction('v2-router-name:'+device),busy=action.pending;
 async function save(){
  if(busy||disabled||!draft.trim()||draft.trim()===expected||expected!==name)return;
  const outcome=await action.run({pending:'Saving router name…',success:'Router name confirmed.'},async({signal})=>{
   setError('');
   const reply=await ownerApi('/api/v2/devices/'+device+'/name',{expected,name:draft.trim()},'PATCH',signal);
   if(reply.device_id!==device||reply.name!==draft.trim())throw new Error('Router name change was not confirmed.');
  });
  if(!outcome)return;
  if(outcome.ok){setEditing(false);action.dismiss();}
  else setError('Router name change was not confirmed.');
  onSaved();
 }
 return <section aria-label="Router display name" className="stack">
  <h3>Router display name</h3><p>{name}</p>
  {!editing?<Button disabled={disabled} onClick={()=>{setDraft(name);setExpected(name);setError('');setEditing(true);}}>Rename router</Button>:
  <form className="stack" onSubmit={e=>{e.preventDefault();void save();}}>
   <label>Router name <Input required maxLength={128} disabled={busy||disabled} value={draft} onChange={e=>setDraft(e.target.value)}/></label>
   {expected!==name&&<p role="status">The displayed name changed since editing began. Cancel and reopen to review the latest name.</p>}
   <div role="group" aria-label="Router name actions"><Button type="submit" disabled={busy||disabled||!draft.trim()||draft.trim()===expected||expected!==name}>Save router name</Button><Button disabled={busy} onClick={()=>{setEditing(false);setError('');}}>Cancel rename</Button></div>
  </form>}
  {error&&<p role="alert">{error} {action.state?.status==='error'?action.state.message:''}</p>}
 </section>;
}

export default function V2ClientNames({device,clients=[],disabled=false,onSaved,render,compact=false}:{compact?:boolean;device:string;clients?:string[];disabled?:boolean;onSaved?:()=>void;render?:(labels:Record<string,string>)=>ReactNode}){
 const [refresh,setRefresh]=useState(0),[selected,setSelected]=useState(''),[draft,setDraft]=useState(''),[expected,setExpected]=useState<string|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState('');
 const lock=useRef(false);
 const q=useClientNames(device,refresh);
 const ids=Array.from(new Set([...clients.filter(id=>/^[a-f0-9]{32}$/.test(id)),...(q.data??[]).map(x=>x.client_id)])).sort();
 const current=q.data?.find(x=>x.client_id===selected)?.name??null;
 const ready=q.isCurrent&&!q.refreshing&&!q.refreshError&&!q.error;
 function choose(id:string){const old=q.data?.find(x=>x.client_id===id)?.name??null;setSelected(id);setExpected(old);setDraft(old??'');setError('');}
 async function save(name:string|null){
  if(lock.current||disabled||!ready||!selected||current!==expected||name===expected)return;
  lock.current=true;setBusy(true);setError('');
  try{
   const r=await ownerApi('/api/v2/devices/'+device+'/client-names/'+selected,{expected,name},'PUT');
   if(r.device_id!==device||r.client_id!==selected||r.name!==name)throw new Error('Client label change was not confirmed.');
   setSelected('');setDraft('');setExpected(null);onSaved?.();
  }catch(e){setError(actionError(e));}finally{setRefresh(v=>v+1);lock.current=false;setBusy(false);}
 }
 const controls=<section className="stack ops-client-labels" aria-label="Wi-Fi client labels"><h3>Wi-Fi client labels</h3>
  <p className="small muted">Labels belong to this router and its full salted client ID. They do not identify a MAC address or follow a client after its privacy salt changes. Up to 256 labels can be retained. Remove an unused label to free a slot.</p>
  <Button disabled={busy||disabled} onClick={()=>setRefresh(v=>v+1)}>Refresh client labels</Button>
  <QueryState {...q}>
   {q.data&&<><p>{q.data.length} of 256 saved labels</p>{ids.length===0?<p>No client IDs or saved labels reported.</p>:<form className="stack ops-client-label-form" onSubmit={e=>{e.preventDefault();void save(draft.trim()||null);}}>
    <label>Client to label <select aria-label="Client to label" value={selected} disabled={!ready||busy||disabled} onChange={e=>choose(e.target.value)}><option value="">Choose a client</option>{ids.map(id=><option key={id} value={id}>{q.data?.find(x=>x.client_id===id)?.name??'Unnamed'} · {id}</option>)}</select></label>
    {selected&&<><label>Client label <Input maxLength={80} value={draft} disabled={!ready||busy||disabled} onChange={e=>setDraft(e.target.value)}/></label>
     {current!==expected&&<p role="status">The saved label changed. Reselect the client to review its current label.</p>}
     <div role="group" aria-label="Client label actions"><Button type="submit" disabled={!ready||busy||disabled||current!==expected||(draft.trim()||null)===expected}>Save client label</Button><Button disabled={!ready||busy||disabled||current!==expected||current===null} onClick={()=>void save(null)}>Remove client label</Button></div></>}
    </form>}</>}
  </QueryState>
  {error&&<p role="alert">{error}</p>}
 </section>;
 return <>{render?.(Object.fromEntries((q.isCurrent?q.data??[]:[]).map(x=>[x.client_id,x.name])))}{compact?<details><summary>Manage Wi-Fi client labels</summary>{controls}</details>:controls}</>;
}
