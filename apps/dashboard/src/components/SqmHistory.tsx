import { lazy, Suspense, useMemo, useState } from 'react';
import { db } from '../lib/client';
import { useMonitor, useQuery } from '../lib/data';
import { fmt, num, object, rows, summaryRefreshBucket, type Row, type Sample } from '../lib/model';
import { Card, Empty, QueryState } from './ui/primitives';
import { sparseObservations } from '../lib/sparse-history';

const Chart=lazy(()=>import('./Chart'));
const LIMIT=720;
const HOUR=3600000;
type Observation={time:number;boot:string;uptime:number;queues:Row[]};

export function shaperObservations(raw:Row[],from:number,to:number):Observation[]{
  return sparseObservations(raw,'qdisc_uptime_s',from,to).map(({time,boot,row})=>({
    time,boot,uptime:num(row.qdisc_uptime_s)!,queues:row.qdisc_status==='observed'?rows(row.qdiscs).filter(q=>q.kind==='cake'&&typeof q.interface==='string'&&typeof q.handle==='string'):[]
  }));
}

export function queueKey(q:Row){return JSON.stringify([q.interface,q.handle]);}
// Exact subtraction before conversion: long-lived byte counters can exceed JS safe integers.
function unsignedCounter(v:unknown):bigint|null{
  if(typeof v==='number')return Number.isSafeInteger(v)&&v>=0?BigInt(v):null;
  if(typeof v!=='string'||!/^\d{1,20}$/.test(v))return null;
  const n=BigInt(v);
  return n<=18446744073709551615n?n:null;
}
function queueThroughput(before:Row|undefined,after:Row|undefined,seconds:number):number|null{
  if(!before||!after||!Number.isFinite(seconds)||seconds<=0||seconds>120||before.attachment!==after.attachment)return null;
  const a=unsignedCounter(before.bytes),b=unsignedCounter(after.bytes);
  const pa=unsignedCounter(before.packets),pb=unsignedCounter(after.packets);
  if(a===null||b===null||pa===null||pb===null||b<a||pb<pa||b-a>BigInt(Number.MAX_SAFE_INTEGER))return null;
  return Number(b-a)*8/seconds/1e6;
}
function nonnegative(v:unknown):number|null{
  const n=num(v);return n!==null&&n>=0?n:null;
}
export function shaperSeries(observations:Observation[],key:string):Sample[]{
  const data:Sample[]=[];
  const point=(time:number,value:number|null,throughput:number|null=null,avg:number|null=null,peak:number|null=null):Sample=>({
    bucket:new Date(time).toISOString(),cpu_pct:null,mem_available_kb:null,temp_c:null,
    rx_bytes_delta:null,tx_bytes_delta:null,elapsed_s:null,shaper_rate_mbps:value,
    qdisc_throughput_mbps:throughput,qdisc_avg_delay_ms:avg,qdisc_peak_delay_ms:peak
  });
  let previous:Observation|undefined;
  let priorQueue:Row|undefined;
  for(const o of observations){
    const seconds=previous?o.uptime-previous.uptime:0;
    const sameBoot=previous?.boot===o.boot;
    const coherent=!!previous&&sameBoot&&seconds>0&&seconds<=120&&Math.abs((o.time-previous.time)/1000-seconds)<=5;
    if(previous&&!coherent)data.push(point((previous.time+o.time)/2,null));
    const matches=o.queues.filter(q=>queueKey(q)===key);
    const q=matches.length===1?matches[0]:undefined;
    const bps=num(q?.bandwidth_bps);
    data.push(point(o.time,bps!==null&&bps>0&&q?.rate_mode!=='unlimited'?bps/1e6:null,
      coherent?queueThroughput(priorQueue,q,seconds):null,
      nonnegative(q?.max_tin_avg_delay_ms),nonnegative(q?.max_tin_peak_delay_ms)));
    previous=o;priorQueue=q;
  }
  return data;
}

// Each probe has its own completion time; never align a sequential probe
// to a different queue observation or forward-fill a missing RTT.
export function probeSeries(raw:Row[],from:number,to:number):Sample[]{
  const data:Sample[]=[];
  for(const family of ['ipv4','ipv6','gateway'] as const){
    const metric=`${family}_rtt_ms` as const;
    const point=(time:number,value:number|null):Sample=>({bucket:new Date(time).toISOString(),cpu_pct:null,mem_available_kb:null,temp_c:null,rx_bytes_delta:null,tx_bytes_delta:null,elapsed_s:null,[metric]:value});
    const observations=sparseObservations(raw.flatMap(row=>{
      const probe=object(object(row.connectivity)[family]);
      const stamp=num(probe.observation_uptime_s),group=num(row.connectivity_uptime_s);
      if(group===null)return [];
      // A disabled/missing family is an explicit gap. Never use a group
      // timestamp to present legacy RTT as a precisely timed measurement.
      return [{...row,probe,probe_stamp:stamp!==null&&stamp<=group&&group-stamp<=60?stamp:group,precise:stamp!==null&&stamp<=group&&group-stamp<=60}];
    }),'probe_stamp',from,to);
    let previous:typeof observations[number]|undefined;
    for(const o of observations){
      if(previous&&(previous.boot!==o.boot||o.time-previous.time>120000))data.push(point((previous.time+o.time)/2,null));
      const probe=object(o.row.probe);
      data.push(point(o.time,o.row.precise===true&&probe.available===true&&probe.reachable===true?nonnegative(probe.latency_ms):null));
      previous=o;
    }
  }
  return data.sort((a,b)=>Date.parse(String(a.bucket))-Date.parse(String(b.bucket)));
}
export function SqmHistory(){
  const [open,setOpen]=useState(false);
  return <Card title="Recent CAKE rate changes" description="Compare sampled shaping bandwidth, queue throughput and independent probe RTT over the last hour of the selected range.">
    <button className="btn" type="button" aria-expanded={open} onClick={()=>setOpen(v=>!v)}>{open?'Close CAKE history':'Load CAKE history'}</button>
    {open&&<History/>}
  </Card>;
}

