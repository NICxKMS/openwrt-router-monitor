import {lazy,Suspense,useCallback,useEffect,useId,useLayoutEffect,useRef,useState} from 'react';
import {House,Network,ChartNoAxesCombined,Cpu,Activity,Search,Settings2,Radio,RefreshCw,Pause,Play,Sun,Moon,LogOut,ChevronDown} from 'lucide-react';
import './v2-accessibility.css';
import './v2-product.css';
import './v2-operations.css';
import {readPreference,writePreference,readTheme,persistTheme} from './lib/v2-preferences';
import {parseViewHash,viewHash,type ViewIntent,type ViewPage,type QuotaInvestigation} from './lib/v2-view-intent';
import type {HistorySelection,SelectionOpen} from './components/V2SelectedHistory';
import type {Session} from '@supabase/supabase-js';
import {db} from './lib/client';
import {useV2Query as useQuery,pauseV2Polling} from './lib/query';
import {actionError} from './lib/async';
import {Button,Card,Input,QueryState} from './components/ui/primitives';
import {Brand} from './components/Brand';
import {currentDashboardChannel} from './lib/release-channel';
import {PageBoundary} from './components/PageBoundary';
import {readableBytes} from './lib/v2-format';
import {formatMeasuredRate} from './lib/v2-display-rate';
import V2ProductHome,{EvidenceStatus,VitalSummary,type NavigateProduct} from './components/V2ProductHome';
import {V2CoreObservation} from './components/V2CoreObservation';
import {evidenceCurrent,healthEvidence} from './lib/v2-evidence';
import {observationState,ageLabel,cadenceLabel,coreValues,memoryUsed,exactBytes,currentMeasuredInterval,currentSelective,reportedQueue,observationTimeLabel,type LiveObservation} from './lib/v2-live';
import {DisplayZoneContext,defaultDisplayZone,validDisplayZone,useDisplayTime} from './lib/v2-timezone';
import {Credentials,type LeaveState,type RegisterLeaveCheck} from './components/V2Management';
import {streamCode} from '@nicx/shared/v2/streams';
import {overviewSchema,receiptFreshness,type Overview} from '@nicx/shared/v2/overview';
const V2LegacyArchive=lazy(()=>import('./components/V2LegacyArchive'));
const V2MonthlyUsage=lazy(()=>import('./components/V2MonthlyUsage').then(m=>({default:m.V2MonthlyUsage})));
const V2Diagnostics=lazy(()=>import('./components/V2Diagnostics').then(m=>({default:m.V2Diagnostics})));
const V2CollectorDetail=lazy(()=>import('./components/V2CollectorDetail').then(m=>({default:m.V2CollectorDetail})));
const V2StructuralDetail=lazy(()=>import('./components/V2CollectorDetail').then(m=>({default:m.V2StructuralDetail})));
const Alerts=lazy(()=>import('./components/V2Alerts'));
const History=lazy(()=>import('./components/V2History'));
const CompareTracks=lazy(()=>import('./components/V2CompareTracks'));
const CompareControls=lazy(()=>import('./components/V2CompareTracks').then(m=>({default:m.CompareControls})));
const SelectedHistoryView=lazy(()=>import('./components/V2SelectedHistory'));
function UsagePage({owner,device,refresh,manualRefresh,billing,section,cycle}:{owner:string;device:string;refresh:number;manualRefresh:number;billing?:QuotaInvestigation;section?:string;cycle?:boolean}){
 const [frozenAt,setFrozenAt]=useState<string|null>(null);
 return <div className="stack">{section!=="archive"&&<V2MonthlyUsage deviceId={device} refreshBucket={refresh} manualRefreshBucket={manualRefresh} archiveFrozenAt={frozenAt} initialBilling={billing} initialCycle={cycle} initialDaily={section==="daily"} periodDaily={!!section}/>}{(!section||section==="archive")&&<Suspense fallback={<p role="status">Loading archive controls…</p>}><V2LegacyArchive owner={owner} device={device} onFrozenAt={setFrozenAt}/></Suspense>}</div>;
}
const productIcons={Home:House,Network,Usage:ChartNoAxesCombined,System:Cpu,Activity,Explore:Search,Settings:Settings2,Reporting:Radio};
const labels:Record<string,string>={cpu:'CPU',memory:'Memory',traffic:'WAN traffic',pressure:'Memory pressure & softnet',temperature:'Temperature',connectivity:'Connectivity',wifi:'Wi-Fi',sqm:'SQM',cake_tins:'CAKE tins',process_cpu:'Process CPU',process_memory:'Process memory',conntrack:'Connection tracking',routing:'Routing',services:'Services',hardware:'Hardware',filesystem:'Filesystem',agent_health:'Agent health'};
const collectorGroups=[
 {name:'System resources',streams:['cpu','memory','pressure','temperature','process_cpu','process_memory','hardware','filesystem']},
 {name:'Network and clients',streams:['traffic','connectivity','wifi','sqm','cake_tins','conntrack','routing']},
 {name:'Services and reporting',streams:['services','agent_health']}
] as const;
const essentialStreams=['cpu','memory','traffic','connectivity','wifi','temperature'];
const explorerChoices=[{id:'essential',name:'Key measurements'},{id:'network',name:'Network & clients'},{id:'system',name:'System resources'},{id:'service',name:'Monitoring & services'},{id:'all',name:'All collectors'}] as const;
type ExplorerChoice=typeof explorerChoices[number]['id'];
const explorerGroup=(stream:string):ExplorerChoice=>collectorGroups[0].streams.some(v=>v===stream)?'system':collectorGroups[1].streams.some(v=>v===stream)?'network':'service';
const db2=()=>db!.schema('monitor_v2');
type Device={id:string;name:string};
function Detail({id,stream,observation,onSelectedHistory,productMode=false}:{id:string;stream:string;observation:LiveObservation;onSelectedHistory:SelectionOpen;productMode?:boolean}){
 // Temperature has no separate detail payload by contract. Keep the exact
 // overview scalar and do not fetch an empty collector_latest projection.
 return <><V2CoreObservation stream={stream} observation={observation}/>{stream!=='temperature'&&<StoredDetail id={id} stream={stream} revision={observation.revision} producer={observation.producer_key} onSelectedHistory={onSelectedHistory} productMode={productMode}/>}</>;
}
function StoredDetail({id,stream,revision,producer,onSelectedHistory,productMode=false}:{id:string;stream:string;revision:string;producer:string;onSelectedHistory:SelectionOpen;productMode?:boolean}){
 const q=useQuery<{detail:unknown}>(async signal=>{const code=streamCode(stream);if(code===null)return {data:null,error:{message:'Unknown collector'}};const r=await db2().from('collector_latest').select('detail').eq('device_id',id).eq('stream_id',code).eq('commit_revision',revision).eq('producer_key',producer).abortSignal(signal).maybeSingle();return {data:r.data as {detail:unknown}|null,error:r.error};},[id,stream,revision,producer]);
 return <QueryState {...q}><Suspense fallback={<p role="status">Loading collector view…</p>}>{q.data?<V2CollectorDetail stream={stream} detail={q.data.detail} labels={labels} device={id} onSelectedHistory={onSelectedHistory} productMode={productMode}/>:<p>Matching observation detail is no longer current. Refresh the overview to read the newer observation.</p>}</Suspense></QueryState>;
}
type RouterZoneSink=(id:string,revision:string,zone:string|null)=>void;
async function readOwnerOverview(id:string,signal:AbortSignal){
 const r=await db2().rpc('owner_overview',{p_device:id}).abortSignal(signal);
 if(r.error)return {data:null,error:r.error};
 const data=overviewSchema.parse(r.data);
 if(data.device_id!==id)throw new Error('Unexpected overview device');
 return {data,error:null};
}
function overviewZone(o:Overview){
 return {revision:o.live?o.live.active_producer_key+':'+o.live.structure_revision:'',zone:validDisplayZone(o.router_timezone?.zone)?o.router_timezone.zone:null};
}
// On non-overview views a newly selected router has no current zone witness.
// Seed once from the same authenticated bounded RPC; no periodic overview
// polling, no structural detail read, and no stale previous-device response.
function RouterZoneSeed({id,refresh,onRouterZone}:{id:string;refresh:number;onRouterZone:RouterZoneSink}){
 const q=useQuery<Overview>(signal=>readOwnerOverview(id,signal),[id],[refresh]);
 useLayoutEffect(()=>{if(q.data){const {revision,zone}=overviewZone(q.data);onRouterZone(id,revision,zone);}},[q.data,id,onRouterZone]);
 return q.error?<p className="small muted" role="status">Router timezone could not be read. Using the fallback timezone. <Button disabled={q.retrying} onClick={q.retry}>{q.retrying?"Retrying router timezone…":"Retry router timezone"}</Button></p>:q.loading?<p className="small muted" role="status">Reading the selected router's reported timezone…</p>:null;
}
function LivePanel({id,refresh,paused,onRouterZone,initialDetail,onUsage,onHistory,onSelectedHistory,initialFilter}:{id:string;refresh:number;paused:boolean;onRouterZone:RouterZoneSink;initialDetail?:string;initialFilter?:ExplorerChoice;onUsage:()=>void;onHistory:(stream:string)=>void;onSelectedHistory:SelectionOpen}){
 const when=useDisplayTime();
 const q=useQuery<Overview>(signal=>readOwnerOverview(id,signal),[id],[refresh],true);
 const [opened,setOpened]=useState(initialDetail==='structural'?'':initialDetail??'');
 const [structure,setStructure]=useState(initialDetail==='structural');
 const [reportFilter,setReportFilter]=useState<'all'|'within'|'attention'|'unknown'|'disabled'>('all');
 const [,setEvidenceClock]=useState(()=>Date.now()),[reportVisible,setReportVisible]=useState(()=>document.visibilityState==='visible'),[reportResume,setReportResume]=useState(0);
 useEffect(()=>{if(initialFilter!=='all')return;const update=()=>{setEvidenceClock(Date.now());const visible=document.visibilityState==='visible';setReportVisible(visible);if(visible)setReportResume(Date.now());};const timer=setInterval(()=>{if(document.visibilityState==='visible')setEvidenceClock(Date.now());},15000);document.addEventListener('visibilitychange',update);return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',update);};},[initialFilter]);
 const [filter,setFilter]=useState<ExplorerChoice>(()=>initialFilter??(initialDetail&&initialDetail!=='structural'?explorerGroup(initialDetail):'essential'));
 const chooseFilter=(next:ExplorerChoice)=>{if(next!==filter){setFilter(next);setOpened('');}};
 const reporting=initialFilter==='all',showAll=filter==='essential'||filter==='all',showSystem=!reporting&&(showAll||filter==='system'),showNetwork=!reporting&&(showAll||filter==='network'),showService=reporting||showAll||filter==='service';
 const overview=q.data,l=overview?.live;
 const reportCurrent=reportVisible&&Date.parse(q.refreshedAt??'')>=reportResume&&evidenceCurrent(q.refreshedAt,paused,!!q.refreshError||!!q.error,Date.now());
 const classification=(stream:string)=>{
  if(!overview)return 'unknown';
  const state=observationState(overview,stream);
  if(state.policy==='disabled')return 'disabled';
  if(state.quality==='Never observed'||state.policy==='unknown')return 'unknown';
  // The source may report a valid value with receipt-estimated wall time.
  // Never classify its inferred capture age as confirmed within-window.
  return state.quality==='Valid'&&state.observation?.clock_quality===2&&state.freshness==='within reported publication window'?'within':'attention';
 };
 const counts=Object.keys(labels).reduce((out,key)=>{out[classification(key)]++;return out;},{within:0,attention:0,disabled:0,unknown:0});
 const visibleGroups=collectorGroups.map(group=>({...group,streams:group.streams.filter(stream=>(filter==='all'||(filter==='essential'?essentialStreams.includes(stream):explorerGroup(stream)===filter))&&(!reporting||reportFilter==='all'||classification(stream)===reportFilter))})).filter(group=>group.streams.length);
 const cpu=overview?coreValues(overview,'cpu')?.cpu_pct:null, memory=overview?coreValues(overview,'memory'):null, temp=overview?coreValues(overview,'temperature')?.temp_c:null;
 const traffic=overview?coreValues(overview,'traffic'):null,rx=exactBytes(traffic?.rx_bytes_delta),tx=exactBytes(traffic?.tx_bytes_delta);
 const used=memoryUsed(memory);
 const interval=overview?currentMeasuredInterval(overview,'traffic'):null;
 const pressure=overview?currentSelective(overview,'pressure'):null,connectivity=overview?currentSelective(overview,'connectivity'):null,sqm=overview?currentSelective(overview,'sqm'):null;
 const health=overview?currentSelective(overview,'agent_health'):null,queue=overview?reportedQueue(overview):null;
 const zone=overview?overviewZone(overview).zone:null;
 const rate=(bytes:string|null)=>{const r=formatMeasuredRate(bytes,interval);return r==='—'?'Rate unknown':r+' (measured interval)';};
 const gauge=(value:number|null|undefined,unit:string)=>value==null?'Unknown':value+' '+unit;
 const cards=[{stream:'cpu',name:'CPU',value:typeof cpu==='number'&&cpu>=0&&cpu<=100?cpu+'%':'—'},{stream:'memory',name:'Memory used (total minus available)',value:used===null?'—':used.toFixed(1)+'%'},{stream:'temperature',name:'Temperature',value:typeof temp==='number'&&temp>=-100&&temp<=200?temp+' °C':'—'},{stream:'traffic',name:'Last interval download',value:readableBytes(rx),exact:rx,rate:rate(rx)},{stream:'traffic',name:'Last interval upload',value:readableBytes(tx),exact:tx,rate:rate(tx)}];
 // Same-boot producer changes can retain a structural revision; fence both.
 const structureScope=l?l.active_producer_key+':'+l.structure_revision:'';
 useLayoutEffect(()=>{if(overview)onRouterZone(id,structureScope,zone);},[id,!!overview,structureScope,zone,onRouterZone]);
 return <Card className="monitor-overview" anchor={reporting?"reporting-evidence":"router-live-state"} title={reporting?"Reporting evidence":"Router live state"} action={reporting?undefined:<Button onClick={onUsage}>View internet usage</Button>} description={reporting?"Inspect receipt freshness, cloud maintenance, local buffer evidence and collector quality. These are independent signals.":"Check your internet connection, router resources and the health of monitoring. Measurements update independently."}>
  {paused&&<p className="notice">Auto-refresh paused. Displayed freshness is relative to the last server snapshot, not the current time.</p>}
  {q.error&&<p className="notice warn">Cloud read unavailable. Current router receipt and observation state cannot be established.</p>}
  <QueryState {...q}>{overview&&<>
   <p className="small muted monitor-snapshot">Server snapshot as of {when(overview.observed_at)}. Last successful view refresh: {when(q.refreshedAt)}. {q.refreshError?'Cached view; refresh failed. Cloud read degraded.':'Values represent each collector’s last accepted observation, not a simultaneous snapshot.'}</p>

   {reporting?<section className="product-report-overview" aria-label="Reporting status summary"><div className="product-count-strip product-report-counts" role="group" aria-label="Collector state filters">{([['all','All reported states'],['within','Valid within reported window'],['attention','Needs inspection'],['unknown','Unknown'],['disabled','Disabled by policy']] as const).map(([key,label])=><button type="button" key={key} className="product-count" aria-pressed={reportFilter===key} onClick={()=>{setReportFilter(v=>v===key?'all':key);setOpened('');}}><span>{label}</span><strong>{key==='all'?Object.keys(labels).length:counts[key]}</strong></button>)}</div><p className="small muted">{reportCurrent?'Counts classify the last accepted server snapshot.':'Retained snapshot classification; current reporting state not confirmed.'} They do not measure collection completeness or router uptime.</p><EvidenceStatus overview={overview} current={reportCurrent} go={()=>{}}/></section>:<div role="region" className="monitor-status-strip" aria-label="Connection and reporting health">
    <section className="monitor-status" aria-label="Internet probe">
     <span className="monitor-status-label">Internet (IPv4 probe)</span>
     <strong data-tone={healthEvidence(overview,q.isCurrent&&!q.refreshError&&!paused).internet.tone}>{connectivity?.ipv4_reachable===true?'Last probe reachable':connectivity?.ipv4_reachable===false?'Last probe failed':'Not established'}</strong>
     <span className="small muted">{gauge(connectivity?.ipv4_latency_ms,'ms')} latency · {healthEvidence(overview,q.isCurrent&&!q.refreshError&&!paused).internet.reason}</span>
    </section>
    <section className="monitor-status" aria-label="Router reporting">
     <span className="monitor-status-label">Router reporting</span><strong data-tone={receiptFreshness(overview)==='Recently connected'&&q.isCurrent&&!q.refreshError&&!paused?'good':receiptFreshness(overview)==='No recent active receipt'?'attention':'neutral'}>{receiptFreshness(overview)}</strong>
     <span className="small muted">Last active upload: {when(l?.last_active_receipt_at)}</span>
    </section>
    <section className="monitor-status" aria-label="Cloud maintenance">
     <span className="monitor-status-label">Cloud maintenance</span><strong data-tone={overview.maintenance.status==='delayed'?'attention':'neutral'}>{overview.maintenance.status==='current'?'Recently completed':overview.maintenance.status==='delayed'?'Delayed (more than seven minutes)':overview.maintenance.status==='never_run'?'Not yet observed':'Clock uncertain'}</strong>
     <span className="small muted">Last completion: {when(overview.maintenance.last_run_at)}</span>
    </section>
   </div>}
   {receiptFreshness(overview)==='No recent active receipt'&&<p className="notice warn">Transport disconnected or delayed: no recent active receipt. The cause and current local queue are unknown.</p>}
   {overview.maintenance.status==='delayed'&&<p className="notice warn">Cloud maintenance is delayed. This does not establish an internet outage.</p>}
   {overview.maintenance.gap_detected_at&&<p className="small muted">Last detected maintenance gap: {when(overview.maintenance.gap_started_at)} to {when(overview.maintenance.gap_detected_at)}.</p>}
   <p className="small muted">The IPv4 probe is not a general WAN or DNS test. Missing receipts are not proof of an internet outage. Expected transport heartbeat: {overview.heartbeat_ms/1000}s.</p>
   {!l?<p>No accepted live snapshot. Open Settings to review the router connection.</p>:<>
   {(showSystem||showNetwork)&&<div className="monitor-metrics" data-area={showAll?"all":filter} aria-label="Latest accepted measurements">{cards.filter(c=>c.stream==="traffic"?showNetwork:showSystem).map(({stream,name,value,exact,rate})=>{const st=observationState(overview,stream);return <section className="monitor-metric" key={name} aria-label={name+' measurement'}><span className="muted">{name}</span><strong className="monitor-value" data-rate={!!rate||undefined}>{rate?rate.endsWith(' (measured interval)')?<>{rate.replace(' (measured interval)','')} <span className="monitor-rate-caption">(measured interval)</span></>:rate:value}</strong>{rate&&<span className="small muted">{value} recorded during interval</span>}{exact!=null&&<span className="small">{exact} bytes (exact)</span>}<p className="small muted">{st.quality} · {st.policy==='disabled'?'Disabled by reported policy'+(st.observation?'; retained observation':''):st.freshness}</p></section>;})}</div>}
   {showNetwork&&<p className="small muted">Throughput uses the observed monotonic counter interval ({interval===null?'unknown':interval+' s'}), never configured cadence. A delayed observation is not proof that it is queued.</p>}
   <section className="monitor-band" aria-label="Selective live measurements">
    <h2>{reporting?"Local buffer and delivery":"Performance and monitoring"}</h2>
    <p className="small muted">Last accepted active-producer values. Missing measurements are unknown, not zero.</p>
    <div className="monitor-health-grid">
     {showSystem&&<div><strong>Memory pressure (PSI avg10)</strong><p>Some: {gauge(pressure?.psi_some_avg10,'%')} · Full: {gauge(pressure?.psi_full_avg10,'%')}</p><span className="small muted">{observationState(overview,'pressure').freshness}</span></div>}

     {showNetwork&&<div><strong>CAKE delay</strong><p>Peak: {gauge(sqm?.cake_peak_delay_ms,'ms')} · Average: {gauge(sqm?.cake_avg_delay_ms,'ms')}</p><span className="small muted">{observationState(overview,'sqm').freshness}</span></div>}
     {showService&&<div className="monitor-queue-summary"><strong>Last reported local queue</strong><p>{queue?.count==null?'Pending record count unknown':queue.count+' queued records (including pinned)'} · {queue?.oldestMs==null?'Oldest queued age unknown':'Oldest queued record at capture: '+queue.oldestMs/1000+' s'}</p><p>Allocated spool: {gauge(queue?.allocatedKiB,'KiB')} · Adaptive protection: {queue?.adaptive==null?'Unknown':queue.adaptive?'Active':'Inactive'}</p><p>Reported loss: {gauge(health?.local_loss_count,'records')} · Skipped slots: {health?.skipped_slots??'Unknown'} · Rejected records: {health?.server_rejected_count??'Unknown'}</p><span className="small muted">{observationState(overview,'agent_health').freshness} · {when(l.summary.agent_health?.effective_at)}. Last reported snapshot only, never a current queue guarantee.</span></div>}
    </div>
   </section>
   <section className="monitor-band" aria-label="Collector freshness and applied cadence">
   <h2>{reporting?"Collector reporting evidence":filter==="network"?"Network & client measurements":filter==="system"?"System resource measurements":filter==="service"?"Monitoring & service measurements":"Explore router measurements"}</h2>
   <p className="small muted">Choose an area to investigate. Opening details retrieves only the selected observation.</p>
   {l&&<div className="monitor-explorer" role="group" aria-label="Measurement categories">{explorerChoices.map(choice=><Button key={choice.id} aria-pressed={filter===choice.id} onClick={()=>chooseFilter(choice.id)}>{choice.name}</Button>)}</div>}

   {reporting&&<div className="ops-applied-report-filter"><p className="small muted">Category: {explorerChoices.find(choice=>choice.id===filter)?.name}. Reported state: {reportFilter==='all'?'All reported states':reportFilter==='within'?'Valid within reported window':reportFilter==='attention'?'Needs inspection':reportFilter==='disabled'?'Disabled by policy':'Unknown'}. Both filters apply to the last accepted snapshot.</p>{(filter!=='all'||reportFilter!=='all')&&<Button variant="ghost" onClick={()=>{setFilter('all');setReportFilter('all');setOpened('');}}>Reset collector filters</Button>}</div>}
   <p className="small muted" role="status">{visibleGroups.reduce((n,g)=>n+g.streams.length,0)} of {Object.keys(labels).length} collectors shown</p>
   <p className="small muted">{overview.cadence?'Current reported policy revision '+overview.cadence.revision+'.':'No active producer policy received.'} Publication intervals describe the reported policy, not measured collection spacing or the policy revision that produced a retained observation.</p>
   <div className="monitor-collector-list">{reporting&&visibleGroups.length===0&&<p className="small muted">No collectors match the selected filters in this snapshot.</p>}{visibleGroups.map(group=><section key={group.name} className="monitor-collector-group" aria-label={group.name}><h3>{group.name}</h3>{group.streams.map(stream=>{const label=labels[stream];const st=observationState(overview,stream),c=st.observation;return <section key={stream} className="monitor-collector" aria-label={label+' collector'}><div className="monitor-collector-row"><div className={reporting?"product-report-row-text":undefined}><div className={reporting?"product-report-row-title":undefined}><strong>{label}</strong> · <span data-state={reporting?classification(stream):undefined}>{reporting&&st.policy==='disabled'?'Disabled':st.quality}</span></div> <span className="muted small">· {st.policy==='disabled'?'Disabled by reported policy'+(c?' · prior observation retained':''):st.policy==='unknown'?'Applied cadence unknown':cadenceLabel(st.applied)} · {st.freshness}{c&&<> · {c.policy_revision==null?'Observation policy unknown':'Observation policy revision '+c.policy_revision} · {when(c.effective_at)} · {c.clock_quality===2?'reported clock':c.clock_quality===1?'estimated time':'clock uncertain'}{st.ageMs!==null&&c.clock_quality!==0?' · '+ageLabel(st.ageMs):''}</>}</span></div> <div className="ops-domain-actions"><Button variant="ghost" onClick={()=>onHistory(stream)}>View {label} history</Button>{c&&<Button aria-label={(opened===stream?'Hide details: ':'View details: ')+label} aria-expanded={opened===stream} onClick={()=>setOpened(v=>v===stream?'':stream)}>{opened===stream?'Hide details':'View details'}</Button>}</div></div>{opened===stream&&c&&<div className="monitor-detail"><p className="small muted">{observationTimeLabel(c.clock_quality)}: {when(c.effective_at)}. {st.policy==='disabled'?'Collection disabled; retained evidence only.':st.quality!=='Valid'||st.freshness!=='within reported publication window'?'Last reported observation; current state unconfirmed.':'Last accepted observation.'}</p><Detail id={id} stream={stream} observation={c} onSelectedHistory={onSelectedHistory}/></div>}</section>;})}</section>)}</div>
   </section>
   <Button aria-expanded={structure} onClick={()=>setStructure(v=>!v)}>{structure?'Hide':'View'} router configuration and inventory</Button>
   {structure&&<Structure id={id} revision={structureScope} producer={l.active_producer_key}/>}
  </>}</>}</QueryState>
 </Card>;
}
const domainViews={
 Network:[{id:'internet',label:'Internet & traffic',streams:['connectivity','traffic']},{id:'wifi',label:'Wi-Fi',streams:['wifi']},{id:'sqm',label:'Traffic management',streams:['sqm','cake_tins','services']},{id:'interfaces',label:'Interfaces & services',streams:['routing','conntrack','services']}],
 System:[{id:'resources',label:'Resources',streams:['cpu','memory','pressure','temperature']},{id:'tasks',label:'Tasks & services',streams:['process_memory','process_cpu','services']},{id:'kernel',label:'Kernel & hardware',streams:['hardware','cpu','pressure','temperature','filesystem']},{id:'firmware',label:'Firmware & packages',streams:['hardware','filesystem']}]
} as const;
function ProductCurrent({id,intent,refresh,manual,paused,onRouterZone,go,onSelectedHistory,incidentsLoaded,onLoadIncidents,onInspectIncident}:{id:string;intent:ViewIntent;refresh:number;manual:number;paused:boolean;onRouterZone:RouterZoneSink;go:NavigateProduct;onSelectedHistory:SelectionOpen;incidentsLoaded:boolean;onLoadIncidents:()=>void;onInspectIncident:(incident:string)=>void}){
 const when=useDisplayTime(),q=useQuery<Overview>(signal=>readOwnerOverview(id,signal),[id],[refresh],true);
 const [,setClock]=useState(()=>Date.now()),[visible,setVisible]=useState(()=>document.visibilityState==='visible');
 const [resumeAt,setResumeAt]=useState(0);
 const [detail,setDetail]=useState<{scope:string;stream:string}|null>(null),[structureScope,setStructureScope]=useState<string|null>(null);
 useEffect(()=>{const update=()=>{setClock(Date.now());const next=document.visibilityState==='visible';setVisible(next);if(next)setResumeAt(Date.now());};const timer=setInterval(()=>{if(document.visibilityState==='visible')setClock(Date.now());},15000);document.addEventListener('visibilitychange',update);return()=>{clearInterval(timer);document.removeEventListener('visibilitychange',update);};},[]);
 useLayoutEffect(()=>{if(q.data){const {revision,zone}=overviewZone(q.data);onRouterZone(id,revision,zone);}},[q.data,id,onRouterZone]);
 const overview=q.data;
 const current=visible&&Date.parse(q.refreshedAt??'')>=resumeAt&&evidenceCurrent(q.refreshedAt,paused,!!q.refreshError||!!q.error,Date.now());
 const area=intent.page==='Network'?'Network':'System',sections=domainViews[area],section=sections.find(x=>x.id===intent.section)??sections[0];
 const primary=intent.page==='Network'?section.streams[0]:section.id==='tasks'?'process_memory':null;
 const detailScope=intent.page+':'+section.id;
 const expanded=detail?.scope===detailScope?detail.stream:primary;
 const structure=structureScope===detailScope;
 return <div className="stack">
  {intent.page!=='Home'&&<nav className="product-subnav" data-layout={sections.length===4?"four-tasks":undefined} aria-label={area+' views'}>{sections.map(s=><Button key={s.id} aria-pressed={s.id===section.id} onClick={()=>go({page:area,section:s.id})}>{s.label}</Button>)}</nav>}
  <QueryState {...q}>{overview&&<><p className="small muted product-read-state">{current?'Last server snapshot':'Retained server snapshot'}: {when(overview.observed_at)} · Read {when(q.refreshedAt)}{paused?' · Auto-refresh paused':q.refreshing?' · Updating':!current?' · Current state unconfirmed':''}</p>
  {intent.page==='Home'?<V2ProductHome id={id} overview={overview} current={current} manual={manual} go={go} incidentsLoaded={incidentsLoaded} onLoadIncidents={onLoadIncidents} onInspectIncident={onInspectIncident}/>:!overview.live?<p>No accepted live snapshot. <Button onClick={()=>go({page:'Settings',section:'connection'})}>Router connection</Button></p>:<>
   {intent.page==='Network'&&section.id==='internet'&&<><VitalSummary overview={overview} area="network" current={current} go={go}/><p className="small muted">Observed throughput, not link capacity or a speed test. The following probes measure different paths.</p><Button onClick={()=>go({page:'Explore',scenario:'slow'})}>Investigate slow internet</Button></>}
   {intent.page==='Network'&&section.id==='wifi'&&<><p className="notice">Observed Wi-Fi stations are a bounded association snapshot. Their link traffic is not complete household WAN usage; missing clients are not necessarily disconnected.</p><Button onClick={()=>go({page:'Explore',scenario:'wifi'})}>Compare Wi-Fi and traffic</Button></>}
   {intent.page==='Network'&&section.id==='sqm'&&<><section className="product-preview" aria-label="Reported queue delay"><h3>Last reported queue delay</h3>{currentSelective(overview,'sqm')?.cake_avg_delay_ms==null&&currentSelective(overview,'sqm')?.cake_peak_delay_ms==null?<p>{observationState(overview,'sqm').policy==='disabled'?'Queue collection disabled by reported policy.':observationState(overview,'sqm').quality==='Unsupported'?'Queue measurements not supported by the reported source.':!observationState(overview,'sqm').observation?'Waiting for queue data.':'Queue delay not reported in this observation.'}</p>:<div className="product-billing-split"><div><span>Maximum reported average tin delay</span><strong>{currentSelective(overview,'sqm')?.cake_avg_delay_ms==null?'Not reported':currentSelective(overview,'sqm')!.cake_avg_delay_ms+' ms'}</strong></div><div><span>Maximum reported peak tin delay</span><strong>{currentSelective(overview,'sqm')?.cake_peak_delay_ms==null?'Not reported':currentSelective(overview,'sqm')!.cake_peak_delay_ms+' ms'}</strong></div></div>}<p className="small muted">{observationState(overview,'sqm').quality} · {observationState(overview,'sqm').freshness}{current?'':' · retained read'}. These are reported queue extrema, not WAN latency.</p></section><p className="small muted">Configured rates, reported queue bandwidth, measured traffic and CAKE delay are separate observations. Inspect service checks for reported CAKE autorate health and literal configured rate limits. Optional controller summaries and logged shaping attempts appear when available. They are not inferred from kernel queues; one-way delay deltas are not RTT.</p><Button onClick={()=>go({page:'Explore',scenario:'sqm'})}>Compare queue delay and traffic</Button></>}
   {intent.page==='System'&&section.id==='resources'&&<><VitalSummary overview={overview} area="system" current={current} go={go}/><div className="product-actions"><Button onClick={()=>go({page:'System',section:'tasks'})}>View task memory</Button><Button onClick={()=>go({page:'Explore',scenario:'memory'})}>Compare memory and pressure</Button></div></>}
   {intent.page==='System'&&section.id==='tasks'&&<p className="notice">Service cgroup charges, process PSS and RSS use different accounting bases. They are not additive; dependency-only packages do not have independently attributable runtime costs.</p>}
   {intent.page==='System'&&section.id==='kernel'&&<section className="ops-task-context"><h2>Packet processing and hardware evidence</h2><p>Inspect per-core CPU activity, interrupt and steering evidence, network CPU counters, temperature and frequency policies. Each collector has its own observation time. These measurements do not establish causation or thermal throttling.</p><p>Linux-managed memory, kernel reconciliation and hardware reservations are separate accounting scopes.</p></section>}
   {(section.id==='sqm'||section.id==='firmware')&&<section className="product-preview"><Button aria-expanded={structure} onClick={()=>setStructureScope(structure?null:detailScope)}>{structure?'Hide':'Inspect'} {section.id==='firmware'?'reported firmware identity and package dependencies':'reported SQM configuration'}</Button>{structure&&<Structure kinds={section.id==='sqm'?['sqm_config']:['inventory','capabilities','package_dependencies']} id={id} revision={overview.live.active_producer_key+':'+overview.live.structure_revision} producer={overview.live.active_producer_key}/>}</section>}
   <div className="product-domain-list">{section.streams.map(stream=>{
    const st=observationState(overview,stream),c=st.observation,selected=expanded===stream;
    return <section className="product-domain-row" data-expanded={selected||undefined} key={stream} aria-label={labels[stream]+' evidence'}><div className="product-domain-heading"><div><h3>{labels[stream]}</h3><p className="small muted">{st.policy==='disabled'?<><strong className="ops-domain-disabled">Collection disabled by reported policy</strong> · {c?'Retained observation: ':''}{st.quality}</>:<>{st.quality} · {st.freshness}</>}{c?' · '+when(c.effective_at):''}{!current?' · retained server read':''}</p></div><div className="ops-domain-actions"><Button variant="ghost" onClick={()=>go({page:'Explore',stream})}>View {labels[stream]} history</Button>{c&&<Button variant="outline" aria-expanded={selected} onClick={()=>setDetail({scope:detailScope,stream:selected?'':stream})}>{selected?'Hide '+labels[stream]:'Inspect '+labels[stream]}</Button>}</div></div>
     {selected&&c&&<div className="product-domain-detail"><p className="ops-detail-provenance">{observationTimeLabel(c.clock_quality)}: {when(c.effective_at)} · {st.policy==='disabled'?'Collection disabled; retained evidence only':!current||st.freshness!=='within reported publication window'?'Current state unconfirmed':'Last accepted observation'}. Service and resource values describe that observation, not collection policy.</p><Detail productMode id={id} stream={stream} observation={c} onSelectedHistory={onSelectedHistory}/></div>}
    </section>;
   })}</div>
   {section.id==='firmware'&&<div className="product-actions"><Button onClick={()=>go({page:'Explore',compare:true})}>Compare firmware boots</Button><Button onClick={()=>go({page:'Activity',section:'diagnostics'})}>Open package inventory diagnostics</Button></div>}
   <Button variant="ghost" onClick={()=>go({page:'Reporting'})}>Technical collection and reporting evidence</Button>
  </>}</>}</QueryState>
 </div>;
}
function Structure({id,revision,producer,kinds}:{id:string;revision:string;producer:string;kinds?:readonly string[]}){
 const when=useDisplayTime();
 const [retry,setRetry]=useState(0);
 // Revision belongs to the scope: never show the previous boot's
 // structural state while the new revision is being fetched.
 const q=useQuery(async signal=>await db2().rpc('current_structure',{p_device:id}).abortSignal(signal),[id,revision],[retry]);
 const data=q.data as Record<string,{payload:unknown;effective_at?:string;producer_key?:string}>|null;
 const names={inventory:'Firmware inventory',capabilities:'Kernel capabilities',cadence:'Collection policy',timezone:'Router timezone',sqm_config:'SQM configuration',package_dependencies:'Package dependencies'};
 return <section aria-label="Router configuration and inventory" className="stack"><h2>{kinds?.includes("sqm_config")?"Reported SQM configuration":kinds?.includes("inventory")?"Reported firmware and package evidence":"Configuration and inventory"}</h2><p className="small muted">Read-only reported configuration. Each section is independently captured; it may differ from the current router configuration.</p><Button disabled={q.loading||q.refreshing||q.retrying} onClick={()=>setRetry(v=>v+1)}>{q.loading||q.refreshing||q.retrying?"Reading configuration…":"Refresh configuration"}</Button><QueryState {...q}><Suspense fallback={<p role="status">Loading configuration views…</p>}><div className="stack">{Object.entries(names).filter(([kind])=>!kinds||kinds.includes(kind)).map(([kind,name])=><section key={kind} className="stack"><h3>{name}</h3>{data?.[kind]?<><p className="small muted">Last reported: {when(data[kind].effective_at??null)}{data[kind].producer_key!==producer?' · not confirmed by active producer':' · active producer'}</p><V2StructuralDetail kind={kind} payload={data[kind].payload}/></>:<p>Not received.</p>}</section>)}</div></Suspense></QueryState></section>;
}
export default function V2Workspace({session}:{session:Session}){
 const [removedNotice,setRemovedNotice]=useState(''),[inventoryScope,setInventoryScope]=useState(0);
 const [refresh,setRefresh]=useState(0),[manualRefresh,setManualRefresh]=useState(0),[inventoryRefresh,setInventoryRefresh]=useState(0),[paused,setPaused]=useState(false),[selection,setSelection]=useState(''),[intent,setIntent]=useState(()=>parseViewHash(location.hash)),[error,setError]=useState('');
 const page=intent.page;
 const [selectedHistory,setSelectedHistory]=useState<{device:string;owner:string;selection:HistorySelection;returnView:ViewIntent}|null>(null);
 const [routeEpoch,setRouteEpoch]=useState(0);
 const acceptedHash=useRef(viewHash(intent));
 const [investigation,setInvestigation]=useState<{device:string;owner:string;incident:string;legacy:boolean}|null>(null);
 const [returnIncident,setReturnIncident]=useState<{device:string;owner:string;incident:string}|null>(null);
 const [homeIncidentIntent,setHomeIncidentIntent]=useState<{device:string;owner:string}|null>(null);
 const devices=useQuery<Device[]>(async signal=>{const r=await db2().from('devices').select('id,name').order('name').abortSignal(signal);return {data:r.data as Device[]|null,error:r.error};},[session.user.id,inventoryScope],[inventoryRefresh],true);
 // Device discovery is independent of page telemetry. Keep minute retries
 // for empty/error inventories, and revalidate on resume/manual/mutations.
 const needsDiscovery=!devices.data?.length||!!devices.error||!!devices.refreshError;
 const lastInventoryAt=useRef(0),lastPageAt=useRef(0);
 const refreshAll=()=>{lastInventoryAt.current=lastPageAt.current=Date.now();setInventoryRefresh(v=>v+1);setRefresh(v=>v+1);setManualRefresh(v=>v+1);};
 useEffect(()=>{
  if(paused)return;
  let timer:ReturnType<typeof setTimeout>|undefined;
  const inventoryPeriod=needsDiscovery?60000:600000;
  function tick(){
   if(timer!==undefined)clearTimeout(timer);
   timer=undefined;
   if(document.visibilityState!=='visible')return;
   const now=Date.now(),elapsed=(at:number)=>now<at?Infinity:now-at;
   if(elapsed(lastPageAt.current)>=60000){lastPageAt.current=now;setRefresh(v=>v+1);}
   if(elapsed(lastInventoryAt.current)>=inventoryPeriod){lastInventoryAt.current=now;setInventoryRefresh(v=>v+1);}
   // Schedule the actual next deadline rather than rounding a manual refresh
   // to an unrelated interval tick. Hidden tabs have no polling timer.
   timer=setTimeout(tick,Math.max(1,Math.min(60000-elapsed(lastPageAt.current),inventoryPeriod-elapsed(lastInventoryAt.current))));
  }
  if(!lastPageAt.current)lastPageAt.current=Date.now();
  if(!lastInventoryAt.current)lastInventoryAt.current=Date.now();
  tick();
  document.addEventListener('visibilitychange',tick);
  return()=>{if(timer!==undefined)clearTimeout(timer);document.removeEventListener('visibilitychange',tick);};
 },[paused,needsDiscovery]);
 const removed=(message:string)=>{setCredentialLock(null);setRemovedNotice(message);setSelection('');setIntent({page:'Settings'});setInventoryScope(v=>v+1);refreshAll();};
 const [credentialLock,setCredentialLock]=useState<string|null>(null);
 const credentialsLocked=credentialLock!==null;
 const selected=credentialsLocked?devices.data?.find(d=>d.id===credentialLock):devices.data?.find(d=>d.id===selection)??devices.data?.[0],id=credentialLock??selected?.id??'';
 // Persist the displayed identity, not its position in a name-sorted response.
 // The functional update preserves a user selection made after this render.
 useEffect(()=>{
  if(!devices.isCurrent||!devices.data||credentialsLocked)return;
  const list=devices.data;
  setSelection(previous=>list.some(d=>d.id===previous)?previous:(list[0]?.id??''));
 },[devices.isCurrent,devices.data,credentialsLocked]);
 useLayoutEffect(()=>{if(homeIncidentIntent&&(homeIncidentIntent.device!==id||homeIncidentIntent.owner!==session.user.id))setHomeIncidentIntent(null);},[id,session.user.id,homeIncidentIntent]);
 const holdCredential=useCallback((locked:boolean)=>setCredentialLock(locked?id:null),[id]);
 const navigation=[{label:"Monitor",pages:['Home','Network','System','Usage'] as const},{label:"Investigate",pages:['Activity','Explore','Reporting','Settings'] as const}];
 const inventoryPending=!id&&(devices.loading||!!devices.error);
 const activePage=id||inventoryPending?page:'Settings';
 const navPage=activePage==='Overview'?'Home':activePage==='History'?'Explore':activePage==='Logs'||activePage==='Diagnostics'||activePage==='Alerts'?'Activity':activePage;
 const taskTitle=!id&&!inventoryPending?'Router setup':activePage;
 useEffect(()=>{const base='Nicx Router Monitor'+(currentDashboardChannel()?' · '+currentDashboardChannel():'');document.title=taskTitle+' · '+base;return()=>{document.title=base;};},[taskTitle]);
 const productCurrent=['Home','Network','System'].includes(page);

 const currentDomain=productCurrent||page==='Reporting'||page==='Overview';
 const viewKey=productCurrent?id+':product-current':page==='Explore'&&intent.tracks&&intent.range?id+':comparison:'+intent.range.from+':'+intent.range.to+':'+(intent.tier??'auto'):id+page+':'+routeEpoch;
 const activitySection=page==='Activity'?(intent.section??'incidents'):undefined;
 const currentSelectedHistory=selectedHistory?.device===id&&selectedHistory.owner===session.user.id?selectedHistory.selection:null;
 useEffect(()=>{if(selectedHistory&&!currentSelectedHistory)setSelectedHistory(null);},[selectedHistory,currentSelectedHistory]);
 const [theme,setTheme]=useState(readTheme);
 useEffect(()=>persistTheme(theme),[theme]);
 const zoneKey='v2-display-zone:'+session.user.id;
 const [zoneOverride,setZoneOverride]=useState(()=>{const v=readPreference<unknown>(zoneKey,'');return validDisplayZone(v)?v:'';});
 const [zoneDraft,setZoneDraft]=useState(zoneOverride),[zoneError,setZoneError]=useState('');
 const zoneErrorId=useId();
 const [routerZone,setRouterZone]=useState<{id:string;revision:string;zone:string|null}|null>(null);
 const onRouterZone=useCallback((device:string,revision:string,zone:string|null)=>setRouterZone(prev=>{
  if(prev?.id===device&&prev.revision===revision&&prev.zone===zone)return prev;
  return {id:device,revision,zone:zone??null};
 }),[]);
 const reportedZone=routerZone?.id===id?routerZone.zone:null;
 const displayZone=zoneOverride||reportedZone||defaultDisplayZone;
 function saveZone(value:string){if(value&&!validDisplayZone(value)){setZoneError('Enter a valid IANA timezone, for example Asia/Kolkata or UTC.');return;}setZoneError('');setZoneOverride(value);setZoneDraft(value);writePreference(zoneKey,value);}
 const preferences=useRef<HTMLDetailsElement>(null),secondaryNav=useRef<HTMLDetailsElement>(null);
 useLayoutEffect(()=>{
  const media=window.matchMedia('(max-width:800px)');
  const nav=secondaryNav.current,summary=nav?.querySelector('summary');
  if(!nav||!summary)return;
  let summaryFocused=document.activeElement===summary;
  const onFocus=(event:FocusEvent)=>{summaryFocused=event.target===summary;};
  // Hiding the summary at the desktop breakpoint can blur it before the
  // media-change listener runs. Preserve only that transitional focus loss.
  const onSummaryBlur=(event:FocusEvent)=>{if(event.relatedTarget||media.matches)summaryFocused=false;};
  const sync=()=>{
   const active=document.activeElement;
   if(media.matches){
    if(nav.open&&nav.contains(active)&&active!==summary)summary.focus();
    nav.open=false;
   }else{
    nav.open=true;
    if(document.hasFocus()&&(active===summary||(summaryFocused&&active===document.body))){
     const target=nav.querySelector<HTMLButtonElement>('button[aria-current="page"]:not(:disabled)')??nav.querySelector<HTMLButtonElement>('button:not(:disabled)');
     (target??document.getElementById('v2-section-content'))?.focus();
    }
    summaryFocused=false;
   }
  };
  document.addEventListener('focusin',onFocus);
  summary.addEventListener('blur',onSummaryBlur);
  sync();media.addEventListener('change',sync);
  return()=>{media.removeEventListener('change',sync);document.removeEventListener('focusin',onFocus);summary.removeEventListener('blur',onSummaryBlur);};
 },[]);
 useLayoutEffect(()=>{
  if(window.matchMedia('(max-width:800px)').matches&&secondaryNav.current)secondaryNav.current.open=false;
 },[routeEpoch]);
 function closePreferences(restoreFocus=false){
  const panel=preferences.current;
  if(!panel?.open)return;
  panel.open=false;
  if(restoreFocus)panel.querySelector('summary')?.focus();
 }
 // A desktop floating disclosure must not persist over unrelated actions.
 // Close after the click rather than on pointerdown, so an in-flow mobile
 // disclosure never shifts the clicked control before its action runs.
 useEffect(()=>{
  const dismiss=(event:MouseEvent)=>{
   const panel=preferences.current;
   if(panel?.open&&event.target instanceof Node&&!panel.contains(event.target))closePreferences();
  };
  document.addEventListener('click',dismiss);
  return()=>document.removeEventListener('click',dismiss);
 },[]);
 const content=useRef<HTMLElement>(null),focusSection=useRef(false);
 const leaveCheck=useRef<(()=>LeaveState|null)|null>(null),signingOut=useRef(false);
 const [signoutPending,setSignoutPending]=useState(false);
 const [leaveAlert,setLeaveAlert]=useState('');
 const registerLeaveCheck=useCallback<RegisterLeaveCheck>(check=>{
  leaveCheck.current=check;
  // A blocked navigation message describes only the in-flight guard. Once
  // Credentials reports a settled guard, remove that notice, not other errors.
  if(!check()?.inFlight)setLeaveAlert('');
  return()=>{if(leaveCheck.current===check)leaveCheck.current=null;};
 },[]);
 function allowLeave(){
  if(signingOut.current)return false;
  const state=leaveCheck.current?.();
  if(state?.inFlight){setLeaveAlert(state.reason);return false;}
  setLeaveAlert('');
  if(!state)return true;
  return window.confirm(state.reason+'\n\nLeave anyway?');
 }
 async function signOut(){
  if(!allowLeave())return;
  signingOut.current=true;setSignoutPending(true);setError('');
  try{const result=await db!.auth.signOut({scope:'local'});if(result.error)throw result.error;}
  catch(e){setError(actionError(e));}
  finally{signingOut.current=false;setSignoutPending(false);}
 }
 useEffect(()=>{if(focusSection.current){focusSection.current=false;content.current?.focus();}},[activePage,routeEpoch]);
 function writeBookmark(next:ViewIntent,replace=false){
  const hash=viewHash(next);
  acceptedHash.current=hash;
  if(location.hash!==hash){
   if(replace)window.history.replaceState(window.history.state,'',hash);
   else window.history.pushState(window.history.state,'',hash);
  }
 }
 // The canonical fragment contains only allowlisted view information.
 // Never save an arbitrary original fragment (including auth callback data).
 useLayoutEffect(()=>{writeBookmark(intent,true);},[]);
 function openView(next:ViewIntent,{external=false,keepInvestigation=false}:{external?:boolean;keepInvestigation?:boolean}={}){
  if(!allowLeave())return false;
  setCredentialLock(null);
  if(!keepInvestigation)setInvestigation(null);
  setSelectedHistory(null);
  setReturnIncident(null);setError('');focusSection.current=true;
  setIntent(next);setRouteEpoch(v=>v+1);writeBookmark(next,external);return true;
 }
 useEffect(()=>{
  const onHash=()=>{
   if(location.hash===acceptedHash.current)return;
   const next=parseViewHash(location.hash);
   if(!openView(next,{external:true})){
    window.history.replaceState(window.history.state,'',acceptedHash.current);
   }
  };
  window.addEventListener('hashchange',onHash);
  return()=>window.removeEventListener('hashchange',onHash);
 });
 // A return context can never be used for a different owner or router.
 const currentInvestigation=investigation?.device===id&&investigation.owner===session.user.id?investigation:null;
 useEffect(()=>{
  if(investigation&&!currentInvestigation){setInvestigation(null);setIntent({page});writeBookmark({page},true);}
  if(returnIncident&&(returnIncident.device!==id||returnIncident.owner!==session.user.id))setReturnIncident(null);
 },[id,session.user.id,investigation,returnIncident,page]);
 function navigate(next:ViewPage){if(next===activePage){content.current?.focus();return;}openView({page:next,...(next==='Settings'?{section:'connection'}:next==='Usage'?{section:'period'}:{})});}
 function investigate(next:ViewIntent,incident:string){
  const target=page==='Activity'?(next.page==='History'?{...next,page:'Explore' as const}:next.page==='Logs'?{...next,page:'Activity' as const,section:'logs'}:next):next;
  if(!id||!openView(target,{keepInvestigation:true}))return;
  setInvestigation({device:id,owner:session.user.id,incident,legacy:page==='Alerts'});
 }
 function inspectHomeIncident(incident:string){
  if(!id||!openView({page:'Activity',section:'incidents'}))return;
  setReturnIncident({device:id,owner:session.user.id,incident});
 }
 function backToIncident(){
  if(!currentInvestigation||!openView(currentInvestigation.legacy?{page:'Alerts'}:{page:'Activity',section:'incidents'}))return;
  setReturnIncident({device:id,owner:session.user.id,incident:currentInvestigation.incident});
 }
 function openSelectedHistory(selection:HistorySelection){
  if(!id||!openView({page:'Explore',stream:selection.stream}))return;
  setSelectedHistory({device:id,owner:session.user.id,selection,returnView:page==='Network'||page==='System'||page==='Reporting'?intent:{page:'Overview',detail:selection.stream}});
 }
 function bookmarkHistory(next:ViewIntent){
  // Explicitly freeze the selected range into the address bar without
  // remounting the already loaded page or issuing another read.
  writeBookmark(page==='Explore'?{...next,page:'Explore'}:page==='Activity'?{...next,page:'Activity',section:'logs'}:next);
 }

 return <DisplayZoneContext value={displayZone}><main className="v2-workspace monitor-shell" data-page={page} data-product="true">
  <a className="skip-link" href="#v2-section-content" onClick={e=>{e.preventDefault();content.current?.focus();}}>Skip to section content</a>
  <header className="monitor-header"><div className="monitor-brand"><Brand/></div><div role="group" aria-label="Workspace actions"><Button onClick={refreshAll}><RefreshCw size={16} aria-hidden="true"/><span>Refresh</span></Button><Button aria-label={paused?"Resume auto-refresh":"Pause auto-refresh"} aria-pressed={paused} onClick={()=>{if(paused)refreshAll();else pauseV2Polling();setPaused(v=>!v);}}>{paused?<Play size={16} aria-hidden="true"/>:<Pause size={16} aria-hidden="true"/>}<span className="workspace-action-long">{paused?"Resume auto-refresh":"Pause auto-refresh"}</span><span className="workspace-action-short" aria-hidden="true">{paused?"Resume":"Pause"}</span></Button><details ref={preferences} className="ops-preferences" onKeyDown={e=>{if(e.key==='Escape'&&e.currentTarget.open){e.preventDefault();e.stopPropagation();closePreferences(true);}}}><summary aria-label="Workspace preferences"><Settings2 size={16} aria-hidden="true"/><span>Preferences</span></summary><div className="ops-preferences-panel"><p className="ops-zone-summary">Display timezone: {displayZone} ({zoneOverride?'browser preference':reportedZone?'reported router timezone':'fallback; router timezone unavailable'})</p><Button onClick={()=>{if(openView({page:'Settings',section:'display'}))closePreferences();}}>Edit display timezone</Button><Button aria-label={theme==='dark'?'Switch to light theme':'Switch to dark theme'} onClick={()=>setTheme(v=>v==='dark'?'light':'dark')}>{theme==='dark'?<Sun size={16} aria-hidden="true"/>:<Moon size={16} aria-hidden="true"/>}<span>Switch to {theme==="dark"?"light":"dark"} theme</span></Button><Button disabled={signoutPending} aria-busy={signoutPending} onClick={()=>{closePreferences(true);void signOut();}}><LogOut size={16} aria-hidden="true"/><span>{signoutPending?"Signing out…":"Sign out"}</span></Button></div></details></div>{signoutPending&&<p role="status">Signing out securely…</p>}{removedNotice&&<p role="status">{removedNotice}</p>}{leaveAlert&&<p role="alert">{leaveAlert}</p>}{error&&<p role="alert">{error}</p>}</header>
  <aside className="monitor-context" aria-label="Router selection"><QueryState {...devices} loading={false}><label>Router <select value={id} disabled={signoutPending||devices.loading} onChange={e=>{if(e.target.value===id)return;if(allowLeave()){setCredentialLock(null);setError('');setInvestigation(null);setReturnIncident(null);setSelectedHistory(null);const next:ViewIntent={page,...(page==='Settings'&&intent.section?{section:'connection'}:page==='Usage'&&intent.section?{section:'period'}:{})};setIntent(next);writeBookmark(next,true);setSelection(e.target.value);}else e.target.value=id;}}>{credentialsLocked&&!selected&&<option value={id}>Current router — inventory unavailable</option>}{!devices.data?.length&&!credentialsLocked&&<option value="">{devices.loading?"Reading router inventory…":"No V2 routers"}</option>}{devices.data?.map(d=><option key={d.id} value={d.id}>{d.name}{devices.data?.filter(other=>other.name===d.name).length!>1?' · '+d.id.slice(-8):''}</option>)}</select></label>{leaveAlert&&<p className="small muted">Router selection is blocked until the current operation settles.</p>}</QueryState>
  {!!id&&!currentDomain&&!zoneOverride&&routerZone?.id!==id&&<RouterZoneSeed key={id} id={id} refresh={manualRefresh} onRouterZone={onRouterZone}/>}</aside>
  <nav className="monitor-nav" aria-label="V2 workspace sections">
   {navigation.slice(0,1).map(group=><div key={group.label} className="monitor-nav-group"><span className="monitor-nav-label">{group.label}</span>{group.pages.map(p=>{const Icon=productIcons[p];return <Button key={p} aria-pressed={p===navPage} aria-current={p===navPage?'page':undefined} disabled={signoutPending||inventoryPending||(!id&&p!=='Settings')} onClick={()=>navigate(p)}><Icon aria-hidden="true" size={18}/><span>{p}</span></Button>;})}</div>)}
   <details ref={secondaryNav} className="ops-secondary-nav" data-active={navigation[1].pages.some(p=>p===navPage)||undefined} onKeyDown={e=>{if(e.key==='Escape'&&window.matchMedia('(max-width:800px)').matches&&e.currentTarget.open){e.currentTarget.open=false;e.currentTarget.querySelector('summary')?.focus();e.stopPropagation();}}}>
    <summary aria-label={'More'+(navigation[1].pages.some(p=>p===navPage)?' · '+navPage:'')}><ChevronDown size={18} aria-hidden="true"/><span>More</span></summary>
    <div className="monitor-nav-group"><span className="monitor-nav-label">{navigation[1].label}</span>{navigation[1].pages.map(p=>{const Icon=productIcons[p];return <Button key={p} aria-pressed={p===navPage} aria-current={p===navPage?'page':undefined} disabled={signoutPending||inventoryPending||(!id&&p!=='Settings')} onClick={()=>navigate(p)}><Icon aria-hidden="true" size={18}/><span>{p}</span></Button>;})}</div>
   </details>
  </nav>
  <section className="monitor-main" id="v2-section-content" ref={content} tabIndex={-1} aria-label={activePage+' section'} inert={signoutPending||undefined}>
  <div className="monitor-page-title"><div><h1>{taskTitle}</h1></div><span className="ops-refresh-state" data-paused={paused||undefined}>{paused?'Auto-refresh paused':'Auto-refresh on'}</span></div>
  {intent.notice&&(!investigation||currentInvestigation)&&<p className="notice">{intent.notice}</p>}
  {currentInvestigation&&<Button onClick={backToIncident}>Return to incident</Button>}
  {id&&page==='Activity'&&<nav className="product-subnav" aria-label="Activity views">{[['incidents','Incidents'],['logs','Logs & critical events'],['diagnostics','Diagnostics']].map(([key,label])=><Button key={key} aria-pressed={activitySection===key} onClick={()=>openView({page:'Activity',section:key})}>{label}</Button>)}</nav>}
  {id&&page==='Settings'&&intent.section&&<nav className="product-subnav" data-layout="four-tasks" aria-label="Settings views">{[['connection','Router & connection'],['display','Display & account'],['alerts','Alert rules & notifications'],['data','Data & privacy']].map(([key,label])=><Button key={key} aria-pressed={intent.section===key} onClick={()=>openView({page:'Settings',section:key})}>{label}</Button>)}</nav>}
  {id&&page==='Usage'&&intent.section&&<nav className="product-subnav" aria-label="Usage views">{[['period','Billing periods'],['daily','Daily history'],['archive','Imported archive']].map(([key,label])=><Button key={key} aria-pressed={intent.section===key} onClick={()=>openView({page:'Usage',section:key})}>{label}</Button>)}</nav>}
  <PageBoundary key={viewKey} resetKey={viewHash(intent)}> <Suspense fallback={<p role="status">Loading view…</p>}>
   {inventoryPending?<div className="product-preview" role="status">{devices.loading?'Reading your router inventory…':'Router inventory unavailable. Retry in the router selector.'}</div>:(!id||page==='Settings'&&intent.section!=='alerts'&&intent.section!=='display')?<Credentials key={id} id={id} section={id?intent.section:undefined} registerLeaveCheck={registerLeaveCheck} deviceName={selected?.name??''} onRefresh={refreshAll} onRemoved={removed} onRenamed={refreshAll} onLock={holdCredential}/>:<div key={productCurrent?id+':product-current':id+page}>
    {productCurrent&&<ProductCurrent id={id} intent={intent} refresh={refresh} manual={manualRefresh} paused={paused} onRouterZone={onRouterZone} go={openView} onSelectedHistory={openSelectedHistory} incidentsLoaded={homeIncidentIntent?.device===id&&homeIncidentIntent.owner===session.user.id} onLoadIncidents={()=>setHomeIncidentIntent({device:id,owner:session.user.id})} onInspectIncident={inspectHomeIncident}/>}
    {(page==='Overview'||page==='Reporting')&&<LivePanel id={id} refresh={refresh} paused={paused} onRouterZone={onRouterZone} initialDetail={intent.detail} initialFilter={page==='Reporting'?'all':undefined} onUsage={()=>navigate("Usage")} onHistory={stream=>openView({page:page==='Overview'?'History':'Explore',stream})} onSelectedHistory={openSelectedHistory}/>}
    {page==='Explore'&&intent.tracks&&intent.range&&<CompareTracks id={id} intent={intent} manual={manualRefresh} onLoad={openView} onBack={()=>openView({page:'Explore',stream:intent.tracks?.[0]})} onEvents={()=>openView({page:'Activity',section:'logs',stream:'critical',...(intent.range&&Date.parse(intent.range.to)-Date.parse(intent.range.from)<=7*86400000?{range:intent.range,tier:'raw' as const}:{})})}/>}
    {page==='Explore'&&!intent.tracks&&!currentSelectedHistory&&<CompareControls initial={intent} onLoad={openView}/>}
    {(page==='History'||page==='Explore'&&!intent.tracks&&!intent.scenario)&&(currentSelectedHistory?<SelectedHistoryView key={session.user.id+':'+id+':'+routeEpoch} device={id} selection={currentSelectedHistory} onBack={()=>openView(selectedHistory?.returnView??{page:'Overview',detail:currentSelectedHistory.stream})}/>:<History id={id} ownerId={session.user.id} initial={intent} onSelectedHistory={openSelectedHistory} onBookmark={bookmarkHistory} manualRefreshBucket={manualRefresh} refreshBucket={refresh}/>)}
    {(page==='Logs'||activitySection==='logs')&&<History id={id} ownerId={session.user.id} events initial={intent} onBookmark={bookmarkHistory} manualRefreshBucket={manualRefresh} refreshBucket={refresh}/>}
    {page==='Usage'&&<UsagePage key={session.user.id+':'+id} owner={session.user.id} device={id} refresh={refresh} manualRefresh={manualRefresh} billing={currentInvestigation?intent.billing:undefined} section={intent.section} cycle={intent.cycle}/>}
    {(page==='Diagnostics'||activitySection==='diagnostics')&&<V2Diagnostics deviceId={id} refreshBucket={refresh}/>}
    {(page==='Alerts'||activitySection==='incidents'||page==='Settings'&&intent.section==='alerts')&&<Alerts mode={page==='Alerts'?'both':page==='Settings'?'rules':'incidents'} key={id} id={id} refresh={refresh} onInvestigate={investigate} returnIncident={returnIncident?.device===id&&returnIncident.owner===session.user.id?returnIncident.incident:undefined}/>}
    {page==='Settings'&&intent.section==='display'&&<Card title="Display and account"><section className="monitor-band"><h3>Appearance</h3><p className="small muted">Theme is saved in this browser.</p><div role="group" aria-label="Display theme"><Button aria-pressed={theme==='light'} onClick={()=>setTheme('light')}><Sun size={18} aria-hidden="true"/>Light</Button><Button aria-pressed={theme==='dark'} onClick={()=>setTheme('dark')}><Moon size={18} aria-hidden="true"/>Dark</Button></div></section><section className="monitor-band"><h3>Display time</h3><p className="small muted">Current: {displayZone} ({zoneOverride?"browser preference":reportedZone?"reported router timezone":"fallback; router timezone unavailable"}). This changes displayed timestamps only, not billing calendar boundaries or stored UTC observations. The reported timezone comes from the last accepted overview for this router.</p><form className="monitor-form-row" onSubmit={e=>{e.preventDefault();saveZone(zoneDraft.trim());}}><label>Display timezone (IANA)<Input value={zoneDraft} maxLength={128} aria-invalid={zoneError?true:undefined} aria-describedby={zoneError?zoneErrorId:undefined} placeholder={reportedZone||defaultDisplayZone} onChange={e=>setZoneDraft(e.target.value)}/></label><Button type="submit">Apply display timezone</Button><Button onClick={()=>saveZone('')}>Use reported router timezone</Button></form>{zoneError&&<p id={zoneErrorId} role="alert">{zoneError}</p>}<Button variant="ghost" onClick={()=>openView({page:'Usage',section:'period'})}>Manage billing calendar</Button></section><section className="monitor-band"><h3>Account</h3><p className="small muted">Signed in as {session.user.email??'authenticated user'}.</p><Button disabled={signoutPending} onClick={()=>void signOut()}>Sign out of this browser</Button></section></Card>}
   </div>}
  </Suspense></PageBoundary>
  </section>
 </main></DisplayZoneContext>;
}
