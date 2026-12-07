import {lazy,Suspense,useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {AlertCircle,CheckCircle2,History,ArrowUpRight} from 'lucide-react';
import {incidentView,quotaInvestigation,type ViewIntent} from '../lib/v2-view-intent';
import {useAction} from './Actions';
import {alertMetricSchema,alertRuleMetrics,alertRuleSchema,eventTimeQualitySchema,maxAlertRules,validIncidentContext,type AlertRule,type AlertRuleInput} from '@nicx/shared/v2/alerts';
import {trafficScopeSchema} from '@nicx/shared/v2/billing';
import {validOffsetInstant} from '../lib/v2-date-guard';
import {db,ownerApi} from '../lib/client';
import {useV2Query as useQuery} from '../lib/query';
import {actionError} from '../lib/async';
import {useDisplayTime} from '../lib/v2-timezone';
import {Button,Card,Input,QueryState} from './ui/primitives';
const V2NotificationSettings=lazy(()=>import('./V2NotificationSettings'));
const db2=()=>db!.schema('monitor_v2');
const metrics:Record<(typeof alertRuleMetrics)[number],{name:string;unit:string;threshold:number;operator:'gt'|'lt';hysteresis:number}>={
 cpu:{name:'CPU utilization',unit:'%',threshold:90,operator:'gt',hysteresis:5},
 memory:{name:'Memory used (total minus available)',unit:'%',threshold:90,operator:'gt',hysteresis:5},
 temperature:{name:'Temperature',unit:'°C',threshold:85,operator:'gt',hysteresis:5},
 mem_available_kb:{name:'Available memory',unit:'KiB',threshold:32768,operator:'lt',hysteresis:4096},
 latency_ms:{name:'IPv4 probe latency',unit:'ms',threshold:150,operator:'gt',hysteresis:20},
 loss_pct:{name:'IPv4 probe loss',unit:'%',threshold:20,operator:'gt',hysteresis:5},
 memory_psi_full_avg10:{name:'Memory pressure (PSI full avg10)',unit:'%',threshold:10,operator:'gt',hysteresis:2},
 conntrack_pct:{name:'Connection tracking utilization',unit:'%',threshold:90,operator:'gt',hysteresis:5}
};
const automatic:Record<string,string>={offline:'Missing active router receipt',cloud_gap:'Cloud maintenance delay',reachability_ipv4:'IPv4 reachability failure',reachability_ipv6:'IPv6 reachability failure',reachability_dns:'DNS reachability failure',reboot:'Router reboot',oom:'Kernel OOM report (not proof of a kill)',allocation_failure:'Kernel allocation failure',ath11k:'ath11k driver incident',billing_quota:'Billing quota reached'};
const metricInfo=(metric:string)=>Object.hasOwn(metrics,metric)?metrics[metric as keyof typeof metrics]:undefined;
const metricLabel=(metric:string)=>metricInfo(metric)?.name??automatic[metric]??metric;
// Human duration is secondary to the exact seconds accepted by the schema.
function durationHint(seconds:number|undefined){
 if(seconds===undefined||!Number.isSafeInteger(seconds)||seconds<60)return '';
 const units=[[86400,'d'],[3600,'h'],[60,'m'],[1,'s']] as const;
 let rest=seconds;
 const parts:string[]=[];
 for(const [unit,label] of units){const count=Math.floor(rest/unit);if(count)parts.push(count+label);rest%=unit;}
 return parts.join(' ');
}
// Exact PostgREST owner projection; a filtered query alone is not proof of
// row identity, complete fields or source chronology under an HTTP200.
const incidentFields=['device_id','id','metric','rule_id','billing_scope','event_boot_id','event_time_quality',
 'quota_cycle_start','quota_cycle_end','quota_policy_revision','quota_lower_bound_bytes','quota_limit_bytes',
 'opened_at','resolved_at','acknowledged_at','value'] as const;
type Incident={
 device_id:string;id:string;metric:string;rule_id:string|null;billing_scope:string|null;
 event_boot_id:string|null;event_time_quality:string|null;quota_cycle_start:string|null;quota_cycle_end:string|null;
 quota_policy_revision:string|null;quota_lower_bound_bytes:string|null;quota_limit_bytes:string|null;
 opened_at:string;resolved_at:string|null;acknowledged_at:string|null;value:number|null;
};
const incidentUuid=(v:unknown):v is string=>typeof v==='string'&&/^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(v);
const sqlIncidentTime=(v:unknown):v is string=>typeof v==='string'&&validOffsetInstant(v)&&!/\.\d{7,}(?:Z|[+-]\d{2}:\d{2})$/.test(v);
const exactQuotaBytes=(v:unknown):v is string=>typeof v==='string'&&/^(0|[1-9][0-9]{0,39})$/.test(v);
function sourceNullable<T>(v:unknown,predicate:(v:unknown)=>v is T):v is T|null{return v===null||predicate(v);}
function verifiedIncidentShape(value:unknown,device:string):value is Incident{
 if(!value||typeof value!=='object'||Array.isArray(value))return false;
 const row=value as Record<string,unknown>;
 if(Object.keys(row).length!==incidentFields.length||incidentFields.some(key=>!Object.hasOwn(row,key)))return false;
 return row.device_id===device&&incidentUuid(row.id)&&alertMetricSchema.safeParse(row.metric).success&&
  sourceNullable(row.rule_id,incidentUuid)&&sourceNullable(row.event_boot_id,incidentUuid)&&
  sourceNullable(row.event_time_quality,(v:unknown):v is string=>typeof v==='string'&&eventTimeQualitySchema.safeParse(v).success)&&
  sourceNullable(row.billing_scope,(v:unknown):v is string=>typeof v==='string'&&trafficScopeSchema.safeParse(v).success)&&
  sourceNullable(row.quota_cycle_start,sqlIncidentTime)&&sourceNullable(row.quota_cycle_end,sqlIncidentTime)&&
  sourceNullable(row.quota_policy_revision,(v:unknown):v is string=>typeof v==='string'&&/^[1-9][0-9]{0,18}$/.test(v))&&
  sourceNullable(row.quota_lower_bound_bytes,exactQuotaBytes)&&
  sourceNullable(row.quota_limit_bytes,(v:unknown):v is string=>typeof v==='string'&&/^[1-9][0-9]{0,39}$/.test(v))&&
  sqlIncidentTime(row.opened_at)&&sourceNullable(row.resolved_at,sqlIncidentTime)&&
  sourceNullable(row.acknowledged_at,sqlIncidentTime)&&(row.value===null||typeof row.value==='number'&&Number.isFinite(row.value));
}
function incidentMicros(instant:string):bigint{
 const fraction=/\.(\d+)(?:Z|[+-]\d{2}:\d{2})$/.exec(instant)?.[1]??'';
 return BigInt(Date.parse(instant))*1000n+BigInt(fraction.padEnd(6,'0').slice(3,6)||'0');
}
function compareIncidentOrder(a:Incident,b:Incident):number{
 // SQL: resolved_at DESC NULLS FIRST, opened_at DESC, id ASC.
 if((a.resolved_at===null)!==(b.resolved_at===null))return a.resolved_at===null?-1:1;
 if(a.resolved_at!==null&&b.resolved_at!==null){
  const first=incidentMicros(a.resolved_at),second=incidentMicros(b.resolved_at);
  if(first!==second)return first>second?-1:1;
 }
 const first=incidentMicros(a.opened_at),second=incidentMicros(b.opened_at);
 return first!==second?(first>second?-1:1):(a.id<b.id?-1:a.id>b.id?1:0);
}
function verifiedIncidents(raw:unknown,device:string):Incident[]{
 if(!Array.isArray(raw)||raw.length>100)throw Error('Incident owner readback was not verified');
 const rows:Incident[]=[],ids=new Set<string>();
 for(const [i,value] of raw.entries()){
  if(!verifiedIncidentShape(value,device))throw Error('Incident owner readback was not verified');
  const row=value;
  if(row.device_id!==device||ids.has(row.id)||(row.resolved_at!==null&&incidentMicros(row.resolved_at)<incidentMicros(row.opened_at))||
     (row.acknowledged_at!==null&&incidentMicros(row.acknowledged_at)<incidentMicros(row.opened_at))||
     (i>0&&compareIncidentOrder(rows[i-1],row)>0))throw Error('Incident owner readback was not verified');
  ids.add(row.id);
  const quota=[row.billing_scope,row.quota_cycle_start,row.quota_cycle_end,row.quota_policy_revision,row.quota_lower_bound_bytes,row.quota_limit_bytes];
  const allQuota=quota.every(v=>v!==null),anyQuota=quota.some(v=>v!==null);
  if(row.metric==='billing_quota'?!allQuota:anyQuota)throw Error('Incident quota readback was not verified');
  if(allQuota&&(incidentMicros(row.quota_cycle_end!)<=incidentMicros(row.quota_cycle_start!)||BigInt(row.quota_lower_bound_bytes!)<BigInt(row.quota_limit_bytes!)))
   throw Error('Incident quota readback was not verified');
  if(!validIncidentContext({metric:row.metric,...(row.rule_id?{rule_id:row.rule_id}:{}),
   ...(row.billing_scope?{billing_scope:row.billing_scope}:{}),
   ...(row.quota_lower_bound_bytes?{quota_lower_bound_bytes:row.quota_lower_bound_bytes}:{}),
   ...(row.quota_limit_bytes?{quota_limit_bytes:row.quota_limit_bytes}:{}),
   ...(row.event_boot_id?{event_boot_id:row.event_boot_id}:{}),
   ...(row.event_time_quality?{event_time_quality:row.event_time_quality}:{})}))
   throw Error('Incident provenance readback was not verified');
  rows.push(row);
 }
 return rows;
}
const ruleSelect='device_id,rule_id,default_rule,metric,enabled,operator,threshold,hysteresis,duration_s,max_gap_s,cooldown_s';
const incidentSelect=incidentFields.join(',');
function readRules(raw:unknown,device:string):AlertRule[]{
 if(!Array.isArray(raw)||raw.length>maxAlertRules)throw Error('Unexpected alert rule list');
 const ids=new Set<string>();
 return raw.map(row=>{
  if(!row||typeof row!=='object'||Array.isArray(row)||row.device_id!==device||
     Object.keys(row).length!==ruleSelect.split(',').length||
     ruleSelect.split(',').some(key=>!Object.hasOwn(row,key))||
     typeof row.default_rule!=='boolean'||typeof row.rule_id!=='string')throw Error('Invalid alert rule identity');
  const {default_rule,device_id:returnedDevice,...input}=row;
  const parsed=alertRuleSchema.parse(input);
  if(!parsed.rule_id||ids.has(parsed.rule_id))throw Error('Duplicate or missing alert rule identity');
  ids.add(parsed.rule_id);return {...parsed,rule_id:parsed.rule_id,default_rule};
 });
}
function defaults(metric:AlertRule['metric'],rule_id:string):AlertRuleInput{
 const {threshold,operator,hysteresis}=metrics[metric];
 return {rule_id,metric,enabled:false,operator,threshold,hysteresis,duration_s:60,max_gap_s:120,cooldown_s:0};
}
export function RuleEditor({id,existing,initial,close,onSaved,onUnconfirmed,onConfirmed}:{id:string;existing?:AlertRule;initial?:AlertRuleInput;close:()=>void;onSaved:()=>void;onUnconfirmed?:(draft:AlertRuleInput)=>void;onConfirmed?:()=>void}){
 const [draft,setDraft]=useState<AlertRuleInput>(()=>initial??(existing?{rule_id:existing.rule_id,metric:existing.metric,enabled:existing.enabled,operator:existing.operator,threshold:existing.threshold,hysteresis:existing.hysteresis,duration_s:existing.duration_s,max_gap_s:existing.max_gap_s,cooldown_s:existing.cooldown_s}:defaults('cpu',crypto.randomUUID())));
 const action=useAction('v2-rule:'+id+':'+draft.rule_id),busy=action.pending;
 const [uncertain,setUncertain]=useState(!!initial);
 const originalDraft=useRef(draft);
 const dirty=Object.keys(originalDraft.current).some(key=>!Object.is(draft[key as keyof AlertRuleInput],originalDraft.current[key as keyof AlertRuleInput]));
 function changeMetric(metric:AlertRule['metric']){
  if(dirty&&!window.confirm('Change the metric and replace the current unsaved values with its defaults?'))return;
  const next=defaults(metric,draft.rule_id!);
  originalDraft.current=next;setDraft(next);
 }
 function closeDraft(){
  if(dirty&&!uncertain&&!window.confirm('Discard the unsaved rule changes?'))return;
  close();
 }
 const info=metrics[draft.metric],valid=alertRuleSchema.safeParse(draft);
 async function save(){
  if(!valid.success)return;
  const outcome=await action.run({pending:'Saving rule…',success:'Rule save confirmed.'},async({signal})=>{
   const result=await ownerApi('/api/v2/devices/'+id+'/alert-rule',valid.data,'PUT',signal);
   if(result.ok!==true||result.rule_id!==draft.rule_id)throw Error('Rule save not confirmed. Refresh before another attempt.');
  });
  if(!outcome)return;
  if(outcome.ok){action.dismiss();onConfirmed?.();onSaved();close();}
  else{setUncertain(true);onUnconfirmed?.(valid.data);onSaved();}

 }
 const fieldId=useId();
 const numericFields=[
  ['threshold','Threshold ('+info.unit+')',-Number.MAX_SAFE_INTEGER,Number.MAX_SAFE_INTEGER,'any'],
  ['duration_s','Sustained seconds',0,86400,1],
  ['hysteresis','Recovery margin ('+info.unit+')',0,Number.MAX_SAFE_INTEGER,'any'],
  ['max_gap_s','Maximum observation gap (s)',10,10800,1],
  ['cooldown_s','Cooldown seconds',0,604800,1]
 ] as const;
 const numericField=([key,label,min,max,step]:typeof numericFields[number])=>{
  const issue=!valid.success&&valid.error.issues.find(issue=>issue.path[0]===key);
  const invalid=!!issue;
  return <div key={key} className="ui04-rule-field">
   <label htmlFor={fieldId+key}>{label}</label>
   <Input id={fieldId+key} type="number" disabled={busy||uncertain} required min={min} max={max} step={step} aria-invalid={invalid||undefined} aria-describedby={invalid?fieldId+key+'-error':undefined} value={Number.isFinite(draft[key])?draft[key]:''} onChange={e=>setDraft({...draft,[key]:e.currentTarget.valueAsNumber})}/>
   {!invalid&&['duration_s','max_gap_s','cooldown_s'].includes(key)&&durationHint(draft[key])&&<p className="small muted">Equivalent duration: {durationHint(draft[key])}</p>}
   {invalid&&<p id={fieldId+key+'-error'} className="small ui04-inline-error">{step===1?'Enter a whole number':'Enter a finite number'} from {min} to {max}.</p>}
  </div>;
 };
 return <form className="stack ui04-rule-editor" aria-busy={busy} aria-label={existing?'Edit threshold rule':'Create threshold rule'} onSubmit={e=>{e.preventDefault();void save();}}>
  <h3>{existing?'Edit '+info.name:'New threshold rule'}</h3>
  <p className="small muted">{existing?'Saved rule is '+(existing.enabled?'enabled':'disabled')+'. Changes below are a draft.':'New rules are disabled by default. Review the draft before saving.'}</p>
  {existing?<p><strong>Metric:</strong> {info.name} ({info.unit})</p>:<><label>Metric <select className="input" disabled={busy||uncertain} value={draft.metric} onChange={e=>changeMetric(e.target.value as AlertRule['metric'])}>{alertRuleMetrics.map(m=><option key={m} value={m}>{metrics[m].name}</option>)}</select></label><p className="small muted">Changing the metric resets the unsaved rule to its proposed defaults.</p></>}
  <label><input type="checkbox" disabled={busy||uncertain} checked={draft.enabled} onChange={e=>setDraft({...draft,enabled:e.target.checked})}/> Enable this rule when saved</label>
  <p className="small muted">Rule evaluation is independent of notification delivery.</p>
  <fieldset className="ui04-rule-group"><legend>Trigger condition</legend>
   <div className="monitor-filter-grid"><label>Trigger when <select className="input" disabled={busy||uncertain} value={draft.operator} onChange={e=>setDraft({...draft,operator:e.target.value as 'gt'|'lt'})}><option value="gt">Greater than</option><option value="lt">Less than</option></select></label>{numericFields.slice(0,2).map(numericField)}</div>
  </fieldset>
  <fieldset className="ui04-rule-group"><legend>Recovery and timing</legend>
   <p className="small muted">Recovery margin separates trigger and recovery thresholds. The maximum observation gap limits continuity; cooldown is the delay before another incident can open.</p>
   <div className="monitor-filter-grid">{numericFields.slice(2).map(numericField)}</div>
  </fieldset>
  {valid.success&&<div className="product-rule-summary"><strong>Draft rule preview</strong><p>Open an incident if {info.name.toLowerCase()} stays {draft.operator==='gt'?'above':'below'} {draft.threshold} {info.unit} for {draft.duration_s} seconds{durationHint(draft.duration_s)?' ('+durationHint(draft.duration_s)+')':''} under the configured observation-gap rule.</p><p className="small muted">Recovery threshold: {draft.operator==='gt'?'≤':'≥'} {draft.threshold+(draft.operator==='gt'?-draft.hysteresis:draft.hysteresis)} {info.unit}. {draft.enabled?'Rule enabled in draft.':'Rule disabled in draft.'}</p></div>}
  <p className="small muted">Trigger is strict. Recovery is {draft.operator==='lt'?'at or above threshold + margin':'at or below threshold − margin'}. A missing or invalid measurement does not prove recovery.</p>
  {!valid.success&&<p className="small ui04-inline-error" role="status">Review the invalid draft fields before saving.</p>}
  {busy&&<p role="status">Saving rule…</p>}
  {uncertain&&<p className="notice warn">Save not confirmed. Review the refreshed list before retrying this exact rule ID and unchanged settings; retry uses the same identity, not a new one.</p>}
  <div className="ui04-action-row"><Button variant="default" type="submit" disabled={busy||!valid.success}>{uncertain?'Retry same rule':'Save rule'}</Button><Button variant="ghost" type="button" disabled={busy} onClick={closeDraft}>{dirty&&!uncertain?'Discard draft':'Close editor'}</Button></div>
  {action.state?.status==='error'&&<p role="alert" className="notice danger">{action.state.message}</p>}
 </form>;
}
function IncidentEvidence({a,compact=false}:{a:Incident;compact?:boolean}){
 const when=useDisplayTime(),info=metricInfo(a.metric),once=['reboot','oom','allocation_failure','ath11k'].includes(a.metric);
 const quota=validIncidentContext({metric:a.metric,billing_scope:a.billing_scope??undefined,quota_lower_bound_bytes:a.quota_lower_bound_bytes??undefined,quota_limit_bytes:a.quota_limit_bytes??undefined,event_boot_id:a.event_boot_id??undefined,event_time_quality:a.event_time_quality??undefined});
 const recorded=once&&a.opened_at===a.resolved_at;
 const state=recorded?'Recorded':a.resolved_at?'Closed':'Open';
 const metadata=<>{a.rule_id&&<p className="small muted">Rule ID: <code>{a.rule_id}</code></p>}
  {a.event_boot_id&&<p className="small muted">Boot: <code>{a.event_boot_id}</code> · {a.event_time_quality==='receipt_inferred'?'Receipt-inferred time':a.event_time_quality==='estimated'?'Estimated event time':a.event_time_quality==='synchronized'?'Synchronized event time':'Event time unknown'}</p>}</>;
 return <>
  {compact?<div className="product-incident-head"><div><h3>{info?.name??automatic[a.metric]??'Unknown incident'}</h3><time className="small muted" dateTime={a.opened_at}>{recorded?'Recorded:':'Opened:'} {when(a.opened_at)}</time></div><span className="product-state-label" data-state={state.toLowerCase()}>{state==='Open'?<AlertCircle size={15} aria-hidden="true"/>:state==='Recorded'?<History size={15} aria-hidden="true"/>:<CheckCircle2 size={15} aria-hidden="true"/>}{state}</span></div>:<strong>{info?.name??automatic[a.metric]??'Unknown incident'} · {state} · {when(a.opened_at)}</strong>}
  {info&&(a.value===null||!Number.isFinite(a.value))&&<p className="small muted">Observed value not reported.</p>}
  {a.value!==null&&Number.isFinite(a.value)&&info&&<p className={compact?'product-incident-value':undefined}>Observed value: <strong>{a.value} {info.unit}</strong></p>}
  {!compact&&metadata}
  {a.metric==='billing_quota'&&(quota&&a.quota_cycle_start&&a.quota_cycle_end&&a.quota_policy_revision?<div className="small"><p>Scope: <code>{a.billing_scope}</code> · Policy revision {a.quota_policy_revision}</p><p>Proven lower bound: {a.quota_lower_bound_bytes} bytes · Limit: {a.quota_limit_bytes} bytes (exact)</p><p>Billing cycle: {when(a.quota_cycle_start)} – {when(a.quota_cycle_end)} (display timezone)</p></div>:<p>Quota provenance unavailable.</p>)}
  {a.resolved_at&&a.resolved_at!==a.opened_at&&<p className="small muted">Closed at {when(a.resolved_at)}; closure does not establish recovery.</p>}
  {compact&&(a.rule_id||a.event_boot_id)&&<details><summary>Rule and event provenance</summary>{metadata}</details>}
 </>;
}
export default function V2Alerts({id,refresh,onInvestigate,returnIncident,mode='both'}:{id:string;mode?:'both'|'incidents'|'rules';refresh:number;onInvestigate?:(view:ViewIntent,id:string)=>void;returnIncident?:string}){
 const [notificationsOpen,setNotificationsOpen]=useState(false),[rev,setRev]=useState(0),[busy,setBusy]=useState(''),[error,setError]=useState(''),[editor,setEditor]=useState<'new'|AlertRule|null>(null),[confirm,setConfirm]=useState<string|null>(null);
 const [unconfirmed,setUnconfirmed]=useState<AlertRuleInput>();
 const [filter,setFilter]=useState('all'),[metricFilter,setMetricFilter]=useState('all');
 const showIncidents=mode!=='rules',showRules=mode!=='incidents';
 const guard=useRef(false);
 const confirmationPanel=useRef<HTMLElement>(null),editorPanel=useRef<HTMLDivElement>(null),origin=useRef<HTMLElement|null>(null);
 useLayoutEffect(()=>{if(confirm)confirmationPanel.current?.focus();else if(editor)editorPanel.current?.focus();else if(origin.current){origin.current.focus();origin.current=null;}},[confirm,editor]);
 const reload=()=>setRev(v=>v+1);
 const rules=useQuery<AlertRule[]>(async signal=>{if(!showRules)return {data:null,error:null};const r=await db2().from('alert_rules').select(ruleSelect).eq('device_id',id).order('metric').order('rule_id').limit(maxAlertRules+1).abortSignal(signal);return {data:r.error?null:readRules(r.data,id),error:r.error};},[id,showRules],[refresh,rev]);
 const q=useQuery<Incident[]>(async signal=>{if(!showIncidents)return {data:null,error:null};const r=await db2().from('alert_incidents').select(incidentSelect).eq('device_id',id).order('resolved_at',{ascending:false,nullsFirst:true}).order('opened_at',{ascending:false}).order('id').limit(100).abortSignal(signal);return {data:r.error?null:verifiedIncidents(r.data,id),error:r.error};},[id,showIncidents],[refresh,rev],true);
 const matching=(q.data??[]).filter(a=>(metricFilter==='all'||a.metric===metricFilter)&&(filter==='all'||(filter==='open'?!a.resolved_at:filter==='unacknowledged'?!a.acknowledged_at:!!a.resolved_at)));
 const categories=[...new Set(q.data?.map(a=>a.metric)??[])].sort((a,b)=>metricLabel(a).localeCompare(metricLabel(b))||a.localeCompare(b));
 const categoryAbsent=metricFilter!=='all'&&!categories.includes(metricFilter);
 const counts={all:q.data?.length??0,open:q.data?.filter(a=>!a.resolved_at).length??0,unacknowledged:q.data?.filter(a=>!a.acknowledged_at).length??0};
 const returned=useRef(''),missingReturn=useRef<HTMLParagraphElement>(null);
 const returnUnavailable=!!returnIncident&&!!q.data&&!q.data.some(a=>a.id===returnIncident);
 useEffect(()=>{
  if(!returnIncident||!q.data||returned.current===returnIncident)return;
  const element=document.getElementById('v2-incident-'+returnIncident);
  const target=element??missingReturn.current;
  if(target){returned.current=returnIncident;target.focus();}
 },[returnIncident,q.data]);
 async function mutate(path:string,method:string,key:string){
  if(guard.current)return;guard.current=true;setBusy(key);setError('');
  try{const r=await ownerApi('/api/v2/devices/'+id+path,undefined,method);if(r.ok!==true)throw Error('Action was not confirmed. Refresh before retrying.');setConfirm(null);}
  catch(e){setError(actionError(e));}finally{reload();guard.current=false;setBusy('');}
 }
 return <div className="stack">{error&&<p role="alert">{error}</p>}{showIncidents&&<Card className="ui04-incidents" title="Incidents" description="Latest 100, open first. Missing active receipts, cloud maintenance and reachability failures are distinct; no single warning proves a WAN outage.">
  {returnUnavailable&&<p ref={missingReturn} tabIndex={-1} role="status" className="notice">The original incident is no longer in the latest 100 retained incidents for this router.</p>}
  {mode==='incidents'&&q.data&&<div className="product-count-strip" aria-label="Returned incident counts">{([['all','Returned'],['open','Open'],['unacknowledged','Unacknowledged']] as const).map(([key,label])=><div className="product-count ui04-count-summary" key={key}><span>{label}</span><strong>{counts[key]}</strong></div>)}</div>}
  <div className="monitor-filter-grid"><label>Incident filter <select value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All returned incidents</option><option value="open">Open</option><option value="closed">Closed / recorded events</option>{mode==='incidents'&&<option value="unacknowledged">Unacknowledged</option>}</select></label>{mode==='incidents'&&<label>Incident category <select value={metricFilter} onChange={e=>setMetricFilter(e.target.value)}><option value="all">All categories</option>{categoryAbsent&&<option value={metricFilter}>{metricLabel(metricFilter)} (not in returned records)</option>}{categories.map(m=><option key={m} value={m}>{metricLabel(m)}</option>)}</select></label>}</div><p className="small muted">Filters apply only to the latest 100 returned incidents.</p>{q.data&&<p className="small" role="status">{matching.length} matching of {q.data.length} returned incidents.{categoryAbsent?' Selected category is not in the returned records.':''}</p>}<QueryState {...q}>{!q.data?.length?<div className="ui04-empty"><CheckCircle2 size={20} aria-hidden="true"/><p>No retained incidents.</p><p className="small muted">No incident records have been returned for this router.</p></div>:matching.map(a=><section className={"monitor-band monitor-incident"+(mode==="incidents"?" product-incident":"")} data-state={a.resolved_at?"closed":"open"} aria-label={"Incident "+a.id} id={"v2-incident-"+a.id} tabIndex={-1} key={a.id}><IncidentEvidence a={a} compact={mode==="incidents"}/><div className="product-incident-actions">{onInvestigate&&incidentView(a.metric,a.opened_at)&&<Button disabled={!!busy||!!editor||q.refreshing||!!q.refreshError} onClick={()=>{const quota=a.metric==='billing_quota'?quotaInvestigation(a.billing_scope,a.quota_cycle_start,a.quota_cycle_end,a.quota_policy_revision):null;const view=incidentView(a.metric,a.opened_at,Date.now(),quota);if(view)onInvestigate(view,a.id);}}>Investigate incident {mode==="incidents"&&<ArrowUpRight size={15} aria-hidden="true"/>}</Button>}{a.acknowledged_at?<p>Acknowledged</p>:<Button disabled={!!busy||!!editor||q.refreshing||!!q.refreshError} onClick={()=>void mutate('/alerts/'+a.id+'/ack','POST',a.id)}>{busy===a.id?'Acknowledging…':'Acknowledge'}</Button>}</div></section>)}</QueryState>
  {q.data?.length&&!matching.length?<p>No matching incidents in the returned records.</p>:null}
 </Card>}{showRules&&<><Card className="ui04-rules" title="Threshold rules" description="Independent rules, including multiple rules for a metric. Changes or deletion close existing rule incidents without implying the measurement recovered.">
  <QueryState {...rules}>{unconfirmed&&<p className="notice warn">A previous rule save was not confirmed. Review the returned rules before resuming the existing draft.</p>}<p>{rules.data?.length??0} of {maxAlertRules} rules</p>
   {rules.data?.map(r=><section key={r.rule_id} aria-label={"Rule "+r.rule_id} className="monitor-band"><strong>{metrics[r.metric].name} · {r.enabled?'Enabled':'Disabled'}{r.default_rule?' · Default':''}</strong><p>{r.operator==='gt'?'Greater than':'Less than'} {r.threshold} {metrics[r.metric].unit} · {r.duration_s}s{durationHint(r.duration_s)?' ('+durationHint(r.duration_s)+')':''} sustained </p><details className="ui04-disclosure"><summary>Rule identity and timing</summary><p className="small muted">Rule ID: <code>{r.rule_id}</code></p><p className="small">Recovery margin: {r.hysteresis} {metrics[r.metric].unit}. Maximum observation gap: {r.max_gap_s}s. Cooldown: {r.cooldown_s}s.</p></details><div className="ui04-action-row"><Button disabled={!!editor||!!busy||rules.refreshing||!!rules.refreshError} onClick={e=>{origin.current=e.currentTarget;setConfirm(null);setEditor(r);}}>Edit rule</Button><Button variant="ghost" disabled={!!editor||!!busy||rules.refreshing||!!rules.refreshError} onClick={e=>{origin.current=e.currentTarget;setConfirm(r.rule_id);}}>Delete rule</Button></div>
    {confirm===r.rule_id&&<section ref={confirmationPanel} tabIndex={-1} className="notice warn ui04-confirmation" aria-label="Confirm rule deletion"><p>Delete the {metrics[r.metric].name} rule ({r.operator==='gt'?'above':'below'} {r.threshold} {metrics[r.metric].unit})? Existing incident history remains; open incidents are closed without establishing recovery.</p><Button variant="destructive" disabled={!!busy} onClick={()=>void mutate('/alert-rule/'+r.rule_id,'DELETE',r.rule_id)}>Confirm delete rule</Button><Button disabled={!!busy} onClick={()=>setConfirm(null)}>Cancel deletion</Button></section>}</section>)}
   <Button variant="default" disabled={!!editor||!!busy||rules.refreshing||!!rules.refreshError||!rules.data||(!unconfirmed&&rules.data.length>=maxAlertRules)} onClick={e=>{origin.current=e.currentTarget;setConfirm(null);setEditor('new');}}>{unconfirmed?'Resume unconfirmed rule':'Add threshold rule'}</Button>
  </QueryState>
  {editor&&<div ref={editorPanel} tabIndex={-1}><RuleEditor key={editor==='new'?'new':editor.rule_id} id={id} existing={editor==='new'?undefined:editor} initial={editor==='new'?unconfirmed:undefined} close={()=>setEditor(null)} onUnconfirmed={editor==='new'?setUnconfirmed:undefined} onConfirmed={editor==='new'?()=>setUnconfirmed(undefined):undefined} onSaved={reload}/></div>}
 </Card><Card className="ui04-notifications" title="Notifications" description="Optional cloud notification queue; independent of local alert detection."><Button aria-expanded={notificationsOpen} onClick={()=>setNotificationsOpen(v=>!v)}>{notificationsOpen?'Hide notification settings':'Notification settings'}</Button>{notificationsOpen&&<Suspense fallback={<p role="status">Loading notification settings…</p>}><V2NotificationSettings key={id} id={id}/></Suspense>}</Card></>}</div>;
}
