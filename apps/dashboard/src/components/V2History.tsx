import type {SelectionOpen} from './V2SelectedHistory';
import {useDisplayTime,useDisplayZone} from '../lib/v2-timezone';
import {lazy,memo,Suspense,useEffect,useId,useMemo,useRef,useState} from 'react';
import {db} from '../lib/client';
import {useV2Query as useQuery} from '../lib/query';
import {Button,Card,Input,QueryState} from './ui/primitives';
import {downloadV2Export} from '../lib/v2-export';
import {actionError} from '../lib/async';
import {V2LogMessage} from './V2LogMessage';
import V2PlotFrame from './V2PlotFrame';
import {parseViewHash,viewHash,type ViewIntent,type ChartMetric} from '../lib/v2-view-intent';
import {HistoryCache,historyDeltaArgs,historyFence,mergeHistory,type HistoryResult as Result,type HistoryRow as Row,type HistoryCursor as Cursor} from '../lib/v2-history-cache';
export {mergeHistory} from '../lib/v2-history-cache';
import {utcInput,relativeHistoryRange,resolveHistoryRange,pastHistorySnapshot,utcFloor,utcShift,type HistoryTier as Tier,type HistoryRange,type ResolutionChoice} from '../lib/v2-history-range';
const V2FirmwareCompare=lazy(()=>import('./V2FirmwareCompare'));
const V2LogSearch=lazy(()=>import('./V2LogSearch'));
const V2CollectorDetail=lazy(()=>import('./V2CollectorDetail').then(m=>({default:m.V2CollectorDetail})));

const metricLabels:Record<string,string>={cpu:'CPU',memory:'Memory',temperature:'Temperature',traffic:'WAN traffic',pressure:'Memory pressure & softnet',connectivity:'Connectivity',wifi:'Wi-Fi',sqm:'SQM',cake_tins:'CAKE tins',process_cpu:'Process CPU',process_memory:'Process memory',conntrack:'Connection tracking',routing:'Routing',services:'Services',hardware:'Hardware',filesystem:'Filesystem',agent_health:'Agent health',structural:'Configuration and inventory'};
type RichDefinition={primary:{label:string;unit:string};secondary:{label:string;unit:string};description:string};
const richMetrics:Record<string,RichDefinition>={
 pressure:{primary:{label:'Memory PSI some avg10',unit:'%'},secondary:{label:'Memory PSI full avg10',unit:'%'},description:'Reported Linux 10-second pressure averages; the history mean averages observations, not stalled wall-time.'},
 connectivity:{primary:{label:'Successful IPv4 probe latency',unit:'ms'},secondary:{label:'Observed IPv4 reachability',unit:'%'},description:'Share of available probe outcomes that reported success, not measured Internet uptime. Latency uses successful reported values only.'},
 wifi:{primary:{label:'Weakest reported radio mean signal',unit:'dBm'},secondary:{label:'Highest reported channel busy interval',unit:'%'},description:'Extrema across reported radio measurements within each observation; not per-client history or exhaustive radio coverage.'},
 sqm:{primary:{label:'Highest reported CAKE tin peak delay',unit:'ms'},secondary:{label:'Highest reported CAKE tin average delay',unit:'ms'},description:'Maximum reported value across observed CAKE queues within each observation; not WAN latency or exhaustive queue coverage.'},
 conntrack:{primary:{label:'Tracked connections',unit:'connections'},secondary:{label:'Reported capacity utilization',unit:'%'},description:'Count and limit reported together; utilization can exceed 100% if the limit falls below existing connections.'}
};
const chartStreams=new Set(['cpu','memory','temperature','traffic',...Object.keys(richMetrics)]);
const statuses=['','Valid','Partial','Unavailable','Unsupported','Skipped'];
const labels:Record<Tier,string>={raw:'Full resolution',hour:'Hourly',day:'Daily',week:'Weekly',month:'Monthly',year:'Yearly'};
const spans={raw:1,hour:48,day:60,week:52,month:60,year:10};
export function historyRange(tier:Tier,now=new Date(),offset=0){
 const currentEnd=utcShift(utcFloor(now,tier),tier,1);
 const to=utcShift(currentEnd,tier,offset*spans[tier]);
 return {from:utcShift(to,tier,-spans[tier]).toISOString(),to:to.toISOString()};
}
export function historyScalar(r:Row,stream:string,metric:ChartMetric){
 const value=r.values;
 if(richMetrics[stream]){
  if(!r.bucket||metric==='weighted')return null;
  const v=metric==='secondary'?r.secondary_mean:r.mean;
  return typeof v==='number'&&Number.isFinite(v)?v:null;
 }
 if(r.bucket){
  if(stream==='traffic'){const x=metric==='secondary'?r.tx_bytes:r.rx_bytes;return x==null?null:Number(x);}
  return metric==='weighted'?r.cpu_interval_mean??null:metric==='secondary'?r.secondary_mean??null:r.mean??null;
 }
 if(stream==='cpu'){const x=metric==='secondary'?value?.load1:value?.cpu_pct;return typeof x==='number'?x:null;}
 if(stream==='memory'){
  const available=value?.mem_available_kb,total=value?.mem_total_kb;
  if(metric==='secondary')return typeof available==='number'&&typeof total==='number'&&total>0&&available>=0&&available<=total?100*(1-available/total):null;
  return typeof available==='number'?available:null;
 }
 if(stream==='temperature')return typeof value?.temp_c==='number'?value.temp_c:null;
 if(stream!=='traffic')return null;
 const x=metric==='secondary'?value?.tx_bytes_delta:value?.rx_bytes_delta;return typeof x==='string'?Number(x):null;
}
export function historyDisplayValue(r:Row,stream:string,metric:ChartMetric):string{
 if(stream==='traffic'){
  const exact=r.bucket?(metric==='secondary'?r.tx_bytes:r.rx_bytes):(metric==='secondary'?r.values?.tx_bytes_delta:r.values?.rx_bytes_delta);
  return typeof exact==='string'?exact:'—';
 }
 return fmt(historyScalar(r,stream,metric));
}
const fmt=(v:unknown)=>v==null?'—':typeof v==='number'?(v!==0&&Math.abs(v)<0.005?v.toString():v.toLocaleString(undefined,{maximumFractionDigits:2})):String(v);
// Same producer and policy revision only; compare monotonic source times.
 // Missing records can lengthen these gaps; do not infer exact attempted slots.
