import type {Overview} from '@nicx/shared/v2/overview';
import {availableMemory} from './v2-evidence';
import {formatMeasuredRate} from './v2-display-rate';
import {coreValues,exactBytes,currentMeasuredInterval,observationState} from './v2-live';

export const trendMetrics=[
 {id:'download',label:'Download',stream:'traffic',unit:'Mbps'},
 {id:'upload',label:'Upload',stream:'traffic',unit:'Mbps'},
 {id:'cpu',label:'CPU',stream:'cpu',unit:'%'},
 {id:'memory',label:'Available RAM',stream:'memory',unit:'MiB'}
] as const;
type Metric=typeof trendMetrics[number]['id'];
export type TrendPoint={key:string;at:number;value:number;display?:string};
export type SessionTrend={identity:string;series:Partial<Record<Metric,TrendPoint[]>>};
export const emptyTrend:SessionTrend={identity:'',series:{}};
const windowMs=30*60*1000;
export function pruneSessionTrend(trend:SessionTrend,end:number):SessionTrend{
 if(!Number.isFinite(end))return trend;
 let changed=false;
 const series={...trend.series};
 for(const m of trendMetrics){
  const prior=series[m.id];
  if(!prior)continue;
  const kept=prior.filter(p=>p.at>=end-windowMs&&p.at<=end);
  if(kept.length!==prior.length){series[m.id]=kept;changed=true;}
 }
 return changed?{identity:trend.identity,series}:trend;
}

// Browser session only. Never interpolate, persist, or repeat the same
// accepted observation. Clock-uncertain and prior-policy values are excluded.
export function appendSessionTrend(previous:SessionTrend,o:Overview,current:boolean):SessionTrend{
 const identity=o.device_id+':'+(o.live?.active_producer_key??'')+':'+(o.cadence?.revision??'');
 const base=previous.identity===identity?previous:{identity,series:{}};
 const end=Date.parse(o.observed_at);
 if(!Number.isFinite(end))return base;
 const pruned=pruneSessionTrend(base,end);
 if(!current||!o.live||!o.cadence)return pruned;
 const series={...pruned.series};
 const memory=availableMemory(o),traffic=coreValues(o,'traffic'),duration=currentMeasuredInterval(o,'traffic');
 const rate=(bytes:unknown)=>{const exact=exactBytes(bytes);return exact!==null&&duration!==null&&formatMeasuredRate(exact,duration)!=='—'?Number(exact)*8/duration/1000000:null;};
 const values:Record<Metric,unknown>={
  download:rate(traffic?.rx_bytes_delta),
  upload:rate(traffic?.tx_bytes_delta),
  cpu:coreValues(o,'cpu')?.cpu_pct,
  memory:memory?memory.availableKiB/1024:null
 };
 for(const m of trendMetrics){
  const st=observationState(o,m.stream),r=st.observation,raw=values[m.id];
  const old=[...(series[m.id]??[])];
  const value=raw==null?NaN:Number(raw);
  const at=Date.parse(r?.effective_at??'');
  if(r&&st.quality==='Valid'&&st.policy==='enabled'&&!st.prior&&!st.priorPolicy&&
   r.policy_revision===o.cadence.revision&&r.clock_quality===2&&
   st.freshness==='within reported publication window'&&
   Number.isFinite(value)&&value>=0&&(m.id!=='cpu'||value<=100)&&at>=end-windowMs&&at<=end){
   const key=r.producer_key+':'+r.revision;
   if(!old.some(p=>p.key===key)&&(!old.length||at>old[old.length-1].at))old.push({key,at,value,...(m.id==='download'||m.id==='upload'?{display:formatMeasuredRate(m.id==='download'?traffic?.rx_bytes_delta:traffic?.tx_bytes_delta,duration)}:{})});
  }
  series[m.id]=old.slice(-60);
 }
 return {identity,series};
}
