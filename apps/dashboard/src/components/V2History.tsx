import {lazy,Suspense,useRef,useState} from 'react';
import {db} from '../lib/client';
import {useQuery} from '../lib/data';
import {Button,Card,QueryState} from './ui/primitives';
const V2CollectorDetail=lazy(()=>import('./V2CollectorDetail').then(m=>({default:m.V2CollectorDetail})));

type Tier='raw'|'hour'|'day'|'week'|'month'|'year';
type Row={producer_key?:string;seq?:number;policy_revision?:number;source_ms?:number;effective_at?:string;bucket?:string;bucket_end?:string;clock_quality?:number;status?:number;values?:Record<string,number|string|null>|null;event?:Record<string,unknown>|null;mean?:number|null;min?:number|null;max?:number|null;count?:number;sample_count?:number;rx_bytes?:string|null;tx_bytes?:string|null};
type Cursor={at:string;producer:string;seq:number};
type Result={reset_required:boolean;revision:string;retention_epoch:string;has_more?:boolean;cursor?:Cursor|null;rows?:Row[];range_truncated?:boolean;retention_floor?:string};
const metricLabels:Record<string,string>={cpu:'CPU',memory:'Memory',temperature:'Temperature',traffic:'WAN traffic',pressure:'Memory pressure & softnet',connectivity:'Connectivity',wifi:'Wi-Fi',sqm:'SQM',cake_tins:'CAKE tins',process_cpu:'Process CPU',process_memory:'Process memory',conntrack:'Connection tracking',routing:'Routing',services:'Services',hardware:'Hardware',filesystem:'Filesystem',agent_health:'Agent health',structural:'Configuration and inventory'};
const chartStreams=new Set(['cpu','memory','temperature','traffic']);
const statuses=['','Valid','Partial','Unavailable','Unsupported','Skipped'];
const labels:Record<Tier,string>={raw:'Full resolution',hour:'Hourly',day:'Daily',week:'Weekly',month:'Monthly',year:'Yearly'};
const durations={raw:3600000,hour:3600000,day:86400000,week:604800000};
const spans={raw:1,hour:48,day:60,week:52,month:60,year:10};
function floor(t:Date,tier:Tier){
 const d=new Date(t);
 if(tier==='raw')return new Date(Math.floor(+d/3600000)*3600000);
 if(tier==='hour'){d.setUTCMinutes(0,0,0);return d;}
 d.setUTCHours(0,0,0,0);
 if(tier==='week')d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);
 if(tier==='month'||tier==='year')d.setUTCDate(1);
 if(tier==='year')d.setUTCMonth(0);
 return d;
}
function shift(t:Date,tier:Tier,n:number){
 const d=new Date(t);
 if(tier==='month'){d.setUTCMonth(d.getUTCMonth()+n);return d;}
 if(tier==='year'){d.setUTCFullYear(d.getUTCFullYear()+n);return d;}
 return new Date(+d+n*durations[tier]);
}
export function historyRange(tier:Tier,now=new Date(),offset=0){
 const currentEnd=shift(floor(now,tier),tier,1);
 const to=shift(currentEnd,tier,offset*spans[tier]);
 return {from:shift(to,tier,-spans[tier]).toISOString(),to:to.toISOString()};
}
function scalar(r:Row,stream:string){
 const value=r.values;
 if(r.bucket)return stream==='traffic'?r.rx_bytes==null?null:Number(r.rx_bytes):r.mean??null;
 if(stream==='cpu')return typeof value?.cpu_pct==='number'?value.cpu_pct:null;
 if(stream==='memory')return typeof value?.mem_available_kb==='number'?value.mem_available_kb:null;
 if(stream==='temperature')return typeof value?.temp_c==='number'?value.temp_c:null;
 return typeof value?.rx_bytes_delta==='string'?Number(value.rx_bytes_delta):null;
}
const fmt=(v:unknown)=>v==null?'—':typeof v==='number'?v.toLocaleString(undefined,{maximumFractionDigits:2}):String(v);
function Plot({rows,stream,range}:{rows:Row[];stream:string;range:{from:string;to:string}}){
 const points=rows.filter(r=>r.bucket||r.status===1||r.status===2).map(r=>({t:Date.parse(r.effective_at??r.bucket??''),v:scalar(r,stream)})).filter(p=>Number.isFinite(p.t)&&p.v!==null&&Number.isFinite(p.v));
 if(!points.length)return <p>No numeric observations for this page.</p>;
 const max=Math.max(...points.map(p=>p.v!),0),min=Math.min(...points.map(p=>p.v!),0),width=700,height=210;
 const start=Date.parse(range.from),end=Date.parse(range.to);
 const unit=stream==='cpu'?'%':stream==='memory'?'KiB':stream==='temperature'?'°C':'download bytes';
 return <div><p className="small muted">{unit} · reported numeric measurements only (missing values are not zero){stream==='traffic'?' · chart values rounded to JavaScript numeric precision; exact bytes below':''}</p>
  <svg viewBox={'0 0 '+width+' '+height} style={{width:'100%',maxHeight:'16rem'}} role="img" aria-label={'Historical '+unit+' scatter chart'} aria-describedby="v2-chart-summary">
   {[0,1,2,3,4].map(i=><line key={i} x1="8" x2={width-8} y1={8+i*(height-16)/4} y2={8+i*(height-16)/4} stroke="currentColor" opacity=".12"/>)}
   {points.map((p,i)=><circle key={i} cx={8+(p.t-start)/Math.max(end-start,1)*(width-16)} cy={height-8-(p.v!-min)/Math.max(max-min,1)*(height-16)} r="2.3" fill="var(--chart-primary)"><title>{new Date(p.t).toLocaleString()}: {fmt(p.v)} {unit}</title></circle>)}
  </svg><p id="v2-chart-summary" className="small muted">Plot range {fmt(min)} to {fmt(max)} {unit}. {points.length} numeric observations. The retained observations table below provides the values and timestamps. Raw pages display only their retained observations.</p></div>;
}
function Value({r,stream}:{r:Row;stream:string}){
 if(r.event)return <span>{fmt(r.event.severity)} · {fmt(r.event.service)} · {fmt(r.event.message)}{r.event.count!=null?' ×'+fmt(r.event.count):''}</span>;
 if(stream==='traffic')return <span>Rx {fmt(r.bucket?r.rx_bytes:r.values?.rx_bytes_delta)} B · Tx {fmt(r.bucket?r.tx_bytes:r.values?.tx_bytes_delta)} B</span>;
 if(r.bucket)return <span>Mean {fmt(r.mean)} · min {fmt(r.min)} · max {fmt(r.max)} · {fmt(r.count)}/{fmt(r.sample_count)} valid</span>;
 return <span>{Object.entries(r.values??{}).map(([k,v])=>k.replaceAll('_',' ')+': '+fmt(v)).join(' · ')||statuses[r.status??0]||'No numeric values'}</span>;
}
function ObservationDetail({id,stream,row}:{id:string;stream:string;row:Row}){
 const q=useQuery(async signal=>await db!.schema('monitor_v2').rpc('observation_detail',{p_device:id,p_producer:row.producer_key,p_stream:stream,p_seq:row.seq}).abortSignal(signal),[id,stream,row.producer_key,row.seq]);
 return <QueryState {...q}><Suspense fallback={<p role="status">Loading collector view…</p>}><V2CollectorDetail stream={stream} detail={q.data} labels={metricLabels}/></Suspense></QueryState>;
}
// Deltas replace mutable aggregate buckets and append immutable raw
// identities. Only a complete cached range is eligible for deltas.
export function mergeHistory(base:Result,delta:Result,raw:boolean,limit:number):Result|null{
 if(base.reset_required||delta.reset_required||base.has_more||delta.has_more||base.retention_epoch!==delta.retention_epoch)return null;
 if(!/^\d+$/.test(base.revision)||!/^\d+$/.test(delta.revision)||BigInt(delta.revision)<BigInt(base.revision))return null;
 const key=(r:Row)=>raw?r.producer_key+':'+r.seq:r.bucket;
 const rows=new Map<string,Row>();
 for(const r of [...(base.rows??[]),...(delta.rows??[])]){
  if(raw?(r.producer_key==null||r.seq==null||!r.effective_at):!r.bucket)return null;
  rows.set(key(r)!,r);
 }
 const result=[...rows.values()].filter(r=>raw||!delta.retention_floor||Date.parse(r.bucket!)>=Date.parse(delta.retention_floor));
 if(result.length>limit)return null;
 result.sort((a,b)=>Date.parse(a.effective_at??a.bucket!)-Date.parse(b.effective_at??b.bucket!)||(raw?(BigInt(a.producer_key!)<BigInt(b.producer_key!)?-1:BigInt(a.producer_key!)>BigInt(b.producer_key!)?1:(a.seq??0)-(b.seq??0)):0));
 return {...delta,rows:result,cursor:null,has_more:false};
}
export default function V2History({id,events=false,refreshBucket=0}:{id:string;events?:boolean;refreshBucket?:number}){
 const [stream,setStream]=useState(events?'logs':'cpu'),[tier,setTier]=useState<Tier>('raw'),[offset,setOffset]=useState(0),[anchor,setAnchor]=useState(()=>new Date()),[page,setPage]=useState<{cursor:Cursor;revision:string;epoch:string}|null>(null),[reload,setReload]=useState(0),[opened,setOpened]=useState<string|null>(null);
 const range=historyRange(tier,anchor,offset);
 const cache=useRef<{key:string;result:Result}|null>(null);
 const scope=JSON.stringify([id,stream,tier,range.from,range.to,events]);
 const query=useQuery<Result>(async signal=>{
  const args={p_device:id,p_stream:stream,p_from:range.from,p_to:range.to};
  const limit=events?100:400;
  const raw=tier==='raw';
  const load=async(extra:Record<string,unknown>={})=>await (raw?db!.schema('monitor_v2').rpc('raw_history',{...args,p_limit:limit,...extra}):db!.schema('monitor_v2').rpc('rollup_history',{...args,p_resolution:tier,...extra})).abortSignal(signal);
  if(page){
   const r=await load({p_snapshot:page.revision,p_epoch:page.epoch,p_after_at:page.cursor.at,p_after_producer:page.cursor.producer,p_after_seq:page.cursor.seq});
   return {data:r.data as Result|null,error:r.error};
  }
  const previous=cache.current?.key===scope?cache.current.result:null;
  if(previous&&!previous.has_more&&!previous.reset_required){
   const r=await load({p_since:previous.revision,p_epoch:previous.retention_epoch});
   if(r.error)return {data:null,error:r.error};
   const merged=r.data?mergeHistory(previous,r.data as Result,raw,raw?limit:2160):null;
   if(merged&&!signal.aborted){cache.current={key:scope,result:merged};return {data:merged,error:null};}
  }
  if(signal.aborted)throw new Error('History request cancelled');
  const r=await load();
  if(!r.error&&r.data&&!signal.aborted)cache.current={key:scope,result:r.data as Result};
  return {data:r.data as Result|null,error:r.error};
 },[id,stream,tier,range.from,range.to,page?.cursor.at,page?.cursor.producer,page?.cursor.seq,page?.revision,page?.epoch],[reload,page?0:refreshBucket]);
 function reset(){cache.current=null;setPage(null);setOpened(null);setReload(v=>v+1);}
 function current(){setAnchor(new Date());setOffset(0);setPage(null);setOpened(null);setReload(v=>v+1);}
 const result=query.data;
 return <Card title={events?'System events':'Historical telemetry'} description={events?'Grouped log messages and critical events. Each page is bound to one committed snapshot.':'Choose a resolution and move across UTC calendar-aligned periods. Overlapping storage tiers are never summed together.'}>
  <div className="two-col">
   <label>{events?'Event stream':'Metric'} <select value={stream} onChange={e=>{setStream(e.target.value);if(!chartStreams.has(e.target.value)){setTier('raw');setOffset(0);}reset();}}>{(events?['logs','critical']:Object.keys(metricLabels)).map(s=><option key={s} value={s}>{metricLabels[s]??s}</option>)}</select></label>
   {!events&&chartStreams.has(stream)&&<label>Resolution <select value={tier} onChange={e=>{setTier(e.target.value as Tier);setOffset(0);reset();}}>{Object.entries(labels).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>}
  </div>
  {!events&&!chartStreams.has(stream)&&<p className="small muted">This collector retains full observations only; older summaries are not yet available for this family.</p>}
  <p>{new Date(range.from).toLocaleString()} → {new Date(range.to).toLocaleString()} (end exclusive)</p>
  <div role="group" aria-label="History range"><Button onClick={()=>{setOffset(v=>v-1);reset();}}>Earlier</Button><Button disabled={offset>=0} onClick={()=>{setOffset(v=>v+1);reset();}}>Later</Button><Button onClick={current}>Current window / refresh</Button></div>
  <QueryState {...query}>{result?.reset_required?<p role="alert">Retention changed. <Button onClick={reset}>Restart history page</Button></p>:<>
   {result?.range_truncated&&<p className="notice warn">Earlier buckets are outside this tier's retention horizon. Select a coarser tier.</p>}
   {!events&&chartStreams.has(stream)&&<Plot rows={result?.rows??[]} stream={stream} range={range}/>}
   {!result?.rows?.length?<p>No retained observations in this range.</p>:<div role="region" aria-label="History records table scroll area" tabIndex={0} style={{overflowX:'auto'}}><table><caption>Retained {events?'events':'observations'} in this page</caption><thead><tr><th scope="col">Observation time</th><th scope="col">{events?'Event':'Values'}</th></tr></thead><tbody>{result.rows.map((r,i)=><tr key={r.bucket??r.producer_key+':'+r.seq+':'+i}><td>{new Date(r.effective_at??r.bucket??'').toLocaleString()}{r.clock_quality===1?' (estimated)':''}{r.bucket_end&&<div className="small muted">to {new Date(r.bucket_end).toLocaleString()}</div>}</td><td><Value r={r} stream={stream}/>{!events&&tier==='raw'&&r.producer_key&&r.seq!==undefined&&<><div className="small muted">Policy {r.policy_revision??'—'} · {statuses[r.status??0]||'Unknown'}</div><Button aria-label={(opened===r.producer_key+':'+r.seq?'Hide observation detail: ':'View observation detail: ')+new Date(r.effective_at??'').toLocaleString()+' · record '+r.seq} aria-expanded={opened===r.producer_key+':'+r.seq} onClick={()=>setOpened(v=>v===r.producer_key+':'+r.seq?null:r.producer_key+':'+r.seq)}>{opened===r.producer_key+':'+r.seq?'Hide observation detail':'View observation detail'}</Button>{opened===r.producer_key+':'+r.seq&&<ObservationDetail id={id} stream={stream} row={r}/>}</>}</td></tr>)}</tbody></table></div>}
   <p className="small muted">{result?.rows?.length??0} records on this page · revision {result?.revision??'—'}</p>
   {result?.has_more&&result.cursor&&<Button onClick={()=>{setOpened(null);setPage({cursor:result.cursor!,revision:result.revision,epoch:result.retention_epoch});}}>Next records</Button>}
   {page&&<Button onClick={reset}>First records</Button>}
  </>}</QueryState>
 </Card>;
}
