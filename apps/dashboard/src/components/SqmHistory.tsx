import { lazy, Suspense, useState } from 'react';
import { db } from '../lib/client';
import { useMonitor, useQuery } from '../lib/data';
import { fmt, num, rows, summaryRefreshBucket, type Row, type Sample } from '../lib/model';
import { Card, Empty, QueryState } from './ui/primitives';

const Chart=lazy(()=>import('./Chart'));
const LIMIT=480;
const HOUR=3600000;
type Observation={time:number;boot:string;queues:Row[]};

export function shaperObservations(raw:Row[],from:number,to:number):Observation[]{
  const seen=new Set<string>();
  const observations:Observation[]=[];
  for(const row of raw){
    const effective=Date.parse(String(row.effective_at)),sample=num(row.uptime_s),collector=num(row.qdisc_uptime_s);
    const boot=typeof row.boot_id==='string'?row.boot_id:'';
    if(!boot||!Number.isFinite(effective)||sample===null||collector===null||collector<0||sample<collector||sample-collector>3600)continue;
    const time=effective-(sample-collector)*1000;
    if(time<from||time>=to)continue;
    const key=JSON.stringify([boot,collector]);
    if(seen.has(key))continue;
    seen.add(key);
    observations.push({time,boot,queues:row.qdisc_status==='observed'?rows(row.qdiscs).filter(q=>q.kind==='cake'&&typeof q.interface==='string'&&typeof q.handle==='string'):[]});
  }
  return observations.sort((a,b)=>a.time-b.time);
}

export function queueKey(q:Row){return JSON.stringify([q.interface,q.handle]);}
export function shaperSeries(observations:Observation[],key:string):Sample[]{
  const data:Sample[]=[];
  const point=(time:number,value:number|null):Sample=>({bucket:new Date(time).toISOString(),cpu_pct:null,mem_available_kb:null,temp_c:null,rx_bytes_delta:null,tx_bytes_delta:null,elapsed_s:null,shaper_rate_mbps:value});
  let previous:Observation|undefined;
  for(const o of observations){
    if(previous&&previous.boot!==o.boot)data.push(point((previous.time+o.time)/2,null));
    const q=o.queues.find(q=>queueKey(q)===key);
    const bps=num(q?.bandwidth_bps);
    data.push(point(o.time,bps!==null&&bps>0&&q?.rate_mode!=='unlimited'?bps/1e6:null));
    previous=o;
  }
  return data;
}

export function SqmHistory(){
  const {device,range,refreshAt}=useMonitor();
  const [selection,setSelection]=useState('');
  const end=range.live?refreshAt:Date.parse(range.to);
  const start=Math.max(Date.parse(range.from),end-HOUR);
  const result=useQuery(async signal=>{
    if(!device||!db||!Number.isFinite(start)||!Number.isFinite(end)||start>=end)return {data:{raw:[] as Row[],start,end},error:null};
    const {data,error}=await db.from('metric_samples')
      .select('effective_at,boot_id,uptime_s,seq,qdiscs:detail->qdiscs,qdisc_status:detail->>qdisc_status,qdisc_uptime_s:detail->qdisc_uptime_s')
      .eq('device_id',device.id).gte('effective_at',new Date(start).toISOString()).lt('effective_at',new Date(end).toISOString())
      .not('detail->>qdisc_uptime_s','is',null)
      .order('effective_at',{ascending:false}).order('boot_id',{ascending:false}).order('seq',{ascending:false})
      .limit(LIMIT+1).abortSignal(signal);
    return {data:{raw:(data??[]) as Row[],start,end},error};
  },[device?.id,range.live,range.live?'live':range.from,range.live?'live':range.to],[range.live?summaryRefreshBucket(refreshAt):0]);
  const raw=result.data?.raw??[];
  const observations=result.data?shaperObservations(raw.slice(0,LIMIT),result.data.start,result.data.end):[];
  const options=new Map<string,string>();
  for(const o of observations)for(const q of o.queues)options.set(queueKey(q),`${String(q.interface)} · ${String(q.handle)}`);
  const key=options.has(selection)?selection:options.keys().next().value??'';
  const data=shaperSeries(observations,key);
  const values=data.map(d=>d.shaper_rate_mbps).filter((v):v is number=>typeof v==='number');
  const chartRange=result.data&&Number.isFinite(result.data.start)&&Number.isFinite(result.data.end)?{from:new Date(result.data.start).toISOString(),to:new Date(result.data.end).toISOString(),live:range.live,hours:Math.min(range.hours,1)}:range;
  return <Card title="Recent CAKE rate changes" description="Last hour within the selected time range. Sampled kernel bandwidth settings, not achieved speed; intermediate changes may be missed. Live history refreshes about every two minutes.">
    <QueryState {...result} empty={!observations.length} emptyTitle="No recent shaper observations" emptyMessage="Raw rate history begins with compatible telemetry; older or pruned observations are unavailable.">
      {options.size>0?<><label className="small">Queue <select aria-label="CAKE queue history" value={key} onChange={e=>setSelection(e.target.value)}>{Array.from(options,([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
        {values.length?<><div className="chart-summary"><span>Observed minimum <strong>{fmt(Math.min(...values),' Mbps',2)}</strong></span><span>Observed maximum <strong>{fmt(Math.max(...values),' Mbps',2)}</strong></span><span>Rate observations <strong>{values.length}</strong></span></div>
          <Suspense fallback={<div role="status">Loading chart…</div>}><Chart data={data} metric="shaper_rate_mbps" label="Sampled CAKE bandwidth" unit=" Mbps" height={220} group="sqm-rate" rangeOverride={chartRange}/></Suspense></>:<Empty title="No finite shaping rates">Unlimited, unavailable and missing rates are not zero.</Empty>}
      </>:<Empty title="No CAKE queue in these observations">The queries may have failed or the queues may have been removed.</Empty>}
      {raw.length>LIMIT&&<p className="notice warn">History capped to the latest {LIMIT} reports; earlier observations are not included.</p>}
    </QueryState>
  </Card>;
}
