import {useState} from 'react';
import {diagnosticRequests,diagnosticResult,diagnosticJob} from '@nicx/shared/v2/diagnostics';
import {ownerApi} from '../lib/client';
import {useQuery} from '../lib/data';
import {actionError} from '../lib/async';
import {Button,Card,QueryState} from './ui/primitives';
type Kind='system'|'ppe'|'edma';
const labels={system:'System',ppe:'Qualcomm PPE',edma:'Qualcomm EDMA'};
function Result({deviceId,id,revision}:{deviceId:string;id:string;revision:number}){
 const q=useQuery(async signal=>({data:diagnosticResult.parse((await ownerApi('/api/v2/devices/'+deviceId+'/diagnostic-requests/'+id,undefined,'GET',signal)).result),error:null}),[deviceId,id],[revision]);
 return <QueryState loading={q.loading} error={q.error} refreshError={q.refreshError}>
  {q.data?<pre tabIndex={0} role="region" aria-label="Diagnostic result scroll area" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:'32rem',overflow:'auto'}}>{JSON.stringify(q.data.snapshot,null,2)}</pre>:<p className="small muted">No retained result. The snapshot may have expired.</p>}
 </QueryState>;
}
export function V2Diagnostics({deviceId,refreshBucket}:{deviceId:string;refreshBucket:number}){
 const path='/api/v2/devices/'+deviceId+'/diagnostic-requests';
 const [kind,setKind]=useState<Kind>('system');
 const [revision,setRevision]=useState(0);
 const [pending,setPending]=useState<{id:string;kind:Kind}|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [cancelBusy,setCancelBusy]=useState<string|null>(null);
 const [opened,setOpened]=useState<string|null>(null);
 const q=useQuery(async signal=>({data:diagnosticRequests.parse((await ownerApi(path,undefined,'GET',signal)).requests),error:null}),[deviceId],[refreshBucket,revision]);
 const outstanding=q.data?.some(r=>r.status==='pending'||r.status==='claimed');
 async function submit(){
  if(busy)return;
  // Keep the same request ID on ambiguous failure so retry cannot create
  // a second job. Changing kind requires explicit discard of this attempt.
  const job=pending??{id:crypto.randomUUID(),kind};
  setPending(job);setBusy(true);setError('');
  try{diagnosticJob.parse(await ownerApi(path,job,'POST'));setPending(null);}
  catch(e){setError(actionError(e));}
  finally{setBusy(false);setRevision(v=>v+1);}
 }
 async function cancel(id:string){
  if(cancelBusy)return;
  setCancelBusy(id);setError('');
  try{await ownerApi(path+'/'+id+'/cancel');}
  catch(e){setError(actionError(e));}
  finally{setCancelBusy(null);setRevision(v=>v+1);}
 }
 return <Card title="Diagnostic requests" description="Read-only snapshots. Requires local diagnostics and V2 remote diagnostics opt-in. Requests expire after ten minutes.">
  <form onSubmit={e=>{e.preventDefault();void submit();}}>
   <label>Snapshot type <select value={kind} disabled={busy||!!pending} onChange={e=>setKind(e.currentTarget.value as Kind)}>
    {Object.entries(labels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
   </select></label>
   <Button type="submit" disabled={busy||(!pending&&(!q.data||!!outstanding))}>{pending?'Retry same request':'Request snapshot'}</Button>
   {pending&&<Button type="button" disabled={busy} onClick={()=>{setPending(null);setError('');}}>Discard local retry</Button>}
   <Button type="button" disabled={busy} onClick={()=>setRevision(v=>v+1)}>Refresh</Button>
  </form>
  {error&&<p role="alert" className="notice warn">{error}</p>}
  <QueryState loading={q.loading} error={q.error} refreshError={q.refreshError}>
   {!q.data?.length?<p>No diagnostic requests yet.</p>:q.data.map(r=><div key={r.id} className="stack">
    <div><strong>{labels[r.kind]}</strong> · {r.status} · <time dateTime={r.created_at}>{new Date(r.created_at).toLocaleString()}</time></div>
    {(r.status==='pending'||r.status==='claimed')&&<p className="small muted">Expires {new Date(r.expires_at).toLocaleString()} <Button disabled={!!cancelBusy} onClick={()=>void cancel(r.id)}>Cancel request</Button></p>}
    {r.status==='failed'&&<p className="notice warn">{r.failure_reason==='capacity_priority'?'Snapshot rejected under storage pressure.':'Snapshot unavailable or exceeded the safe capture limit.'}</p>}
    {(r.status==='completed'||r.status==='failed'&&r.result_seq!==null)&&<Button aria-expanded={opened===r.id} onClick={()=>setOpened(v=>v===r.id?null:r.id)}>{opened===r.id?'Hide result':'View result'}</Button>}
    {opened===r.id&&(r.status==='completed'||r.status==='failed'&&r.result_seq!==null)&&<Result deviceId={deviceId} id={r.id} revision={revision}/>}
   </div>)}
  </QueryState>
 </Card>;
}
