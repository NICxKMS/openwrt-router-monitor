import {useState} from 'react';
import V2PlotFrame from './V2PlotFrame';
import {db} from '../lib/client';
import {useV2Query} from '../lib/query';
import {bootMetrics,compareBootSamples,validBootWindow,BOOT_ROW_LIMIT,BOOT_PRODUCER_LIMIT,type BootMetric,type BootRow} from '../lib/v2-boot-comparison';
import {downloadV2Export} from '../lib/v2-export';
import {actionError} from '../lib/async';
import {Button,Input,QueryState} from './ui/primitives';
import {formatMbps} from '../lib/v2-display-rate';
type Inventory={boot_id:string;version:string|null;revision:string|null;kernel:string|null;agent_version:string|null;source_commit:string|null};
type Request={a:string;b:string;start:number;end:number;metric:BootMetric;run:number};
const db2=()=>db!.schema('monitor_v2');
const key=(v:unknown):v is string=>typeof v==='string'&&/^(0|[1-9]\d{0,18})$/.test(v)&&BigInt(v)<=9223372036854775807n;
const uuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(v);
async function snapshot(id:string,signal:AbortSignal){
 const r=await db2().from('device_live').select('device_id,commit_revision::text,retention_epoch::text').eq('device_id',id).abortSignal(signal).single();
 if(r.error)throw new Error(r.error.message);
 const data=r.data as unknown as {device_id:string;commit_revision:string;retention_epoch:string}|null;
 if(!data||data.device_id!==id||!key(data.commit_revision)||!key(data.retention_epoch))throw new Error('Invalid comparison snapshot.');
 return data;
}
async function bootRows(id:string,boot:string,request:Request,revision:string,signal:AbortSignal){
 if(!uuid(boot))throw new Error('Invalid boot identity.');
 const p=await db2().from('producers').select('device_id,boot_id,id::text').eq('device_id',id).eq('boot_id',boot).order('id').limit(BOOT_PRODUCER_LIMIT+1).abortSignal(signal);
 if(p.error)throw new Error(p.error.message);
 const sources=p.data as unknown as {device_id:string;boot_id:string;id:string}[]|null;
 if(!Array.isArray(sources)||sources.length>BOOT_PRODUCER_LIMIT||sources.some(row=>!row||row.device_id!==id||row.boot_id!==boot||!key(row.id)||row.id==='0'))
  throw new Error('Invalid retained producer identity or too many producer sources.');
 const ids=sources.map(x=>x.id);
 if(new Set(ids).size!==ids.length)throw new Error('Duplicate retained producer identities.');
 if(!ids.length)return [];
 const common='producer_key::text,seq,source_ms,interval_start_ms,status';
 const column=request.metric==='cpu'?'cpu_pct':request.metric==='memory'?'mem_available_kb,mem_total_kb':request.metric==='temperature'?'temp_c':request.metric==='download'?'rx_bytes_delta::text':'tx_bytes_delta::text';
 const r=await db2().from('observations').select(common+','+column).in('producer_key',ids).eq('stream_id',bootMetrics[request.metric].stream)
  .lte('receipt_key',revision).gte('source_ms',request.start*1000).lt('source_ms',request.end*1000)
  .order('source_ms').order('producer_key').order('seq').limit(BOOT_ROW_LIMIT+1).abortSignal(signal);
 if(r.error)throw new Error(r.error.message);
 const rows=r.data as unknown as BootRow[];
 if(rows.length>BOOT_ROW_LIMIT)throw new Error('Too many retained samples for this comparison. Choose a shorter uptime window.');
 if(rows.some(x=>!ids.includes(x.producer_key)||!Number.isSafeInteger(x.seq)||!Number.isSafeInteger(x.status)))throw new Error('Invalid comparison observation identity.');
 return rows;
}
const fmt=(v:number|undefined)=>v===undefined?'Not reported':v.toLocaleString(undefined,{maximumFractionDigits:3});
export function bootOptionLabel(boot:{boot_id:string;version?:string|null;revision?:string|null},all:readonly {boot_id:string}[]){
 let length=8;
 while(length<boot.boot_id.length&&all.some(b=>b.boot_id!==boot.boot_id&&b.boot_id.slice(0,length)===boot.boot_id.slice(0,length)))length++;
 return boot.boot_id.slice(0,length)+' · '+(boot.version??'Unknown firmware')+' · '+(boot.revision??'Unknown revision');
}
export function bootDraftIssue(a:string,b:string,start:string,end:string){
 if(!a||!b)return 'Choose two retained boot identities.';
 if(a===b)return 'Choose distinct baseline and comparison boots.';
 if(!start.trim()||!end.trim()||!validBootWindow(Number(start),Number(end)))return 'Enter integer uptime seconds with an exclusive end after start, at most one hour apart.';
 return '';
}
export function comparisonNumber(v:number){
 if(!Number.isFinite(v))return 'Not reported';
 if(v!==0&&Math.abs(v)<.001)return (v<0?'−':'')+'<0.001';
 return v.toLocaleString(undefined,{maximumFractionDigits:3});
}
export default function V2FirmwareCompare({id}:{id:string}){
 const [a,setA]=useState(''),[b,setB]=useState(''),[start,setStart]=useState('300'),[end,setEnd]=useState('3600'),[metric,setMetric]=useState<BootMetric>('cpu');
 const [request,setRequest]=useState<Request|null>(null),[error,setError]=useState(''),[exportStatus,setExportStatus]=useState('');
 const inventory=useV2Query(async signal=>{
  const r=await db2().from('structural_versions').select('device_id,boot_id,version:payload->>version,revision:payload->>revision,kernel:payload->>kernel,agent_version:payload->>agent_version,source_commit:payload->>source_commit')
    .eq('device_id',id).eq('kind','inventory').order('id',{ascending:false}).limit(31).abortSignal(signal);
  if(r.error)return {data:null,error:r.error};
  const rows=r.data as unknown as (Inventory&{device_id:string})[]|null;
  if(!Array.isArray(rows)||rows.length>31||rows.some(x=>!x||x.device_id!==id||!uuid(x.boot_id)))throw new Error('Invalid retained inventory identity.');
  return {data:{limited:rows.length>30,boots:[...new Map(rows.slice(0,30).reverse().map(x=>[x.boot_id,x])).values()].reverse()},error:null};
 },[id]);
 const boots=inventory.data?.boots??[];
 const comparison=useV2Query(async signal=>{
  if(!request)return {data:null,error:null};
  const before=await snapshot(id,signal);
  const [left,right]=await Promise.all([bootRows(id,request.a,request,before.commit_revision,signal),bootRows(id,request.b,request,before.commit_revision,signal)]);
  const after=await snapshot(id,signal);
  if(before.retention_epoch!==after.retention_epoch)throw new Error('Retention changed while comparing boots. Run a fresh comparison.');
  return {data:{...compareBootSamples(left,right,request.metric,request.start,request.end),revision:before.commit_revision,epoch:before.retention_epoch},error:null};
 },[id,request]);
 const result=comparison.data;
 const min=Math.min(0,...(result?.points??[]).flatMap(p=>[p.a,p.b])),max=Math.max(request?.metric==='cpu'?100:1,...(result?.points??[]).flatMap(p=>[p.a,p.b]));
 const display=(v:number|undefined)=>v===undefined?'Not reported':request?.metric==='download'||request?.metric==='upload'?formatMbps(v):comparisonNumber(v)+' '+(request?bootMetrics[request.metric].unit:'');
 const change=(fn:()=>void)=>{fn();setRequest(null);setError('');setExportStatus('');};
 const issue=bootDraftIssue(a,b,start,end);
 const valid=!issue&&boots.some(x=>x.boot_id===a)&&boots.some(x=>x.boot_id===b);
 const bootInfo=(id:string)=>{const boot=boots.find(x=>x.boot_id===id);return boot?<span className="small muted">Boot ID: <span className="analytics-exact-token">{boot.boot_id}</span></span>:null;};
 return <section aria-label="Firmware comparison" className="stack analytics-firmware">
  <h3>Firmware comparison</h3>
  <p className="small muted">Compare two retained boot inventories in the same uptime window. Firmware, workload, clients, radio conditions and configuration can differ; these observations do not establish causation. Only retained raw observations are used.</p>
  <QueryState {...inventory}>{inventory.data&&<>
   {inventory.data.limited&&<p className="notice warn">Only the newest 30 retained inventory versions are listed. Older boots may not be shown.</p>}
   {boots.length<2?<p>Two distinct retained boot inventories are required.</p>:<form className="analytics-boot-form monitor-filter-grid" onSubmit={e=>{e.preventDefault();if(valid){setError('');setRequest({a,b,start:Number(start),end:Number(end),metric,run:(request?.run??0)+1});}}}>
    <label>Baseline boot <select aria-label="Baseline boot" value={a} onChange={e=>change(()=>setA(e.target.value))}><option value="">Select baseline boot</option>{boots.map(x=><option key={x.boot_id} value={x.boot_id}>{bootOptionLabel(x,boots)}</option>)}</select>{bootInfo(a)}</label>
    <label>Comparison boot <select aria-label="Comparison boot" value={b} onChange={e=>change(()=>setB(e.target.value))}><option value="">Select comparison boot</option>{boots.map(x=><option key={x.boot_id} value={x.boot_id}>{bootOptionLabel(x,boots)}</option>)}</select>{bootInfo(b)}</label>
    <div className="two-col"><label>Start uptime (s), inclusive<Input type="number" min={0} max={10000000000} step={1} required value={start} onChange={e=>change(()=>setStart(e.target.value))}/></label><label>End uptime (s), exclusive<Input type="number" min={1} max={10000000000} step={1} required value={end} onChange={e=>change(()=>setEnd(e.target.value))}/></label></div>
    <label>Comparison metric <select aria-label="Comparison metric" value={metric} onChange={e=>change(()=>setMetric(e.target.value as BootMetric))}>{Object.entries(bootMetrics).map(([k,v])=><option key={k} value={k}>{v.label}</option>)}</select></label>
    <p className="small muted">One-hour maximum window; up to 500 retained samples per boot, one metric per comparison. Larger results are refused rather than silently truncated. Changing a selection or uptime field clears the displayed result; select Compare boots to read again.</p>
    <p id="boot-comparison-readiness" className="small muted">{issue||(!valid?'A selected boot is no longer in the retained inventory.':request&&comparison.loading?'Reading retained samples for the selected boots…':'Draft window: '+(Number(end)-Number(start)).toLocaleString()+' s. Measure: '+bootMetrics[metric].label+' ('+bootMetrics[metric].unit+'). Select Compare boots to read.')}</p><Button type="submit" aria-describedby="boot-comparison-readiness" disabled={!valid||!!request&&comparison.loading}>Compare boots</Button>
   </form>}
  </>}</QueryState>
  {request&&<QueryState {...comparison}>{result&&<>
   <div className="analytics-match-context"><strong>{result.points.length} / {result.possibleBins} matched bins</strong><p>{result.points.length} of {result.possibleBins} one-minute uptime bins contain numeric observations in both boots. Baseline: {result.aRows} retained samples, {result.aOmitted} missing/invalid, {result.aAmbiguous} ambiguous same-time samples excluded. Comparison: {result.bRows} retained samples, {result.bOmitted} missing/invalid, {result.bAmbiguous} ambiguous samples excluded.</p><p className="small muted">Baseline: {result.aBins} eligible bins · Comparison: {result.bBins} eligible bins. {(request.end-request.start)%60>0?'The final bin is partial ('+((request.end-request.start)%60)+' s); each matched bin has equal weight.':'All requested bins are one minute.'}</p><p className="small muted">Baseline boot: <span className="analytics-exact">{request.a}</span><br/>Comparison boot: <span className="analytics-exact">{request.b}</span></p></div>
   {!result.points.length?<p>No overlapping numeric uptime bins; try another retained window.</p>:<>
    <p className="small muted">Each bin is an arithmetic sample mean; summary gives equal weight to matched bins. {request.metric==='download'||request.metric==='upload'?'Interval rates are approximate numeric conversions of exact byte strings, assigned by interval end; not exact totals.':''} Missing bins are excluded, not zero.</p>
    <div className="monitor-comparison-summary">{(['a','b'] as const).map(k=><div className="monitor-comparison-metric" key={k}><strong>{k==='a'?'Baseline':'Comparison'} matched-bin mean</strong><h4>{display(result[k]?.mean)}</h4><p>Min {display(result[k]?.min)} · max {display(result[k]?.max)}</p></div>)}</div>
    <div className="analytics-heading"><h4>Matched uptime bins</h4><span className="analytics-count">{result.points.length} of {result.possibleBins} matched</span></div><div className="analytics-legend analytics-shape-legend"><span data-series="0">Baseline</span><span data-series="1">Comparison</span></div>
    <V2PlotFrame label="Matched uptime bin comparison chart" xMin={request.start} xMax={request.end} yMin={min} yMax={max} yUnit={bootMetrics[request.metric].unit} compact={result.points.length<=2} xLabel={v=>fmt(v)+' s'}>{({x,y})=>result.points.map(p=>{
      const px=x(p.start_s);
      return <g key={p.start_s}><line x1={px} x2={px} y1={y(p.a)} y2={y(p.b)} stroke="currentColor" opacity=".3"/><circle cx={px} cy={y(p.a)} r="4" fill="var(--chart-primary)"><title>Baseline: {comparisonNumber(p.a)} {bootMetrics[request.metric].unit} · uptime {p.start_s}–{p.end_s} s · {p.a_count} samples</title></circle><rect x={px-3} y={y(p.b)-3} width="6" height="6" fill="var(--chart-secondary)"><title>Comparison: {comparisonNumber(p.b)} {bootMetrics[request.metric].unit} · uptime {p.start_s}–{p.end_s} s · {p.b_count} samples</title></rect></g>;
    })}</V2PlotFrame>
    <p className="small muted">Circles: baseline. Squares: comparison. Identical positions can overlap; the table distinguishes both measurements. Plotted bin means and sample counts are in the horizontally scrollable table below.</p>
    <div className="analytics-table" role="region" tabIndex={0} aria-label="Matched uptime bins scroll area" style={{overflowX:'auto'}}><table><caption>Matched uptime bins only — per-bin arithmetic means ({bootMetrics[request.metric].unit}); end exclusive. Sample counts are independent. Rounded display; exported numeric means retain original precision.</caption><thead><tr>{['Uptime (s)','Baseline mean','Baseline samples','Comparison mean','Comparison samples'].map(x=><th key={x} scope="col">{x}</th>)}</tr></thead><tbody>{result.points.map(p=><tr key={p.start_s}><th scope="row">{p.start_s}–{p.end_s}</th><td>{comparisonNumber(p.a)}</td><td>{p.a_count}</td><td>{comparisonNumber(p.b)}</td><td>{p.b_count}</td></tr>)}</tbody></table></div>
    <div role="group" aria-label="Export matched uptime comparison">{(['json','csv'] as const).map(format=><Button key={format} disabled={comparison.refreshing||!!comparison.refreshError} onClick={()=>{try{
     downloadV2Export({device:id,kind:'firmware-comparison',timezone:'UTC',metadata:{baseline:boots.find(x=>x.boot_id===request.a),comparison:boots.find(x=>x.boot_id===request.b),metric:request.metric,unit:bootMetrics[request.metric].unit,start_uptime_s:request.start,end_uptime_s:request.end,revision:result.revision,retention_epoch:result.epoch,matched_bins:result.points.length,possible_bins:result.possibleBins,scope:'matched retained one-minute bins only; equal-weight sample means; not causal evidence'}},result.points,format);setError('');setExportStatus(format.toUpperCase()+' download requested for the matched bins.');
    }catch(e){setExportStatus('');setError(actionError(e));}}}>Export comparison {format.toUpperCase()}</Button>)}</div>
   </>}
  </>}</QueryState>}
  {error&&<p role="alert">{error}</p>}{exportStatus&&<p role="status">{exportStatus}</p>}
 </section>;
}
