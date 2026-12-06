import {useCallback,useEffect,useMemo,useRef,useState} from 'react';
import {db} from '../lib/client';
import {useV2Query} from '../lib/query';
import {useDisplayTime,useDisplayZone} from '../lib/v2-timezone';
import {resolveHistoryRange,utcInput,type HistoryRange,type ResolutionChoice} from '../lib/v2-history-range';
import type {HistoryResult,HistoryRow} from '../lib/v2-history-cache';
import type {ViewIntent} from '../lib/v2-view-intent';
import {downloadV2Export} from '../lib/v2-export';
import {actionError} from '../lib/async';
import {comparisonSnapshot} from '../lib/v2-comparison';
import {Button,QueryState} from './ui/primitives';
import V2PlotFrame from './V2PlotFrame';

const metrics={
 traffic:{label:'WAN traffic per bucket',unit:'B',value:(r:HistoryRow)=>r.rx_bytes==null?null:Number(r.rx_bytes)},
 connectivity:{label:'Successful IPv4 probe latency',unit:'ms',value:(r:HistoryRow)=>r.mean},
 cpu:{label:'CPU sample mean',unit:'%',value:(r:HistoryRow)=>r.mean},
 memory:{label:'Available memory',unit:'KiB',value:(r:HistoryRow)=>r.mean},
 pressure:{label:'Memory PSI some avg10',unit:'%',value:(r:HistoryRow)=>r.mean},
 temperature:{label:'Temperature',unit:'°C',value:(r:HistoryRow)=>r.mean},
 wifi:{label:'Mean of weakest reported radio signals',unit:'dBm',value:(r:HistoryRow)=>r.mean},
 sqm:{label:'Mean reported CAKE tin peak delay',unit:'ms',value:(r:HistoryRow)=>r.mean},
 conntrack:{label:'Tracked connections',unit:'connections',value:(r:HistoryRow)=>r.mean}
};
type Metric=keyof typeof metrics;
const known=(s:string):s is Metric=>Object.hasOwn(metrics,s);
const presets=[{label:'Slow internet',tracks:['traffic','connectivity']},{label:'Wi-Fi issue',tracks:['traffic','wifi']},{label:'Queue delay',tracks:['traffic','sqm']},{label:'Memory pressure',tracks:['memory','pressure']}];
function relativeRange(hours=24){const end=Math.floor(Date.now()/60000)*60000;return {from:new Date(end-hours*3600000).toISOString(),to:new Date(end).toISOString()};}
export function CompareControls({initial,onLoad,onDraftChange}:{initial:ViewIntent;onLoad:(v:ViewIntent)=>void;onDraftChange?:()=>void}){
 const [tracks,setTracks]=useState<string[]>(initial.tracks??(initial.scenario?({slow:['traffic','connectivity'],wifi:['traffic','wifi'],sqm:['traffic','sqm'],memory:['memory','pressure']}[initial.scenario]):[initial.stream&&known(initial.stream)?initial.stream:'traffic',initial.stream==='connectivity'?'traffic':'connectivity']));
 const [draft,setDraft]=useState(()=>{const r=initial.range??relativeRange();return {from:r.from.slice(0,16),to:r.to.slice(0,16)};});
 const [error,setError]=useState('');
 const when=useDisplayTime();
 const from=utcInput(draft.from),to=utcInput(draft.to);
 const preview=from&&to&&Date.parse(to)<=Date.now()?comparisonRange({from,to},'auto'):null;
 function submit(){if(!from||!to||tracks.length<2||tracks.length>3||!preview){setError('Choose 2–3 metrics and a valid past UTC range.');return;}setError('');onLoad({page:'Explore',tracks,range:{from,to},tier:'auto'});}
 return <section className="product-preview analytics-instrument" aria-label="Compare historical metrics" onChange={onDraftChange}><h3>Compare related evidence</h3><p className="small muted">Comparison uses hourly or coarser retained summaries on one requested time range. It is not a simultaneous sample or proof of cause.</p>
 <div className="product-actions" role="group" aria-label="Investigation presets">{presets.map(p=><Button key={p.label} aria-pressed={tracks.length===p.tracks.length&&p.tracks.every(t=>tracks.includes(t))} onClick={()=>{onDraftChange?.();setTracks(p.tracks);}}>{p.label}</Button>)}</div><p className="small muted">{tracks.length} of 3 tracks selected. Choose at least two. {tracks.length===3?'Deselect a track before adding another.':''} Draft choices do not load until you select Load comparison.</p>
 <div className="product-track-options" role="group" aria-label="Comparison tracks">{Object.entries(metrics).map(([id,m])=><label key={id}><input type="checkbox" checked={tracks.includes(id)} disabled={!tracks.includes(id)&&tracks.length>=3} onChange={e=>setTracks(old=>e.target.checked?[...old,id]:old.filter(x=>x!==id))}/>{m.label}</label>)}</div>
 <div className="product-actions" role="group" aria-label="Set draft comparison time range">{[[6,"6 hours"],[24,"24 hours"],[72,"3 days"],[168,"7 days"],[720,"30 days"]].map(([hours,label])=><Button key={hours} onClick={()=>{onDraftChange?.();const r=relativeRange(Number(hours));setDraft({from:r.from.slice(0,16),to:r.to.slice(0,16)});setError("");}}>{label}</Button>)}</div><form className="monitor-form-row" onSubmit={e=>{e.preventDefault();submit();}}> <label>Comparison start (UTC)<input type="datetime-local" value={draft.from} onChange={e=>setDraft({...draft,from:e.target.value})}/></label><label>Comparison end (UTC, exclusive)<input type="datetime-local" value={draft.to} onChange={e=>setDraft({...draft,to:e.target.value})}/></label><p className="small muted">Enter UTC dates, not local display time. {preview&&from&&to?<>Draft: {when(from)} → {when(to)} (exclusive). Resolved {preview.tier} buckets: {when(preview.range.from)} → {when(preview.range.to)}.</>:<>Choose a valid past interval.</>}</p><Button type="submit">Load comparison</Button></form>
 {error&&<p role="alert">{error}</p>}{initial.scenario&&<Button onClick={()=>onLoad({page:"Explore",stream:tracks[0]??"cpu"})}>Browse one metric instead</Button>}</section>;
}
export function comparisonRange(request:HistoryRange,choice:ResolutionChoice,now=new Date()){
 // A common aggregate tier avoids raw rich-detail N+1 and unequal point precision.
 const auto=resolveHistoryRange(request,choice,now,true);
 return auto?.tier==='raw'?resolveHistoryRange(request,'hour',now,true):auto;
}
type Resolved=NonNullable<ReturnType<typeof comparisonRange>>;
export function trackScalarLabel(value:number|null|undefined,unit:string){
 if(value==null||!Number.isFinite(value))return 'Not reported';
 // Retain tiny nonzero values rather than rounding them into a false zero.
 const text=value!==0&&Math.abs(value)<.005?String(value):value.toLocaleString(undefined,{maximumFractionDigits:2});
 return text+' '+unit;
}
function Track({id,stream,actual,cursor,manual,viewport,requested,onAcceptance}:{id:string;stream:Metric;actual:Resolved;cursor:number;manual:number;viewport:{start:number;end:number};requested:HistoryRange;onAcceptance:(stream:Metric,accepted:boolean)=>void}){
 const when=useDisplayTime(),zone=useDisplayZone(),metric=metrics[stream],range=actual.range;
 const [resume,setResume]=useState(0),[error,setError]=useState(''),[exportStatus,setExportStatus]=useState('');
 useEffect(()=>{const f=()=>{if(document.visibilityState==='visible')setResume(x=>x+1);};document.addEventListener('visibilitychange',f);return()=>document.removeEventListener('visibilitychange',f);},[]);
 const q=useV2Query<HistoryResult>(async signal=>{
  const r=await db!.schema('monitor_v2').rpc('rollup_history',{p_device:id,p_stream:stream,p_resolution:actual.tier,p_from:range.from,p_to:range.to}).abortSignal(signal);
  if(r.error)return {data:null,error:r.error};const value=comparisonSnapshot(r.data,stream,actual.tier as Exclude<typeof actual.tier,'raw'>,range);

  return {data:value,error:null};
 },[id,stream,actual.tier,range.from,range.to],[manual,resume]);
 const accepted=!!q.data&&q.isCurrent&&!q.loading&&!q.error&&!q.refreshing&&!q.refreshError;
 useEffect(()=>onAcceptance(stream,accepted),[stream,accepted,onAcceptance]);
 const points=useMemo(()=> (q.data?.rows??[]).flatMap(r=>{
  const t=Date.parse(r.bucket??''),end=Date.parse(r.bucket_end??''),v=metric.value(r);
  const values=stream==='traffic'?[v,r.tx_bytes==null?null:Number(r.tx_bytes)]:[v];
  return Number.isFinite(t)&&Number.isFinite(end)&&end>t&&values.some(n=>typeof n==='number'&&Number.isFinite(n))?[{t,end,values,row:r}]:[];
 }),[q.data,metric,stream]);
 const from=viewport.start,to=viewport.end;
 const visible=points.filter(p=>p.t<to&&p.end>from);
 const numeric=visible.flatMap(p=>p.values.filter((v):v is number=>typeof v==='number'&&Number.isFinite(v)));
 const lo=numeric.length?Math.min(...numeric):0,hi=numeric.length?Math.max(...numeric):1;
 const percentage=metric.unit==='%';
 const yMin=percentage?Math.min(0,lo):stream==='wifi'?lo-(lo===hi?1:0):Math.min(lo,0);
 const yMax=percentage?Math.max(100,hi):Math.max(hi+(lo===hi?Math.max(1,Math.abs(hi)*.05):0),yMin+1);
 const tick=new Intl.DateTimeFormat('en-GB',{timeZone:zone,month:'short',day:'numeric',...(to-from<3*86400000?{hour:'2-digit',minute:'2-digit',hourCycle:'h23'}:{year:'numeric'})});
 const selected=points.find(p=>p.t<=cursor&&p.end>cursor);
 return <section className="analytics-instrument analytics-track" aria-label={metric.label+' comparison track'}><div className="analytics-heading"><h3>{metric.label}</h3><span className="analytics-count">{metric.unit}</span></div><p className="small muted">{actual.tier} buckets · {when(range.from)} → {when(range.to)} (end exclusive)</p>
 <QueryState {...q}>{q.data&&<>{q.data.range_truncated&&<p className="notice warn">Retention truncated this range. Earliest retained boundary: {when(q.data.retention_floor)}</p>}
 {stream==='traffic'&&<div className="product-chart-legend" aria-label="Traffic chart legend"><span><i aria-hidden="true"/>Download</span><span><i aria-hidden="true"/>Upload (dashed)</span></div>}
 {visible.length?<V2PlotFrame label={metric.label+' chart'} xMin={from} xMax={to} yMin={yMin} yMax={yMax} xLabel={v=>tick.format(v)} yUnit={metric.unit} integer={stream==='traffic'} byteAxis={stream==='traffic'} compact aligned hideTimeAxis>
 {({x,y,top,bottom})=><>{Date.parse(requested.from)>from&&<rect x={x(from)} width={x(Math.min(to,Date.parse(requested.from)))-x(from)} y={top} height={bottom-top} fill="currentColor" opacity={0.07}/>}
 {Date.parse(requested.to)<to&&<rect x={x(Math.max(from,Date.parse(requested.to)))} width={x(to)-x(Math.max(from,Date.parse(requested.to)))} y={top} height={bottom-top} fill="currentColor" opacity={0.07}/>}
 {visible.flatMap(p=>p.values.map((v,i)=>v==null?null:<line key={p.t+':'+i} x1={x(Math.max(p.t,from))} x2={x(Math.min(p.end,to))} y1={y(v)} y2={y(v)} stroke={i===0?"var(--chart-primary)":"var(--chart-secondary)"} strokeDasharray={i===1?"5 3":undefined} strokeWidth={i===1?3:5}><title>{when(p.t)} to {when(p.end)}: {stream==='traffic'?(i===0?'Download '+p.row.rx_bytes:'Upload '+p.row.tx_bytes):v} {metric.unit}</title></line>))}
 <line x1={x(cursor)} x2={x(cursor)} y1={top} y2={bottom} stroke="currentColor" strokeDasharray="4 4"/></>}
 </V2PlotFrame>:<p>No numeric retained buckets in this viewport.</p>}
 <div className="monitor-point-inspector">{selected?stream==='traffic'?<div className="product-billing-split"><div><span>Download</span><strong>{selected.row.rx_bytes==null?'Unknown':selected.row.rx_bytes+' B'}</strong><span className="small muted">{selected.row.rx_count??'Unknown'} contributing intervals</span></div><div><span>Upload</span><strong>{selected.row.tx_bytes==null?'Unknown':selected.row.tx_bytes+' B'}</strong><span className="small muted">{selected.row.tx_count??'Unknown'} contributing intervals</span></div></div>:<strong>{trackScalarLabel(selected.values[0],metric.unit)}</strong>:<strong>No numeric bucket at selected time</strong>}{selected&&<p className="small muted">{when(selected.t)} → {when(selected.end)}{stream==='traffic'?'':' · '+(selected.row.count??'Unknown')+' contributing observations'}. Full bucket ({((selected.end-selected.t)/86400000).toLocaleString(undefined,{maximumFractionDigits:4})} elapsed days), not instantaneous reading.{stream==='traffic'?' Recorded volume per full bucket; unequal durations do not establish different rates.':''}</p>}</div>
 <p className="small muted">Read {when(q.refreshedAt)} · {stream==='traffic'?'Recorded bytes per full UTC bucket. Bucket durations may differ; height is volume, not throughput. Chart byte positions are approximate; exact integers are retained below. ':'Values are bucket means, not instantaneous readings. '}{points.length} numeric buckets of {q.data.rows?.length??0} returned records. Missing values are not zero; each track is independently read.</p>
 <details className="analytics-track-records"><summary>{metric.label} — exact retained records ({q.data.rows?.length??0}, full loaded range)</summary><div className="table-wrap analytics-table" role="region" aria-label={metric.label+' records'} tabIndex={0}><table><caption>{metric.label} · returned {actual.tier} full buckets; contributing counts are not wall-time coverage</caption><thead><tr><th scope="col">Bucket start</th><th scope="col">Bucket end (exclusive)</th>{stream==='traffic'?<><th scope="col">Download (B)</th><th scope="col">Download contributing intervals</th><th scope="col">Upload (B)</th><th scope="col">Upload contributing intervals</th></>:<><th scope="col">{metric.label} ({metric.unit})</th><th scope="col">Contributing observations</th></>}</tr></thead><tbody>{(q.data.rows??[]).map(r=><tr key={r.bucket} data-inspected={selected?.row.bucket===r.bucket||undefined} aria-current={selected?.row.bucket===r.bucket?'true':undefined}><td><time dateTime={r.bucket}>{when(r.bucket)}</time>{selected?.row.bucket===r.bucket&&<span className="analytics-inspected-label" aria-hidden="true">Inspected</span>}</td><td><time dateTime={r.bucket_end}>{when(r.bucket_end)}</time></td>{stream==='traffic'?<><td>{r.rx_bytes??'Not reported'}</td><td>{r.rx_count??'Not reported'}</td><td>{r.tx_bytes??'Not reported'}</td><td>{r.tx_count??'Not reported'}</td></>:<><td>{metric.value(r)??'Not reported'}</td><td>{r.count??'Not reported'}</td></>}</tr>)}</tbody></table></div></details>
 <Button disabled={!!q.refreshError||q.refreshing||!q.data.rows?.length} onClick={()=>{try{downloadV2Export({device:id,kind:'comparison-'+stream,timezone:'UTC',metadata:{resolution:actual.tier,range,revision:q.data!.revision,retention_epoch:q.data!.retention_epoch,generation:q.data!.generation??null,rollup_epoch:q.data!.rollup_epoch??null,requested_range:requested,retention_floor:q.data!.retention_floor,range_truncated:q.data!.range_truncated,metric:metric.label,unit:metric.unit}},q.data!.rows!,'json');setError('');setExportStatus('JSON download requested for all loaded '+metric.label+' records.');}catch(e){setExportStatus('');setError(actionError(e));}}}>Export {metric.label} records</Button>{error&&<p role="alert">{error}</p>}{exportStatus&&<p role="status">{exportStatus}</p>}</>}</QueryState></section>;
}
export default function V2CompareTracks({id,intent,manual,onLoad,onBack,onEvents}:{id:string;intent:ViewIntent;manual:number;onLoad:(v:ViewIntent)=>void;onBack:()=>void;onEvents:()=>void}){
 const when=useDisplayTime(),zone=useDisplayZone(),request=intent.range!,actual=comparisonRange(request,intent.tier??'auto'),[cursor,setCursor]=useState(Date.parse(request.from)),[viewWindow,setViewWindow]=useState<{start:number;end:number}|null>(null);
 const editor=useRef<HTMLDetailsElement>(null);
 const [pendingEdit,setPendingEdit]=useState<string|null>(null);
 const scopeKey=JSON.stringify([id,intent.tracks,request?.from,request?.to,intent.tier??'auto']);
 const [acceptance,setAcceptance]=useState<{key:string;tracks:Partial<Record<Metric,boolean>>}>({key:scopeKey,tracks:{}});
 const reportAcceptance=useCallback((stream:Metric,accepted:boolean)=>{
  setAcceptance(old=>old.key===scopeKey&&old.tracks[stream]===accepted?old:{key:scopeKey,tracks:{...(old.key===scopeKey?old.tracks:{}),[stream]:accepted}});
 },[scopeKey]);
 useEffect(()=>{
  if(pendingEdit!==scopeKey||acceptance.key!==scopeKey||!intent.tracks?.every(stream=>known(stream)&&acceptance.tracks[stream]))return;
  const disclosure=editor.current;
  if(disclosure?.open){
   const focusInside=disclosure.contains(document.activeElement);
   disclosure.open=false;
   if(focusInside)disclosure.querySelector('summary')?.focus();
  }
  setPendingEdit(null);
 },[pendingEdit,scopeKey,acceptance,intent.tracks]);
 function loadEdited(next:ViewIntent){
  if(next.tracks&&next.range)setPendingEdit(JSON.stringify([id,next.tracks,next.range.from,next.range.to,next.tier??'auto']));
  onLoad(next);
 }
 if(!actual||!intent.tracks?.every(known))return <p role="alert">Unsupported comparison range or metrics.</p>;
 const fullStart=Date.parse(actual.range.from),fullEnd=Date.parse(actual.range.to);
 const start=viewWindow?.start??fullStart,end=viewWindow?.end??fullEnd,at=Math.max(start,Math.min(end-1,cursor));
 const width=end-start;
 function pan(direction:number){const next=Math.max(fullStart,Math.min(fullEnd-width,start+direction*Math.floor(width/2)));setViewWindow({start:next,end:next+width});}
 function zoom(){const nextWidth=Math.max(3600000,Math.floor(width/2));const next=Math.max(fullStart,Math.min(fullEnd-nextWidth,at-Math.floor(nextWidth/2)));setViewWindow({start:next,end:next+nextWidth});}
 return <div className="stack analytics-investigation"><section className="product-preview analytics-instrument" aria-label="Frozen investigation"><h3>Comparison · fixed requested range</h3><p>Requested {when(request.from)} → {when(request.to)} (end exclusive)</p><p className="small muted">Full UTC-aligned {actual.tier} buckets: {when(actual.range.from)} → {when(actual.range.to)}. Shaded margins are outside the requested range. Buckets may extend beyond it; no prorating.</p><div className="product-actions analytics-toolbar" role="group" aria-label="Shared chart viewport"><Button disabled={width<=3600000} onClick={zoom}>Zoom in</Button><Button disabled={start===fullStart} onClick={()=>pan(-1)}>Earlier</Button><Button disabled={end===fullEnd} onClick={()=>pan(1)}>Later</Button><Button disabled={!viewWindow} onClick={()=>setViewWindow(null)}>Reset zoom</Button></div><p className="small muted">Visible window: {when(start)} → {when(end)}. Zoom and pan operate on loaded buckets only.</p><div className="analytics-toolbar" role="group" aria-label="Common time inspection"><Button disabled={at<=start} onClick={()=>setCursor(Math.max(start,at-Math.max(1,Math.floor(width/360))))}>Earlier inspection</Button><Button disabled={at>=end-1} onClick={()=>setCursor(Math.min(end-1,at+Math.max(1,Math.floor(width/360))))}>Later inspection</Button></div><label>Inspect common time<input type="range" className="monitor-observation-slider" min={start} max={end-1} step={1} value={at} aria-valuetext={when(at)} onChange={e=>setCursor(e.currentTarget.valueAsNumber)} onKeyDown={e=>{if(e.key==='ArrowLeft'||e.key==='ArrowRight'||e.key==='ArrowUp'||e.key==='ArrowDown'){e.preventDefault();const direction=e.key==='ArrowLeft'||e.key==='ArrowDown'?-1:1;setCursor(Math.max(start,Math.min(end-1,at+direction*Math.max(1,Math.floor(width/360)))));}}}/></label><p>{when(at)}</p><div className="product-actions"><Button disabled={Date.parse(request.to)-Date.parse(request.from)>7*86400000} onClick={onEvents}>Events around requested range</Button>{Date.parse(request.to)-Date.parse(request.from)>7*86400000&&<span className="small muted">Select a range of seven days or less to inspect raw events.</span>}<Button onClick={onBack}>Single metric history</Button></div></section>
 <details ref={editor} className="product-preview product-comparison-edit"><summary>Edit comparison range or metrics</summary><CompareControls key={JSON.stringify([intent.tracks,intent.range])} initial={intent} onLoad={loadEdited} onDraftChange={()=>setPendingEdit(null)}/></details>
 {intent.tracks.map(stream=><Track key={stream+':'+actual.range.from+':'+actual.range.to} id={id} stream={stream as Metric} actual={actual} cursor={at} manual={manual} viewport={{start,end}} requested={request} onAcceptance={reportAcceptance}/>)}<div className="analytics-shared-ruler"><V2PlotFrame label="Shared comparison time ruler" xMin={start} xMax={end} yMin={0} yMax={1} yUnit="" xLabel={v=>new Intl.DateTimeFormat('en-GB',{timeZone:zone,month:'short',day:'numeric',...(end-start<3*86400000?{hour:'2-digit',minute:'2-digit',hourCycle:'h23'}:{year:'numeric'})}).format(v)} aligned rulerOnly>{()=>null}</V2PlotFrame></div></div>;
}
