import {useEffect,useRef,useState} from 'react';
import {Activity,ArrowDown,ArrowUp,ArrowUpRight,Cloud,Cpu,MemoryStick,Radio,Thermometer,Wifi,History,CalendarDays} from 'lucide-react';
import V2SessionTrends from './V2SessionTrends';
import type {Overview} from '@nicx/shared/v2/overview';
import {monthlyUsageSchema} from '@nicx/shared/v2/billing';
import {alertMetricSchema} from '@nicx/shared/v2/alerts';
import {ownerApi,db} from '../lib/client';
import {useV2Query} from '../lib/query';
import {useDisplayTime} from '../lib/v2-timezone';
import {displayUsage} from './v2-analytics-format';
import {formatMeasuredRate,quotaUsage} from '../lib/v2-display-rate';
import {availableMemory,healthEvidence,billingEvidence} from '../lib/v2-evidence';
import {coreValues,currentSelective,currentMeasuredInterval,observationState} from '../lib/v2-live';
import {validOffsetInstant} from '../lib/v2-date-guard';
import type {ViewIntent} from '../lib/v2-view-intent';
import {Button,QueryState} from './ui/primitives';

export type NavigateProduct=(view:ViewIntent)=>void;
const fmt=(v:unknown,unit:string)=>typeof v==='number'&&Number.isFinite(v)?v!==0&&Math.abs(v)<.01?(v<0?'>-0.01':'<0.01')+' '+unit:v.toLocaleString(undefined,{maximumFractionDigits:2})+' '+unit:'Not reported';
export function EvidenceStatus({overview,current,go,compact=false}:{overview:Overview;current:boolean;go:NavigateProduct;compact?:boolean}){
 const when=useDisplayTime(),e=healthEvidence(overview,current);
 const probeDisabled=e.internet.policy==='disabled';
 const hasProbeResult=e.internet.text!=='Reachability not established';
 const probeText=probeDisabled
  ? current?'Probe disabled by reported policy':'Last reported policy: probe disabled'
  : (e.internet.fresh||!hasProbeResult?'':'Last report: ')+e.internet.text;
 const reportingText=(current?'':'Last report: ')+e.reporting.text;
 const maintenanceText=(current?'':'Last report: ')+e.maintenance.text;
 const probeDetail=(probeDisabled&&hasProbeResult?'Last report: '+e.internet.text+' · ':'')+(e.internet.latency==null?'Latency unknown':fmt(e.internet.latency,'ms'))+' · '+e.internet.reason+(!e.internet.fresh&&(hasProbeResult||probeDisabled)?' · Current reachability unconfirmed':'');
 if(compact)return <section className="ops-health-quick" aria-label="Connection and reporting health">
  <div className="ops-health-signals">
   <button type="button" className="ops-health-cell ops-health-action" aria-label={'Internet probe — '+probeText+' — Inspect probes'} onClick={()=>go({page:'Network',section:'internet'})}>
    <span className="ops-health-label"><Wifi size={16} aria-hidden="true"/> Internet probe <ArrowUpRight size={14} aria-hidden="true"/></span>
    <strong data-tone={e.internet.tone}>{probeText}</strong>
   </button>
   <button type="button" className="ops-health-cell ops-health-action" aria-label={'Router reporting — '+reportingText+' — Check reporting'} onClick={()=>go({page:'Reporting'})}>
    <span className="ops-health-label"><Radio size={16} aria-hidden="true"/> Router reporting <ArrowUpRight size={14} aria-hidden="true"/></span>
    <strong data-tone={e.reporting.tone}>{reportingText}</strong>
   </button>
   <div className="ops-health-cell"><span className="ops-health-label"><Cloud size={16} aria-hidden="true"/> Cloud maintenance</span><strong data-tone={e.maintenance.tone}>{maintenanceText}</strong></div>
  </div>
  <details className="ops-health-disclosure">
   <summary>Health evidence</summary>
   <dl className="ops-health-evidence">
    <div><dt>Internet probe</dt><dd>{probeDetail}</dd></div>
    <div><dt>Router reporting</dt><dd>Last upload: {when(overview.live?.last_active_receipt_at)}</dd></div>
    <div><dt>Cloud maintenance</dt><dd>Last completion: {when(overview.maintenance.last_run_at)}</dd></div>
   </dl>
  </details>
 </section>;
 return <section className="product-status" aria-label="Connection and reporting health">
  <div className="product-status-row"><div className="ops-health-heading"><h3><Wifi size={17} aria-hidden="true"/> Internet probe</h3></div><strong data-tone={e.internet.tone}><span className="product-status-dot" aria-hidden="true"/>{probeText}</strong><p className="small muted">{probeDetail}</p></div>
  <div className="product-status-row"><div className="ops-health-heading"><h3><Radio size={17} aria-hidden="true"/> Router reporting</h3></div><strong data-tone={e.reporting.tone}><span className="product-status-dot" aria-hidden="true"/>{current?'':'Last report: '}{e.reporting.text}</strong><p className="small muted">Last upload: {when(overview.live?.last_active_receipt_at)}</p></div>
  <div className="product-status-row"><div className="ops-health-heading"><h3><Cloud size={17} aria-hidden="true"/> Cloud maintenance</h3></div><strong data-tone={e.maintenance.tone}><span className="product-status-dot" aria-hidden="true"/>{current?'':'Last report: '}{e.maintenance.text}</strong><p className="small muted">Last completion: {when(overview.maintenance.last_run_at)}</p></div>
 </section>;
}
export function VitalSummary({overview,area='all',current,go}:{overview:Overview;area?:'all'|'network'|'system';current:boolean;go:NavigateProduct}){
 const memory=availableMemory(overview),traffic=coreValues(overview,'traffic'),duration=currentMeasuredInterval(overview,'traffic'),cpu=coreValues(overview,'cpu')?.cpu_pct,temp=coreValues(overview,'temperature')?.temp_c,pressure=currentSelective(overview,'pressure');
 // A rounded pair must not visually equate unequal managed-memory values.
 const exactMemory=!!memory&&(memory.totalKiB<1024||(memory.availableKiB!==memory.totalKiB&&fmt(memory.availableKiB/1024,'MiB')===fmt(memory.totalKiB/1024,'MiB')));
 const memoryLabel=(kib:number)=>exactMemory?fmt(kib,'KiB'):fmt(kib/1024,'MiB');
 const metrics=[
  {id:'download',direction:'rx',chartMetric:'primary' as const,stream:'traffic',icon:ArrowDown,name:'Download',value:formatMeasuredRate(traffic?.rx_bytes_delta,duration),rawBytes:traffic?.rx_bytes_delta,hint:duration===null?'Measured interval unknown':duration+' s measured interval'},
  {id:'upload',direction:'tx',chartMetric:'secondary' as const,stream:'traffic',icon:ArrowUp,name:'Upload',value:formatMeasuredRate(traffic?.tx_bytes_delta,duration),rawBytes:traffic?.tx_bytes_delta,hint:duration===null?'Measured interval unknown':duration+' s measured interval'},
  {id:'available-memory',stream:'memory',icon:MemoryStick,gauge:memory?100*memory.availableKiB/memory.totalKiB:null,name:'Available RAM',value:memory?memoryLabel(memory.availableKiB):'—',hint:memory?'of '+memoryLabel(memory.totalKiB)+' Linux-managed':'Managed memory unavailable'},
  {id:'cpu',stream:'cpu',icon:Cpu,gauge:typeof cpu==='number'&&cpu>=0&&cpu<=100?cpu:null,name:'CPU',value:typeof cpu==='number'&&cpu>=0&&cpu<=100?fmt(cpu,'%'):'—',hint:'Overall utilization'},
  {id:'memory-stalls',chartMetric:'secondary' as const,stream:'pressure',icon:Activity,name:'Memory pressure',value:fmt(pressure?.psi_full_avg10,'%'),hint:'Full PSI avg10 · Some '+fmt(pressure?.psi_some_avg10,'%')},
  {id:'temperature',stream:'temperature',icon:Thermometer,name:'Temperature',value:typeof temp==='number'&&temp>=-100&&temp<=200?fmt(temp,'°C'):'Not reported',hint:'Reported sensor'}
 ].filter(m=>area==='all'||(area==='network'?m.stream==='traffic':m.stream!=='traffic'));
 const renderMetric=(m:typeof metrics[number])=>{
  const state=observationState(overview,m.stream);
  const timingReady=current&&state.quality==='Valid'&&state.freshness==='within reported publication window'&&state.policy==='enabled';
  // Estimated source timestamps are observations, not verified current age.
  const normal=timingReady&&state.observation?.clock_quality===2;
  const timeEstimated=timingReady&&state.observation?.clock_quality===1;
  return <div className="product-vital" data-stream={m.stream} data-direction={'direction' in m?m.direction:undefined} key={m.id}>
   <div className="product-vital-head">
    <Button className="product-icon-link" variant="ghost" aria-label={"View "+m.name+" history"} onClick={()=>go({page:"Explore",stream:m.stream,...("chartMetric" in m?{chartMetric:m.chartMetric}:{})})}><span className="ops-vital-label"><m.icon size={17} aria-hidden="true"/> {m.name}</span><ArrowUpRight size={17} aria-hidden="true"/></Button>
   </div>
   <strong data-unavailable={m.value==="Not reported"||m.value==="—"||undefined}>{m.value==="—"?"Not reported":m.value}</strong>{"rawBytes" in m&&m.rawBytes!=null&&duration!==null&&<span className="small muted ops-exact-rate"><span className="ops-exact-byte-scroll" role="region" aria-label={m.name+" exact interval bytes"} tabIndex={0}><span className="ops-exact-byte-token">{m.rawBytes} B</span></span><span>Over {duration} s (exact interval)</span></span>}
   {"gauge" in m&&m.gauge!=null&&<progress className="product-vital-meter" data-confirmed={normal||undefined} max={100} value={m.gauge} aria-label={m.id==="available-memory"?"Available share of managed RAM":"CPU utilization"}/>}
   {!("rawBytes" in m&&m.rawBytes!=null&&duration!==null)&&<span className="small muted">{m.hint}</span>}
   <span className="small muted product-vital-provenance" data-current={normal||undefined}>{normal?'Reported '+(state.ageMs===null?'at unknown time':state.ageMs<60000?Math.floor(state.ageMs/1000)+'s before snapshot':Math.floor(state.ageMs/60000)+'m before snapshot'):timeEstimated?'Valid · estimated observation time · current timing unconfirmed':state.quality+' · '+(state.policy==='disabled'?'Disabled by reported policy':state.freshness)+(current?'':' · retained read')}</span>
  </div>;
 };
 return <section className="product-vitals" data-area={area} aria-label="Current measurements">
  {area!=='all'&&<div className="product-section-title"><Activity size={20} aria-hidden="true"/><div><h3>Last observed measurements</h3><p className="small muted">Independent measurements, not a simultaneous sample.</p></div></div>}
  {area!=='system'&&<section className="ops-metric-band" aria-label="Network throughput">
   <header><h3>Network throughput</h3>{area==='all'&&<Button variant="ghost" onClick={()=>go({page:'Network',section:'internet'})}>Network details</Button>}</header>
   <div className="product-vital-grid ops-traffic-grid">{metrics.filter(m=>m.stream==='traffic').map(renderMetric)}</div>
   {area==='all'&&<p className="small muted ops-measurement-note">Last observed values. Independent measurements, not a simultaneous sample.</p>}
  </section>}
  {area!=='network'&&<section className="ops-metric-band" aria-label="System resources">
   <header><h3>Router resources</h3>{area==='all'&&<Button variant="ghost" onClick={()=>go({page:'System',section:'resources'})}>System resources</Button>}</header>
   <div className="product-vital-grid ops-system-grid">{metrics.filter(m=>m.stream!=='traffic').map(renderMetric)}</div>
  </section>}
 </section>;
}
function BillingPreview({id,manual,go}:{id:string;manual:number;go:NavigateProduct}){
 const when=useDisplayTime(),[reload,setReload]=useState(0),[clock,setClock]=useState(()=>Date.now());
 const q=useV2Query(async signal=>{const data=monthlyUsageSchema.parse(await ownerApi('/api/v2/devices/'+id+'/monthly-usage?mode=billing_cycle&scope=combined',undefined,'GET',signal));if(data.scope!=='combined'||data.mode!=='billing_cycle')throw Error('Unexpected usage scope');return {data,error:null};},[id],[manual,reload]);
 useEffect(()=>{const timer=setInterval(()=>{if(document.visibilityState==='visible')setClock(Date.now());},30000);const resume=()=>setClock(Date.now());document.addEventListener('visibilitychange',resume);return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',resume);};},[]);
 const data=q.data,coverage=data?billingEvidence(data.current):null,expired=!!data&&(clock>=Date.parse(data.end_at)||clock<Date.parse(data.start_at)),total=data?.current.rx_bytes_exact!=null&&data.current.tx_bytes_exact!=null?String(BigInt(data.current.rx_bytes_exact)+BigInt(data.current.tx_bytes_exact)):null;
 const quota=data?.policy_scope==='combined'&&data.quota_gb!=null&&total!==null?quotaUsage(total,data.quota_gb):null;
 return <section className="product-preview" aria-label="Current billing cycle"><div className="product-section-title"><CalendarDays size={20} aria-hidden="true"/><div><h3>Current billing cycle</h3><p className="small muted">Combined WAN ledger</p></div></div><QueryState {...q}>{data&&<>{expired?<p className="notice warn">The billing period has changed or the clock is uncertain. Refresh usage.</p>:<><p>Recorded combined WAN usage · {data.start_date} → {data.end_date} (end exclusive)</p><strong className="product-total">{displayUsage(total)}</strong><p>Recorded only, not an ISP meter. {coverage?.limited?"Coverage is retention or fragmentation limited.":""}</p><p>Reported elapsed-time coverage: download {coverage?.rxLabel??"Not reported"} · upload {coverage?.txLabel??"Not reported"}.</p><div className="product-billing-split"><div><span><ArrowDown size={15} aria-hidden="true"/> Download</span><strong>{displayUsage(data.current.rx_bytes_exact)}</strong></div><div><span><ArrowUp size={15} aria-hidden="true"/> Upload</span><strong>{displayUsage(data.current.tx_bytes_exact)}</strong></div></div>{total!==null&&BigInt(total)>0n&&<div className="product-traffic-share" aria-hidden="true"><span style={{width:Number(BigInt(data.current.rx_bytes_exact!)*10000n/BigInt(total))/100+"%"}}/><span style={{flex:1}}/></div>}{quota&&<><progress max={100} value={quota.progress} aria-label="Known usage as a share of configured quota"/><p className="small muted">{quota.label} recorded · Configured quota {data.quota_gb} GB</p></>}<p className="small muted">Billing timezone: {data.timezone}</p>

 {(coverage?.boundary||coverage?.unallocated)&&<p className="notice warn">Some bytes cannot be allocated exactly to this period. See Usage for accounting evidence.</p>}
 <p className="small muted">Missing or uncertain intervals can understate usage.</p></>}<p className="small muted">Read {when(q.refreshedAt)}</p></>}</QueryState><div className="product-actions">{expired&&<Button onClick={()=>{setClock(Date.now());setReload(v=>v+1);}}>Refresh usage</Button>}<Button onClick={()=>go({page:'Usage',section:'period',cycle:true})}>View billing cycle</Button></div></section>;
}
const incidentNames:Record<string,string>={cpu:'CPU utilization',memory:'Memory utilization',mem_available_kb:'Available memory',temperature:'Temperature',latency_ms:'Probe latency',loss_pct:'Probe packet loss',memory_psi_full_avg10:'Memory pressure',conntrack_pct:'Connection tracking utilization',offline:'Missing router receipt',cloud_gap:'Cloud maintenance delay',reboot:'Router reboot',oom:'Kernel OOM report',allocation_failure:'Kernel allocation failure',ath11k:'Wireless driver incident',billing_quota:'Billing quota reached',reachability_ipv4:'IPv4 probe failure',reachability_ipv6:'IPv6 probe failure',reachability_dns:'DNS probe failure'};
// A device-scoped filter does not authenticate an ill-shaped HTTP200 owner
// result. Never turn an impossible date, other-device row, or fake incident ID
// into a clickable Open/Closed incident.
const incidentIdPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
// PostgreSQL timestamptz has microsecond precision. Date.parse alone truncates
// microseconds, which can invert two valid incidents in the SAME millisecond.
// This helper is used only after validOffsetInstant rejects invalid dates.
function ownerIncidentMicros(value:string):bigint{
 const fractional=/\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/.exec(value)?.[1]??'';
 return BigInt(Date.parse(value))*1000n+BigInt(fractional.padEnd(6,'0').slice(3,6)||'0');
}
function incidentOrder(a:{id:string;opened_at:string;resolved_at:string|null},b:{id:string;opened_at:string;resolved_at:string|null}):number{
 // Supabase SQL: resolved_at DESC NULLS FIRST, opened_at DESC, id ASC.
 if((a.resolved_at===null)!==(b.resolved_at===null))return a.resolved_at===null?-1:1;
 if(a.resolved_at!==null&&b.resolved_at!==null){
  const x=ownerIncidentMicros(a.resolved_at),y=ownerIncidentMicros(b.resolved_at);
  if(x!==y)return x>y?-1:1;
 }
 const x=ownerIncidentMicros(a.opened_at),y=ownerIncidentMicros(b.opened_at);
 return x!==y?(x>y?-1:1):(a.id<b.id?-1:a.id>b.id?1:0);
}
function verifiedIncidentPreview(value:unknown,device:string):value is {device_id:string;id:string;metric:string;opened_at:string;resolved_at:string|null}{
 if(!value||typeof value!=='object')return false;
 const row=value as Record<string,unknown>;
 const openedAt=row.opened_at,resolvedAt=row.resolved_at;
 if(!validOffsetInstant(openedAt))return false;
 if(resolvedAt!==null&&!validOffsetInstant(resolvedAt))return false;
 // SQL outputs at most six fractional digits; accepting greater precision
 // would give the UI a different ordering than the actual owner database.
 const precision=(v:string)=>!/\.\d{7,}(?:Z|[+-]\d{2}:\d{2})$/.test(v);
 if(!precision(openedAt)||(resolvedAt!==null&&!precision(resolvedAt)))return false;
 return row.device_id===device&&typeof row.id==='string'&&incidentIdPattern.test(row.id)&&
  alertMetricSchema.safeParse(row.metric).success&&
  (resolvedAt===null||ownerIncidentMicros(resolvedAt)>=ownerIncidentMicros(openedAt));
}
function RecentIncidents({id,go,manual,onInspectIncident}:{id:string;go:NavigateProduct;manual:number;onInspectIncident:(incident:string)=>void}){
 const when=useDisplayTime(),q=useV2Query(async signal=>{const r=await db!.schema('monitor_v2').from('alert_incidents').select('device_id,id,metric,opened_at,resolved_at').eq('device_id',id).order('resolved_at',{ascending:false,nullsFirst:true}).order('opened_at',{ascending:false}).order('id').limit(5).abortSignal(signal);if(r.error)return {data:null,error:r.error};if(!Array.isArray(r.data)||r.data.length>5||!r.data.every(a=>verifiedIncidentPreview(a,id))||new Set(r.data.map(a=>a.id)).size!==r.data.length||
  r.data.some((a,i)=>i>0&&incidentOrder(r.data[i-1],a)>0))throw Error('Incident preview readback was not verified');return {data:r.data,error:null};},[id],[manual]);
 return <QueryState {...q} subject="recent incidents">{q.data&&<><p className="small muted">Up to five returned incidents, open first · Read {when(q.refreshedAt)}</p>{q.data.length?q.data.map(a=><div className="product-event" data-open={!a.resolved_at||undefined} key={a.id}><strong>{incidentNames[a.metric]??a.metric.replaceAll('_',' ')}</strong><span>{a.resolved_at?'Closed':'Open'} · Opened {when(a.opened_at)}</span>{a.metric==='billing_quota'&&<p className="small muted">Incident billing period and policy not supplied in this preview. The current ledger is independent recorded evidence.</p>}<Button variant="ghost" disabled={!q.isCurrent||q.refreshing||!!q.refreshError} onClick={()=>onInspectIncident(a.id)}>Inspect incident</Button></div>):<p>No incidents returned. This does not prove nothing happened.</p>}</>}<Button onClick={()=>go({page:'Activity',section:'incidents'})}>Open incident activity</Button></QueryState>;
}
export default function V2ProductHome({id,overview,current,manual,go,incidentsLoaded,onLoadIncidents,onInspectIncident}:{id:string;overview:Overview;current:boolean;manual:number;go:NavigateProduct;incidentsLoaded:boolean;onLoadIncidents:()=>void;onInspectIncident:(incident:string)=>void}){
 const activity=useRef<HTMLElement>(null);
 return <div className="product-home"><EvidenceStatus overview={overview} current={current} go={go} compact/>{!overview.live?<section className="product-preview"><h3>No accepted live snapshot</h3><p>No live measurements have been accepted for this router yet. Check reporting and the saved connection before taking any setup action.</p><Button onClick={()=>go({page:'Settings',section:'connection'})}>Router connection</Button></section>:<>
 <VitalSummary overview={overview} current={current} go={go}/>
 <div className="product-home-grid ops-history-billing"><BillingPreview id={id} manual={manual} go={go}/><div className="ops-home-secondary"><section ref={activity} tabIndex={-1} className="product-preview" aria-label="Recent activity"><div className="product-section-title"><History size={20} aria-hidden="true"/><div><h3>Recent reported activity</h3><p className="small muted">Review recorded incidents and investigate their context.</p></div></div>{incidentsLoaded?<RecentIncidents id={id} go={go} manual={manual} onInspectIncident={onInspectIncident}/>:<><p className="small muted">Incidents have not been loaded.</p><div className="product-actions"><Button onClick={()=>{onLoadIncidents();activity.current?.focus();}}>Load recent incidents</Button><Button onClick={()=>go({page:'Activity',section:'incidents'})}>View activity</Button></div></>}</section><V2SessionTrends overview={overview} current={current} go={go}/></div></div></>}
 </div>;
}
