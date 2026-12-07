// Same-uptime comparison of bounded, retained observations. Numeric means
// describe samples, not time-weighted uptime or causal firmware performance.
export type BootMetric='cpu'|'memory'|'temperature'|'download'|'upload';
export const bootMetrics:Record<BootMetric,{label:string;unit:string;stream:number}>={
 cpu:{label:'CPU utilization',unit:'%',stream:1},
 memory:{label:'Available memory',unit:'KiB',stream:2},
 temperature:{label:'Temperature',unit:'°C',stream:5},
 download:{label:'Download interval rate',unit:'Mbit/s',stream:3},
 upload:{label:'Upload interval rate',unit:'Mbit/s',stream:3}
};
export type BootRow={producer_key:string;seq:number;source_ms:number;interval_start_ms:number|null;status:number;cpu_pct?:number|null;mem_available_kb?:number|null;mem_total_kb?:number|null;temp_c?:number|null;rx_bytes_delta?:string|null;tx_bytes_delta?:string|null};
export const BOOT_ROW_LIMIT=500,BOOT_PRODUCER_LIMIT=64,BOOT_BIN_MS=60000;
export function validBootWindow(start:number,end:number){
 return Number.isSafeInteger(start)&&Number.isSafeInteger(end)&&start>=0&&end>start&&end<=10000000000&&end-start<=3600;
}
function metricValue(row:BootRow,metric:BootMetric,startMs:number):number|null{
 if(row.status!==1&&row.status!==2)return null;
 if(metric==='download'||metric==='upload'){
  const value=metric==='download'?row.rx_bytes_delta:row.tx_bytes_delta;
  if(typeof value!=='string'||!/^(0|[1-9]\d{0,19})$/.test(value)||BigInt(value)>18446744073709551615n||
   !Number.isSafeInteger(row.interval_start_ms)||row.interval_start_ms!<startMs||row.interval_start_ms!>=row.source_ms)return null;
  return Number(BigInt(value))*8/(row.source_ms-row.interval_start_ms!)/1000;
 }
 const n=metric==='cpu'?row.cpu_pct:metric==='memory'?row.mem_available_kb:row.temp_c;
 if(typeof n!=='number'||!Number.isFinite(n))return null;
 // Match compact-runtime.sql observation CHECK bounds before charting
 // unverified HTTP200 source values. Never clamp an impossible reading into
 // an apparently valid measurement; zero and valid partials stay numeric.
 if(metric==='cpu')return n>=0&&n<=100&&typeof row.interval_start_ms==='number'&&
  Number.isSafeInteger(row.interval_start_ms)&&row.interval_start_ms>=0&&row.interval_start_ms<row.source_ms?n:null;
 if(metric==='memory'){
  const total=row.mem_total_kb;
  return Number.isSafeInteger(n)&&n>=0&&typeof total==='number'&&
   Number.isSafeInteger(total)&&total>0&&n<=total?n:null;
 }
 return n>=-100&&n<=200?n:null;
}
export function compareBootSamples(a:BootRow[],b:BootRow[],metric:BootMetric,start:number,end:number){
 if(!validBootWindow(start,end)||a.length>BOOT_ROW_LIMIT||b.length>BOOT_ROW_LIMIT)throw new Error('Choose a shorter, valid uptime window.');
 const startMs=start*1000,endMs=end*1000;
 function bins(rows:BootRow[]){
  const byTime=new Map<number,BootRow[]>();
  for(const r of rows){
   if(!Number.isSafeInteger(r.source_ms)||r.source_ms<startMs||r.source_ms>=endMs)throw new Error('Observation outside the selected uptime window.');
   const list=byTime.get(r.source_ms)??[];
   list.push(r);byTime.set(r.source_ms,list);
  }
  const result=new Map<number,{sum:number;count:number}>();
  let omitted=0,ambiguous=0;
  for(const [time,list] of byTime){
   // Do not invent a preferred producer when overlapping retained samples
   // share a source timestamp (e.g. an interrupted agent generation).
   if(list.length!==1){ambiguous+=list.length;continue;}
   const value=metricValue(list[0],metric,startMs);
   if(value===null){omitted++;continue;}
   const bucket=Math.floor((time-startMs)/BOOT_BIN_MS);
   const acc=result.get(bucket)??{sum:0,count:0};
   acc.sum+=value;acc.count++;result.set(bucket,acc);
  }
  return {result,omitted,ambiguous};
 }
 const left=bins(a),right=bins(b);
 const points=[...left.result].flatMap(([i,x])=>{
  const y=right.result.get(i);
  return y?[{start_s:start+i*60,end_s:Math.min(end,start+(i+1)*60),a:x.sum/x.count,b:y.sum/y.count,a_count:x.count,b_count:y.count}]:[];
 }).sort((x,y)=>x.start_s-y.start_s);
 const summary=(key:'a'|'b')=>points.length?{mean:points.reduce((sum,x)=>sum+x[key],0)/points.length,min:Math.min(...points.map(x=>x[key])),max:Math.max(...points.map(x=>x[key]))}:null;
 return {points,a:summary('a'),b:summary('b'),possibleBins:Math.ceil((end-start)/60),aRows:a.length,bRows:b.length,aOmitted:left.omitted,bOmitted:right.omitted,aAmbiguous:left.ambiguous,bAmbiguous:right.ambiguous,aBins:left.result.size,bBins:right.result.size};
}
