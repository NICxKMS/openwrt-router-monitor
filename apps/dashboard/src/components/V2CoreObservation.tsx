import {exactBytes,measuredInterval,type LiveObservation} from '../lib/v2-live';
import {formatMeasuredRate} from '../lib/v2-display-rate';

const unknown='Not reported';
const number=(value:unknown,min:number,max=Infinity)=>typeof value==='number'&&Number.isFinite(value)&&value>=min&&value<=max?value:null;
const integer=(value:unknown,min:number,max=Number.MAX_SAFE_INTEGER)=>typeof value==='number'&&Number.isSafeInteger(value)&&value>=min&&value<=max?value:null;
const measured=(value:number|null,unit:string)=>value===null?unknown:String(value)+(unit?' '+unit:'');

// The overview carries scalar values independently of retained detail. Read
// only the selected observation, not a different producer or newer revision.
export function V2CoreObservation({stream,observation}:{stream:string;observation:LiveObservation}){
 const v=observation.status===1||observation.status===2?observation.values:null;
 let rows:[string,string][];
 switch(stream){
  case 'cpu':
   rows=[['Overall CPU utilization',measured(number(v?.cpu_pct,0,100),'%')],['1-minute load average',measured(number(v?.load1,0),'')]];
   break;
  case 'memory':{
   const total=integer(v?.mem_total_kb,1),available=total===null?null:integer(v?.mem_available_kb,0,total);
   rows=[['Linux-managed RAM',measured(total,'KiB')],['Available RAM',measured(available,'KiB')]];
   break;
  }
  case 'traffic':{
   const rx=exactBytes(v?.rx_bytes_delta),tx=exactBytes(v?.tx_bytes_delta),duration=v?measuredInterval(observation):null;
   const intervalRate=(bytes:string|null)=>{const rate=formatMeasuredRate(bytes,duration);return rate==='—'?unknown:rate;};
   rows=[['Combined download',rx===null?unknown:rx+' B'],['Combined upload',tx===null?unknown:tx+' B'],['Measured interval',measured(duration,'s')],['Download rate',intervalRate(rx)],['Upload rate',intervalRate(tx)]];
   break;
  }
  case 'temperature':
   rows=[['Reported temperature',measured(number(v?.temp_c,-100,200),'°C')]];
   break;
  default:return null;
 }
 return <section aria-label="Core observation values" className="stack">
  <dl className="ops-core-values">{rows.map(([label,value])=><div key={label}><dt>{label}</dt><dd className={stream==='traffic'&&label.startsWith('Combined')?"ops-exact-byte-scroll":undefined} tabIndex={stream==='traffic'&&label.startsWith('Combined')&&value!==unknown?0:undefined}>{value}</dd></div>)}</dl>
  {stream==='temperature'&&<p className="small muted">Reported sensor value. The collector does not supply a separate sensor breakdown.</p>}
  {stream==='cpu'&&<p className="small muted">Load average is a count of runnable or uninterruptible tasks averaged over time, not a CPU percentage.</p>}
  {stream==='traffic'&&<p className="small muted">Combined ledger interval only. Missing directions are unknown; individual interface counters can overlap.</p>}
 </section>;
}
