import {useEffect,useRef,useState} from 'react';
import {selectedHistorySchema,selectedQueueIdentities,selectedServiceNames,type SelectedHistory,type SelectedQueueIdentity} from '@nicx/shared/v2/selected-history';
import {db} from '../lib/client';
import {actionError,withTimeout} from '../lib/async';
import {useDisplayTime,useDisplayZone} from '../lib/v2-timezone';
import V2PlotFrame from './V2PlotFrame';
import {Button,Card,Input} from './ui/primitives';

export type HistorySelection={stream:'process_memory';selectors:string[]}|{stream:'sqm';selectors:SelectedQueueIdentity[]};
export type SelectionOpen=(selection:HistorySelection)=>void;
type Page=Exclude<SelectedHistory,{reset_required:true}>;
type Range={from:string;to:string};
const key=(v:string|SelectedQueueIdentity)=>typeof v==='string'?v:JSON.stringify([v.interface,v.handle,v.kind,v.attachment]);
const label=(v:string|SelectedQueueIdentity)=>typeof v==='string'?v:[v.interface,v.kind,v.handle,v.attachment].join(' · ');
const fmt=(v:unknown,unit:string)=>v==null?'Not reported':String(v)+' '+unit;
const absentSelection=(status:number)=>status===3?'Not reported — observation unavailable':status===4?'Not reported — observation unsupported':status===5?'Not reported — observation skipped':'Not reported or ambiguous; reason unknown';
const dateInput=(ms:number)=>new Date(ms).toISOString().slice(0,16);
export function SelectionPicker({options,onOpen}:{options:HistorySelection;onOpen:SelectionOpen}){
 const [checked,setChecked]=useState<string[]>([]);
 const available=options.selectors.filter(v=>options.stream==='process_memory'?selectedServiceNames.safeParse([v]).success:selectedQueueIdentities.safeParse([v]).success);
 const unique=available.filter((v,i)=>available.findIndex(x=>key(x)===key(v))===i);
 const picked=unique.filter(v=>checked.includes(key(v)));
 if(!unique.length)return null;
 return <fieldset className="stack"><legend>Compare retained {options.stream==='process_memory'?'service':'queue'} history</legend><p className="small muted">Select one identity to inspect or two to compare. Opening the history does not read until requested. {picked.length} of 2 selected. {picked.length===2?'Deselect one before adding another.':''}</p>
  {unique.map(v=><label key={key(v)}><input type="checkbox" checked={picked.some(x=>key(x)===key(v))} disabled={picked.length>=2&&!picked.some(x=>key(x)===key(v))} onChange={e=>setChecked(e.target.checked?[...picked.map(key),key(v)]:picked.map(key).filter(k=>k!==key(v)))}/> {label(v)}</label>)}
  <Button disabled={picked.length===0} onClick={()=>{
   if(options.stream==='process_memory'){const r=selectedServiceNames.safeParse(picked);if(r.success)onOpen({stream:options.stream,selectors:r.data});}
   else {const r=selectedQueueIdentities.safeParse(picked);if(r.success)onOpen({stream:options.stream,selectors:r.data});}
  }}>{picked.length===2?'Compare selected history':picked.length===1?'Inspect selected history':'Open selected history'}</Button>
 </fieldset>;
}
type Point={t:number;value:number;index:number;identity:string;producer:string;seq:number;at:string};
type Metric='cpu'|'memory'|'applied'|'capacity'|'average'|'peak';
export function selectedPoints(page:Page,metric:Metric):Point[]{
 const points:Point[]=[];
 if(page.stream==='process_memory'){
  for(const row of page.rows)row.selected.forEach((v,index)=>{
   const value=metric==='cpu'?v?.cpu_pct:metric==='memory'&&v?.memory_state==='active'&&v.memory_instances===v.verified_instances?v.memory_bytes:null;
   if(value!=null)points.push({t:Date.parse(row.effective_at),value,index,identity:JSON.stringify([row.producer_key,row.seq,index]),producer:row.producer_key,seq:row.seq,at:row.effective_at});
  });
 }else for(const row of page.rows)row.selected.forEach((v,index)=>{
  const value=metric==='applied'?v?.bandwidth_bps:metric==='capacity'?v?.capacity_estimate_bps:metric==='average'?v?.max_tin_avg_delay_ms:metric==='peak'?v?.max_tin_peak_delay_ms:null;
  if(value!=null)points.push({t:Date.parse(row.effective_at),value,index,identity:JSON.stringify([row.producer_key,row.seq,index]),producer:row.producer_key,seq:row.seq,at:row.effective_at});
 });
 return points;
}
function Plot({page,metric,setMetric}:{page:Page;metric:Metric;setMetric:(value:Metric)=>void}){
 const when=useDisplayTime(),zone=useDisplayZone();
 const choices: [Metric,string,string][]=page.stream==='process_memory'?[['cpu','CPU share of total capacity','%'],['memory','Complete charged service memory','bytes']]:[['applied','Reported applied bandwidth','bit/s'],['capacity','Separate capacity estimate','bit/s'],['average','Average tin delay','ms'],['peak','Peak tin delay','ms']];
 const choice=choices.find(x=>x[0]===metric)??choices[0];
 const points=selectedPoints(page,choice[0]),max=choice[2]==='%'?Math.max(100,...points.map(p=>p.value)):Math.max(1,...points.map(p=>p.value));
 const minTime=Date.parse(page.from),maxTime=Date.parse(page.to);
 const [selectedIdentity,setSelectedIdentity]=useState<string|null>(null);
 const found=points.findIndex(p=>p.identity===selectedIdentity),index=found<0?Math.max(0,points.length-1):found,selected=points[index];
 const groups=new Map<string,Point[]>();
 for(const p of points){const k=JSON.stringify([p.t,p.value]);const g=groups.get(k);if(g)g.push(p);else groups.set(k,[p]);}
 const grouped=[...groups.values()].sort((a,b)=>Number(a.includes(selected))-Number(b.includes(selected)));
 const overlapping=grouped.find(g=>g.includes(selected))?.length??0;
 return <section className="analytics-instrument stack" aria-label="Selected comparison plot"><div className="analytics-heading"><h3>{page.selectors.length===1?'Selected observation history':'Selected observation comparison'}</h3><span className="analytics-count">{points.length} {points.length===1?'point':'points'}</span></div><label>Comparison metric <select value={choice[0]} onChange={e=>setMetric(e.target.value as Metric)}>{choices.map(([id,name])=><option key={id} value={id}>{name}</option>)}</select></label>
  {points.length?<><div className="analytics-legend analytics-shape-legend">{page.selectors.map((v,i)=><span key={key(v)} data-series={i}>{label(v)}</span>)}</div><V2PlotFrame label={choice[1]+' scatter chart'} summaryId="selected-history-chart-summary" xMin={minTime} xMax={maxTime} yMin={0} yMax={max} yUnit={choice[2]} integer={choice[0]==='memory'} byteAxis={choice[0]==='memory'} compact={points.length<=2} xLabel={v=>new Intl.DateTimeFormat('en-GB',{timeZone:zone,month:'short',day:'numeric',hour:'2-digit',minute:'2-digit',...(maxTime-minTime<240000?{second:'2-digit'}:{}),hourCycle:'h23'}).format(v)}>
   {scale=>grouped.map(group=>{
    const active=group.includes(selected),p=active?selected:group[0],x=scale.x(p.t),y=scale.y(p.value);
    const select=()=>setSelectedIdentity(group[(group.indexOf(p)+Number(active))%group.length].identity);
    return <g key={group[0].identity} data-observation-group={group.length} onClick={select}>
     <title>{label(page.selectors[p.index])}: {p.value} {choice[2]} at {when(p.t)} · producer {p.producer}, record {p.seq}</title>
     {p.index===0?<circle cx={x} cy={y} r="3" fill="var(--chart-primary)"/>:<rect x={x-3} y={y-3} width="6" height="6" fill="var(--chart-secondary)"/>}
     {group.length>1&&<circle cx={x} cy={y} r="7" fill="none" stroke="currentColor" strokeDasharray="2 2"/>}
     {active&&<circle cx={x} cy={y} r="5" fill="none" stroke="currentColor" strokeWidth="1.5"/>}
     <circle cx={x} cy={y} r="9" fill="transparent"/>
    </g>;
   })}
  </V2PlotFrame>{selected&&<section className="monitor-point-inspector" aria-label="Selected comparison observation"><div><span className="small muted">Observation {index+1} of {points.length}</span><strong>{label(page.selectors[selected.index])}: {selected.value} {choice[2]}</strong><time dateTime={selected.at}>{when(selected.at)}</time><span className="small muted">Producer {selected.producer} · record {selected.seq} · UTC {selected.at}</span></div>{overlapping>1&&<p className="small muted">{overlapping} records share plotted coordinates. Select the mark again or step through records.</p>}{points.length>1&&<div className="analytics-toolbar" role="group" aria-label="Step through comparison observations"><Button disabled={index===0} onClick={()=>setSelectedIdentity(points[index-1].identity)}>Previous observation</Button><Button disabled={index===points.length-1} onClick={()=>setSelectedIdentity(points[index+1].identity)}>Next observation</Button></div>}</section>}<p id="selected-history-chart-summary" className="small muted">{points.length} measured {points.length===1?'point':'points'} · {choice[2]} · circles: {label(page.selectors[0])}{page.selectors.length===2?' · squares: '+label(page.selectors[1]):''}. The horizontal axis is the full requested window; only this loaded page is plotted. Unloaded time is not evidence of missing observations. Positions use observation effective time, not independent source capture time. Coincident marks may overlap; the table preserves each distinct observation. No interpolated lines or joined intervals. Exact values and quality are in the table.</p></>:<p>No numeric measurements for this comparison metric in the loaded page.</p>}
 </section>;
}
export function SelectedHistoryRecords({page}:{page:Page}){
 const when=useDisplayTime();
 const meta=(r:Page['rows'][number])=><><time dateTime={r.effective_at}>{when(r.effective_at)}</time>{r.clock_quality===1?' (estimated)':''}<div className="small muted">Producer {r.producer_key} · record {r.seq} · {['','Valid','Partial','Unavailable','Unsupported','Skipped'][r.status]??'Unknown'}</div><div className="small muted">Source uptime {fmt(r.detail_source_uptime_s,'s')} · observation uptime {r.source_ms/1000} s</div></>;
 return <><p className="small muted selected-history-scroll-hint">Scroll the table sideways to compare all selected measurements.</p><div className="analytics-table selected-history-table" role="region" aria-label="Selected history table scroll area" tabIndex={0} style={{overflowX:'auto'}}><table><caption>Selected retained observations in this page</caption><thead><tr><th scope="col">Effective time / source</th>{page.selectors.map(v=><th key={key(v)} scope="col">{label(v)}</th>)}</tr></thead><tbody>
 {page.stream==='process_memory'?page.rows.map(r=><tr key={r.producer_key+':'+r.seq}><th scope="row">{meta(r)}</th>{r.selected.map((v,i)=><td key={i}>{v?<div className="stack"><span>CPU share: {fmt(v.cpu_pct,'%')}</span><span>Core-equivalent: {fmt(v.core_equivalent_pct,'%')} · window {fmt(v.window_s,'s')}</span><span>Charged memory: {fmt(v.memory_bytes,'B')}</span><span>{v.memory_state==='active'&&v.memory_instances===v.verified_instances?'Complete verified coverage':v.memory_state==='partial'||v.memory_state==='active'?'Partial measured subset':v.memory_state} · {v.memory_instances}/{v.verified_instances} verified instances</span></div>:absentSelection(r.status)}</td>)}</tr>):page.rows.map(r=><tr key={r.producer_key+':'+r.seq}><th scope="row">{meta(r)}</th>{r.selected.map((v,i)=><td key={i}>{v?<div className="stack"><span>Cumulative bytes: <span className="analytics-exact-token">{v.bytes}</span> (exact)</span><span>Applied bandwidth: {fmt(v.bandwidth_bps,'bit/s')} · {v.rate_mode}</span><span>Capacity estimate: {fmt(v.capacity_estimate_bps,'bit/s')}</span><span>Tin delay average / peak: {fmt(v.max_tin_avg_delay_ms,'ms')} / {fmt(v.max_tin_peak_delay_ms,'ms')}</span></div>:absentSelection(r.status)}</td>)}</tr>)}
 </tbody></table></div></>;
}
function instantMicros(at:string){
 const fraction=(/\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/.exec(at)?.[1]??'').padEnd(6,'0');
 return BigInt(Date.parse(at))*1000n+BigInt(fraction.slice(3,6)||'0');
}
function cursorOrder(a:{at:string;producer:string;seq:number},b:{at:string;producer:string;seq:number}){
 const x=instantMicros(a.at),y=instantMicros(b.at);
 return x<y?-1:x>y?1:BigInt(a.producer)<BigInt(b.producer)?-1:BigInt(a.producer)>BigInt(b.producer)?1:a.seq-b.seq;
}
export function validateSelectedPage(data:unknown,selection:HistorySelection,range:Range,prior:Page|null):SelectedHistory{
 const page=selectedHistorySchema.parse(data);
 if(page.reset_required)return page;
 const sameSelectors=page.stream===selection.stream&&page.selectors.length===selection.selectors.length&&page.selectors.every((v,i)=>key(v)===key(selection.selectors[i]));
 if(!sameSelectors||instantMicros(page.from)!==instantMicros(range.from)||instantMicros(page.to)!==instantMicros(range.to)||page.rows.length>120)throw new Error('Selected history response scope does not match the requested page.');
 if(prior&&(page.revision!==prior.revision||page.retention_epoch!==prior.retention_epoch||page.generation!==prior.generation))throw new Error('Selected history snapshot changed. Read the first page again.');
 let previous=prior?.cursor??null;
 for(const row of page.rows){
  const position={at:row.effective_at,producer:row.producer_key,seq:row.seq};
  if(previous&&cursorOrder(previous,position)>=0)throw new Error('Selected history continuation is not strictly ordered.');
  previous=position;
 }
 return page;
}
// This view intentionally has no periodic query hook or cache. At most one
// page is retained; each request is an explicit owner action.
export default function V2SelectedHistory({device,selection,onBack}:{device:string;selection:HistorySelection;onBack:()=>void}){
 const [draft,setDraft]=useState(()=>{const now=Date.now();return {from:dateInput(now-3600000),to:dateInput(now)};});
 const [loaded,setLoaded]=useState<{range:Range;page:Page}|null>(null);
 const [metric,setMetric]=useState<Metric>(selection.stream==='process_memory'?'cpu':'applied');
 const when=useDisplayTime();
 const range=loaded?.range??null,page=loaded?.page??null;
 const [error,setError]=useState(''),[busy,setBusy]=useState(false);
 const request=useRef<AbortController|null>(null);
 function stop(){if(request.current){request.current.abort();request.current=null;setBusy(false);setError('Read cancelled. Request the page again.');}}
 useEffect(()=>{
  function visibility(){if(document.visibilityState!=='visible')stop();}
  document.addEventListener('visibilitychange',visibility);
  return()=>{document.removeEventListener('visibilitychange',visibility);request.current?.abort();request.current=null;};
 },[]);
 function edit(field:keyof Range,value:string){request.current?.abort();request.current=null;setBusy(false);setLoaded(null);setError('');setDraft(v=>({...v,[field]:value}));}
 async function read(next=false){
  if(request.current||document.visibilityState!=='visible')return;
  let target:Range;
  if(next){if(!range||!page?.has_more||!page.cursor)return;target=range;}
  else {
   const from=Date.parse(draft.from+'Z'),to=Date.parse(draft.to+'Z');
   if(!Number.isFinite(from)||!Number.isFinite(to)||from>=to||to-from>3*86400000||to>Date.now()){setError('Choose a completed positive UTC range of at most three days.');return;}
   target={from:new Date(from).toISOString(),to:new Date(to).toISOString()};
  }
  const prior=next?page:null,controller=new AbortController();request.current=controller;setBusy(true);setError('');if(!next){setLoaded(null);}
  try{
   const cursor=prior?.cursor;
   const args={p_device:device,p_stream:selection.stream,p_selectors:selection.selectors,p_from:target.from,p_to:target.to,p_limit:120,...(prior&&cursor?{p_snapshot:prior.revision,p_epoch:prior.retention_epoch,p_generation:prior.generation,p_after_at:cursor.at,p_after_producer:cursor.producer,p_after_seq:cursor.seq}:{})};
   const r=await withTimeout(db!.schema('monitor_v2').rpc('selected_detail_history',args).abortSignal(controller.signal));
   if(controller.signal.aborted||request.current!==controller)return;
   if(r.error)throw r.error;
   const parsed=validateSelectedPage(r.data,selection,target,prior);
   if(parsed.reset_required){setLoaded(null);setError('Retention or producer generation changed. Read the first page again.');return;}
   setLoaded({range:target,page:parsed});
  }catch(e){if(request.current===controller&&!controller.signal.aborted)setError(actionError(e));}
  finally{controller.abort();if(request.current===controller){request.current=null;setBusy(false);}}
 }
 return <Card className="analytics-history" title={selection.stream==='process_memory'?'Selected service history':'Selected SQM history'} action={<Button onClick={onBack}>Back to collector details</Button>} description="Manual retained comparison. One page of at most 120 observations, up to two identities, no automatic polling. Retention may limit available history.">
  <p>Selected {selection.selectors.length} {selection.selectors.length===1?'identity':'identities'}: {selection.selectors.map(label).join(' / ')}</p><p className="small muted">{selection.stream==='process_memory'?'Charged cgroup memory is not additive with PSS. Partial measured subsets remain visible in the table but are not plotted as complete memory.':'Cumulative bytes are not throughput. Applied bandwidth, estimated capacity and delay are distinct; no counter subtraction or implied probe timing.'}</p>
  <p className="small muted">Enter UTC, not the display timezone. Dates use minute precision, with an exclusive end and a maximum completed interval of three days. Draft edits invalidate the previously loaded page.</p><form className="monitor-form-row" onSubmit={e=>{e.preventDefault();void read();}}><div className="two-col"><label>From (UTC)<Input type="datetime-local" value={draft.from} onChange={e=>edit('from',e.target.value)} required/></label><label>To (UTC, exclusive)<Input type="datetime-local" value={draft.to} onChange={e=>edit('to',e.target.value)} required/></label></div><Button type="submit" disabled={busy}>Read first comparison page</Button>{busy&&<Button type="button" onClick={stop}>Cancel read</Button>}</form>
  {busy&&<p role="status">Loading selected history…</p>}{error&&<p role="alert">{error}</p>}
  {page&&<><p>Snapshot {page.revision} · {page.rows.length} retained {page.rows.length===1?'observation':'observations'} in this page. {page.has_more?'More retained rows available. Next page replaces the current loaded records; it does not extend the chart domain.':'End of retained rows.'}</p>{page.rows.length?<><p className="small muted">Requested window: {when(page.from)} → {when(page.to)} (end exclusive). Loaded page: {when(page.rows[0].effective_at)} → {when(page.rows.at(-1)!.effective_at)}.</p><Plot page={page} metric={metric} setMetric={setMetric}/><SelectedHistoryRecords page={page}/></>:<p>No retained observations in this range.</p>}
   {page.has_more&&<Button disabled={busy} onClick={()=>void read(true)}>Next comparison page</Button>}
  </>}
 </Card>;
}
