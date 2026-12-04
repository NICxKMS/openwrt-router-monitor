import {useDisplayTime} from '../lib/v2-timezone';
import {useState} from 'react';
import {diagnosticRequests,diagnosticResult,diagnosticJob,diagnosticKind,packageInventorySnapshot} from '@nicx/shared/v2/diagnostics';
import {ownerApi} from '../lib/client';
import {useV2Query as useQuery} from '../lib/query';
import {actionError} from '../lib/async';
import {Button,Card,QueryState} from './ui/primitives';
import {V2CollectorDetail} from './V2CollectorDetail';
import {V2PackageInventory} from './V2PackageInventory';
import {downloadV2Export} from '../lib/v2-export';
type Kind=typeof diagnosticKind.options[number];
const labels:Record<Kind,string>={system:'System',ppe:'Qualcomm PPE',edma:'Qualcomm EDMA',packages:'Installed packages'};
function Result({deviceId,id,kind,completedAt,revision}:{deviceId:string;id:string;kind:Kind;completedAt:string|null;revision:number}){
 const [exportError,setExportError]=useState('');
 const q=useQuery(async signal=>{
  const data=diagnosticResult.parse((await ownerApi('/api/v2/devices/'+deviceId+'/diagnostic-requests/'+id,undefined,'GET',signal)).result);
  if(data&&(data.request_id!==id||data.kind!==kind))throw new Error('Diagnostic result identity does not match selected request.');
  return {data,error:null};
 },[deviceId,id,kind],[revision]);
 return <QueryState {...q}>
  {q.data?<div className="stack">
   {kind==='packages'?<V2PackageInventory snapshot={packageInventorySnapshot.parse(q.data.snapshot)}/>:q.data.snapshot.status==='unavailable_or_oversize'?<p>Snapshot unavailable or exceeded the safe capture limit.</p>:kind==='system'?<V2CollectorDetail stream="hardware" detail={q.data.snapshot}/>:<DiagnosticSources snapshot={q.data.snapshot}/>}
   {(kind!=='packages'&&(kind!=='system'||q.data.snapshot.status==='unavailable_or_oversize'))&&<details><summary>Raw diagnostic snapshot</summary><pre tabIndex={0} role="region" aria-label="Diagnostic result scroll area" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:'32rem',overflow:'auto'}}>{JSON.stringify(q.data.snapshot,null,2)}</pre></details>}
   {(['json','csv'] as const).map(format=><Button key={format} disabled={!!q.refreshError||q.refreshing} onClick={()=>{try{if(!q.data)return;downloadV2Export({device:deviceId,kind:'diagnostic-'+kind,timezone:'UTC',metadata:{request_id:id,completed_at:completedAt,...(kind==='packages'?{inventory_semantics:'on-demand installed name/version snapshot; reported subset, not live inventory; search does not change export'}:{counter_semantics:'cumulative hardware counters; reported subset'})}},[q.data],format);setExportError('');}catch(e){setExportError(actionError(e));}}}>Export selected snapshot {format.toUpperCase()}</Button>)}
   {exportError&&<p role="alert">{exportError}</p>}
  </div>:<p className="small muted">No retained result. The snapshot may have expired.</p>}
 </QueryState>;
}
function DiagnosticSources({snapshot}:{snapshot:Record<string,unknown>}){
 // diagnosticResult already validated the exact bounded source schema.
 const sources=snapshot.sources as Record<string,{status:string;total_rows?:number;rows:{scope:string;index:number|null;code?:number;counters:Record<string,string>}[]}>;
 return <div className="stack"><p>Capture uptime: {String(snapshot.started_uptime_s)}–{String(snapshot.finished_uptime_s)} s. Cumulative counters and reported sparse rows, not interval traffic rates.</p>
 {Object.entries(sources).map(([name,source])=><section key={name} className="stack">
  <h3>{name.replaceAll('_',' ')}</h3><p>{source.status.replaceAll('_',' ')} · {source.rows.length} reported of {source.total_rows??'unknown'} source rows</p>
  {source.rows.length>0&&<div role="region" tabIndex={0} aria-label={name+' counters scroll area'} style={{overflowX:'auto'}}><table><caption>{name} reported counters</caption><thead><tr>{['Scope','Index','Code','Counter','Exact value'].map(x=><th key={x} scope="col">{x}</th>)}</tr></thead><tbody>{source.rows.flatMap(r=>Object.entries(r.counters).map(([counter,value])=><tr key={r.scope+':'+r.index+':'+r.code+':'+counter}><th scope="row">{r.scope}</th><td>{r.index??'Not applicable'}</td><td>{r.code??'Not applicable'}</td><td>{counter}</td><td>{value}</td></tr>))}</tbody></table></div>}
 </section>)}</div>;
}
export function V2Diagnostics({deviceId,refreshBucket}:{deviceId:string;refreshBucket:number}){
 const when=useDisplayTime();
 const path='/api/v2/devices/'+deviceId+'/diagnostic-requests';
 const [kind,setKind]=useState<Kind>('system');
 const [revision,setRevision]=useState(0);
 const [pending,setPending]=useState<{id:string;kind:Kind}|null>(null);
 const [busy,setBusy]=useState(false);
 const [error,setError]=useState('');
 const [cancelBusy,setCancelBusy]=useState<string|null>(null);
 const [opened,setOpened]=useState<string|null>(null);
 const q=useQuery(async signal=>({data:diagnosticRequests.parse((await ownerApi(path,undefined,'GET',signal)).requests),error:null}),[deviceId],[refreshBucket,revision],true);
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
  <form className="monitor-form-row" onSubmit={e=>{e.preventDefault();void submit();}}>
   <label>Snapshot type <select value={kind} disabled={busy||!!pending} onChange={e=>setKind(e.currentTarget.value as Kind)}>
    {Object.entries(labels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
   </select></label>
   {kind==='packages'&&<p className="small muted">Requests a bounded installed name/version inventory with existing local and V2 remote diagnostics consent. Capture may be partial; no periodic collection or additional package metadata.</p>}
   <Button type="submit" disabled={busy||(!pending&&(!q.data||!!outstanding))}>{pending?'Retry same request':'Request snapshot'}</Button>
   {pending&&<Button type="button" disabled={busy} onClick={()=>{setPending(null);setError('');}}>Discard local retry</Button>}
   <Button type="button" disabled={busy} onClick={()=>setRevision(v=>v+1)}>Refresh</Button>
  </form>
  {error&&<p role="alert" className="notice warn">{error}</p>}
  <QueryState loading={q.loading} error={q.error} refreshError={q.refreshError}>
   {!q.data?.length?<p>No diagnostic requests yet.</p>:q.data.map(r=><section key={r.id} className="monitor-band" aria-label={labels[r.kind]+' diagnostic '+r.id}>
    <div><strong>{labels[r.kind]}</strong> · {r.status} · <time dateTime={r.created_at}>{when(r.created_at)}</time></div>
    {(r.status==='pending'||r.status==='claimed')&&<p className="small muted">Expires {when(r.expires_at)} <Button disabled={!!cancelBusy} onClick={()=>void cancel(r.id)}>Cancel request</Button></p>}
    {r.status==='failed'&&<p className="notice warn">{r.failure_reason==='capacity_priority'?'Snapshot rejected under storage pressure.':'Snapshot unavailable or exceeded the safe capture limit.'}</p>}
    {(r.status==='completed'||r.status==='failed'&&r.result_seq!==null)&&<Button aria-expanded={opened===r.id} onClick={()=>setOpened(v=>v===r.id?null:r.id)}>{opened===r.id?'Hide result':'View result'}</Button>}
    {opened===r.id&&(r.status==='completed'||r.status==='failed'&&r.result_seq!==null)&&<Result deviceId={deviceId} id={r.id} kind={r.kind} completedAt={r.completed_at} revision={revision}/>}
   </section>)}
  </QueryState>
 </Card>;
}
