import {useEffect,useState} from 'react';
import type {Overview} from '@nicx/shared/v2/overview';
import {monthlyUsageSchema} from '@nicx/shared/v2/billing';
import {alertMetricSchema} from '@nicx/shared/v2/alerts';
import {ownerApi,db} from '../lib/client';
import {useV2Query} from '../lib/query';
import {useDisplayTime} from '../lib/v2-timezone';
import {decimalGB} from '../lib/v2-format';
import {availableMemory,healthEvidence,billingEvidence} from '../lib/v2-evidence';
import {coreValues,currentSelective,intervalMbps,measuredInterval,observationState} from '../lib/v2-live';
import type {ViewIntent} from '../lib/v2-view-intent';
import {Button,QueryState} from './ui/primitives';

export type NavigateProduct=(view:ViewIntent)=>void;
const fmt=(v:unknown,unit:string)=>typeof v==='number'&&Number.isFinite(v)?v.toLocaleString(undefined,{maximumFractionDigits:2})+' '+unit:'—';
const rate=(v:string|null)=>v===null?'—':Number(v)>0&&Number(v)<.01?v+' Mbps':Number(v).toLocaleString(undefined,{maximumFractionDigits:2,notation:Number(v)>=100000?'compact':'standard'})+' Mbps';
export function EvidenceStatus({overview,current,go}:{overview:Overview;current:boolean;go:NavigateProduct}){
 const when=useDisplayTime(),e=healthEvidence(overview,current);
 return <section className="product-status" aria-label="Connection and reporting health">
  <div className="product-status-row"><div><h3>Internet probe</h3><strong data-tone={e.internet.tone}>{e.internet.fresh?'':'Last report: '}{e.internet.text}</strong><p className="small muted">{e.internet.latency==null?'Latency unknown':fmt(e.internet.latency,'ms')} · {e.internet.reason}</p></div><Button onClick={()=>go({page:'Network',section:'internet'})}>Inspect probes</Button></div>
  <div className="product-status-row"><div><h3>Router reporting</h3><strong data-tone={e.reporting.tone}>{current?'':'Last report: '}{e.reporting.text}</strong><p className="small muted">Last upload: {when(overview.live?.last_active_receipt_at)}</p></div><Button onClick={()=>go({page:'Reporting'})}>Check reporting</Button></div>
  <div className="product-status-row"><div><h3>Cloud maintenance</h3><strong data-tone={e.maintenance.tone}>{current?'':'Last report: '}{e.maintenance.text}</strong><p className="small muted">Last completion: {when(overview.maintenance.last_run_at)}</p></div></div>
 </section>;
}
export function VitalSummary({overview,area='all',current,go}:{overview:Overview;area?:'all'|'network'|'system';current:boolean;go:NavigateProduct}){
 const memory=availableMemory(overview),traffic=coreValues(overview,'traffic'),duration=measuredInterval(overview.live?.summary.traffic),cpu=coreValues(overview,'cpu')?.cpu_pct,temp=coreValues(overview,'temperature')?.temp_c,pressure=currentSelective(overview,'pressure');
 const metrics=[
  {stream:'traffic',name:'Download',value:rate(intervalMbps(traffic?.rx_bytes_delta,duration)),hint:duration===null?'Measured interval unknown':duration+' s measured interval'},
  {stream:'traffic',name:'Upload',value:rate(intervalMbps(traffic?.tx_bytes_delta,duration)),hint:duration===null?'Measured interval unknown':duration+' s measured interval'},
  {stream:'memory',name:'Available RAM',value:memory?fmt(memory.availableKiB/1024,'MiB'):'—',hint:memory?'of '+fmt(memory.totalKiB/1024,'MiB')+' Linux-managed':'Managed memory unavailable'},
  {stream:'cpu',name:'CPU',value:typeof cpu==='number'&&cpu>=0&&cpu<=100?fmt(cpu,'%'):'—',hint:'Overall utilization'},
  {stream:'pressure',name:'Memory pressure',value:fmt(pressure?.psi_full_avg10,'%'),hint:'PSI full avg10 · some '+fmt(pressure?.psi_some_avg10,'%')},
  {stream:'temperature',name:'Temperature',value:typeof temp==='number'&&temp>=-100&&temp<=200?fmt(temp,'°C'):'—',hint:'Reported sensor'}
 ].filter(m=>area==='all'||(area==='network'?m.stream==='traffic':m.stream!=='traffic'));
 return <section className="product-vitals" aria-label="Current measurements"><h3>Last observed measurements</h3><div className="product-vital-grid">{metrics.map(m=>{const state=observationState(overview,m.stream),normal=current&&state.quality==='Valid'&&state.freshness==='within reported publication window'&&state.policy==='enabled';return <div className="product-vital" key={m.name}><span className="muted">{m.name}</span><strong>{m.value}</strong><span className="small muted">{m.hint}</span><span className="small muted">{normal?'Reported '+(state.ageMs===null?'at unknown time':state.ageMs<60000?Math.floor(state.ageMs/1000)+'s before snapshot':Math.floor(state.ageMs/60000)+'m before snapshot'):state.quality+' · '+(state.policy==='disabled'?'Disabled by reported policy':state.freshness)+(current?'':' · retained read')}</span></div>;})}</div>{area==='all'&&<div className="product-actions"><Button onClick={()=>go({page:'Network',section:'internet'})}>Network details</Button><Button onClick={()=>go({page:'System',section:'resources'})}>System resources</Button></div>}</section>;
}
function BillingPreview({id,manual,go}:{id:string;manual:number;go:NavigateProduct}){
 const when=useDisplayTime(),[reload,setReload]=useState(0),[clock,setClock]=useState(()=>Date.now());
 const q=useV2Query(async signal=>{const data=monthlyUsageSchema.parse(await ownerApi('/api/v2/devices/'+id+'/monthly-usage?mode=billing_cycle&scope=combined',undefined,'GET',signal));if(data.scope!=='combined'||data.mode!=='billing_cycle')throw Error('Unexpected usage scope');return {data,error:null};},[id],[manual,reload]);
 useEffect(()=>{const timer=setInterval(()=>{if(document.visibilityState==='visible')setClock(Date.now());},30000);const resume=()=>setClock(Date.now());document.addEventListener('visibilitychange',resume);return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',resume);};},[]);
 const data=q.data,coverage=data?billingEvidence(data.current):null,expired=!!data&&(clock>=Date.parse(data.end_at)||clock<Date.parse(data.start_at)),total=data?.current.rx_bytes_exact!=null&&data.current.tx_bytes_exact!=null?String(BigInt(data.current.rx_bytes_exact)+BigInt(data.current.tx_bytes_exact)):null;
 return <section className="product-preview" aria-label="Current billing cycle"><h3>Current billing cycle</h3><QueryState {...q}>{data&&<>{expired?<p className="notice warn">The billing period has changed or the clock is uncertain. Refresh usage.</p>:<><strong className="product-total">{decimalGB(total)}</strong><p>Recorded combined WAN usage · {data.start_date} → {data.end_date} (end exclusive)</p><p className="small muted">Download {decimalGB(data.current.rx_bytes_exact)} · Upload {decimalGB(data.current.tx_bytes_exact)}</p>{data.policy_scope==='combined'&&data.quota_gb!=null&&total!==null&&<><progress max={100} value={Math.min(100,Number(BigInt(total)*10000n/(BigInt(data.quota_gb)*1000000000n))/100)} aria-label="Known usage as a share of configured quota"/><p className="small muted">Configured quota {data.quota_gb} GB</p></>}<p className="small muted">Billing timezone: {data.timezone}</p>
 <p className="small muted">{coverage?.rx!=null&&coverage.tx!=null?'Reported elapsed-time coverage: download '+coverage.rx.toFixed(2)+'% · upload '+coverage.tx.toFixed(2)+'%':'Reported wall-time coverage unavailable.'}{coverage?.limited?' Coverage is retention or fragmentation limited.':''}</p>
 {(coverage?.boundary||coverage?.unallocated)&&<p className="notice warn">Some bytes cannot be allocated exactly to this period. See Usage for accounting evidence.</p>}
 <p className="small muted">Not an ISP meter. Missing or uncertain intervals can understate usage.</p></>}<p className="small muted">Read {when(q.refreshedAt)}</p></>}</QueryState><div className="product-actions">{expired&&<Button onClick={()=>{setClock(Date.now());setReload(v=>v+1);}}>Refresh usage</Button>}<Button onClick={()=>go({page:'Usage',section:'period',cycle:true})}>View billing cycle</Button></div></section>;
}
const incidentNames:Record<string,string>={cpu:'CPU utilization',memory:'Memory utilization',mem_available_kb:'Available memory',temperature:'Temperature',latency_ms:'Probe latency',loss_pct:'Probe packet loss',memory_psi_full_avg10:'Memory pressure',conntrack_pct:'Connection tracking utilization',offline:'Missing router receipt',cloud_gap:'Cloud maintenance delay',reboot:'Router reboot',oom:'Kernel OOM report',allocation_failure:'Kernel allocation failure',ath11k:'Wireless driver incident',billing_quota:'Billing quota reached',reachability_ipv4:'IPv4 probe failure',reachability_ipv6:'IPv6 probe failure',reachability_dns:'DNS probe failure'};
function RecentIncidents({id,go,manual}:{id:string;go:NavigateProduct;manual:number}){
 const when=useDisplayTime(),q=useV2Query(async signal=>{const r=await db!.schema('monitor_v2').from('alert_incidents').select('id,metric,opened_at,resolved_at').eq('device_id',id).order('resolved_at',{ascending:false,nullsFirst:true}).order('opened_at',{ascending:false}).order('id').limit(5).abortSignal(signal);if(r.error)return {data:null,error:r.error};if(!Array.isArray(r.data)||r.data.length>5||r.data.some(a=>!alertMetricSchema.safeParse(a.metric).success))throw Error('Unexpected incident preview');return {data:r.data,error:null};},[id],[manual]);
 return <QueryState {...q}>{q.data&&<><p className="small muted">Up to five returned incidents, open first · Read {when(q.refreshedAt)}</p>{q.data.length?q.data.map(a=><div className="product-event" key={a.id}><strong>{incidentNames[a.metric]??a.metric.replaceAll('_',' ')}</strong><span>{a.resolved_at?'Closed':'Open'} · {when(a.opened_at)}</span></div>):<p>No incidents returned. This does not prove nothing happened.</p>}</>}<Button onClick={()=>go({page:'Activity',section:'incidents'})}>Open incident activity</Button></QueryState>;
}
export default function V2ProductHome({id,overview,current,manual,go}:{id:string;overview:Overview;current:boolean;manual:number;go:NavigateProduct}){
 const [incidents,setIncidents]=useState(false);
 return <div className="product-home"><EvidenceStatus overview={overview} current={current} go={go}/>{!overview.live?<section className="product-preview"><h3>Waiting for router registration</h3><p>Connect the existing identity or enroll a genuinely new router in LuCI.</p><Button onClick={()=>go({page:'Settings',section:'connection'})}>Router connection</Button></section>:<>
 <div className="product-home-grid"><VitalSummary overview={overview} current={current} go={go}/><BillingPreview id={id} manual={manual} go={go}/></div>
 <section className="product-preview" aria-label="Recent activity"><h3>Recent reported activity</h3>{incidents?<RecentIncidents id={id} go={go} manual={manual}/>:<><p className="small muted">Incidents have not been loaded.</p><div className="product-actions"><Button onClick={()=>setIncidents(true)}>Load recent incidents</Button><Button onClick={()=>go({page:'Activity',section:'incidents'})}>View activity</Button></div></>}</section></>}
 </div>;
}
