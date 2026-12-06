import './v2-analytics.css';
import {lazy,Suspense,useState,type ReactNode} from 'react';
const DailyUsage=lazy(()=>import('./V2DailyUsage'));
import {monthlyUsageSchema,trafficScopeSchema,billingScopeCatalogSchema,uplinkScopeIdSchema,type TrafficScope,type UsageTotals} from '@nicx/shared/v2/billing';
import {ownerApi} from '../lib/client';
import {useV2Query as useQuery} from '../lib/query';
import {downloadV2Export} from '../lib/v2-export';
import {actionError} from '../lib/async';
import {useDisplayTime} from '../lib/v2-timezone';
import {exactCycleInstant,type QuotaInvestigation} from '../lib/v2-view-intent';
import {Button,Card,QueryState} from './ui/primitives';

// A transport-level HTTP 200 is not proof of a committed policy. Validate
// the complete backend readback without adding a dashboard-only dependency.
function confirmedBillingSave(value:unknown,scope:TrafficScope,day:number,zone:string,expectedRevision:string):boolean{
 if(value===null||typeof value!=='object'||Array.isArray(value))return false;
 const row=value as Record<string,unknown>,keys=Object.keys(row);
 if(keys.length!==5||!['revision','scope','start_day','timezone','effective_at'].every(k=>Object.hasOwn(row,k)))return false;
 if(typeof row.revision!=='string'||!/^[1-9][0-9]{0,18}$/.test(row.revision)||
    typeof row.scope!=='string'||!trafficScopeSchema.safeParse(row.scope).success||
    row.scope!==scope||row.start_day!==day||row.timezone!==zone)return false;
 if(BigInt(row.revision)>9223372036854775807n)return false;
 if(typeof row.effective_at!=='string'||!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/.test(row.effective_at)||
    !Number.isFinite(Date.parse(row.effective_at)))return false;
 const [year,month,dateDay]=row.effective_at.slice(0,10).split('-').map(Number);
 const date=new Date(0);date.setUTCFullYear(year,month-1,dateDay);
 if(date.getUTCFullYear()!==year||date.getUTCMonth()+1!==month||date.getUTCDate()!==dateDay)return false;
 return BigInt(row.revision)>=BigInt(expectedRevision);
}
type Mode='calendar_month'|'billing_cycle';
type Totals=UsageTotals;

