import { lazy, Suspense, useMemo, useState } from 'react';
import { db } from '../lib/client';
import { useMonitor, useQuery } from '../lib/data';
import { fmt, num, object, rows, summaryRefreshBucket, type Row, type Sample } from '../lib/model';
import { sparseObservations, type SparseObservation } from '../lib/sparse-history';
import { Card, Empty, QueryState } from './ui/primitives';
const Chart=lazy(()=>import('./Chart'));
const LIMIT=480, WINDOW=2*3600000;

// Adaptive process collection can double the configured cadence, up to
// 1800 seconds. Allow scheduling jitter, but do not bridge a long outage.
export function serviceContinuityMs(configured:unknown):number{
  const seconds=typeof configured==='number'&&Number.isInteger(configured)&&configured>=30&&configured<=1800?configured:60;
  return (Math.min(1800,seconds*2)+30)*1000;
}
export function serviceSeries(observations:SparseObservation[],name:string,maxGapMs=serviceContinuityMs(undefined)):Sample[]{
  const result:Sample[]=[];
  const point=(time:number,cpu:number|null,mem:number|null):Sample=>({
    bucket:new Date(time).toISOString(),cpu_pct:null,mem_available_kb:null,temp_c:null,
    rx_bytes_delta:null,tx_bytes_delta:null,elapsed_s:null,service_cpu_pct:cpu,service_memory_mib:mem
  });
  let previous:SparseObservation|undefined;
  for(const o of observations){
    if(previous&&(previous.boot!==o.boot||o.time-previous.time>maxGapMs))result.push(point((previous.time+o.time)/2,null,null));
    const group=rows(object(o.row.service_resources).rows).find(r=>r.name===name);
    const cpu=num(group?.cpu_pct),memory=num(group?.memory_bytes);
    result.push(point(o.time,cpu!==null&&cpu>=0&&cpu<=100?cpu:null,group?.memory_state==='active'&&memory!==null&&memory>=0?memory/1048576:null));
    previous=o;
  }
  return result;
}

// Mount the query only when the user asks for a history chart. No polling
// or query cost on ordinary CPU/Memory page visits.
export function ServiceHistory({focus}:{focus:'cpu'|'memory'}){
  const [open,setOpen]=useState(false);
  return <Card title="Recent service resource history" description="Inspect retained service CPU or verified cgroup RAM without collecting or storing additional telemetry.">
    <button className="btn" type="button" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?'Close service history':'Load service history'}</button>
    {open&&<History focus={focus}/>}
  </Card>;
}

function History({focus}:{focus:'cpu'|'memory'}){
  const {device,range,refreshAt}=useMonitor();
  const [selection,setSelection]=useState('');
  const end=range.live?refreshAt:Date.parse(range.to);
  const start=Math.max(Date.parse(range.from),end-WINDOW);
  const result=useQuery(async signal=>{
    if(!db||!device||!Number.isFinite(start)||!Number.isFinite(end)||start>=end)return {data:{raw:[] as Row[],start,end,capped:false},error:null};
    const read=(lo:number,hi:number,limit:number)=>db!.from('metric_samples')
      .select('effective_at,boot_id,uptime_s,seq,service_resources:detail->service_resources,service_resources_uptime_s:detail->service_resources_uptime_s')
      .eq('device_id',device.id).gte('effective_at',new Date(lo).toISOString()).lt('effective_at',new Date(hi).toISOString())
      .not('detail->>service_resources_uptime_s','is',null)
      .order('effective_at',{ascending:false}).order('boot_id',{ascending:false}).order('seq',{ascending:false})
      .limit(limit).abortSignal(signal);
    const main=await read(start,end,LIMIT+1);
    if(main.error)return {data:null,error:main.error};
    // Separate bounded trailing read: do not let newer out-of-window samples
    // displace the main history. Minimum agent cadence is 5s.
    const trailing=range.live?{data:[],error:null}:await read(end,end+3600000,721);
    if(trailing.error)return {data:null,error:trailing.error};
    const raw=[...(trailing.data??[]).slice(0,720),...(main.data??[]).slice(0,LIMIT)] as Row[];
    return {data:{raw,start,end,capped:(main.data?.length??0)>LIMIT||(trailing.data?.length??0)>720},error:null};
  },[device?.id,range.live,range.live?Math.min(range.hours*3600000,WINDOW):range.from,range.live?'live':range.to],[range.live?summaryRefreshBucket(refreshAt):0]);
  const observations=useMemo(()=>result.data?sparseObservations(result.data.raw,'service_resources_uptime_s',result.data.start,result.data.end):[],[result.data]);
  const names=useMemo(()=>Array.from(new Set(observations.flatMap(o=>rows(object(o.row.service_resources).rows).flatMap(r=>typeof r.name==='string'?[r.name]:[])))).sort(),[observations]);
  const name=names.includes(selection)?selection:names.includes('nicx-telemetry')?'nicx-telemetry':names[0]??'';
  const maxGapMs=serviceContinuityMs(device?.config?.process_interval);
  const data=useMemo(()=>serviceSeries(observations,name,maxGapMs),[observations,name,maxGapMs]);
  const metric=focus==='cpu'?'service_cpu_pct':'service_memory_mib';
  const unit=focus==='cpu'?'%':' MiB';
  const values=data.map(d=>d[metric]).filter((v):v is number=>typeof v==='number');
  const chartRange=result.data&&Number.isFinite(result.data.start)&&Number.isFinite(result.data.end)?{from:new Date(result.data.start).toISOString(),to:new Date(result.data.end).toISOString(),live:range.live,hours:Math.min(range.hours,2)}:range;
  return <QueryState {...result} empty={!observations.length} emptyTitle="No retained service observations" emptyMessage="History is limited to the last two hours within the selected window and the raw retention period.">
    {names.length?<><label className="small">Service <select aria-label="Service resource history" value={name} onChange={e=>setSelection(e.target.value)}>{names.map(n=><option key={n} value={n}>{n}</option>)}</select></label>
      {values.length?<><p className="small muted">Observed minimum {fmt(Math.min(...values),unit,2)} · maximum {fmt(Math.max(...values),unit,2)} · {values.length} measurements.</p>
      <Suspense fallback={<div role="status">Loading chart…</div>}><Chart data={data} metric={metric} label={focus==='cpu'?'Whole-router service CPU':'Verified charged service RAM'} unit={unit} height={220} group="service-resource" rangeOverride={chartRange}/></Suspense></>:<Empty title="No verified values for this service">Missing, partial and unavailable accounting is not zero.</Empty>}
    </>:<Empty title="No services in these observations"/>}
    <p className="small muted">Last two hours within the selected window. Observed service names can span restarts; CPU intervals and memory gauges are separate measurements. Missing reports, reboot gaps and intervals exceeding the current configured adaptive cadence plus jitter are not interpolated. Live refresh is approximately two minutes.</p>
    {result.data?.capped&&<p className="notice warn">History read reached its bounded report limit; some observations may be omitted.</p>}
  </QueryState>;
}
