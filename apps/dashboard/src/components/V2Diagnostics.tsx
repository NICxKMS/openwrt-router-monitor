import {useDisplayTime} from '../lib/v2-timezone';
import {useState} from 'react';
import {Clock3,CheckCircle2,AlertCircle,FileSearch} from 'lucide-react';
import {diagnosticRequests,diagnosticResult,diagnosticJob,diagnosticKind,packageInventorySnapshot} from '@nicx/shared/v2/diagnostics';
import {ownerApi} from '../lib/client';
import {useV2Query as useQuery} from '../lib/query';
import {actionError} from '../lib/async';
import {Button,Card,QueryState} from './ui/primitives';
import {V2CollectorDetail} from './V2CollectorDetail';
import {V2PackageInventory} from './V2PackageInventory';
import {downloadV2Export} from '../lib/v2-export';
type Kind=typeof diagnosticKind.options[number];
const jobLabels={pending:'Waiting for router',claimed:'Capture in progress',expired:'Expired',completed:'Completed',cancelled:'Cancelled',failed:'Capture failed'} as const;
const explanations:Record<Kind,string>={system:'Capture a bounded hardware and connection-tracking evidence snapshot.',ppe:'Inspect reported Qualcomm packet-processing engine counters. Availability depends on the firmware and driver.',edma:'Inspect reported Qualcomm Ethernet DMA ring and error counters. Availability depends on the firmware and driver.',packages:'Requests a bounded installed name/version inventory with existing local and V2 remote diagnostics consent. Capture may be partial; no periodic collection or additional package metadata.'};
const labels:Record<Kind,string>={system:'System',ppe:'Qualcomm PPE',edma:'Qualcomm EDMA',packages:'Installed packages'};
function Result({deviceId,id,kind,completedAt,revision}:{deviceId:string;id:string;kind:Kind;completedAt:string|null;revision:number}){
 const when=useDisplayTime();
 const [exportError,setExportError]=useState('');
 const q=useQuery(async signal=>{
  const data=diagnosticResult.parse((await ownerApi('/api/v2/devices/'+deviceId+'/diagnostic-requests/'+id,undefined,'GET',signal)).result);
  if(data&&(data.request_id!==id||data.kind!==kind))throw new Error('Diagnostic result identity does not match selected request.');
  return {data,error:null};
 },[deviceId,id,kind],[revision]);
 return <QueryState {...q}>
  {q.data?<div className="stack">
   <p className="small"><strong>Selected retained result:</strong> {labels[kind]}{completedAt?' · Server receipt '+when(completedAt):' · Server receipt time not reported'}</p>
   {kind==='packages'?<V2PackageInventory snapshot={packageInventorySnapshot.parse(q.data.snapshot)}/>:q.data.snapshot.status==='unavailable_or_oversize'?<p>Snapshot unavailable or exceeded the safe capture limit.</p>:kind==='system'?<V2CollectorDetail stream="hardware" detail={q.data.snapshot}/>:<DiagnosticSources snapshot={q.data.snapshot} kind={kind}/>}
   {(kind!=='packages'&&(kind!=='system'||q.data.snapshot.status==='unavailable_or_oversize'))&&<details><summary>Retained diagnostic snapshot (JSON)</summary><p className="small muted">Exact decoded retained evidence, not a live hardware read.</p><pre tabIndex={0} role="region" aria-label="Diagnostic result scroll area" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:'32rem',overflow:'auto'}}>{JSON.stringify(q.data.snapshot,null,2)}</pre></details>}
   <p className="small muted">Export the entire selected reported snapshot, not a live inventory or filtered subset.</p>
   <div className="product-actions" role="group" aria-label="Export selected retained snapshot">{(['json','csv'] as const).map(format=><Button key={format} disabled={!!q.refreshError||q.refreshing} onClick={()=>{try{if(!q.data)return;downloadV2Export({device:deviceId,kind:'diagnostic-'+kind,timezone:'UTC',metadata:{request_id:id,completed_at:completedAt,...(kind==='packages'?{inventory_semantics:'on-demand installed name/version snapshot; reported subset, not live inventory; search does not change export'}:kind==='system'?{measurement_semantics:'mixed point-in-time gauges, kernel source states, cumulative counters and bounded sparse rows; not uniform interval rates'}:kind==='ppe'?{measurement_semantics:'mixed cumulative hardware counters and bounded queue/buffer state gauges; reported sparse rows, not interval traffic rates'}:{counter_semantics:'cumulative hardware counters; reported subset'})}},[q.data],format);setExportError('');}catch(e){setExportError(actionError(e));}}}>Export selected snapshot {format.toUpperCase()}</Button>)}</div>
   {exportError&&<p role="alert">{exportError}</p>}
  </div>:<p className="small muted">No retained result is available for this request. A finished request does not guarantee a retained snapshot.</p>}
 </QueryState>;
}
function DiagnosticSources({snapshot,kind}:{snapshot:Record<string,unknown>;kind:'ppe'|'edma'}){
 // diagnosticResult already validated the exact bounded source schema.
 const sources=snapshot.sources as Record<string,{status:string;total_rows?:number;rows:{scope:string;index:number|null;code?:number;counters:Record<string,string>}[]}>;
 return <div className="stack"><p>Capture uptime: {String(snapshot.started_uptime_s)}–{String(snapshot.finished_uptime_s)} s. {kind==='ppe'?'Mixed hardware counters and bounded queue/buffer state gauges; reported sparse rows, not interval traffic rates.':'Cumulative counters and reported sparse rows, not interval traffic rates.'}</p>
 {Object.entries(sources).map(([name,source])=><section key={name} className="stack">
  <h3>{name.replaceAll('_',' ')}</h3><p><strong>Reported status:</strong> {source.status.replaceAll('_',' ')} · {source.rows.length} reported of {source.total_rows??'unknown'} source rows</p>
  {source.status==='unavailable'&&<p className="small muted">Source measurements unavailable; reason unknown.</p>}
  {source.rows.length>0&&<><p className="small muted">Scroll sideways when needed to see all counter columns.</p><div className="ui04-diagnostic-counter-scroll" role="region" tabIndex={0} aria-label={name+' counters scroll area'}><table><caption>{name} reported counters</caption><thead><tr>{['Scope','Index','Code','Counter','Exact value'].map(x=><th key={x} scope="col">{x}</th>)}</tr></thead>{source.rows.map(r=><tbody key={r.scope+':'+r.index+':'+(r.code??'')} className="ui04-counter-group">{Object.entries(r.counters).map(([counter,value])=><tr key={counter}><td>{r.scope}</td><td>{r.index??'Not applicable'}</td><td>{r.code??'Not applicable'}</td><th scope="row" aria-label={counter+', scope '+r.scope+', index '+(r.index??'not applicable')+', code '+(r.code??'not applicable')}>{counter}</th><td>{value}</td></tr>)}</tbody>)}</table></div></>}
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
 const [filter,setFilter]=useState<'all'|'active'|'finished'>('all');
 const q=useQuery(async signal=>({data:diagnosticRequests.parse((await ownerApi(path,undefined,'GET',signal)).requests),error:null}),[deviceId],[refreshBucket,revision],true);
 const active=(r:NonNullable<typeof q.data>[number])=>r.status==='pending'||r.status==='claimed';
 const outstanding=q.data?.some(active);
 const shown=(q.data??[]).filter(r=>filter==='all'||(filter==='active'?active(r):!active(r)));
 async function submit(){
  if(busy)return;
  // Keep the same request ID on ambiguous failure so retry cannot create
  // a second job. Changing kind requires explicit discard of this attempt.
  const job=pending??{id:crypto.randomUUID(),kind};
  setPending(job);setBusy(true);setError('');
  try{const result=diagnosticJob.parse(await ownerApi(path,job,'POST'));if(result.id!==job.id||result.kind!==job.kind)throw new Error('Request identity was not confirmed. Retry the same request.');setPending(null);}
  catch(e){setError(actionError(e));}
  finally{setBusy(false);setRevision(v=>v+1);}
 }
 async function cancel(id:string){
  if(cancelBusy||busy||q.loading||q.refreshing||!!q.error||!!q.refreshError)return;
  setCancelBusy(id);setError('');
  try{
   const reply=await ownerApi(path+'/'+id+'/cancel');
   if(!reply||typeof reply!=='object'||Array.isArray(reply)||Object.keys(reply).length!==1||!Object.hasOwn(reply,'ok')||(reply as {ok?:unknown}).ok!==true)
    throw new Error('Cancellation was not confirmed. Refresh the request status before retrying.');
  }
  catch(e){setError(actionError(e));}
  finally{setCancelBusy(null);setRevision(v=>v+1);}
 }
 return <Card className="ui04-diagnostics" title="Diagnostic requests" description="Read-only snapshots. Requires local diagnostics and V2 remote diagnostics opt-in. Requests expire after ten minutes.">
  {outstanding&&!pending&&<p className="notice">A request is already waiting or being captured. Review its status below before requesting another.</p>}
  <form aria-label={pending?'Unconfirmed diagnostic request':'New diagnostic request'} aria-busy={busy} className="product-diagnostic-form ui04-diagnostic-request" onSubmit={e=>{e.preventDefault();void submit();}}>
   <h3>{pending?'Unconfirmed request':'New snapshot request'}</h3>
   <label>Snapshot type <select value={kind} disabled={busy||!!pending} onChange={e=>setKind(e.currentTarget.value as Kind)}>
    {Object.entries(labels).map(([value,label])=><option key={value} value={value}>{label}</option>)}
   </select></label>
   <p className="small muted">{explanations[kind]}</p>
   {pending&&<p className="notice warn">Request confirmation is missing. Retry uses the same request ID. Discarding the local retry does not cancel a server-side job.</p>}
   <div className="product-actions"><Button variant="default" type="submit" disabled={busy||(!pending&&(!q.data||!!outstanding||q.refreshing||!!q.refreshError||!!q.error))}>{busy?'Submitting request…':pending?'Retry same request':'Request snapshot'}</Button>
   {pending&&<Button type="button" disabled={busy} onClick={()=>{setPending(null);setError('');}}>Discard local retry</Button>}
   </div>
  </form>
  {error&&<p role="alert" className="notice warn">{error}</p>}
  <div className="ui04-diagnostic-list-head">
   <h3>Returned requests</h3>
   <Button variant="ghost" type="button" disabled={busy} onClick={()=>setRevision(v=>v+1)}>Refresh request status</Button>
  </div>
  {q.loading||q.refreshing?<p role="status" className="small muted">Reading request status…</p>:null}
  <QueryState loading={q.loading} error={q.error} refreshError={q.refreshError}>
   {q.data&&q.data.length>0&&<div className="product-actions" role="group" aria-label="Diagnostic request filter">{([['all','All returned'],['active','Active'],['finished','Ended']] as const).map(([key,label])=><Button key={key} aria-pressed={filter===key} onClick={()=>setFilter(key)}>{label}</Button>)}</div>}
   {q.data&&<p className="small" role="status">{shown.length} matching of {q.data.length} returned requests. Ended includes completed, failed, expired and cancelled requests.</p>}
   {!q.data?.length?<div className="ui04-empty"><FileSearch size={22} aria-hidden="true"/><p>No diagnostic requests yet.</p><p className="small muted">Select a snapshot type to request a read-only capture when the router permits it.</p></div>:!shown.length?<p>No requests match this filter.</p>:shown.map(r=><section key={r.id} className="monitor-band product-diagnostic-record"  aria-label={labels[r.kind]+' diagnostic '+r.id}>
    <div className="product-incident-head"><div><h3>{labels[r.kind]}</h3><time className="small muted" dateTime={r.created_at}>Requested {when(r.created_at)}</time></div><span className="product-state-label" data-state={active(r)?'open':r.status==='failed'?'failed':'closed'}>{active(r)?<Clock3 size={15} aria-hidden="true"/>:r.status==='completed'?<CheckCircle2 size={15} aria-hidden="true"/>:r.status==='failed'?<AlertCircle size={15} aria-hidden="true"/>:<FileSearch size={15} aria-hidden="true"/>}{jobLabels[r.status]}</span></div>
    {r.completed_at&&<p className="small muted">Server receipt {when(r.completed_at)}</p>}
    {r.status==='expired'&&<p className="small muted">The request expired before a result was confirmed. Check the router's reporting status and local consent before retrying.</p>}
    {(r.status==='pending'||r.status==='claimed')&&<div className="ui04-action-row"><p className="small muted">Expires {when(r.expires_at)}</p><Button variant="ghost" disabled={busy||!!cancelBusy||q.loading||q.refreshing||!!q.error||!!q.refreshError} onClick={()=>void cancel(r.id)}>{cancelBusy===r.id?'Cancellation pending…':'Cancel request'}</Button></div>}
    {r.status==='failed'&&<p className="notice warn">{r.failure_reason==='capacity_priority'?'Snapshot rejected under storage pressure.':'Snapshot unavailable or exceeded the safe capture limit.'}</p>}
    {(r.status==='completed'||r.status==='failed'&&r.result_seq!==null)&&<Button aria-expanded={opened===r.id} onClick={()=>setOpened(v=>v===r.id?null:r.id)}>{opened===r.id?'Hide result':'Inspect retained result'}</Button>}
    {opened===r.id&&(r.status==='completed'||r.status==='failed'&&r.result_seq!==null)&&<Result deviceId={deviceId} id={r.id} kind={r.kind} completedAt={r.completed_at} revision={revision}/>}
   </section>)}
  </QueryState>
 </Card>;
}