import {quotaProgress,formatCoverage} from '../lib/v2-format';
import {quotaUsage} from '../lib/v2-display-rate';
import {freezeRelation,freezeRelationText} from '../lib/v2-cutover';
export {decimalGB} from '../lib/v2-format';
import {displayUsage} from './v2-analytics-format';
const exactDescription=(v:string|null)=>v===null?'Unknown':displayUsage(v)+' ('+v+' B exact)';
function combined(rx:string|null,tx:string|null){
 return rx===null||tx===null?null:String(BigInt(rx)+BigInt(tx));
}
export function reportedHours(value:string|undefined){
 if(value===undefined)return 'Not reported';
 const ms=BigInt(value);
 if(ms>0n&&ms<360000n)return '<0.1 h';
 const tenths=(ms+180000n)/360000n;
 return (tenths/10n).toLocaleString('en-IN')+'.'+String(tenths%10n)+' h';
}
function WallCoverage({value}:{value:Totals['wall_coverage']}){
 if(!value)return <p className="small muted">Unique reported wall-time coverage unavailable.</p>;
 const elapsed=BigInt(value.elapsed_ms);
 return <section className="stack analytics-coverage" aria-label="Reported wall-time coverage">
  <strong>Reported wall-time coverage (lower bound)</strong>
  {elapsed===0n?<p>No elapsed time in this period.</p>:<>
   <p className="small muted">Elapsed period: {reportedHours(value.elapsed_ms)}. Future time is excluded.</p>
   {(['rx','tx'] as const).map(direction=>{
    const label=direction==='rx'?'Download':'Upload',known=direction==='rx'?value.rx_observed_wall_ms:value.tx_observed_wall_ms,unknown=direction==='rx'?value.rx_unconfirmed_ms:value.tx_unconfirmed_ms;
    const coverage=formatCoverage(known,value.elapsed_ms);
    return <div className="analytics-coverage-row" data-direction={direction} key={direction}><span>{label}: {coverage.label} of elapsed wall time reported</span>
     {coverage.progress!==null&&<progress max={100} value={coverage.progress} aria-label={label+' reported wall-time coverage'} aria-valuetext={coverage.label}/>}
     <span className="small muted">{reportedHours(known)} recorded · {reportedHours(unknown)} unconfirmed <span className="analytics-exact">({known} ms / {value.elapsed_ms} ms exact)</span></span>
    </div>;
   })}
  </>}
  {(value.rx_fragment_limit||value.tx_fragment_limit)&&<p className="notice warn">Some fragmented coverage exceeded the storage limit. Recorded coverage is a conservative lower bound; measured byte totals are unaffected.</p>}
  {value.retention_limited&&<p className="notice warn">This period extends beyond the billing retention window. Older observations may have expired.</p>}
  <p className="small muted">Overlapping reported wall intervals count once. Unconfirmed time may include time before enrollment, offline or unavailable measurements, uncertain clocks and retention gaps. This is not verified uptime or proof of billing completeness.</p>
 </section>;
}
function PeriodEvidence({compact,children}:{compact:boolean;children:ReactNode}){
 return compact?<details className="product-period-evidence"><summary>Selected billing period summary and export</summary><div className="stack">{children}</div></details>:<>{children}</>;
}
function Usage({value}:{value:Totals}){
 return <>
  <div className="billing-total"><span className="analytics-kicker">Recorded total</span><strong>{displayUsage(combined(value.rx_bytes_exact,value.tx_bytes_exact))}</strong><span className="small muted">Exactly attributed observed bytes (not ISP meter)</span>{combined(value.rx_bytes_exact,value.tx_bytes_exact)!==null&&<span className="small muted analytics-exact">Exact total: {combined(value.rx_bytes_exact,value.tx_bytes_exact)} B</span>}</div>
  <div className="billing-breakdown analytics-direction-split">
   <div><span>Downloaded</span><strong>{displayUsage(value.rx_bytes_exact)}</strong><span className="small muted">{value.rx_bytes_exact===null?'Exact bytes unknown':value.rx_bytes_exact+' B (exact)'}</span></div>
   <div><span>Uploaded</span><strong>{displayUsage(value.tx_bytes_exact)}</strong><span className="small muted">{value.tx_bytes_exact===null?'Exact bytes unknown':value.tx_bytes_exact+' B (exact)'}</span></div>
  </div>
  <CoverageBrief value={value}/>
 </>;
}
function UsageCoverage({value}:{value:Totals}){
 return <>
  <div className="stack">
   <strong>Reported interval duration</strong>
   <div className="billing-breakdown"><div><span>Download</span><strong>{reportedHours(value.rx_reported_interval_ms)}</strong><span className="small muted">{value.rx_count==null?'Interval count unavailable':value.rx_count.toLocaleString()+' intervals'}</span></div><div><span>Upload</span><strong>{reportedHours(value.tx_reported_interval_ms)}</strong><span className="small muted">{value.tx_count==null?'Interval count unavailable':value.tx_count.toLocaleString()+' intervals'}</span></div></div>
   <p className="small muted">Sum of exactly attributed reported intervals only. Gaps, uncertain clocks and overlapping wall time can affect this number; it is not verified uptime or a completeness percentage.</p>
  </div>
  <WallCoverage value={value.wall_coverage}/>
  {(value.rx_possible_additional!==null||value.tx_possible_additional!==null)&&<p className="notice warn">Possible additional boundary usage: download {exactDescription(value.rx_possible_additional)}, upload {exactDescription(value.tx_possible_additional)}. Exact attribution is unavailable.</p>}
 </>;
}
// BigInt arithmetic preserves proportions of byte strings above MAX_SAFE_INTEGER.
// Unknown directions never become a zero or a combined total.
export function periodWidths(rx:string|null,tx:string|null,max:bigint){
 if(rx===null||tx===null||max<=0n)return null;
 return [Number(BigInt(rx)*10000n/max)/100,Number(BigInt(tx)*10000n/max)/100] as const;
}
function CoverageBrief({value,compact=false}:{value:Totals;compact?:boolean}){
 const c=value.wall_coverage;
 if(!c)return <p className="small muted">Reported elapsed-time coverage unavailable.</p>;
 const elapsed=BigInt(c.elapsed_ms);
 if(elapsed===0n)return <p className="small muted">Coverage not applicable: period has not elapsed.</p>;
 const share=(known:string)=>formatCoverage(known,c.elapsed_ms).label;
 return <div className={"analytics-coverage-brief"+(compact?" analytics-coverage-compact":"")}><span className="analytics-kicker">Reported wall-time coverage · lower bound</span><span>Download <strong>{share(c.rx_observed_wall_ms)}</strong> · Upload <strong>{share(c.tx_observed_wall_ms)}</strong></span><span className="small muted">Of {reportedHours(c.elapsed_ms)} elapsed. Not verified uptime or complete ISP accounting.{c.retention_limited?' Retention limited.':''}{c.rx_fragment_limit||c.tx_fragment_limit?' Fragmented coverage.':''}</span></div>;
}
function PeriodComparison({current,previous,currentDates,previousDates}:{current:Totals;previous:Totals;currentDates:string;previousDates:string}){
 const values=[{name:'Selected period',dates:currentDates,usage:current,total:combined(current.rx_bytes_exact,current.tx_bytes_exact)},{name:'Previous period',dates:previousDates,usage:previous,total:combined(previous.rx_bytes_exact,previous.tx_bytes_exact)}];
 const hasReported=values.some(v=>v.usage.rx_bytes_exact!==null||v.usage.tx_bytes_exact!==null);
 const max=values.reduce((m,v)=>{const amounts=v.total!==null?[v.total]:[v.usage.rx_bytes_exact,v.usage.tx_bytes_exact];return amounts.reduce<bigint>((largest,n)=>n!==null&&BigInt(n)>largest?BigInt(n):largest,m);},0n);
 return <section className="monitor-period-comparison analytics-period" aria-label="Reported usage comparison">
  <div className="analytics-heading"><h3>Compare periods</h3><span className="analytics-count">{hasReported?'Recorded bytes only · common maximum '+displayUsage(String(max)):'No attributed measurements in either period'}</span></div>
  <div className="analytics-legend analytics-direction-legend"><span data-direction="rx">Download</span><span data-direction="tx">Upload</span><span className="analytics-zero-key">Zero total</span><span className="analytics-missing-key">Unknown total</span></div>
  {values.map(v=>{
   const widths=periodWidths(v.usage.rx_bytes_exact,v.usage.tx_bytes_exact,max);
   const directionValues=[v.usage.rx_bytes_exact,v.usage.tx_bytes_exact];
   const belowScale=directionValues.some(value=>value!==null&&BigInt(value)>0n&&max>0n&&BigInt(value)*10000n/max===0n);
   return <div key={v.name} className="monitor-period-row"><span>{v.name}</span><strong>{displayUsage(v.total)}</strong><span className="small muted analytics-period-detail">{v.dates} (end exclusive)</span>{v.total===null?<div className="analytics-period-partial"><p className="small muted">Combined total not reported; independent known directions on the same byte scale.</p>{directionValues.map((value,i)=><div key={i}><span>{i===0?'Download':'Upload'}</span><div aria-hidden="true" className="monitor-period-track" data-missing={value===null||undefined} data-zero={value==='0'||undefined}>{value!==null&&<span data-direction={i===0?'rx':'tx'} style={{width:(max>0n?Number(BigInt(value)*10000n/max)/100:0)+'%'}}/>}</div></div>)}</div>:<div aria-hidden="true" className="monitor-period-track" data-zero={v.total==='0'||undefined}>{widths?.map((width,i)=><span key={i} data-direction={i===0?'rx':'tx'} style={{width:width+'%'}}/>)}</div>}
   <div className="analytics-period-detail"><span>Download {displayUsage(v.usage.rx_bytes_exact)}</span><span>Upload {displayUsage(v.usage.tx_bytes_exact)}</span>{belowScale&&<span>Nonzero direction below bar scale</span>}</div>
   <CoverageBrief value={v.usage} compact/></div>;
  })}
  <p className="small muted">Common absolute byte scale. Stacked bars require both directions; otherwise known directions are shown separately. Periods may have different elapsed times and missing coverage; this is not a like-for-like growth estimate.</p>
 </section>;
}
function initialMode(device:string):Mode{
 try{return localStorage.getItem('nicx-v2-usage:'+device)==='billing_cycle'?'billing_cycle':'calendar_month';}catch{return 'calendar_month';}
}
// Browse a single authenticated page at a time. A retained identity is not
// a live interface name, and catalog status is not a connectivity claim.
function ScopeCatalog({device,selected,choose,disabled,refresh}:{device:string;selected:TrafficScope;choose:(scope:TrafficScope)=>void;disabled:boolean;refresh:number}){
 const when=useDisplayTime(),[after,setAfter]=useState<string|null>(null),[reload,setReload]=useState(0),[filter,setFilter]=useState('');
 const q=useQuery(async signal=>{
  const params=new URLSearchParams({limit:'100'});if(after)params.set('after',after);
  const data=billingScopeCatalogSchema.parse(await ownerApi('/api/v2/devices/'+device+'/billing-scopes?'+params,undefined,'GET',signal));
  if(data.device_id!==device||after!==null&&data.scopes.some(row=>row.scope<=after))throw new Error('Unexpected billing catalog device or continuation');
  return {data,error:null};
 },[device,after],[reload,refresh]);
 const data=q.data,filtered=data?.scopes.filter(row=>row.scope.toLowerCase().includes(filter.trim().toLowerCase()))??[],usable=q.isCurrent&&!q.refreshing&&!q.refreshError&&!q.error;
 return <section className="stack" aria-label="Retained uplink identities" aria-describedby="billing-context-change-note">
  <h3>Retained uplink identities</h3>
  <p className="small muted">Opaque accounting IDs, not interface names. The last reported topology can be stale; an inactive ID may still have valid history. Only one page of up to 100 identities is retained in this view.</p>
  <div role="group" aria-label="Uplink catalog navigation"><Button disabled={after===null||q.loading||q.refreshing} onClick={()=>setAfter(null)}>First identities</Button><Button disabled={!usable||!data?.next} onClick={()=>setAfter(data!.next)}>Next identities</Button><Button disabled={q.loading||q.refreshing} onClick={()=>setReload(v=>v+1)}>Refresh identities</Button></div>
  <QueryState {...q}>{data&&<>
   <p className="small muted">Catalog as of {when(data.observed_at)}. {data.reported_membership?'Topology reported '+when(data.reported_membership.effective_at):'Current-producer topology unknown.'}</p>
   <label>Filter this loaded page <input type="search" value={filter} onChange={e=>setFilter(e.currentTarget.value)}/></label><p className="small muted">{filtered.length} of {data.scopes.length} identities on this page. Not a search of other pages.</p>{!filtered.length?<p>{data.scopes.length?'No matches on this page.':'No retained identities on this page.'}</p>:<div className="stack">{filtered.map(row=><div key={row.scope} className="monitor-ledger-row">
    <strong><code>{row.scope}</code></strong><p>{row.configured===true?'In last reported topology':row.configured===false?'Not in last reported topology (retained)':'Membership unknown'}</p>
    <p className="small muted">Calendar: day {row.start_day} · {row.timezone} · {row.policy_scope===row.scope?'Independent policy':'Inherited combined calendar'} · revision {row.policy_revision}. {row.quota_gb===null?'No independent quota':row.quota_gb+' GB quota'}</p>
    <Button aria-label={selected===row.scope?'Selected ledger':'View ledger '+row.scope} aria-describedby="billing-context-change-note" disabled={!usable||disabled||selected===row.scope} onClick={()=>choose(row.scope)}>{selected===row.scope?'Selected ledger':'View ledger'}</Button>
   </div>)}</div>}
  </>}</QueryState>
 </section>;
}
export function V2MonthlyUsage({deviceId,refreshBucket,manualRefreshBucket=0,archiveFrozenAt=null,initialBilling,initialCycle=false,initialDaily=false,periodDaily=false}:{deviceId:string;refreshBucket:number;manualRefreshBucket?:number;archiveFrozenAt?:string|null;initialBilling?:QuotaInvestigation;initialCycle?:boolean;initialDaily?:boolean;periodDaily?:boolean}){
 const when=useDisplayTime();
 const [mode,setMode]=useState<Mode>(()=>initialBilling||initialCycle?'billing_cycle':initialMode(deviceId));
 const [scope,setScope]=useState<TrafficScope>(initialBilling?.scope??'combined');
 const [reference,setReference]=useState<string|null>(initialBilling?.start??null);
 const [revision,setRevision]=useState<string|null>(initialBilling?.revision??null);
 const [incident,setIncident]=useState(initialBilling);
 const [refresh,setRefresh]=useState(0);
 const [edit,setEdit]=useState<{day:number;zone:string;revision:string;quota:string;hadQuota:boolean}|null>(null);
 const [saving,setSaving]=useState(false);
 const [error,setError]=useState('');
 const [exportError,setExportError]=useState('');
 const [daily,setDaily]=useState(initialDaily),[catalogOpen,setCatalogOpen]=useState(false);
 const query=useQuery(async signal=>{
  const params=new URLSearchParams({mode,scope});
  if(reference)params.set('reference',reference);
  if(revision!==null)params.set('revision',revision);
  const data=monthlyUsageSchema.parse(await ownerApi('/api/v2/devices/'+deviceId+'/monthly-usage?'+params,undefined,'GET',signal));
  if(data.scope!==scope||data.mode!==mode||revision!==null&&data.policy_revision!==revision)throw new Error('Unexpected usage mode or traffic ledger scope');
  if(incident&&(exactCycleInstant(data.start_at)!==incident.start||exactCycleInstant(data.end_at)!==incident.end))throw new Error('Retained billing period does not match the original incident cycle.');
  return {data,error:null};
 },[deviceId,mode,scope,reference,revision,incident?.start,incident?.end],[refresh,manualRefreshBucket,reference===null?refreshBucket:0],reference===null);
 const summary=query.data?.scope===scope&&query.data.mode===mode?query.data:null;
 const navigationPending=!query.isCurrent||query.loading||query.refreshing||!!query.refreshError;
 const quota=summary?.policy_scope===scope&&mode==='billing_cycle'&&summary.quota_gb!=null?quotaProgress(summary.current.rx_bytes_exact,summary.current.tx_bytes_exact,summary.quota_gb):null;
 function chooseScope(next:TrafficScope){
  if(next===scope)return;setIncident(undefined);setScope(next);setReference(null);setRevision(null);setEdit(null);setError('');setExportError('');
 }
 function choose(next:Mode){
  if(next===mode)return;
  setIncident(undefined);setMode(next);setReference(null);setRevision(null);setEdit(null);setError('');setExportError('');
  try{localStorage.setItem('nicx-v2-usage:'+deviceId,next);}catch{}
 }
 async function save(){
  if(!edit||saving)return;
  setSaving(true);setError('');
  try{
   const reply=await ownerApi('/api/v2/devices/'+deviceId+'/billing-policy',{expected_revision:edit.revision,...(scope==='combined'?{}:{scope}),start_day:edit.day,timezone:edit.zone,...(edit.quota?{quota_gb:Number(edit.quota)}:edit.hadQuota?{quota_gb:null}:{})},'PUT');
   if(!confirmedBillingSave(reply,scope,edit.day,edit.zone,edit.revision))
    throw new Error('Billing settings save was not confirmed. Refresh the reported policy before retrying.');
   setEdit(null);setReference(null);setRevision(null);setRefresh(v=>v+1);
  }catch(e){setError(actionError(e));const status=(e as {status?:number})?.status;if(status===undefined||status===409||status>=500)setRefresh(v=>v+1);}
  finally{setSaving(false);}
 }
 const quotaRatio=summary&&quota&&summary.quota_gb!=null?quotaUsage(combined(summary.current.rx_bytes_exact,summary.current.tx_bytes_exact)!,summary.quota_gb):null;
 const quotaLabel=quotaRatio?.label.replace(/\.00%$/,'%')??'Not reported';
 const quotaSummary=summary?<>{summary&&summary.policy_scope===scope&&mode==='billing_cycle'&&summary.quota_gb!=null&&<section className="product-quota"><div className="product-incident-head"><h3>ISP quota: {summary.quota_gb.toLocaleString()} GB</h3>{quota&&<strong>{quotaLabel} recorded</strong>}</div>{quota?<><p className="small muted">Recorded against configured quota: <span className="analytics-exact">{combined(summary.current.rx_bytes_exact,summary.current.tx_bytes_exact)} B / {String(BigInt(summary.quota_gb)*1000000000n)} B</span></p><progress max={100} value={quotaRatio?.progress??0} aria-label="Known usage as a share of quota" aria-valuetext={(quotaLabel)+' recorded against configured quota'}/><p>{quota.reached?(BigInt(combined(summary.current.rx_bytes_exact,summary.current.tx_bytes_exact)!)-BigInt(summary.quota_gb)*1000000000n===0n?'Recorded bytes meet the configured quota.':displayUsage(String(BigInt(combined(summary.current.rx_bytes_exact,summary.current.tx_bytes_exact)!)-BigInt(summary.quota_gb)*1000000000n))+' recorded above configured quota') :displayUsage(quota.remaining)+' arithmetic difference to configured quota'}</p><p className="small muted">Known attributed bytes only; uncertain and missing observations may increase actual ISP usage. This difference is not guaranteed remaining allowance.</p></>:<p>Not enough attributed data to estimate quota usage.</p>}</section>}</>:null;
 const dailyPanel=summary?<section className={initialDaily&&periodDaily?"stack product-primary-daily":"monitor-band monitor-billing-daily"} aria-label="Daily breakdown">{!(initialDaily&&periodDaily)&&<><h3>Daily breakdown</h3><p className="small muted">See today's recorded usage and compare individual days without loading extra history until requested.</p>
    <Button aria-expanded={daily} onClick={()=>setDaily(v=>!v)}>{daily?'Hide daily usage':'Show daily usage'}</Button></>}
    {(daily||initialDaily&&periodDaily)&&<Suspense fallback={<p role="status">Loading daily history…</p>}><DailyUsage key={deviceId+':'+scope+':'+summary.timezone+(periodDaily?':'+summary.start_date+':'+summary.end_date:'')} device={deviceId} scope={scope} zone={summary.timezone} initialPeriod={periodDaily?{from:summary.start_date,to:summary.end_date}:undefined} manualRefreshBucket={manualRefreshBucket}/></Suspense>}
    </section>:null;
 const editControl=summary?reference===null&&!edit&&<Button disabled={saving||!query.isCurrent||query.refreshing||!!query.refreshError} onClick={()=>{setError('');setEdit({day:summary.billing_start_day,zone:summary.timezone,revision:summary.policy_revision,quota:summary.policy_scope===scope?summary.quota_gb?.toString()??"":"",hadQuota:summary.policy_scope===scope&&summary.quota_gb!=null});}}>Edit billing settings</Button>:null;
 const editor=edit&&<form className="monitor-form-row" onSubmit={e=>{e.preventDefault();void save();}}>
   <label>Billing start day <input type="number" min={1} max={31} step={1} required value={edit.day} disabled={saving} onChange={e=>setEdit({...edit,day:e.currentTarget.valueAsNumber})}/></label>
   <label>Billing timezone <input required maxLength={128} value={edit.zone} disabled={saving} onChange={e=>setEdit({...edit,zone:e.currentTarget.value})}/></label>
   <label>ISP billing quota (GB, optional) <input type="number" min={1} max={100000} step={1} value={edit.quota} disabled={saving} onChange={e=>setEdit({...edit,quota:e.currentTarget.value})}/></label>
   <Button type="submit" disabled={saving||!Number.isInteger(edit.day)||edit.day<1||edit.day>31||!edit.zone.trim()}>Save billing settings</Button>
   <Button type="button" disabled={saving} onClick={()=>setEdit(null)}>Cancel</Button>
  </form>;
 const scopeNote=<p className="small muted">Individual uplink totals can include valid intervals when combined measurements are incomplete. Uplinks inherit the combined billing calendar until configured separately. Combined quota is never applied to an individual uplink.</p>;
 const ledgerActions=<section className="analytics-ledger-secondary" aria-label="Additional ledger controls">
  <div className="analytics-ledger-actions"><Button aria-expanded={catalogOpen} disabled={saving||!!edit} onClick={()=>setCatalogOpen(v=>!v)}>{catalogOpen?'Hide retained uplink identities':'Browse retained uplink identities'}</Button>
  <details className="product-scope-help"><summary>How traffic scopes are counted</summary>{scopeNote}</details></div>
  <p className="small muted analytics-ledger-note">Uplink ledgers may overlap; never add them to the combined total.</p>
  {catalogOpen&&<ScopeCatalog device={deviceId} selected={scope} choose={chooseScope} disabled={saving||!!edit} refresh={refresh+manualRefreshBucket}/>}
 </section>;
 const controls=<section className="analytics-billing-controls" aria-label="Billing period and ledger controls">
  <div className="monitor-filter-grid monitor-usage-controls"><div role="group" aria-label="Usage period" aria-describedby="billing-context-change-note">
   <Button aria-pressed={mode==='calendar_month'} disabled={saving||!!edit} onClick={()=>choose('calendar_month')}>Calendar month</Button>
   <Button aria-pressed={mode==='billing_cycle'} disabled={saving||!!edit} onClick={()=>choose('billing_cycle')}>Billing cycle</Button>
  </div>
  <label>Traffic scope <select aria-describedby="billing-context-change-note" value={scope} disabled={saving||!!edit} onChange={e=>chooseScope(trafficScopeSchema.parse(e.target.value))}><option value="combined">Combined WAN</option><option value="wan">WAN uplink</option><option value="usbwan">USB WAN uplink</option>{uplinkScopeIdSchema.safeParse(scope).success&&<option value={scope}>Selected retained uplink</option>}</select></label></div>
 <p className="small muted" id="billing-context-change-note">Changing the period type or ledger opens the current period for that selection, using its applicable calendar. A different selection leaves the historical or incident period; reselecting the active choice keeps it.</p>
 {ledgerActions}
 </section>;
 const [contextOpen,setContextOpen]=useState(false);
 return <Card anchor="Billing cycle" title={initialDaily?'Daily internet usage':'Monthly internet usage'} className={"billing-card analytics-billing"+(periodDaily?" product-billing-card":"")}>
  <details className="analytics-context-editor" open={contextOpen} onToggle={e=>setContextOpen(e.currentTarget.open)}><summary>Change period type or ledger</summary>{controls}</details>
  {incident&&<section className="notice" aria-label="Original incident billing context"><p>Original incident scope: <code>{incident.scope}</code> · Policy revision {incident.revision} · {incident.start} → {incident.end} (UTC). Showing retained usage only if the cycle matches; not a reconstruction of the alert's original evidence.</p><Button onClick={()=>{setIncident(undefined);setReference(null);setRevision(null);}}>Open current billing period</Button></section>}
  <QueryState {...query}>
   {summary&&<>
    <p className="analytics-selected-ledger">{mode==='billing_cycle'?'ISP billing cycle':'Calendar month'} · {scope==='combined'?'Combined WAN':scope==='wan'?'WAN uplink':scope==='usbwan'?'USB WAN uplink':scope}</p>
    <div className="analytics-period-context"><p className="monitor-billing-date analytics-range">{summary.start_date} → {summary.end_date} (end exclusive) <span className="small muted">· {summary.timezone}</span></p>
    {initialDaily&&periodDaily&&<p className="small muted" id="daily-parent-period-note">Parent calendar period. Changing it resets the independent daily range and draft to the new period (through today when applicable).</p>}
    <div className="analytics-toolbar analytics-period-stepper" role="group" aria-label="Period navigation" aria-describedby={initialDaily&&periodDaily?'daily-parent-period-note':undefined}>
     <Button aria-label="Previous period" disabled={saving||!!edit||navigationPending} onClick={()=>{setIncident(undefined);setReference(new Date(Date.parse(summary.start_at)-1).toISOString());setRevision(summary.policy_revision);}}>Previous</Button>
     <Button aria-label="Next period" disabled={saving||!!edit||navigationPending||Date.parse(summary.end_at)>Date.now()} onClick={()=>{setIncident(undefined);setReference(summary.end_at);setRevision(summary.policy_revision);}}>Next</Button>
     <Button className="analytics-return-current" variant="ghost" aria-label={reference===null?'Current period':'Return to current period'} disabled={saving||!!edit||navigationPending||reference===null} onClick={()=>{setIncident(undefined);setReference(null);setRevision(null);}}>{reference===null?'Current period':'Return to current period'}</Button>
    </div>
    </div>{archiveFrozenAt&&query.isCurrent&&!query.refreshError&&!query.error&&<section className="notice" aria-label="V1 to V2 cutover context">
     <strong>V1 to V2 cutover context</strong>
     <p>Verified archive frozen at <code>{archiveFrozenAt}</code> (UTC). {freezeRelationText[freezeRelation(archiveFrozenAt,summary.start_at,summary.end_at)]}</p>
     <p>The selected ledger below contains only V2 exactly attributed observations. Original V1 rows are available separately in the open archive. Clock-uncertain bytes are retained separately, not allocated to this period. The first trusted V2 interval and any gap at cutover are not reported by these reads; no combined historical total or gap size can be inferred.</p>
    </section>}
    {!initialDaily&&<div className={periodDaily?"product-usage-leading":"analytics-usage-leading"}><Usage value={summary.current}/>{quotaSummary}</div>}
    {initialDaily&&periodDaily&&dailyPanel}
    {scope!=='combined'&&summary.current.rx_bytes_exact===null&&summary.current.tx_bytes_exact===null&&<p className="notice warn">No exactly attributed observations for this uplink in the selected period. It may be absent, unsupported or have uncertain clock data.</p>}
   </>}
  </QueryState>
  {summary&&<section className="analytics-policy-summary" aria-label="Applied billing policy"><p className="small muted">{reference===null?'Saved calendar':'Historical calendar'}: day {summary.billing_start_day} · {summary.timezone} · revision {summary.policy_revision}. {summary.policy_scope===scope?'Independent policy':'Inherited combined policy'}.</p>{editControl}{editor}</section>}
  {!query.loading&&!query.error&&summary&&<>
    {initialDaily&&!periodDaily&&dailyPanel}
    <PeriodEvidence compact={initialDaily&&periodDaily}>
    {initialDaily&&<><Usage value={summary.current}/>{quotaSummary}</>}

    <PeriodComparison current={summary.current} previous={summary.previous} currentDates={summary.start_date+' → '+summary.end_date} previousDates={summary.previous_start_date+' → '+summary.start_date}/>
    {summary.previous.wall_coverage&&<p className="small muted">Previous period unconfirmed wall time: download {reportedHours(summary.previous.wall_coverage.rx_unconfirmed_ms)}, upload {reportedHours(summary.previous.wall_coverage.tx_unconfirmed_ms)}.</p>}
    {!initialDaily&&dailyPanel}
    <section className="monitor-band" aria-label="Measurement coverage"><h3>How complete is this measurement?</h3><details open={!periodDaily||undefined}><summary>Measurement coverage and exact accounting</summary><UsageCoverage value={summary.current}/></details>
    {(summary.current.unallocated_all_retained.rx_bytes!==null||summary.current.unallocated_all_retained.tx_bytes!==null)&&<p className="notice warn">Clock-uncertain bytes across all retained periods (not part of the selected total): download {exactDescription(summary.current.unallocated_all_retained.rx_bytes)}, upload {exactDescription(summary.current.unallocated_all_retained.tx_bytes)}. Reported interval duration excluded from calendar attribution: download {reportedHours(summary.current.unallocated_all_retained.rx_reported_interval_ms)}, upload {reportedHours(summary.current.unallocated_all_retained.tx_reported_interval_ms)}. These are retained totals, not a gap count for this period.</p>}
    <p className="small muted">{scope!==summary.policy_scope?'Inherited combined calendar. ':'Independent selected-scope calendar. '}Saved billing start: day {summary.billing_start_day}. Missing observations may understate usage. Historical navigation uses policy revision {summary.policy_revision}.{summary.computed_at&&<> Calculated {when(summary.computed_at)}.</>}</p>
    </section>
    <div role="group" aria-label="Export selected usage summary">{(['json','csv'] as const).map(format=><Button key={format} disabled={!query.isCurrent||query.refreshing||!!query.refreshError||saving||!!edit} onClick={()=>{try{
      const {current,previous,...metadata}=summary;
      downloadV2Export({device:deviceId,kind:'usage-'+scope+'-'+mode,timezone:'UTC',metadata:{...metadata,...(archiveFrozenAt?{legacy_archive_context:{frozen_at:archiveFrozenAt,selected_period_relation:freezeRelation(archiveFrozenAt,summary.start_at,summary.end_at),semantics:'Verified V1 archive timestamp only; no combined total or inferred first V2 interval/gap'}}:{}),calendar_timezone:summary.timezone,export_scope:'selected ledger only; current and previous summary, not individual observations',units:{bytes:'exact decimal strings',durations:'milliseconds',quota_gb:'decimal GB'},interval_semantics:'reported intervals are not unique wall time; coverage is a conservative lower bound; unallocated totals cover all retained periods'}},[{period:'selected',start_date:summary.start_date,end_date:summary.end_date,start_at:summary.start_at,end_at:summary.end_at,...current},{period:'previous',start_date:summary.previous_start_date,end_date:summary.start_date,...(summary.previous_start_at?{start_at:summary.previous_start_at}:{}),end_at:summary.start_at,...previous}],format);setExportError('');
    }catch(e){setExportError(actionError(e));}}}>Export usage {format.toUpperCase()}</Button>)}</div>
    <p className="small muted">Export includes the selected ledger and comparison period, exact byte strings, calendar policy, coverage and uncertainty; no other ledger is added and no additional query is made.</p>
    {exportError&&<p role="alert">{exportError}</p>}
    </PeriodEvidence>
   </>}
  {error&&<p role="alert" className="notice danger">{error}</p>}
 </Card>;
}