function History(){
  const {device,range,refreshAt}=useMonitor();
  const [selection,setSelection]=useState('');
  const end=range.live?refreshAt:Date.parse(range.to);
  const start=Math.max(Date.parse(range.from),end-HOUR);
  const result=useQuery(async signal=>{
    if(!device||!db||!Number.isFinite(start)||!Number.isFinite(end)||start>=end)return {data:{raw:[] as Row[],start,end,capped:false},error:null};
    const read=(lo:number,hi:number,limit:number)=>db!.from('metric_samples')
      .select('effective_at,boot_id,uptime_s,seq,qdiscs:detail->qdiscs,qdisc_status:detail->>qdisc_status,qdisc_uptime_s:detail->qdisc_uptime_s,connectivity:detail->connectivity,connectivity_uptime_s:detail->connectivity_uptime_s')
      .eq('device_id',device.id).gte('effective_at',new Date(lo).toISOString()).lt('effective_at',new Date(hi).toISOString())
      .or('detail->>qdisc_uptime_s.not.is.null,detail->>connectivity_uptime_s.not.is.null')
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
  },[device?.id,range.live,range.live?Math.min(range.hours*3600000,HOUR):range.from,range.live?'live':range.to],[range.live?summaryRefreshBucket(refreshAt):0]);
  const observations=useMemo(()=>result.data?shaperObservations(result.data.raw,result.data.start,result.data.end):[],[result.data]);
  const probes=useMemo(()=>result.data?probeSeries(result.data.raw,result.data.start,result.data.end):[],[result.data]);
  const hasRtt=probes.some(p=>p.ipv4_rtt_ms!=null||p.ipv6_rtt_ms!=null||p.gateway_rtt_ms!=null);
  const options=new Map<string,string>();
  for(const o of observations)for(const q of o.queues)options.set(queueKey(q),`${String(q.interface)} · ${String(q.handle)}`);
  const key=options.has(selection)?selection:options.keys().next().value??'';
  const data=useMemo(()=>shaperSeries(observations,key),[observations,key]);
  const values=data.map(d=>d.shaper_rate_mbps).filter((v):v is number=>typeof v==='number');
  const hasThroughput=data.some(d=>d.qdisc_throughput_mbps!=null);
  const hasDelay=data.some(d=>d.qdisc_avg_delay_ms!=null||d.qdisc_peak_delay_ms!=null);
  const chartRange=result.data&&Number.isFinite(result.data.start)&&Number.isFinite(result.data.end)?{from:new Date(result.data.start).toISOString(),to:new Date(result.data.end).toISOString(),live:range.live,hours:Math.min(range.hours,1)}:range;
  return <>
    <p className="small muted">Intermediate changes may be missed. Live history refreshes about every two minutes while this panel is open.</p>
    <QueryState {...result} empty={!observations.length} emptyTitle="No recent shaper observations" emptyMessage="Raw rate history begins with compatible telemetry; older or pruned observations are unavailable.">
      {options.size>0?<><label className="small">Queue <select aria-label="CAKE queue history" value={key} onChange={e=>setSelection(e.target.value)}>{Array.from(options,([id,label])=><option key={id} value={id}>{label}</option>)}</select></label>
        {values.length?<div className="chart-summary"><span>Observed minimum <strong>{fmt(Math.min(...values),' Mbps',2)}</strong></span><span>Observed maximum <strong>{fmt(Math.max(...values),' Mbps',2)}</strong></span><span>Rate observations <strong>{values.length}</strong></span></div>:<Empty title="No finite shaping rates">Unlimited, unavailable and missing rates are not zero.</Empty>}
        {(values.length>0||hasThroughput)&&<Suspense fallback={<div role="status">Loading chart…</div>}><Chart data={data} metric="sqm_rate_comparison" label="CAKE rate and queue throughput" unit=" Mbps" height={220} group="sqm-rate" rangeOverride={chartRange}/></Suspense>}
        {hasDelay&&<Suspense fallback={<div role="status">Loading chart…</div>}><Chart data={data} metric="sqm_queue_delay" label="CAKE queue delay" unit=" ms" height={200} group="sqm-rate" rangeOverride={chartRange}/></Suspense>}
        {hasRtt&&<Suspense fallback={<div role="status">Loading chart…</div>}><Chart data={probes} metric="sqm_probe_rtt" label="Independent connectivity probe RTT" unit=" ms" height={200} group="sqm-rate" rangeOverride={chartRange}/></Suspense>}
        <p className="small muted">Internet and gateway RTT are independently timed optional probes, not measurements of the selected queue or proof of congestion causation. Queue throughput is the interval change in CAKE's accounted sent bytes, not a speed test or whole-WAN goodput. Queue delay is CAKE's estimate, not Internet RTT. Missing, reset, ambiguous or widely separated counters are not interpolated; recreation with the same handle and increasing counters may be indistinguishable.</p>
      </>:<Empty title="No CAKE queue in these observations">The queries may have failed or the queues may have been removed.</Empty>}
      {result.data?.capped&&<p className="notice warn">History read reached its bounded report limit; some observations may be omitted.</p>}
    </QueryState>
  </>;
}
