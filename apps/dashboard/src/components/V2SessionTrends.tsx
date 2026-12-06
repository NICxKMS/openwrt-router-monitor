import './v2-analytics.css';
import {useEffect,useState,useRef} from 'react';
import type {Overview} from '@nicx/shared/v2/overview';
import {Activity,ArrowUpRight} from 'lucide-react';
import {appendSessionTrend,emptyTrend,pruneSessionTrend,trendMetrics,type TrendPoint} from '../lib/v2-session-trend';
import {useDisplayTime} from '../lib/v2-timezone';
import {formatMbps} from '../lib/v2-display-rate';
import {Button} from './ui/primitives';
import type {NavigateProduct} from './V2ProductHome';

function TrendPlot({points,label,unit}:{points:TrendPoint[];label:string;unit:string}){
 const when=useDisplayTime(),first=points[0],last=points.at(-1)!;
 const min=Math.min(...points.map(p=>p.value)),max=Math.max(...points.map(p=>p.value));
 const low=unit==='%'?0:min,high=unit==='%'?100:max;
 const fmt=(v:number)=>unit==='Mbps'?formatMbps(v):v.toLocaleString(undefined,{maximumFractionDigits:2})+' '+unit;
 return <figure className="product-session-plot">
  <div className="analytics-session-value"><strong>{last.display??fmt(last.value)}</strong><span className="small muted">Latest sample</span></div><svg viewBox="0 0 240 64" role="img" aria-label={label+' observed session samples: '+points.length+' points; minimum '+fmt(min)+', maximum '+fmt(max)}>
   {[8,32,56].map(y=><line key={y} x1="6" x2="234" y1={y} y2={y} stroke="currentColor" opacity=".12"/>)}
   {points.map(p=><circle key={p.key} cx={6+228*(last.at===first.at?.5:(p.at-first.at)/(last.at-first.at))} cy={56-48*(high===low?.5:(p.value-low)/(high-low))} r={p.key===last.key?4:2.5} fill="var(--chart-primary)"><title>{when(new Date(p.at).toISOString())}: {p.display??fmt(p.value)}</title></circle>)}
  </svg>
  <figcaption className="small muted">{points.length} samples · {((last.at-first.at)/1000).toLocaleString()} s span · {fmt(min)} – {fmt(max)} · {unit==='%'?'0–100% scale':'Observed range scale'}</figcaption>
  <span className="small muted">Last: {when(new Date(last.at).toISOString())}</span>
 </figure>;
}
export default function V2SessionTrends({overview,current,go}:{overview:Overview;current:boolean;go:NavigateProduct}){
 const [trend,setTrend]=useState(emptyTrend);
 const anchor=useRef<{snapshot:Overview;localAt:number}|null>(null);
 useEffect(()=>{
  if(anchor.current?.snapshot!==overview)anchor.current={snapshot:overview,localAt:performance.now()};
  const serverAt=Date.parse(overview.observed_at),localAt=anchor.current.localAt;
  const estimatedNow=()=>serverAt+Math.max(0,performance.now()-localAt);
  setTrend(old=>pruneSessionTrend(appendSessionTrend(old,overview,current),estimatedNow()));
  // Age relative to the accepted server snapshot, not the browser wall clock.
  // Pausing or hiding the tab cannot extend the lifetime of retained points.
  const expire=()=>setTrend(old=>pruneSessionTrend(old,estimatedNow()));
  const timer=setInterval(expire,15000);
  document.addEventListener('visibilitychange',expire);
  return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',expire);};
 },[overview,current]);
 const identity=overview.device_id+':'+(overview.live?.active_producer_key??'')+':'+(overview.cadence?.revision??'');
 const series=trend.identity===identity?trend.series:{};
 const ready=trendMetrics.filter(m=>(series[m.id]?.length??0)>=2);
 return <section className={"product-session analytics-session"+(ready.length?"":" analytics-session-waiting")} aria-label="Observed session trends">
  <div className="product-section-title"><Activity size={20} aria-hidden="true"/><div><h3>Observed this visit</h3><p className="small muted">Confirmed samples during this visit, up to 30 minutes. Not retained history.</p></div></div>
  {ready.length===0?<p className="small muted">Waiting for at least two confirmed observations of a metric. Use the measurement history links to inspect existing retained records.</p>:<><div className="product-session-grid">{ready.map(m=>{const points=series[m.id]??[];return <div key={m.id} className="product-session-item"><strong>{m.label}</strong><TrendPlot points={points} label={m.label} unit={m.unit}/><Button variant="ghost" aria-label={"Open retained "+m.label.toLowerCase()+" history"} onClick={()=>go({page:'Explore',stream:m.stream,...(m.id==="upload"?{chartMetric:"secondary" as const}:{})})}>Open history <ArrowUpRight size={15} aria-hidden="true"/></Button></div>;})}</div>{ready.length<trendMetrics.length&&<p className="small muted">Still collecting: {trendMetrics.filter(m=>!ready.includes(m)).map(m=>m.label).join(", ")}.</p>}</>}
  {!current&&<p className="small muted">Current read not confirmed; retained session points are not live.</p>}
 </section>;
}