export function observedSpacing(rows:readonly Row[]){
 const groups=new Map<string,Set<number>>();
 for(const r of rows){
  if(!r.producer_key||!Number.isSafeInteger(r.policy_revision)||!Number.isSafeInteger(r.source_ms)||r.source_ms!<0||!(r.status===1||r.status===2))continue;
  const key=r.producer_key+':'+r.policy_revision;
  const times=groups.get(key)??new Set<number>();times.add(r.source_ms!);groups.set(key,times);
 }
 const gaps:number[]=[];
 for(const times of groups.values()){
  const sorted=[...times].sort((a,b)=>a-b);
  for(let i=1;i<sorted.length;i++)gaps.push((sorted[i]-sorted[i-1])/1000);
 }
 if(!gaps.length)return null;
 gaps.sort((a,b)=>a-b);
 const middle=Math.floor(gaps.length/2);
 return {pairs:gaps.length,min:gaps[0],max:gaps[gaps.length-1],median:gaps.length%2?gaps[middle]:(gaps[middle-1]+gaps[middle])/2};
}
function CadenceObservation({rows}:{rows:Row[]}){
 const spacing=useMemo(()=>observedSpacing(rows),[rows]);
 return <p className="small muted">{spacing?<>Retained valid/partial observation spacing: median {fmt(spacing.median)} s (min {fmt(spacing.min)} s, max {fmt(spacing.max)} s; {spacing.pairs} comparable gaps).</>:'Observed collection spacing not established on this page.'} Within each producer and policy revision only; missed or omitted records may lengthen gaps. This is not measured upload cadence or proof of complete coverage.</p>;
}
type Viewport={start:number;end:number};
const fullViewport:Viewport={start:0,end:1};
export function stepViewport(view:Viewport,action:'in'|'out'|'left'|'right'|'reset'):Viewport{
 if(action==='reset')return fullViewport;
 const span=view.end-view.start;
 const width=action==='in'?Math.max(1/16,span/2):action==='out'?Math.min(1,span*2):span;
 const center=(view.start+view.end)/2+(action==='left'?-span/2:action==='right'?span/2:0);
 const start=Math.max(0,Math.min(1-width,center-width/2));
 return {start,end:start+width};
}
// Padding is a display-domain choice, not an alteration of observations.
// Only known measure contracts bound a degenerate range; keep observed
// outliers and signed quantities visible at their original coordinates.
export function historyPlotDomain(stream:string,metric:ChartMetric,actualMin:number,actualMax:number){
 const fixedPercent=(stream==='cpu'&&metric!=='secondary')||(stream==='memory'&&metric==='secondary');
 if(fixedPercent)return {low:Math.min(0,actualMin),high:Math.max(100,actualMax)};
 if(!richMetrics[stream]){
  const low=Math.min(actualMin,0),high=Math.max(actualMax,0);
  return {low,high:high===low?low+1:high};
 }
 if(actualMin!==actualMax)return {low:actualMin,high:actualMax};
 const boundedPercent=stream==='pressure'||(stream==='wifi'||stream==='connectivity')&&metric==='secondary';
 const nonnegative=stream==='pressure'||stream==='connectivity'||stream==='sqm'||stream==='conntrack'||stream==='wifi'&&metric==='secondary';
 const value=actualMin;
 return {
  low:nonnegative&&value>=0?Math.max(0,value-1):value-1,
  high:boundedPercent&&value>=0&&value<=100?Math.min(100,value+1):value+1
 };
}
function Plot({rows,stream,range,metric,tier}:{rows:Row[];stream:string;range:{from:string;to:string};metric:ChartMetric;tier:Tier}){
 const when=useDisplayTime(),zone=useDisplayZone();
 const [viewport,setViewport]=useState(fullViewport);
 const [selectedIdentity,setSelectedIdentity]=useState<string|null>(null);
 const all=useMemo(()=>rows.filter(r=>r.bucket||r.status===1||r.status===2).map(r=>({end:r.bucket_end,identity:r.bucket?'bucket:'+r.bucket:'observation:'+r.producer_key+':'+r.seq,t:Date.parse(r.effective_at??r.bucket??''),v:historyScalar(r,stream,metric),exact:historyDisplayValue(r,stream,metric)})).filter(p=>Number.isFinite(p.t)&&p.v!==null&&Number.isFinite(p.v)),[rows,stream,metric]);
 const start=Date.parse(range.from),end=Date.parse(range.to),duration=end-start;
 const from=start+duration*viewport.start,to=start+duration*viewport.end;
 const points=useMemo(()=>all.filter(p=>p.t<to&&(p.t>=from||(tier!=='raw'&&!!p.end&&Date.parse(p.end)>from))).sort((a,b)=>a.t-b.t),[all,from,to,tier]);
 const matched=points.findIndex(p=>p.identity===selectedIdentity);
 const index=matched<0?points.length-1:matched,selected=points[index];
 const selectionMissing=selectedIdentity!==null&&matched<0;
 const groups=new Map<string,typeof points>();
 for(const p of points){const k=JSON.stringify([p.t,p.v,p.end??null]);const g=groups.get(k);if(g)g.push(p);else groups.set(k,[p]);}
 const grouped=[...groups.values()].sort((a,b)=>Number(a.includes(selected))-Number(b.includes(selected)));
 const coincident=selected?grouped.find(g=>g.includes(selected))?.length??1:0;
 const rich=richMetrics[stream];
 const definition=rich?.[metric==='secondary'?'secondary':'primary'];
 const unit=definition?.unit??(stream==='cpu'?(metric==='secondary'?'load average':'%'):stream==='memory'?(metric==='secondary'?'%':'KiB'):stream==='temperature'?'°C':metric==='secondary'?'upload bytes':'download bytes');
 if(!all.length)return <p>{rows.length?rows.length+' retained records, no numeric observations for this measure.':'No retained observations in this page.'} Missing values are not zero.</p>;
 const actualMax=points.length?Math.max(...points.map(p=>p.v!)):0,actualMin=points.length?Math.min(...points.map(p=>p.v!)):0;
 const boundedPercent=(stream==='cpu'&&metric!=='secondary')||(stream==='memory'&&metric==='secondary');
 const {low,high}=historyPlotDomain(stream,metric,actualMin,actualMax);
 const measure=definition?.label??(stream==='cpu'?(metric==='weighted'?'Interval-weighted CPU utilization':metric==='secondary'?'One-minute load average':tier==='raw'?'Observed CPU utilization':'CPU sample mean'):stream==='memory'?(metric==='secondary'?'Used memory share':'Available memory'):stream==='traffic'?(metric==='secondary'?'Recorded upload bytes':'Recorded download bytes'):metricLabels[stream]);
 const tickFormat=new Intl.DateTimeFormat('en-GB',{timeZone:zone,month:'short',day:'numeric',...(to-from<=3*86400000?{hour:'2-digit',minute:'2-digit',...(to-from<240000?{second:'2-digit' as const}:{}),hourCycle:'h23'}:{year:'numeric'})});
 const controls=[['in','Zoom in',viewport.end-viewport.start<=1/16],['out','Zoom out',viewport.start===0&&viewport.end===1],['left','Pan earlier',viewport.start===0],['right','Pan later',viewport.end===1],['reset','Reset chart zoom',viewport.start===0&&viewport.end===1]] as const;
 return <section className="analytics-instrument stack" aria-label="Historical chart and inspection"><div className="analytics-heading"><div><h3>{measure} · {labels[tier]}</h3><p className="small muted">{unit} · reported numeric measurements only (missing values are not zero){stream==='traffic'?' · recorded volume per '+(tier==='raw'?'reported interval':'full UTC bucket')+'. Unequal durations do not establish different rates; approximate chart, exact bytes below':''}</p></div><span className="analytics-count">{points.length} / {all.length} numeric points visible</span></div>
  <details className="analytics-view-controls"><summary>Chart view controls</summary><div className="analytics-toolbar" role="group" aria-label="Chart viewport">{controls.map(([action,label,disabled])=><Button key={action} disabled={disabled} onClick={()=>{setViewport(v=>stepViewport(v,action));}}>{label}</Button>)}</div></details>
  <p className="small muted" role="status">Chart viewport: {when(from)} → {when(to)} (end exclusive). Zoom and pan change only this plot, not the loaded page, table or export.</p>
  {points.length?<><V2PlotFrame label={'Historical '+measure+' · '+labels[tier]+' scatter chart'} summaryId="v2-chart-summary" xMin={from} xMax={to} yMin={low} yMax={high} xLabel={v=>tickFormat.format(v)} yUnit={unit} integer={stream==='traffic'} byteAxis={stream==='traffic'} compact={points.length<=2}>
   {({x,y})=>grouped.map(group=>{
    const active=group.includes(selected),p=active?selected:group[0],color=stream==='traffic'&&metric==='secondary'?'var(--chart-secondary)':'var(--chart-primary)',px=x(Math.max(from,p.t)),py=y(p.v!);
    const bucketEnd=tier!=='raw'&&p.end?Date.parse(p.end):NaN;
    const endX=Number.isFinite(bucketEnd)&&bucketEnd>p.t?x(Math.min(to,bucketEnd)):px;
    const select=()=>setSelectedIdentity(group[(group.indexOf(p)+Number(active))%group.length].identity);
    return <g key={group[0].identity} data-observation-group={group.length} onClick={select}>
     <title>{when(p.t)}: {p.exact} {unit} · {p.identity}{group.length>1?' · '+group.length+' overlapping records':''}</title>
     {endX>px?<><line x1={px} x2={endX} y1={py} y2={py} stroke="transparent" strokeWidth="16"/><line x1={px} x2={endX} y1={py} y2={py} stroke={color} strokeWidth={active?4:2}/>{active&&<circle cx={px} cy={py} r="5" fill="none" stroke="currentColor"/>}</>:<><circle cx={px} cy={py} r="9" fill="transparent"/><circle cx={px} cy={py} r={active?5:3} fill={color} stroke={active?'currentColor':'none'} strokeWidth={active?1.5:0}/></>}
     {group.length>1&&<circle cx={px} cy={py} r="7" fill="none" stroke={color} strokeDasharray="2 2" pointerEvents="none"/>}
    </g>;
   })}
  </V2PlotFrame>
  {selectionMissing&&<p className="small muted">Previously selected observation is outside this viewport or no longer in the loaded page. Showing the last visible observation.</p>}
  {selected&&<section className="monitor-point-inspector" aria-label="Selected chart observation"><div><span className="small muted">Observation {index+1} of {points.length}</span><strong>{selected.exact} {unit}</strong><time dateTime={new Date(selected.t).toISOString()}>{when(selected.t)}</time><span className="small muted">{selected.identity.startsWith('bucket:')?<>Full bucket{selected.end?' ends '+when(selected.end)+' (exclusive) · '+((Date.parse(selected.end)-selected.t)/86400000).toLocaleString()+' elapsed days':''}</>:'Producer / record: '+selected.identity.replace('observation:','').replace(':',' / ')}</span></div>
   {coincident>1&&<p className="small muted">{coincident} records share plotted coordinates, not necessarily identical exact values. Select the mark again or step through each record below.</p>}
   {points.length>1&&<div className="analytics-toolbar" role="group" aria-label="Step through observations"><Button disabled={index===0} onClick={()=>setSelectedIdentity(points[index-1].identity)}>Previous observation</Button><Button disabled={index===points.length-1} onClick={()=>setSelectedIdentity(points[index+1].identity)}>Next observation</Button></div>}
   {points.length>1&&<label>Inspect observation <input className="monitor-observation-slider" type="range" min={0} max={points.length-1} step={1} value={index} aria-valuetext={'Observation '+(index+1)+' of '+points.length+' · '+when(selected.t)+': '+selected.exact+' '+unit} onChange={e=>setSelectedIdentity(points[e.currentTarget.valueAsNumber]?.identity??null)}/></label>}
   <p className="small muted">Inspect only the loaded numeric observations. The table preserves the full retained records.</p>
  </section>}
  <p id="v2-chart-summary" className="small muted">{stream==='traffic'?<>Exact recorded range {points.reduce((a,p)=>BigInt(p.exact)<BigInt(a)?p.exact:a,points[0].exact)} to {points.reduce((a,p)=>BigInt(p.exact)>BigInt(a)?p.exact:a,points[0].exact)} B; approximate linear plot, coincident marks may overlap.</>:<>Plot range {fmt(actualMin)} to {fmt(actualMax)} {unit}.{boundedPercent?' Percentage scale includes 0–100%.':''}</>} {points.length} numeric observations. {points.length===1?'Single observation; no continuity inferred. ':''}The retained observations table below provides the values and timestamps. {tier==='raw'?'Raw points are isolated observations.':'Horizontal segments show full bucket boundaries clipped to this viewport, not continuous measurements.'}</p></>:<div><p>No numeric observations in this chart viewport. The loaded records remain unchanged.</p><Button onClick={()=>setViewport(fullViewport)}>Reset view to loaded range</Button></div>}</section>;
}
const severityNames=['Emergency','Alert','Critical','Error','Warning','Notice','Info','Debug'];
// The stored status describes the observation, not the cause of each missing field.
export function historyMissingReason(r:Row,count?:number){
 if(r.bucket)return count===0?'No numeric observations':'Not reported (reason unknown)';
 if(r.status===4)return 'Not reported (observation unsupported)';
 if(r.status===5)return 'Not reported (observation skipped)';
 if(r.status===3)return 'Not reported (observation unavailable)';
 if(r.status===2)return 'Not reported (partial observation; reason unknown)';
 return 'Not reported (reason unknown)';
}
const coreHistoryFields:Record<string,string[]>={cpu:['cpu_pct','load1'],memory:['mem_total_kb','mem_available_kb'],temperature:['temp_c']};
function Value({r,stream}:{r:Row;stream:string}){
 if(r.event)return <div className="product-log-entry"><div className="product-log-meta"><span data-severity={r.event.severity}>{typeof r.event.severity==='number'?severityNames[r.event.severity]??fmt(r.event.severity):fmt(r.event.severity)}</span><span>{fmt(r.event.service)}</span>{r.event.count!=null&&<span>{fmt(r.event.count)} grouped occurrence{r.event.count===1?'':'s'}</span>}</div><V2LogMessage key={String(r.event.message)} message={r.event.message}/></div>;
 if(stream==='traffic')return <div className="analytics-history-values">{(['rx','tx'] as const).map(direction=>{const value=r.bucket?(direction==='rx'?r.rx_bytes:r.tx_bytes):r.values?.[direction+'_bytes_delta'];return <span key={direction}>{direction==='rx'?'Download':'Upload'} {value==null?<span className="small muted">{historyMissingReason(r,direction==='rx'?r.rx_count:r.tx_count)}</span>:<span className="analytics-exact-token">{fmt(value)} B</span>}</span>;})}{r.bucket&&<p className="small muted">Rx {fmt(r.rx_count)} · Tx {fmt(r.tx_count)} reported intervals; Rx {fmt(r.rx_reported_interval_ms)} ms · Tx {fmt(r.tx_reported_interval_ms)} ms summed intervals (not wall coverage).</p>}</div>;
 const rich=richMetrics[stream];
 if(rich&&r.bucket)return <div className="stack">{(['primary','secondary'] as const).map(k=>{
  const spec=rich[k],value=historyScalar(r,stream,k);
  const count=k==='primary'?r.count:r.secondary_count;
  const lo=k==='primary'?r.min:r.secondary_min,hi=k==='primary'?r.max:r.secondary_max;
  return <div key={k}><strong>{spec.label}</strong>: {value===null?historyMissingReason(r,count):'Mean '+fmt(value)+' '+spec.unit}
   <div className="small muted">{value!==null&&<>Min {fmt(lo)} · max {fmt(hi)} {spec.unit} · </>}{fmt(count)} / {fmt(r.sample_count)} accepted observations with numeric value</div></div>;
 })}<div className="small muted">{fmt(r.valid_status_count)} / {fmt(r.sample_count)} observations marked valid (partial may report individual fields).</div></div>;
 if(r.bucket)return <div>{r.mean==null?historyMissingReason(r,r.count):<>Mean {fmt(r.mean)} · min {fmt(r.min)} · max {fmt(r.max)}</>} · {fmt(r.count)}/{fmt(r.sample_count)} numeric values
 {stream==='cpu'&&<p className="small muted">Interval-weighted CPU: {r.cpu_interval_mean==null?(r.cpu_window_ms===0?'No numeric CPU windows':historyMissingReason(r)) : fmt(r.cpu_interval_mean)+' %'} · {fmt(r.cpu_window_ms)} ms summed windows. Load 1 mean: {r.secondary_mean==null?historyMissingReason(r,r.secondary_count):fmt(r.secondary_mean)} ({fmt(r.secondary_count)} numeric values).</p>}
 {stream==='memory'&&<p className="small muted">Used-memory sample mean: {r.secondary_mean==null?historyMissingReason(r,r.secondary_count):fmt(r.secondary_mean)+' %'} ({fmt(r.secondary_count)} numeric values).</p>}
 {r.valid_status_count!==undefined&&<p className="small muted">{r.valid_status_count}/{fmt(r.sample_count)} observations marked valid; partial observations may contain values.</p>}</div>;
 const fields=[...new Set([...(coreHistoryFields[stream]??[]),...Object.keys(r.values??{})])];
 return <span>{fields.map(k=>k.replaceAll('_',' ')+': '+(r.values?.[k]==null?historyMissingReason(r):fmt(r.values[k]))).join(' · ')||statuses[r.status??0]||'No numeric values'}</span>;
}
function ObservationDetail({id,stream,row,onSelectedHistory}:{id:string;stream:string;row:Row;onSelectedHistory?:SelectionOpen}){
 const displayZone=useDisplayZone();
 const [exportError,setExportError]=useState('');
 const q=useQuery(async signal=>await db!.schema('monitor_v2').rpc('observation_detail',{p_device:id,p_producer:row.producer_key,p_stream:stream,p_seq:row.seq}).abortSignal(signal),[id,stream,row.producer_key,row.seq]);
 return <QueryState {...q}><Suspense fallback={<p role="status">Loading collector view…</p>}><V2CollectorDetail stream={stream} detail={q.data} labels={metricLabels} onSelectedHistory={onSelectedHistory}/></Suspense>
 {q.data!=null&&!q.refreshError&&!q.refreshing&&(['json','csv'] as const).map(format=><Button key={format} onClick={()=>{try{downloadV2Export({device:id,kind:stream+'-detail',timezone:'UTC',metadata:{display_timezone:displayZone,producer_key:row.producer_key,seq:row.seq,effective_at:row.effective_at,clock_quality:row.clock_quality,status:row.status}},[{...row,detail:q.data}],format);setExportError('');}catch(e){setExportError(actionError(e));}}}>Export selected detail {format.toUpperCase()}</Button>)}{exportError&&<p role="alert">{exportError}</p>}</QueryState>;
}
const HistoryTable=memo(function HistoryTable({rows,id,stream,events,tier,opened,setOpened,onSelectedHistory,refreshing=false}:{rows:Row[];id:string;stream:string;events:boolean;tier:Tier;opened:string|null;setOpened:React.Dispatch<React.SetStateAction<string|null>>;onSelectedHistory?:SelectionOpen;refreshing?:boolean}){
 const when=useDisplayTime(),detailId=useId();
 const origin=useRef<HTMLButtonElement|null>(null),heading=useRef<HTMLHeadingElement|null>(null),focusRequested=useRef(false);
 const selected=opened&&rows.find(r=>r.producer_key+':'+r.seq===opened);
 useEffect(()=>{if(selected&&focusRequested.current){focusRequested.current=false;heading.current?.focus();}},[selected]);
 function close(){setOpened(null);origin.current?.focus();}

 return !rows.length?<p>No retained observations in this range.</p>:<><div className={events?"product-log-table":"analytics-table analytics-history-records"} role="region" aria-label="History records table scroll area" tabIndex={0} style={{overflowX:'auto'}}><table role="table"><caption>Retained {events?'events':'observations'} in this page · {rows.length} {rows.length===1?'record':'records'} · {labels[tier]}</caption><thead role="rowgroup"><tr role="row"><th scope="col" role="columnheader">{tier==='raw'?'Observation time':'Bucket interval (end exclusive)'}</th><th scope="col" role="columnheader">{events?'Event':'Values'}</th></tr></thead><tbody role="rowgroup">{rows.map((r,i)=><tr role="row" key={r.bucket??r.producer_key+':'+r.seq+':'+i} data-inspected={opened===r.producer_key+':'+r.seq||undefined}><td role="cell"><time dateTime={r.effective_at??r.bucket}>{when(r.effective_at??r.bucket??'')}</time>{r.clock_quality===1?' (estimated)':''}{r.bucket_end&&<div className="small muted">to {when(r.bucket_end)}</div>}</td><td role="cell"><Value r={r} stream={stream}/>{!events&&tier==='raw'&&r.producer_key&&r.seq!==undefined&&<><div className="small muted">Producer {r.producer_key} · record {r.seq} · Policy {r.policy_revision??'—'} · {statuses[r.status??0]||'Unknown'}</div><Button disabled={refreshing} aria-label={(opened===r.producer_key+':'+r.seq?'Hide detail: ':'View detail: ')+when(r.effective_at??'')+' · producer '+r.producer_key+' · record '+r.seq+' · observation '+(i+1)+' of '+rows.length} aria-expanded={opened===r.producer_key+':'+r.seq} aria-controls={opened===r.producer_key+':'+r.seq?detailId:undefined} onClick={e=>{if(opened===r.producer_key+':'+r.seq){setOpened(null);return;}origin.current=e.currentTarget;focusRequested.current=true;setOpened(r.producer_key+':'+r.seq);}}>{opened===r.producer_key+':'+r.seq?'Hide detail':'View detail'}</Button></>}</td></tr>)}</tbody></table></div>{selected&&<section id={detailId} className="analytics-instrument analytics-record-inspector" aria-labelledby={detailId+'-heading'}><div className="analytics-heading"><h3 id={detailId+'-heading'} ref={heading} tabIndex={-1}>Selected observation detail</h3><Button onClick={close}>Close selected detail</Button></div><p>Producer {selected.producer_key} · record {selected.seq} · {when(selected.effective_at??'')}</p><ObservationDetail key={opened} id={id} stream={stream} row={selected} onSelectedHistory={onSelectedHistory}/></section>}</>;
});
const EMPTY_ROWS:Row[]=[];
export default function V2History({id,events=false,refreshBucket=0,manualRefreshBucket=0,ownerId='',initial,onBookmark,onSelectedHistory}:{id:string;events?:boolean;refreshBucket?:number;manualRefreshBucket?:number;ownerId?:string;initial?:ViewIntent;onBookmark?:(view:ViewIntent)=>void;onSelectedHistory?:SelectionOpen}){
 const when=useDisplayTime(),displayZone=useDisplayZone();
 const [searchMode,setSearchMode]=useState(false),[compareMode,setCompareMode]=useState(!!initial?.compare);
 const [seed]=useState(()=>initial?.range?resolveHistoryRange(initial.range,initial.tier??'auto',new Date(),!events&&chartStreams.has(initial.stream??'cpu'),events):null);
 const [bookmarkStatus,setBookmarkStatus]=useState('');
 const [chartMetric,setChartMetric]=useState<ChartMetric>(initial?.chartMetric??'primary'),[exportError,setExportError]=useState('');
 const [stream,setStream]=useState(initial?.stream??(events?'logs':'cpu')),[tier,setTier]=useState<Tier>(seed?.tier??'raw'),[offset,setOffset]=useState(0),[anchor,setAnchor]=useState(()=>new Date()),[page,setPage]=useState<{cursor:Cursor;revision:string;epoch:string;generation?:string}|null>(null),[reload,setReload]=useState(0),[opened,setOpened]=useState<string|null>(null);
 const [rangeMode,setRangeMode]=useState(seed?'custom':'window'),[requested,setRequested]=useState<HistoryRange|null>(seed?initial!.range!:null),[explicit,setExplicit]=useState<HistoryRange|null>(seed?.range??null);
 const [choice,setChoice]=useState<ResolutionChoice>(seed?initial!.tier??'auto':'raw'),[draft,setDraft]=useState({from:seed?initial!.range!.from.slice(0,16):'',to:seed?initial!.range!.to.slice(0,16):''}),[rangeError,setRangeError]=useState('');
 const [resume,setResume]=useState(0);
 const [draftChoice,setDraftChoice]=useState<ResolutionChoice>(choice);
 const [selectionNotice,setSelectionNotice]=useState('');
 const range=explicit??historyRange(tier,anchor,offset);
 const past=pastHistorySnapshot(range);
 useEffect(()=>{
  if(!past)return;
  const visible=()=>{if(document.visibilityState==='visible')setResume(v=>v+1);};
  document.addEventListener('visibilitychange',visible);
  return ()=>document.removeEventListener('visibilitychange',visible);
 },[past]);
 const [cache]=useState(()=>new HistoryCache());
 const [invalidated,setInvalidated]=useState<{scope:string;fence:string;revision:string}|null>(null);
 const scope=JSON.stringify([ownerId,id,stream,tier,range.from,range.to,events]);
 const query=useQuery<Result>(async signal=>{
  if(events&&searchMode||!events&&compareMode)return {data:null,error:null};
  const args={p_device:id,p_stream:stream,p_from:range.from,p_to:range.to};
  const limit=events?100:400;
  const raw=tier==='raw';
  const load=async(extra:Record<string,unknown>={})=>await (raw?db!.schema('monitor_v2').rpc('raw_history',{...args,p_limit:limit,...extra}):db!.schema('monitor_v2').rpc('rollup_history',{...args,p_resolution:tier,...extra})).abortSignal(signal);
  if(page){
   const r=await load({p_snapshot:page.revision,p_epoch:page.epoch,p_after_at:page.cursor.at,p_after_producer:page.cursor.producer,p_after_seq:page.cursor.seq,...(page.generation!==undefined?{p_generation:page.generation}:{})});
   if(!signal.aborted&&(r.error||(r.data as Result|null)?.reset_required))cache.clear();
   return {data:r.data as Result|null,error:r.error};
  }
  const previous=cache.get(scope);
  if(previous&&!previous.has_more&&!previous.reset_required){
   const r=await load(historyDeltaArgs(previous,raw));
   if(signal.aborted)throw new Error('History request cancelled');
   if(r.error){cache.clear();return {data:null,error:r.error};}
   const merged=r.data?mergeHistory(previous,r.data as Result,raw,raw?limit:2160):null;
   if(merged){cache.put(scope,merged);return {data:merged,error:null};}
   if(r.data&&((r.data as Result).reset_required||historyFence(r.data as Result)!==historyFence(previous))){
    cache.clear();
    setInvalidated({scope,fence:historyFence(previous),revision:previous.revision});setOpened(null);
   }else cache.delete(scope);
  }
  if(signal.aborted)throw new Error('History request cancelled');
  const r=await load();
  if(!signal.aborted){if(!r.error&&r.data)cache.put(scope,r.data as Result);else cache.clear();}
  return {data:r.data as Result|null,error:r.error};
 },[ownerId,id,stream,tier,range.from,range.to,page?.cursor.at,page?.cursor.producer,page?.cursor.seq,page?.revision,page?.epoch,page?.generation,searchMode,compareMode],[reload,manualRefreshBucket,resume,page||searchMode||compareMode||past?0:refreshBucket],!page&&!searchMode&&!compareMode);
 function reset(){setSelectionNotice('');setPage(null);setOpened(null);setExportError('');setBookmarkStatus('');setReload(v=>v+1);}
 function refreshRange(){setExportError('');setBookmarkStatus('');setReload(v=>v+1);}
 function current(){cache.delete(scope);setAnchor(new Date());setOffset(0);setRangeMode('window');setRequested(null);setExplicit(null);setChoice(tier);setRangeError('');reset();}
 function applyRange(next:HistoryRange,preference:ResolutionChoice,mode:string,metric=stream){
  const resolved=resolveHistoryRange(next,preference,new Date(),!events&&chartStreams.has(metric),events);
  if(!resolved){setRangeError(events?'Choose a positive UTC range of at most seven days.':'Choose a positive supported UTC range (raw: up to three days; rollups: at most 2,160 aligned buckets and twelve years).');return false;}
  setRangeError('');setRequested(next);setExplicit(resolved.range);setTier(resolved.tier);setChoice(preference);setDraftChoice(preference);setDraft({from:next.from.slice(0,16),to:next.to.slice(0,16)});setRangeMode(mode);setOffset(0);if(metric!==stream||chartMetric==='weighted'&&resolved.tier==='raw')setChartMetric('primary');reset();return true;
 }
 function chooseRange(mode:string){
  if(mode==='window'){setRangeMode(mode);setRequested(null);setExplicit(null);setChoice(tier);setRangeError('');setOffset(0);reset();return;}
  if(mode==='custom'){const base=requested??range;setDraftChoice(choice);setDraft({from:base.from.slice(0,16),to:base.to.slice(0,16)});setRangeMode(mode);setRangeError('');return;}
  applyRange(relativeHistoryRange(Number(mode),new Date()),'auto',mode);
 }
 function changeResolution(next:ResolutionChoice){
  if(rangeMode==='custom'){setDraftChoice(next);setRangeError('');return;}
  if(requested){applyRange(requested,next,rangeMode);return;}
  if(next==='auto'){applyRange(range,next,'custom');setDraft({from:range.from.slice(0,16),to:range.to.slice(0,16)});return;}
  setChoice(next);setTier(next);if(chartMetric==='weighted'&&next==='raw')setChartMetric('primary');setOffset(0);setRangeError('');reset();
 }
 function changeStream(next:string){
  setStream(next);setChartMetric('primary');
  if(requested){
   if(applyRange(requested,chartStreams.has(next)&&!events?choice:'raw',rangeMode,next))return;
   setRequested(null);setExplicit(null);setRangeMode('window');setRangeError('This collector cannot use the previous range. Showing a bounded raw window.');
  }
  if(!chartStreams.has(next)||events){setTier('raw');setChoice('raw');setOffset(0);}
  reset();
 }
 const invalid=!!query.data&&invalidated?.scope===scope&&invalidated.fence===historyFence(query.data)&&invalidated.revision===query.data.revision;
 const result=invalid?null:query.data;
 useEffect(()=>{if(opened&&query.isCurrent&&!query.refreshing&&result&&!result.rows?.some(r=>r.producer_key+':'+r.seq===opened)){setOpened(null);setSelectionNotice('Previously opened observation is not present in the refreshed page.');}},[opened,query.isCurrent,query.refreshing,result]);
 return <Card className={events?undefined:"analytics-history"} title={events?'System events':'Historical telemetry'} description={events?'Grouped log messages and critical events. Each page is bound to one committed snapshot.':'Choose a resolution and move across UTC calendar-aligned periods. Overlapping storage tiers are never summed together.'}>
  {!events&&<Button aria-pressed={compareMode} onClick={()=>{setCompareMode(v=>!v);reset();}}>{compareMode?'Browse telemetry history':'Compare firmware boots'}</Button>}
  {!events&&compareMode?<Suspense fallback={<p role="status">Loading firmware comparison…</p>}><V2FirmwareCompare key={id} id={id}/></Suspense>:<>
  <div className="monitor-filter-grid analytics-filters">
   <label>{events?'Event stream':'Metric'} <select aria-label={events?'Event stream':'Metric'} value={stream} onChange={e=>changeStream(e.target.value)}>{(events?['logs','critical']:Object.keys(metricLabels)).map(s=><option key={s} value={s}>{events?(s==='logs'?'Logs':'Critical events'):metricLabels[s]??s}</option>)}</select></label>
   {!events&&chartStreams.has(stream)&&<label>Resolution <select aria-label="Resolution" value={rangeMode==='custom'?draftChoice:choice} onChange={e=>changeResolution(e.target.value as ResolutionChoice)}><option value="auto">Automatic (retention-aware)</option>{Object.entries(labels).map(([v,l])=><option key={v} value={v}>{l}</option>)}</select></label>}
   {!events&&(['cpu','memory','traffic'].includes(stream)||!!richMetrics[stream]&&tier!=='raw')&&<label>Chart metric <select value={chartMetric} onChange={e=>setChartMetric(e.target.value as ChartMetric)}>
    <option value="primary">{richMetrics[stream]?.primary.label??(stream==='cpu'?(tier==='raw'?'CPU utilization':'CPU sample mean'):stream==='memory'?'Available memory':'Download bytes')}</option>
    <option value="secondary">{richMetrics[stream]?.secondary.label??(stream==='cpu'?'Load average (1 min)':stream==='memory'?'Used memory (%)':'Upload bytes')}</option>
    {stream==='cpu'&&tier!=='raw'&&<option value="weighted">Interval-weighted CPU</option>}
   </select></label>}
  </div>
  {!events&&tier!=='raw'&&richMetrics[stream]&&<p className="small muted analytics-selected-measure">Selected measure: {richMetrics[stream][chartMetric==='secondary'?'secondary':'primary'].label} ({richMetrics[stream][chartMetric==='secondary'?'secondary':'primary'].unit})</p>}
  {!events&&richMetrics[stream]&&<p className="small muted">{richMetrics[stream].description} Raw details remain available on demand. Summaries begin when aggregation was enabled. Counts describe accepted observations, not scheduled slots.</p>}
  {!events&&tier==='raw'&&!!richMetrics[stream]&&<p className="small muted" role="note">Full-resolution {metricLabels[stream].toLowerCase()} history retains observation status and inspectable source detail, but does not return chart-ready scalar values. Open an observation to inspect reported measurements, or choose Hourly or a coarser resolution for derived charts when measurements are retained. No raw chart does not establish zero or unavailable source measurements.</p>}
  {!events&&!chartStreams.has(stream)&&<p className="small muted">This collector retains full observations only; older summaries are not yet available for this family.</p>}
  <div className="analytics-history-context"><label>History period <select aria-label="History period" value={rangeMode} onChange={e=>chooseRange(e.target.value)}>
   <option value="window">Browse aligned time windows</option><option value="1">Last hour</option><option value="24">Last 24 hours</option><option value="72">Last 3 days</option>
   {(events||chartStreams.has(stream))&&<option value="168">Last 7 days</option>}
   {!events&&chartStreams.has(stream)&&<><option value="720">Last 30 days</option><option value="2160">Last 90 days</option><option value="8760">Last 365 days</option></>}
   <option value="custom">Custom UTC range</option></select></label></div>
  {rangeMode==='custom'&&<form className="monitor-form-row" onSubmit={e=>{e.preventDefault();const from=utcInput(draft.from),to=utcInput(draft.to);if(!from||!to){setRangeError('Enter valid UTC start and end times.');return;}applyRange({from,to},events||!chartStreams.has(stream)?'raw':draftChoice,'custom');}}>
   <label>Start (UTC) <Input type="datetime-local" required value={draft.from} onChange={e=>setDraft(v=>({...v,from:e.target.value}))}/></label>
   <label>End (UTC, exclusive) <Input type="datetime-local" required value={draft.to} onChange={e=>setDraft(v=>({...v,to:e.target.value}))}/></label>
   <Button type="submit">Apply range</Button><Button type="button" onClick={()=>{const base=requested??range;setDraft({from:base.from.slice(0,16),to:base.to.slice(0,16)});setDraftChoice(choice);setRangeError('');}}>Revert draft</Button><p className="small muted">UTC inputs, minute precision. Apply to load draft dates and resolution. Loaded: {labels[tier]}.</p>
  </form>}
  {rangeError&&<p role="alert">{rangeError}</p>}
  {requested&&<p className="small muted">{choice==='auto'?'Automatically selected ':'Selected '}{labels[tier].toLowerCase()}. {range.from!==requested.from||range.to!==requested.to?'Rollup bounds expanded to complete UTC calendar buckets.':'Exact requested bounds.'} No overlapping tiers are combined.</p>}
  {past&&<p className="small muted">Past range snapshot: automatic reads paused. Refresh this range to recheck retention and availability; displayed records may no longer be retained.</p>}
  <div className="analytics-range"><span className="analytics-kicker">Loaded time window · {labels[tier]}</span>{requested&&<p className="small muted">Requested: {when(requested.from)} → {when(requested.to)} (end exclusive)</p>}<p>{when(range.from)} → {when(range.to)} (end exclusive)</p></div>
  <div className="analytics-history-actions">{onBookmark&&<div><Button onClick={()=>{
   const selected=requested??range,now=new Date(),to=new Date(Math.min(Date.parse(selected.to),+now)).toISOString();
   const view:ViewIntent={page:events?'Logs':'History',stream,range:{from:selected.from,to},tier,...(!events&&chartMetric!=='primary'?{chartMetric}:{})};
   const parsed=parseViewHash(viewHash(view),now);
   if(!parsed.range){setBookmarkStatus('This range cannot be bookmarked. Choose a supported completed time window.');return;}
   onBookmark(parsed);setBookmarkStatus('Address bar updated with the fixed UTC range and selected resolution. The loaded page is unchanged.');
  }}>Bookmark this history range</Button>{bookmarkStatus&&<p role="status">{bookmarkStatus}</p>}</div>}
  <div className="analytics-toolbar" role="group" aria-label="History range"><Button disabled={!!explicit||rangeMode==='custom'} onClick={()=>{setOffset(v=>v-1);reset();}}>Earlier</Button><Button disabled={!!explicit||rangeMode==='custom'||offset>=0} onClick={()=>{setOffset(v=>v+1);reset();}}>Later</Button><Button onClick={refreshRange}>Refresh this range</Button><Button onClick={current}>Latest window</Button></div></div>
  {events&&<Button aria-pressed={searchMode} onClick={()=>{setSearchMode(v=>!v);reset();}}>{searchMode?'Browse event pages':'Search retained range'}</Button>}
  {events&&searchMode?<Suspense fallback={<p role="status">Loading search…</p>}><V2LogSearch key={scope} id={id} stream={stream} range={range}/></Suspense>:<QueryState {...query} loading={query.loading||invalid&&!query.refreshError&&!query.error} error={query.error||query.refreshError} refreshError={undefined}>{result?.reset_required?<p role="alert">Retention changed. <Button onClick={()=>{cache.clear();reset();}}>Restart history page</Button></p>:<>
   {result?.range_truncated&&<p className="notice warn">Earlier buckets are outside this tier's retention horizon. Select a coarser tier.</p>}
   {result?.has_more&&<p className="notice warn">More observations are not loaded. This chart and table show only the current page, not the complete requested range. {result.rows?.length?<>Loaded {when(result.rows[0].effective_at)} through {when(result.rows.at(-1)?.effective_at)}.</>:null}</p>}
   {!events&&chartStreams.has(stream)&&(!richMetrics[stream]||tier!=='raw')&&<Plot key={scope+":"+(page?.cursor.at??"first")+":"+(page?.cursor.producer??"")+":"+(page?.cursor.seq??"")} rows={result?.rows??EMPTY_ROWS} stream={stream} range={range} metric={chartMetric} tier={tier}/>}
   {!events&&tier==='raw'&&stream!=='structural'&&<CadenceObservation rows={result?.rows??EMPTY_ROWS}/>}
   {selectionNotice&&<p role="status">{selectionNotice}</p>}
   <HistoryTable rows={result?.rows??EMPTY_ROWS} id={id} stream={stream} events={events} tier={tier} opened={query.isCurrent&&!query.refreshing?opened:null} setOpened={setOpened} refreshing={query.refreshing} onSelectedHistory={onSelectedHistory}/>
   <p className="small muted">{result?.rows?.length??0} {result?.rows?.length===1?'record':'records'} on this {labels[tier].toLowerCase()} page · revision {result?.revision??'—'} · {when(range.from)} → {when(range.to)} (end exclusive).</p>
   <div role="group" aria-label="Export selected history page">{(['csv','json'] as const).map(format=><Button key={format} disabled={!query.isCurrent||query.loading||query.refreshing||!!query.error||!!query.refreshError||!result?.rows?.length} onClick={()=>{try{
    if(!result?.rows?.length)return;
    downloadV2Export({device:id,kind:stream+'-'+tier,timezone:'UTC',metadata:{display_timezone:displayZone,stream,resolution:tier,range,revision:result.revision,retention_epoch:result.retention_epoch,generation:result.generation??null,rollup_epoch:result.rollup_epoch??null,requested_range:requested,retention_floor:result.retention_floor??null,range_truncated:result.range_truncated??null,has_more:result.has_more??null,scope:'displayed page only; rich details exported individually',rich_metric_definition:richMetrics[stream]??null,units:{cpu_pct:'percent',load1:'load average',mem_total_kb:'KiB',mem_available_kb:'KiB',memory_secondary:'used memory percent',cpu_secondary:'1-minute load average',temp_c:'degrees C',traffic:'bytes',intervals:'milliseconds'}}},result.rows,format);setExportError('');
   }catch(e){setExportError(actionError(e));}}}>Export page {format.toUpperCase()}</Button>)}</div>
   <p className="small muted">Exports contain this page, UTC timestamps and reported quality, not the whole retained database. CSV cells carry JSON values to preserve exact counters and distinguish missing fields.</p>
   {exportError&&<p role="alert">{exportError}</p>}
   {result?.has_more&&result.cursor&&<Button disabled={!query.isCurrent||query.loading||query.refreshing||!!query.error||!!query.refreshError} onClick={()=>{setOpened(null);setPage({cursor:result.cursor!,revision:result.revision,epoch:result.retention_epoch,generation:result.generation});}}>Next records</Button>}
   {page&&<Button onClick={reset}>First records</Button>}
  </>}</QueryState>}</>}
 </Card>;
}
