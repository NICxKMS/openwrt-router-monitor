import {useState,type ReactNode} from 'react';
import {formatMeasuredRate} from '../lib/v2-display-rate';
const displayedRate=(bytes:unknown,seconds:unknown)=>{const exact=typeof bytes==='number'&&Number.isSafeInteger(bytes)&&bytes>=0?String(bytes):bytes;const rate=formatMeasuredRate(exact,seconds);return rate==='—'?null:rate;};
import {exactBytes} from '../lib/v2-live';
import {collectorDetails,coreDetails,structuralDetails} from '@nicx/shared/v2/collector-detail';
import V2ClientNames from './V2ClientNames';
import {V2Coverage} from './V2Coverage';
import {SelectionPicker,type SelectionOpen} from './V2SelectedHistory';

const rateSort=(bytes:unknown,seconds:unknown)=>{
 const exact=exactBytes(bytes);
 return exact===null||typeof seconds!=='number'||formatMeasuredRate(exact,seconds)==='—'?null:Number(exact)*8/seconds;
};
const fmt=(v:unknown)=>v===null||v===undefined?'Not reported':typeof v==='number'?v.toLocaleString(undefined,{maximumFractionDigits:2}):typeof v==='boolean'?v?'Yes':'No':String(v);
function binaryMemory(value:string|number){
 const n=BigInt(value),scale=n>=1048576n?1048576n:1024n;
 if(n<1024n)return n.toString()+' B';
 const rounded=(n*100n+scale/2n)/scale;
 return (rounded/100n).toString()+'.'+String(rounded%100n).padStart(2,'0')+(scale===1048576n?' MiB':' KiB');
}
function RawText({detail}:{detail:unknown}){
 return <pre tabIndex={0} role="region" aria-label="Raw retained detail scroll area" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:'24rem',overflow:'auto'}}>{JSON.stringify(detail,null,2)}</pre>;
}
function Raw({detail}:{detail:unknown}){
 return <details><summary>Raw retained detail</summary><RawText detail={detail}/></details>;
}
function Table({caption,columns,rows,compact=false}:{caption:string;columns:string[];rows:unknown[][];compact?:boolean}){
 return <div className={compact?"monitor-table product-compact-table":"monitor-table"} role="region" aria-label={caption+' table scroll area'} tabIndex={0} style={{overflowX:'auto'}}><table role={compact?"table":undefined}><caption>{caption}</caption><thead role={compact?"rowgroup":undefined}><tr role={compact?"row":undefined}>{columns.map(c=><th key={c} scope="col" role={compact?"columnheader":undefined}>{c}</th>)}</tr></thead><tbody role={compact?"rowgroup":undefined}>{rows.map((r,i)=><tr key={i} role={compact?"row":undefined}>{r.map((v,j)=>j===0?<th key={j} scope="row" role={compact?"rowheader":undefined}>{fmt(v)}</th>:<td key={j} role={compact?"cell":undefined}>{compact&&<span className="product-cell-label" aria-hidden="true">{columns[j]}</span>}{fmt(v)}</td>)}</tr>)}</tbody></table></div>;
}
type SortOption<T>={id:string;label:string;value:(row:T)=>string|number|null|undefined;descending?:boolean};
function LocalBrowse<T>({rows,label,search,sorts,defaultSort,band,bandLabel="Client band",render,compact=false}:{rows:T[];label:string;search:(row:T)=>string;sorts:SortOption<T>[];defaultSort?:string;band?:(row:T)=>string;bandLabel?:string;compact?:boolean;render:(rows:T[])=>ReactNode}){
 const [text,setText]=useState(''),[selected,setSelected]=useState('default'),[filter,setFilter]=useState('all');
 const requestedSort=selected==='default'?defaultSort:selected;
 const unavailableSort=selected!=='default'&&!sorts.some(s=>s.id===selected);
 const mode=sorts.find(s=>s.id===requestedSort)??sorts[0];
 const query=text.trim().toLocaleLowerCase();
 const bands=band?[...new Set(rows.map(band))].sort():[];
 const unavailableBand=filter!=='all'&&!bands.includes(filter);
 const active=bands.includes(filter)?filter:'all';
 const visible=rows.filter(r=>(!query||search(r).toLocaleLowerCase().includes(query))&&(!band||active==='all'||band(r)===active)).map((row,index)=>({row,index})).sort((a,b)=>{
  const x=mode.value(a.row),y=mode.value(b.row);
  if(x==null||y==null)return (x==null?1:0)-(y==null?1:0)||a.index-b.index;
  const order=typeof x==='number'&&typeof y==='number'?x-y:String(x).localeCompare(String(y));
  return (mode.descending?-order:order)||a.index-b.index;
 }).map(r=>r.row);
 return <div className="stack">{(!compact||rows.length>1||text||selected!=='default'||filter!=='all')&&<div className="monitor-filter-grid"><label>Search {label}<input className="input" value={text} maxLength={128} onChange={e=>setText(e.target.value)}/></label>
  <label>Sort {label}<select value={unavailableSort?selected:mode.id} onChange={e=>setSelected(e.target.value)}>{unavailableSort&&<option value={selected}>{selected.toUpperCase()} unavailable</option>}{sorts.map(s=><option key={s.id} value={s.id}>{s.label}</option>)}</select></label>
  {band&&(!compact||bands.length>1||filter!=='all')&&<label>{bandLabel}<select value={filter} onChange={e=>setFilter(e.target.value)}><option value="all">All bands</option>{unavailableBand&&<option value={filter}>{filter} unavailable</option>}{bands.map(b=><option key={b}>{b}</option>)}</select></label>}</div>}
  {(text||filter!=='all'||selected!=='default')&&<button type="button" className="button ghost" onClick={()=>{setText('');setFilter('all');setSelected('default');}}>Reset {label} filters</button>}<p role="status" className="small muted">{visible.length} of {rows.length} reported {label}. Local filters only; unknown sort values last.{unavailableBand?' Requested band '+filter+' unavailable; showing all bands until it returns or you reset.':filter!=='all'?' Applied band: '+active+'.':''}{unavailableSort?' Requested sort '+selected.toUpperCase()+' unavailable; using '+mode.label+' until it returns or you reset.':selected!=='default'?' Applied sort: '+mode.label+'.':''}</p>
  {visible.length?render(visible):<p>No matching reported {label}.</p>}</div>;
}
function GroupBrowser({groups,compact=false}:{compact?:boolean;groups:NonNullable<ReturnType<typeof collectorDetails.process_memory.parse>>['process_groups']}){
 const [expanded,setExpanded]=useState<string[]>([]);
 const counts=new Map<string,number>();
 const items=groups.map(g=>{
  const base=JSON.stringify([g.kind,g.name,g.package]);
  const occurrence=counts.get(base)??0;counts.set(base,occurrence+1);
  return {...g,identity:JSON.stringify([base,occurrence])};
 });
 const complete=items.length>0&&items.every(g=>g.pss_kb!==null&&g.pss_count===g.count);
 return <LocalBrowse label="process groups" rows={items} search={g=>[g.name,g.package??'',...g.members.map(m=>m.name)].join(' ')} defaultSort={complete?'pss':'rss'} sorts={[{id:'rss',label:'RSS (largest first)',value:g=>g.rss_kb,descending:true},...(complete?[{id:'pss',label:'PSS (largest first)',value:(g:typeof items[number])=>g.pss_kb,descending:true}]:[]),{id:'name',label:'Group name',value:g=>g.name}]} render={rows=><>
    <Bars label="Measured group PSS (first eight displayed groups)" unit="KiB" rows={rows.slice(0,8).map((g,i)=>({name:g.name+' #'+(i+1),value:g.pss_kb}))}/><Table compact={compact} caption="Reported process and service groups (KiB)" columns={['Group','Kind','Package','Tasks','PSS measured','RSS','PSS']} rows={rows.map(g=>[g.name,g.kind,g.package,g.count,g.pss_count,g.rss_kb,g.pss_kb])}/>
    {rows.filter(g=>g.members.length>0).map(g=><LazyMemberTable key={g.identity} name={g.name} count={g.count} rows={g.members.map(m=>[m.name,m.pid,m.rss_kb,m.pss_kb,m.uss_kb])} open={expanded.includes(g.identity)} onToggle={open=>setExpanded(previous=>open?[...new Set([...previous,g.identity])]:previous.filter(x=>x!==g.identity))}/>)}
   </>}/>;
}
function radioBand(f:number|undefined){return f===undefined?'Unknown band':f>=2400&&f<=2500?'2.4 GHz':f>=4900&&f<5925?'5 GHz':f>=5925&&f<=7125?'6 GHz':'Other band';}
function LazyMemberTable({name,count,rows,open,onToggle}:{name:string;count:number;rows:unknown[][];open:boolean;onToggle:(open:boolean)=>void}){
 return <details open={open} onToggle={e=>{if(e.currentTarget.open!==open)onToggle(e.currentTarget.open);}}><summary>{name} reported members ({rows.length}/{count})</summary>{open&&<Table caption={name+' member memory (KiB)'} columns={['Task','PID','RSS','PSS','USS']} rows={rows}/>}</details>;
}
// Small snapshot charts reuse already loaded, schema-validated detail.
function Bars({label,rows,max,unit}:{label:string;rows:{name:string;value:number|null|undefined}[];max?:number;unit:string}){
 const valid=rows.filter(r=>typeof r.value==='number'&&Number.isFinite(r.value)&&r.value>=0);
 if(!valid.length)return <p>No numeric measurements reported for {label.toLowerCase()}.</p>;
 const limit=Math.max(max??0,...valid.map(r=>r.value!),1);
 return <section aria-label={label} className="stack ops-bars"><h4>{label}</h4>{rows.map(r=><div className="ops-bar-row" key={r.name}>
  <span className="ops-bar-label">{r.name}: {fmt(r.value)}{r.value!=null?' '+unit:''}</span>
  {typeof r.value==='number'&&Number.isFinite(r.value)&&r.value>=0&&<div aria-hidden="true" style={{height:8,background:'var(--surface-2)',border:'1px solid var(--muted)',borderRadius:4,overflow:'hidden'}}><div style={{height:'100%',background:'var(--chart-primary)',width:Math.min(100,100*r.value/limit)+'%'}}/></div>}
 </div>)}</section>;
}
export function V2StructuralDetail({kind,payload}:{kind:string;payload:unknown}){
 if(kind==='package_dependencies'){
  const r=structuralDetails.package_dependencies.safeParse(payload);
  if(r.success){const p=r.data;return <div className="stack">
   {p.package_dependency_omitted===null?<p>Package graph source unavailable; completeness unknown.</p>:<p>{p.package_dependencies.length} reported running packages · {p.package_dependency_omitted} omitted.</p>}
   {p.package_dependencies.length>0&&<LocalBrowse rows={p.package_dependencies} label="running packages" search={x=>[x.package,...x.running_dependencies].join(" ")} sorts={[{id:"name",label:"Package name",value:x=>x.package},{id:"dependencies",label:"Resolved dependencies",value:x=>x.resolved_package_count,descending:true}]} render={rows=><Table caption="Reported running package dependencies" columns={['Package','Running dependencies','Resolved packages','Unresolved references','Limited']} rows={rows.map(x=>[x.package,x.running_dependencies.join(', ')||'None reported',x.resolved_package_count,x.unresolved_references,x.limited])}/>}/>}
   <p className="small muted">Dependency links may overlap across services. They are not additive memory totals.</p><Raw detail={payload}/></div>;}
 }
 if(kind==='inventory'){
  const r=structuralDetails.inventory.safeParse(payload);
  if(r.success){const {kernel_config,...fields}=r.data;return <div className="stack"><Table caption="Firmware and agent inventory" columns={['Field','Reported value']} rows={Object.entries(fields).map(([k,v])=>[k.replaceAll('_',' '),v||null])}/><Table caption="Kernel build configuration" columns={['Option','Setting']} rows={Object.entries(kernel_config)}/><Raw detail={payload}/></div>;}
 }
 if(kind==='capabilities'){
  const r=structuralDetails.capabilities.safeParse(payload);
  if(r.success)return <div className="stack"><Table caption="Kernel source capabilities" columns={['Source','Compiled','Runtime state']} rows={Object.entries(r.data.kernel_capabilities).map(([k,v])=>[k.replaceAll('_',' '),v.compiled,v.state.replaceAll('_',' ')])}/><Raw detail={payload}/></div>;
 }
 if(kind==='sqm_config'){
  const r=structuralDetails.sqm_config.safeParse(payload);
  if(r.success){const c=r.data.sqm_config;return <div className="stack">{c?<><p>{c.reported_count} of {c.queue_count} configured queues reported.</p><Table caption="Configured SQM queues" columns={['Section','Interface','Enabled','Ingress (kbps)','Egress (kbps)','Qdisc','Script']} rows={c.queues.map(x=>[x.section,x.interface,x.enabled,x.ingress_kbps,x.egress_kbps,x.qdisc,x.script])}/></>:<p>SQM configuration unavailable ({r.data.sqm_config_status.replaceAll('_',' ')}).</p>}<Raw detail={payload}/></div>;}
 }
 if(kind==='cadence'){
  const r=structuralDetails.cadence.safeParse(payload);
  if(r.success)return <div className="stack"><p>Router policy revision {r.data.revision}. Reported applied policy, not observed collection frequency. Missing streams are not assumed active or disabled. Count-mode spacing is a nominal average; actual intervals may vary due to missed slots, failure or deferral.</p><Table caption="Reported sampling and publication policy" columns={['Stream','Mode','Nominal spacing (s)','Publish (s)','Points per window']} rows={Object.entries(r.data.streams).map(([k,v])=>[k.replaceAll('_',' '),v.points>0?'Count':'Interval',v.points>0?v.publish_ms/1000/v.points:v.sample_ms/1000,v.publish_ms/1000,v.points>0?v.points:null])}/><Raw detail={payload}/></div>;
 }
 if(kind==='timezone'){
  const r=structuralDetails.timezone.safeParse(payload);
  if(r.success)return <p>Router timezone: {r.data.zone}. Billing calendar is independently configurable.</p>;
 }
 return <div className="stack"><p>Structured configuration view unavailable for this retained payload.</p><Raw detail={payload}/></div>;
}
function TaskMemory({data,detail,onSelectedHistory,productMode}:{data:ReturnType<typeof collectorDetails.process_memory.parse>;detail:unknown;onSelectedHistory?:SelectionOpen;productMode:boolean}){
 const a=data.process_accounting,groups=data.process_groups,complete=groups.length>0&&groups.every(g=>g.pss_kb!==null&&g.pss_count===g.count);const [view,setView]=useState<'services'|'groups'|'tasks'>(()=>data.service_resources?.rows.some(g=>g.memory_bytes!=null)?'services':'groups');
 const show=(v:typeof view)=>!productMode||view===v;
 return <div className="stack">{productMode&&<><div className="product-subnav" role="group" aria-label="Task memory accounting view">{([['services','Service cgroups'],['groups','Process groups'],['tasks','Individual tasks']] as const).map(([id,label])=><button type="button" className="button" key={id} aria-pressed={view===id} onClick={()=>setView(id)}>{label}</button>)}</div></>}{show('services')&&!data.service_resources&&<p>No verified service cgroup accounting reported for this observation.</p>}{show('services')&&data.service_resources&&<>{productMode&&<div className="ops-counter-grid ops-service-counts" aria-label="Service accounting coverage"><div><span>Reported services</span><strong>{data.service_resources.reported_services}</strong></div><div><span>Discovered services</span><strong>{data.service_resources.discovered_services}</strong></div><div><span>Omitted or unverified</span><strong>{data.service_resources.omitted_or_unverified}</strong></div></div>}{productMode?<p className="small muted">Verified procd parent cgroup charges include descendants; missing or partial controllers do not imply zero. Charges are not additive with PSS or dependency-group totals.</p>:<><p>Verified procd parent cgroups: {data.service_resources.reported_services} of {data.service_resources.discovered_services} discovered services. Charged memory includes descendants of the verified cgroups; it is not additive with process PSS or dependency-group totals. Unverified or omitted services: {data.service_resources.omitted_or_unverified}. A missing controller or partial instance coverage is not zero service memory.</p><p>Agent cgroup membership: {data.service_resources.agent_membership_verified?'Verified':'Not verified'}. Service mapping limit: {data.service_resources.mapping_limit_reached?'Reached':'Not reported reached'}.</p></>}
   {data.service_resources.rows.length?<LocalBrowse label="service cgroups" rows={data.service_resources.rows} search={g=>g.name} sorts={[{id:'memory',label:'Largest reported charge first',value:g=>g.memory_bytes===null?null:Number(g.memory_bytes),descending:true},{id:'cpu',label:'Highest reported CPU first',value:g=>g.cpu_pct,descending:true},{id:'name',label:'Service name',value:g=>g.name}]} render={rows=>(productMode?<><Table compact caption="Service cgroup resources" columns={['Service','CPU (%)','Charged memory','Memory coverage']} rows={rows.map(g=>[g.name,g.cpu_pct,g.memory_bytes==null?null:binaryMemory(g.memory_bytes),g.memory_state==='active'?'Active · verified instances':g.memory_state==='partial'?'Partial · measured subset':g.memory_state==='inactive'?'Controller inactive':'Unavailable'])}/><details><summary>Exact service accounting and instance coverage</summary><Table caption="Exact service cgroup resources" columns={['Service','CPU (%)','Core-equivalent (%)','Charged memory (reported bytes)','Memory coverage','Memory / verified instances','OOM kills']} rows={rows.map(g=>[g.name,g.cpu_pct,g.core_equivalent_pct,g.memory_bytes,g.memory_state==='active'?'Active · verified instances':g.memory_state==='partial'?'Partial · measured subset':g.memory_state==='inactive'?'Controller inactive':'Unavailable',g.memory_instances+' / '+g.verified_instances,g.oom_kill])}/><p>Agent cgroup membership: {data.service_resources!.agent_membership_verified?'Verified':'Not verified'}. Service mapping limit: {data.service_resources!.mapping_limit_reached?'Reached':'Not reported reached'}.</p></details></>:<Table caption="Service cgroup resources" columns={['Service','CPU (%)','Core-equivalent (%)','Charged memory (reported bytes)','Memory coverage','Memory / verified instances','OOM kills']} rows={rows.map(g=>[g.name,g.cpu_pct,g.core_equivalent_pct,g.memory_bytes,g.memory_state==='active'?'Active · verified instances':g.memory_state==='partial'?'Partial · measured subset':g.memory_state==='inactive'?'Controller inactive':'Unavailable',g.memory_instances+' / '+g.verified_instances,g.oom_kill])}/>)}/>:<><p>No verified service cgroup rows reported.</p>{productMode&&<p className="small muted">Agent cgroup membership: {data.service_resources.agent_membership_verified?'Verified':'Not verified'}. Service mapping limit: {data.service_resources.mapping_limit_reached?'Reached':'Not reported reached'}.</p>}</>}{onSelectedHistory&&<SelectionPicker options={{stream:'process_memory',selectors:data.service_resources.rows.map(g=>g.name)}} onOpen={onSelectedHistory}/>}</>}{'reason' in a?<p>Process memory scan unavailable.</p>:<>
   <p>{a.scanned} of {a.observed} observed tasks scanned; PSS measured for {a.pss_measured}; {a.omitted} tasks not scanned. RSS can double-count shared pages.</p><p>Measured task PSS: {fmt(a.measured_pss_kb)} KiB · reported task RSS: {fmt(a.rss_kb)} KiB. These describe the scanned task set, not all router RAM or separate additive categories.</p>{a.scanned===0?<p>No task memory samples were scanned. Reported zero scanned-set RSS is not zero router process memory.</p>:a.pss_measured<a.scanned?<p>PSS coverage is incomplete; measured PSS is a subset, not total task or package memory.</p>:null}
   {show('groups')&&<><p className="small muted">{complete?'PSS ranking is comparable across the reported groups.':'PSS coverage differs across groups; rank by RSS instead (shared pages may be counted more than once).'}</p>
   <GroupBrowser groups={groups} compact={productMode}/>
   <p>Omitted group tasks: {fmt(data.process_group_omitted_count)}; omitted RSS {fmt(data.process_group_omitted_rss_kb)} KiB, omitted PSS {fmt(data.process_group_omitted_pss_kb)} KiB. Group totals include measured children even when member details are truncated.</p>
    </>}{show('tasks')&&<LocalBrowse label="memory tasks" rows={data.processes} search={x=>x.name+" "+x.pid} sorts={[{id:"rss",label:"Largest reported RSS first",value:x=>x.rss_kb,descending:true},...(data.processes.every(x=>x.pss_kb!==null)?[{id:"pss",label:"Largest measured PSS first",value:(x:typeof data.processes[number])=>x.pss_kb,descending:true}]:[]),{id:"name",label:"Task name",value:x=>x.name},{id:"pid",label:"PID",value:x=>x.pid}]} render={rows=>(productMode?<><Table compact caption="Reported individual task memory (KiB)" columns={['Task','PID','RSS','PSS','USS']} rows={rows.map(m=>[m.name,m.pid,m.rss_kb,m.pss_kb,m.uss_kb])}/><details><summary>Exact individual task accounting</summary><Table caption="Largest reported individual tasks (KiB)" columns={['Task','PID','RSS','PSS','USS','Anonymous PSS','File PSS','Shared PSS','Swap PSS','Private huge pages','Swap']} rows={rows.map(m=>[m.name,m.pid,m.rss_kb,m.pss_kb,m.uss_kb,m.pss_anon_kb,m.pss_file_kb,m.pss_shmem_kb,m.swap_pss_kb,m.private_hugetlb_kb,m.swap_kb])}/></details></>:<Table caption="Largest reported individual tasks (KiB)" columns={['Task','PID','RSS','PSS','USS','Anonymous PSS','File PSS','Shared PSS','Swap PSS','Private huge pages','Swap']} rows={rows.map(m=>[m.name,m.pid,m.rss_kb,m.pss_kb,m.uss_kb,m.pss_anon_kb,m.pss_file_kb,m.pss_shmem_kb,m.swap_pss_kb,m.private_hugetlb_kb,m.swap_kb])}/>)}/>}
  </>}{data.service_resources_omitted&&<p>Some service cgroups omitted by payload budget.</p>}<Raw detail={detail}/></div>
}

export function V2CollectorDetail({stream,detail,labels={},device,clientNames={},onSelectedHistory,productMode=false}:{stream:string;detail:unknown;labels?:Record<string,string>;device?:string;clientNames?:Record<string,string>;onSelectedHistory?:SelectionOpen;productMode?:boolean}){
 if(detail===null||detail===undefined)return <p>No retained detail for this observation.</p>;
 if(typeof detail==='object'&&'collection_failure' in detail&&detail.collection_failure===true)return <p className="notice warn">{'reason' in detail&&detail.reason==='byte_budget'?'Collection exceeded its payload budget. No measurements were retained for this attempt.':'Collection failed. No measurements were reported for this attempt.'}</p>;
 if(stream==='structural'&&typeof detail==='object'&&'kind' in detail&&typeof detail.kind==='string'&&'payload' in detail)return <V2StructuralDetail kind={detail.kind} payload={detail.payload}/>;
 if(stream==='agent_health')return <V2Coverage detail={detail} labels={labels}/>;
 if((stream==='cpu'||stream==='memory')&&typeof detail==='object'&&'detail_omitted' in detail&&detail.detail_omitted==='byte_budget')return <p className="notice warn">Detailed measurements omitted by the payload budget. Core values are retained when available.</p>;
 if(stream==='cpu'){
  const r=coreDetails.cpu.safeParse(detail);
  if(r.success&&'cpu' in r.data){const c=r.data.cpu;return <div className="stack">
   <p>{Object.keys(c.cores).length} of {c.observed_cores} cores reported. Sampling window: {fmt(c.window_s)} seconds.</p>
   {Object.values(c.cores).filter((x):x is number=>typeof x==='number').length>=2&&<p>Busy-share spread across measured cores: {fmt(Math.max(...Object.values(c.cores).filter((x):x is number=>typeof x==='number'))-Math.min(...Object.values(c.cores).filter((x):x is number=>typeof x==='number')))} percentage points. Missing cores are excluded; this is not evidence of the cause of imbalance.</p>}
   <Bars label="Core busy snapshot" unit="%" max={100} rows={Object.entries(c.cores).map(([name,value])=>({name,value}))}/><Table compact={productMode} caption="CPU utilization by core (%)" columns={['Core','Busy']} rows={Object.entries(c.cores)}/>
   <Table caption="Aggregate CPU time distribution (%)" columns={['Mode','Share']} rows={Object.entries(c.modes)}/>
   <Table caption="Per-core CPU time modes (%)" columns={['Core','User','Nice','System','Idle','I/O wait','IRQ','Softirq','Steal','Guest','Guest nice']} rows={Object.entries(c.core_modes).map(([name,values])=>[name,...values])}/><Table caption="CPU scheduler counters (cumulative)" columns={['Counter','Value']} rows={Object.entries(c.scheduler)}/>
   <Raw detail={detail}/></div>;}
 }
 if(stream==='memory'){
  const r=coreDetails.memory.safeParse(detail);
  if(r.success){const m=r.data;return <div className="stack"><Table caption="Reported memory gauges (KiB)" columns={['Metric','Value']} rows={ [['Total',m.mem_total_kb],['Available',m.mem_available_kb],['Free',m.mem_free_kb],['Cached',m.cached_kb],['Slab',m.slab_kb],['Reclaimable slab',m.sreclaimable_kb],['Unreclaimable slab',m.sunreclaim_kb]]}/><p>These gauges overlap; do not add them to estimate total usage. Available memory is an estimate that includes reclaimable resources, not just free pages. Slab is shown independently of the available/used estimate.</p>{m.mem_total_kb!=null&&m.mem_available_kb!=null&&m.mem_total_kb>0&&m.mem_available_kb<=m.mem_total_kb&&<Bars label="Memory usage estimate" max={m.mem_total_kb} unit="KiB" rows={[{name:'Available',value:m.mem_available_kb},{name:'Total minus available',value:m.mem_total_kb-m.mem_available_kb}]}/>}<Raw detail={detail}/></div>;}
 }
 if(stream==='traffic'){
  const r=coreDetails.traffic.safeParse(detail);
  if(r.success){const t=r.data, measured=new Map(Object.entries(t.uplinks??{}));return <div className="stack">
   {t.detail_omitted&&<p>Interface detail omitted by payload budget; accounting counters retained.</p>}
   {t.interfaces?.length?(productMode?<><Table compact caption="Reported interface traffic" columns={['Interface','Role','Rx interval rate','Tx interval rate','Interval (s)','Baseline reset']} rows={t.interfaces.map(x=>[x.name,x.role,displayedRate(x.rx_delta,x.elapsed_s),displayedRate(x.tx_delta,x.elapsed_s),x.elapsed_s,x.reset])}/><p className="small muted">These independent interface counters can overlap. Do not sum LAN, WAN and tunnel rows.</p><details><summary>Exact cumulative and interval interface counters</summary><Table caption="Interface counter observations (bytes)" columns={['Interface','Role','Rx total','Tx total','Rx Δ','Tx Δ','Elapsed (s)','Baseline reset']} rows={t.interfaces.map(x=>[x.name,x.role,x.rx_bytes,x.tx_bytes,x.rx_delta,x.tx_delta,x.elapsed_s,x.reset])}/></details></>:<Table caption="Interface counter observations (bytes)" columns={['Interface','Role','Rx total','Tx total','Rx Δ','Tx Δ','Elapsed (s)','Baseline reset']} rows={t.interfaces.map(x=>[x.name,x.role,x.rx_bytes,x.tx_bytes,x.rx_delta,x.tx_delta,x.elapsed_s,x.reset])}/>):<p>No interface detail reported.</p>}
   {t.uplink_scope_ids!==undefined?<><p>{t.uplink_scope_ids.length===0?'Explicit empty uplink membership reported for this observation. No combined measurement inferred.':`${t.uplink_scope_ids.filter(id=>measured.has(id)).length} of ${t.uplink_scope_ids.length} reported uplink identities have interval measurements.`} These are immutable ledger identities for this observation, not proof of the current configuration. Missing intervals are unknown, not zero.</p>
   {t.uplink_scope_ids.length>0&&<Table caption="Independent uplink interval bytes" columns={['Immutable identity','Ifindex','Rx bytes (exact)','Tx bytes (exact)','Rx interval rate','Tx interval rate']} rows={t.uplink_scope_ids.map(k=>{const x=measured.get(k);return [k,x?.ifindex,x?.rx_bytes_delta,x?.tx_bytes_delta,displayedRate(x?.rx_bytes_delta,t.uplink_elapsed_s),displayedRate(x?.tx_bytes_delta,t.uplink_elapsed_s)];})}/>}</>:<>{t.uplinks&&<Table caption="Independent uplink interval bytes" columns={['Role','Ifindex','Rx bytes (exact)','Tx bytes (exact)','Rx interval rate','Tx interval rate']} rows={Object.entries(t.uplinks).map(([k,x])=>[k,x.ifindex,x.rx_bytes_delta,x.tx_bytes_delta,displayedRate(x.rx_bytes_delta,t.uplink_elapsed_s),displayedRate(x.tx_bytes_delta,t.uplink_elapsed_s)])}/>}<p>Explicit uplink membership not reported for this observation.</p></>}
   <p>Measured uplink interval: {fmt(t.uplink_elapsed_s)} seconds. Throughput is an interval average, not instantaneous link speed.</p><p>{t.clock_proof?'Source reported clock evidence; calendar attribution is checked by the server.':'No interval clock evidence reported.'}</p><Raw detail={detail}/></div>;}
 }
 if(stream==='wifi'){
  const r=collectorDetails.wifi.safeParse(detail);
  if(r.success){
   const w=r.data.wifi;
   const clientIds=[...new Set(w.radios.flatMap(r=>r.clients.map(c=>c.client_id)))];
   const shortId=(id:string)=>clientIds.some(other=>other!==id&&other.slice(0,12)===id.slice(0,12))?id:id.slice(0,12);
   if(device)return <V2ClientNames compact={productMode} key={device} device={device} clients={w.radios.flatMap(x=>x.clients.map(c=>c.client_id))} render={names=><V2CollectorDetail stream={stream} detail={detail} labels={labels} clientNames={names} productMode={productMode}/>}/>;

   return <div className="stack">{!w.available?<p>Wi-Fi source unavailable.</p>:<>
    <LocalBrowse compact={productMode} label="wireless interfaces" rows={w.radios} search={x=>x.name+" "+radioBand(x.survey.frequency??x.frequency)} band={x=>radioBand(x.survey.frequency??x.frequency)} bandLabel="Radio band" sorts={[{id:"name",label:"Interface name",value:x=>x.name},{id:"busy",label:"Highest reported channel busy first",value:x=>x.survey.interval_busy_pct,descending:true},{id:"stations",label:"Most reported stations first",value:x=>x.stations_available?x.stations:null,descending:true}]} render={rows=>productMode?<><Table compact caption="Wireless interfaces" columns={['Interface','Band','Stations','Signal (dBm)','Channel busy (%)']} rows={rows.map(x=>[x.name,radioBand(x.survey.frequency??x.frequency),x.stations_available?x.stations:null,x.signal_avg_dbm,x.survey.interval_busy_pct])}/><Bars label="Reported channel utilization" unit="%" max={100} rows={rows.map(x=>({name:x.name,value:x.survey.interval_busy_pct}))}/><details><summary>Exact radio measurements and survey details</summary><Table caption="Exact wireless interface measurements" columns={['Interface','Stations','Signal samples','Signal (dBm)','Frequency (MHz)','Width (MHz)','Channel busy (%)','Survey window (s)','Noise (dBm)']} rows={rows.map(x=>[x.name,x.stations_available?x.stations:null,x.signal_samples,x.signal_avg_dbm,x.frequency,x.width_mhz,x.survey.interval_busy_pct,x.survey.window_s,x.survey.noise_dbm])}/></details></>:<Table caption="Wireless interfaces" columns={['Interface','Stations','Signal samples','Signal (dBm)','Frequency (MHz)','Width (MHz)','Channel busy (%)','Survey window (s)','Noise (dBm)']} rows={rows.map(x=>[x.name,x.stations_available?x.stations:null,x.signal_samples,x.signal_avg_dbm,x.frequency,x.width_mhz,x.survey.interval_busy_pct,x.survey.window_s,x.survey.noise_dbm])}/>}/>
    {!productMode&&<Bars label="Reported channel utilization" unit="%" max={100} rows={w.radios.map(x=>({name:x.name,value:x.survey.interval_busy_pct}))}/>}
    {w.radios.map(x=>!x.stations_available?<p key={x.name}>{x.name}: Station enumeration unavailable.</p>:!x.clients.length?<p key={x.name}>{x.stations===0?'No stations reported.':'No client detail reported.'}</p>:null)}
    <div className="ops-client-evidence"><p>{w.radios.reduce((n,r)=>n+r.clients.length,0)} reported radio associations · {clientIds.length} distinct reported pseudonymous IDs in this snapshot. These are not physical-device counts.</p>{w.radios.filter(x=>x.stations_available&&(x.clients_complete===false||(x.clients_complete===undefined&&x.stations!==undefined&&x.clients.length<x.stations))).map(x=><p key={x.name}>{x.name}: Client list incomplete: {x.clients.length} of {fmt(x.stations)} stations reported individually.</p>)}
    {w.client_detail_omitted&&<p className="notice warn">Client detail omitted to fit the observation byte budget. Radio summaries and known station counts are retained.</p>}
    {w.interfaces_complete===false&&<p>Interface list was truncated.</p>}</div>
    {w.radios.some(x=>x.clients.length>0)&&<LocalBrowse compact={productMode} label="Wi-Fi clients" rows={w.radios.flatMap(x=>x.clients.map(c=>({...c,radio:x.name,band:radioBand(x.survey.frequency??x.frequency),label:clientNames[c.client_id]??shortId(c.client_id),rxInterval:displayedRate(c.rx_bytes_delta,c.interval_s),txInterval:displayedRate(c.tx_bytes_delta,c.interval_s),rxSort:rateSort(c.rx_bytes_delta,c.interval_s),txSort:rateSort(c.tx_bytes_delta,c.interval_s)})))} search={x=>[x.label,x.client_id,x.radio,x.band].join(' ')} band={x=>x.band} sorts={[{id:'weak',label:'Weakest signal first',value:x=>x.signal_dbm},{id:'strong',label:'Strongest signal first',value:x=>x.signal_dbm,descending:true},{id:'rx',label:'Reported Rx link traffic first',value:x=>x.rxSort,descending:true},{id:'tx',label:'Reported Tx link traffic first',value:x=>x.txSort,descending:true},{id:'name',label:'Client name',value:x=>x.label}]} render={rows=>productMode?<><Table compact caption="Pseudonymous clients (reported subset)" columns={['Label / short ID','Radio / band','Signal (dBm)','Rx link interval rate','Tx link interval rate','Connected (s)']} rows={rows.map(c=>[c.label,c.radio+' · '+c.band,c.signal_dbm,c.rxInterval,c.txInterval,c.connected_s])}/><p className="small muted">Comparable interval rates reported: Rx {rows.filter(c=>c.rxSort!==null).length}/{rows.length} · Tx {rows.filter(c=>c.txSort!==null).length}/{rows.length}. Unknown rates sort last.</p><details><summary>Exact client counters and PHY details</summary><Table caption="Exact reported client details" columns={['Full pseudonymous ID','Saved label','Radio','Band','Signal (dBm)','Rx interval rate','Tx interval rate','Rx PHY Mbps','Tx PHY Mbps','Rx PHY','Tx PHY','Connected (s)','Rx total (B)','Tx total (B)','Retries','Failed','Interval (s)','Rx Δ (B)','Tx Δ (B)','Retries Δ','Failed Δ']} rows={rows.map(c=>[c.client_id,clientNames[c.client_id]??'Unnamed',c.radio,c.band,c.signal_dbm,c.rxInterval,c.txInterval,c.rx_rate_mbps,c.tx_rate_mbps,c.rx_phy,c.tx_phy,c.connected_s,c.rx_bytes,c.tx_bytes,c.tx_retries,c.tx_failed,c.interval_s,c.rx_bytes_delta,c.tx_bytes_delta,c.tx_retries_delta,c.tx_failed_delta])}/></details></>:<Table caption="Pseudonymous clients (reported subset)" columns={['Client ID','Radio','Band','Signal (dBm)','Rx interval rate','Tx interval rate','Rx PHY Mbps','Tx PHY Mbps','Rx PHY','Tx PHY','Connected (s)','Rx total (B)','Tx total (B)','Retries','Failed','Interval (s)','Rx Δ (B)','Tx Δ (B)','Retries Δ','Failed Δ']} rows={rows.map(c=>[(clientNames[c.client_id]?clientNames[c.client_id]+' · ':'')+shortId(c.client_id),c.radio,c.band,c.signal_dbm,c.rxInterval,c.txInterval,c.rx_rate_mbps,c.tx_rate_mbps,c.rx_phy,c.tx_phy,c.connected_s,c.rx_bytes,c.tx_bytes,c.tx_retries,c.tx_failed,c.interval_s,c.rx_bytes_delta,c.tx_bytes_delta,c.tx_retries_delta,c.tx_failed_delta])}/>}/>}
<p>Country: {fmt(w.country)} · PHY details: {fmt(w.phy_detail_reported)} of limit {fmt(w.phy_detail_limit)}. Client rows are a bounded pseudonymous association snapshot, not complete history. Rx/Tx interval traffic is from reported station-link counters; PHY rates are link rates, not observed throughput or WAN usage.</p>
   </>}<Raw detail={detail}/></div>;
  }
 }
 if(stream==='connectivity'){
  const r=collectorDetails.connectivity.safeParse(detail);
  if(r.success){
   const c=r.data.connectivity;
   const probes=(['ipv4','ipv6','gateway','dns'] as const).map(k=>({name:k,probe:c[k]}));
   return <div className="stack">{c.reason?<p>Optional probes disabled.</p>:<><p className="small muted">Each test covers a different path. The reported two-probe spread is not standardized jitter, and a failed test does not establish an ISP outage.</p><div role="region" aria-label="Reported probe outcomes"><Table compact={productMode} caption="Connectivity probes (not proof of internet availability)" columns={['Probe','Reachability','Latency (ms)','Loss (%)','Two-probe spread (ms)']} rows={probes.map(({name,probe:p})=>[name,productMode?(!p?'Not reported':!p.available?'Test unavailable':p.reachable?'Reached target':'Target not reached'):!p?.available?'Not reported':p.reachable?'Reachable':'Unreachable',p?.latency_ms,p?.loss_pct,p?.jitter_ms])}/></div></>}{productMode?<details><summary>Probe sample counts and capture details</summary><Table caption="Probe sample quality" columns={['Probe','Sent','Received','Source uptime (s)','Reason']} rows={(['ipv4','ipv6','gateway','dns'] as const).filter(k=>c[k]).map(k=>[k,c[k]?.packets_sent,c[k]?.packets_received,c[k]?.observation_uptime_s,c[k]?.reason])}/></details>:<Table caption="Probe sample quality" columns={['Probe','Sent','Received','Source uptime (s)','Reason']} rows={(['ipv4','ipv6','gateway','dns'] as const).filter(k=>c[k]).map(k=>[k,c[k]?.packets_sent,c[k]?.packets_received,c[k]?.observation_uptime_s,c[k]?.reason])}/>}<Raw detail={detail}/></div>;
  }
 }
 if(stream==='process_cpu'){
  const r=collectorDetails.process_cpu.safeParse(detail);
  if(r.success){const c=r.data.process_cpu_coverage;return <div className="stack">
   {c&&<p>{c.status==='baseline_unavailable'?'Task CPU baseline unavailable.':c.status==='no_comparable_tasks'?'No comparable task identities in the interval.':c.active===0?'No positive CPU deltas among comparable tasks.':'Task CPU coverage is a measured subset.'} {c.matched} of {c.scanned} scanned tasks comparable; {c.active} active; {c.reported} ranked.{c.limited?' Scan limit reached.':''}</p>}
   {r.data.processes_cpu.length?<LocalBrowse label="CPU tasks" rows={r.data.processes_cpu} search={x=>x.name+" "+x.pid} sorts={[{id:"cpu",label:"Highest CPU share first",value:x=>x.cpu_pct,descending:true},{id:"name",label:"Task name",value:x=>x.name},{id:"pid",label:"PID",value:x=>x.pid}]} render={rows=><Table compact={productMode} caption="Top reported tasks · share of total CPU capacity" columns={['Task','PID','CPU (%)']} rows={rows.map(x=>[x.name,x.pid,x.cpu_pct])}/>}/>:!c&&<p>No ranked tasks reported; baseline or activity may be missing.</p>}<Raw detail={detail}/></div>;}
 }
 if(stream==='conntrack'){
  const r=collectorDetails.conntrack.safeParse(detail);
  if(r.success){const f=r.data.firewall;return <div className="stack"><Table caption="Connection tracking" columns={['Metric','Value']} rows={ [['Tracked connections',f.conntrack_count],['Capacity',f.conntrack_max],['Software offload',f.flow_offloading],['Hardware offload',f.flow_offloading_hw]]}/>{f.conntrack_count!==null&&f.conntrack_max!==null&&f.conntrack_max>0&&<p>{(100*f.conntrack_count/f.conntrack_max).toFixed(1)}% of reported capacity</p>}<Raw detail={detail}/></div>;}
 }
 if(stream==='filesystem'){
  const r=collectorDetails.filesystem.safeParse(detail);
  if(r.success)return <div className="stack"><Table compact={productMode} caption="Reported filesystem allocation (KiB)" columns={['Volume','Total','Used','Available']} rows={(['overlay','tmp'] as const).map(k=>[k,r.data.storage[k]?.total_kb,r.data.storage[k]?.used_kb,r.data.storage[k]?.available_kb])}/><Raw detail={detail}/></div>;
 }
 if(stream==='sqm'){
  const r=collectorDetails.sqm.safeParse(detail);
  if(r.success)return <div className="stack">{r.data.qdisc_incomplete&&<p>Some supported queues could not be reported.</p>}{r.data.qdiscs===null?<p>Queue measurements unavailable ({r.data.qdisc_status}).</p>:r.data.qdiscs.length===0?<p>No supported shapers reported.</p>:(productMode?<><Table compact caption="Reported queue snapshot" columns={['Interface','Discipline','Rate mode','Reported rate (Mbps)','Backlog (B)','Max average tin delay (ms)','Peak tin delay (ms)']} rows={r.data.qdiscs.map(q=>[q.interface,q.kind,q.rate_mode.replaceAll('_',' '),q.bandwidth_bps==null?null:q.bandwidth_bps/1000000,q.backlog_bytes,q.max_tin_avg_delay_ms,q.max_tin_peak_delay_ms])}/><p className="small muted">Reported queue rate is not a throughput measurement. Kernel autorate ingress and capacity estimates do not establish an external controller's configured or active rate.</p><details><summary>Exact queue counters and attachment details</summary><Table caption="Kernel queue disciplines" columns={['Interface','Discipline','Handle','Attachment','Rate (bit/s)','Rate mode','Capacity estimate (bit/s)','Backlog (B)','Backlog packets','Bytes','Packets','Drops','Overlimits','Requeues','ECN marks','Average tin delay (ms)','Peak tin delay (ms)']} rows={r.data.qdiscs.map(q=>[q.interface,q.kind,q.handle,q.attachment,q.bandwidth_bps,q.rate_mode,q.capacity_estimate_bps,q.backlog_bytes,q.backlog_packets,q.bytes,q.packets,q.drops,q.overlimits,q.requeues,q.ecn_marks,q.max_tin_avg_delay_ms,q.max_tin_peak_delay_ms])}/></details></>:<Table caption="Kernel queue disciplines" columns={['Interface','Discipline','Handle','Attachment','Rate (bit/s)','Rate mode','Capacity estimate (bit/s)','Backlog (B)','Backlog packets','Bytes','Packets','Drops','Overlimits','Requeues','ECN marks','Average tin delay (ms)','Peak tin delay (ms)']} rows={r.data.qdiscs.map(q=>[q.interface,q.kind,q.handle,q.attachment,q.bandwidth_bps,q.rate_mode,q.capacity_estimate_bps,q.backlog_bytes,q.backlog_packets,q.bytes,q.packets,q.drops,q.overlimits,q.requeues,q.ecn_marks,q.max_tin_avg_delay_ms,q.max_tin_peak_delay_ms])}/>)} {onSelectedHistory&&r.data.qdiscs&&<SelectionPicker options={{stream:'sqm',selectors:r.data.qdiscs.map(({interface:iface,kind,handle,attachment})=>({interface:iface,kind,handle,attachment}))}} onOpen={onSelectedHistory}/>}<Raw detail={detail}/></div>;
 }
 if(stream==='cake_tins'){
  const r=collectorDetails.cake_tins.safeParse(detail);
  if(r.success){const t=r.data.cake_tins;return <div className="stack">{!t?<p>CAKE tin detail unavailable.</p>:<>
   <p>{t.reported_count} of {t.queue_count} queues reported.</p>
   {t.queues.map((q,i)=><Table key={i} caption={q.interface+' CAKE '+q.handle} columns={['Tin','Bytes','Packets','Drops','ECN marks','Average delay (ms)','Peak delay (ms)']} rows={q.tins.map(t=>[t.name,t.bytes,t.packets,t.drops,t.ecn_marks,t.avg_delay_ms,t.peak_delay_ms])}/>)}
  </>}<Raw detail={detail}/></div>;}
 }
 if(stream==='routing'){
  const r=collectorDetails.routing.safeParse(detail);
  if(r.success){const {routing_status:v,link_errors:l}=r.data;return <div className="stack"><p>{v.status==='observed'?v.rows.length+' of '+v.total_interfaces+' interface candidates reported.':'Routing query unavailable.'} Default route flags are not packet-routing decisions.</p>
   {v.rows.length>0&&(productMode?<><Table compact caption="Reported interface state" columns={['Interface','Protocol','Up','Available','Default IPv4','Default IPv6']} rows={v.rows.map(x=>[x.interface,x.protocol,x.up,x.available,x.default_ipv4,x.default_ipv6])}/><details><summary>Exact uplink and tunnel details</summary><Table caption="Uplink and tunnel state" columns={['Interface','Protocol','Up','Pending','Available','Uptime (s)','Device','Default IPv4','Default IPv6','Handshake status','Peers','Ever handshaken','Never handshaken','Recent peers','Handshake age (s)']} rows={v.rows.map(x=>[x.interface,x.protocol,x.up,x.pending,x.available,x.uptime_s,x.device,x.default_ipv4,x.default_ipv6,x.handshake_status,x.peers,x.peers_ever_handshaken,x.peers_never_handshaken,x.peers_recent_handshake,x.youngest_handshake_age_s])}/></details></>:<Table caption="Uplink and tunnel state" columns={['Interface','Protocol','Up','Pending','Available','Uptime (s)','Device','Default IPv4','Default IPv6','Handshake status','Peers','Ever handshaken','Never handshaken','Recent peers','Handshake age (s)']} rows={v.rows.map(x=>[x.interface,x.protocol,x.up,x.pending,x.available,x.uptime_s,x.device,x.default_ipv4,x.default_ipv6,x.handshake_status,x.peers,x.peers_ever_handshaken,x.peers_never_handshaken,x.peers_recent_handshake,x.youngest_handshake_age_s])}/>)}
   {l?.rows?.length?<Table caption="Cumulative link error counters" columns={['Interface','Rx errors','Tx errors','Rx drops','Tx drops','Rx FIFO','Tx FIFO','Collisions','Tx carrier errors','Ethernet','Carrier','Speed (Mbps)','Duplex']} rows={l.rows.map(x=>[x.interface,x.rx_errors,x.tx_errors,x.rx_dropped,x.tx_dropped,x.rx_fifo,x.tx_fifo,x.collisions,x.tx_carrier_errors,x.device_backed_ethernet,x.carrier,x.speed_mbps,x.duplex])}/>:<p>{r.data.link_errors_omitted?'Link error detail omitted by payload budget.':'Link error detail not reported.'}</p>}<Raw detail={detail}/></div>;}
 }
 if(stream==='services'){
  const r=collectorDetails.services.safeParse(detail);
  if(r.success){const a=r.data.adguard_stats,c=r.data.cake_autorate_config,l=r.data.cake_autorate_summary,ch=r.data.cake_autorate_changes;return <div className="stack"><Table caption="Service checks" columns={['Service','Reported active']} rows={Object.entries(r.data.services)}/>
   <p>Firewall: {r.data.service_checks.firewall}. Adblock: {r.data.service_checks['adblock-fast']}.</p>
   {c&&<><h4>CAKE autorate configuration</h4>{c.status==='observed'?<><Table compact={productMode} caption="Configured autorate rate limits (kbit/s)" columns={['Direction','Minimum','Base','Maximum']} rows={([['Download',c.download],['Upload',c.upload]] as const).map(([name,v])=>[name,v.min_kbps,v.base_kbps,v.max_kbps])}/><p className="small muted">Literal settings from the primary controller configuration file, not the effective running settings. Inspect kernel queue bandwidth for applied rates.</p></>:<p>{c.status==='unsupported'?'Controller configuration is not a supported literal format.':'Controller configuration unavailable.'}</p>}</>}
   {(c||l||ch)&&<section className="stack" aria-label="CAKE autorate optional logs"><h4>Controller log evidence</h4>
    {l?.status==='observed'?<><Table compact={productMode} caption="Latest controller summary (kbit/s and ms)" columns={['Direction','Achieved rate','Requested shaping rate','Average OWD delta (ms)','Delay count']} rows={([['Download',l.download],['Upload',l.upload]] as const).map(([name,v])=>[name,v.achieved_kbps,v.controller_rate_kbps,v.average_owd_delta_us/1000,v.delay_count])}/><p className="small muted">Record age at capture: {l.record_age_s} s (router wall clock). One-way delay delta is not RTT; controller rate is not proof of an applied kernel rate.</p></>:<p>{l?.status==='stale'?'Controller summary is stale or has an inconsistent clock.':l?.status==='unavailable'?'Controller log unavailable.':'No recent controller summary. Enable output_summary_stats in CAKE autorate if desired.'}</p>}
    {ch?.status==='observed'?<><Table compact={productMode} caption="Recent logged shaping attempts" columns={['Metric','Value']} rows={ [['Attempts in bounded log tail',ch.tail_attempts],['Last requested rate (kbit/s)',ch.last_requested_kbps],['Last record age at capture (s)',ch.record_age_s]]}/><p className="small muted">Only recent complete records in the last 8 KiB are counted. Samples may overlap and must not be summed; attempts are not confirmed changes.</p></>:<p>{ch?.status==='stale'?'Shaping attempt records are stale or have an inconsistent clock.':ch?.status==='unavailable'?'Shaping attempt log unavailable.':'No recent shaping attempt record. Enable output_cake_changes in CAKE autorate if desired.'}</p>}
   </section>}
   {r.data.adguard_stats_omitted&&<p>DNS statistics omitted by payload budget.</p>}{a&&<><p>AdGuard Home statistics: {a.status==='disabled'?'Aggregate export disabled':a.status==='authentication_required'?'Local API authentication required':a.status==='query_failed'?'Local API unreachable or query failed':a.status==='invalid_configuration'?'Invalid local monitoring configuration':a.status==='invalid_response'?'Unsupported API response':'Observed'}</p>{a.status==='observed'&&<Table caption="Aggregate DNS statistics (requested one-hour window)" columns={['Metric','Value']} rows={ [['Queries',a.queries],['Blocked',a.blocked_filtering],['Blocked (%)',a.blocked_pct],['Processing (ms)',a.average_processing_ms]]}/>}</>}
   {a?.status==='observed'&&<section className="stack" aria-label="AdGuard optional detail"><h4>Additional DNS evidence</h4>
    {a.protection&&<Table compact={productMode} caption="Additional protection counts (requested one-hour window)" columns={['Metric','Value']} rows={ [['Safe browsing replacements',a.protection.safe_browsing],['Safe search replacements',a.protection.safe_search],['Parental protection replacements',a.protection.parental]]}/>}
    <p>Query logging: {a.query_log_enabled===true?'Enabled':a.query_log_enabled===false?'Disabled':'Not reported'}.</p>
    {a.query_log_sample?.status==='observed'?<><Table compact={productMode} caption="Aggregate recent query-log sample" columns={['Metric','Value']} rows={ [['Sample records',a.query_log_sample.records],['NOERROR',a.query_log_sample.responses.noerror],['NXDOMAIN',a.query_log_sample.responses.nxdomain],['SERVFAIL',a.query_log_sample.responses.servfail],['REFUSED',a.query_log_sample.responses.refused],['Other status',a.query_log_sample.responses.other],['Unknown status',a.query_log_sample.responses.unknown],['Cache hits (known records)',a.query_log_sample.cache_known?a.query_log_sample.cache_hits:null],['Cache status reported for',a.query_log_sample.cache_known],['Latency reported for',a.query_log_sample.latency_known],['Mean processing (ms)',a.query_log_sample.average_processing_ms]]}/><p className="small muted">Up to 16 retained entries, not a time window or complete query history. Samples may overlap; do not sum them.</p></>:<p>{a.query_log_sample?.status==='unavailable'?'Query-log sample unavailable.':a.query_log_enabled===false?'Enable query logging in AdGuard Home to obtain aggregate samples.':'Optional query-log sample not reported.'}</p>}
   </section>}
   {r.data.services.adguardhome!==undefined&&!a&&!r.data.adguard_stats_omitted&&<p>AdGuard Home aggregate statistics not reported.</p>}
   <Raw detail={detail}/></div>;}
 }
 if(stream==='process_memory'){
  const r=collectorDetails.process_memory.safeParse(detail);
  if(r.success)return <TaskMemory data={r.data} detail={detail} onSelectedHistory={onSelectedHistory} productMode={productMode}/>;
 }
 if(stream==='pressure'){
  const r=collectorDetails.pressure.safeParse(detail);
  if(r.success){const {memory_activity:m,softnet:t}=r.data;return <div className="stack">
   {'reason' in m?<p>Memory activity source unavailable.</p>:<>
    {m.detail_omitted&&<p className="notice warn">VM and compressed swap detail omitted to fit the observation byte budget; pressure and slab gauges retained.</p>}
    <p>Memory activity window: {fmt(m.window_s)} seconds. Null deltas indicate missing baselines, not zero activity.</p>
    <Table caption="Memory pressure and swap (KiB)" columns={['Metric','Value']} rows={ [['Slab',m.slab.total_kb],['Reclaimable slab',m.slab.reclaimable_kb],['Unreclaimable slab',m.slab.unreclaimable_kb],['Unreclaimable slab change',m.slab.unreclaimable_delta_kb],['Swap total',m.swap.total_kb],['Swap free',m.swap.free_kb]]}/>
    {m.psi.length>0&&<Table caption="Pressure stall information (%)" columns={['Resource','Scope','10 s','60 s','300 s','Interval']} rows={m.psi.map(x=>[x.resource,x.scope,x.avg10,x.avg60,x.avg300,x.interval_pct])}/>}
    {m.vm.length>0&&<Table caption="Virtual memory activity" columns={['Counter','Total','Interval change','Per second']} rows={m.vm.map(x=>[x.name,x.total,x.delta,x.per_s])}/>}
    {m.zram.length>0&&<Table caption="Compressed swap (bytes)" columns={['Device','Original','Compressed','Allocated','Effective ratio']} rows={m.zram.map(x=>[x.name,x.original_bytes,x.compressed_bytes,x.allocated_bytes,x.effective_ratio])}/>}
   </>}
   {!t||'reason' in t?<p>{r.data.softnet_omitted?'Network CPU detail omitted by payload budget.':'Network CPU source unavailable.'}</p>:<>
    <p>Network CPU window: {fmt(t.window_s)} seconds; {t.invalid_rows} invalid and {t.omitted_rows} omitted rows.</p>
    <Table caption="Per-CPU network processing" columns={['CPU','Processed Δ','Dropped Δ','Time squeeze Δ','RPS Δ','Flow limit Δ','Backlog','Input queue','Process queue']} rows={t.cores.map(x=>[x.cpu,x.processed_delta,x.dropped_delta,x.time_squeeze_delta,x.received_rps_delta,x.flow_limit_delta,x.backlog,x.input_queue,x.process_queue])}/>
    {t.softirq.length>0&&<Table caption="Network softirq interval counts" columns={['CPU','Rx Δ','Tx Δ']} rows={t.softirq.map(x=>[x.cpu,x.rx_delta,x.tx_delta])}/>}
   </>}<Raw detail={detail}/></div>;}
 }
 if(stream==='hardware'){
  const r=collectorDetails.hardware.safeParse(detail);
  if(r.success){const {hardware:h,steering:s,memory:m,conntrack_events:c,cpu_frequency:f}=r.data;return <div className="stack">
   {'irq_cpu_ids' in h?<><p>IRQ window: {fmt(h.irq_window_s)} seconds; {h.irq_omitted} omitted and {h.irq_invalid} invalid rows.</p>
    <Table caption="Network interrupt interval counts" columns={['IRQ','Action',...h.irq_cpu_ids.map(id=>'CPU '+id)]} rows={h.irq_rows.map(x=>[x.irq,x.action,...x.delta])}/>
    <details><summary>Cumulative interrupt counters (exact)</summary><Table caption="Cumulative interrupt counts" columns={['IRQ','Action',...h.irq_cpu_ids.map(id=>'CPU '+id)]} rows={h.irq_rows.map(x=>[x.irq,x.action,...x.counts])}/></details></>:<p>IRQ source unavailable.</p>}
   {s&&!s.reason?<><p>{s.queue_files_reported} of {s.queue_files_seen} queue masks reported.</p>
    <Table caption="IRQ affinity (read-only)" columns={['IRQ','Configured CPUs','Effective CPUs']} rows={s.irqs.map(x=>[x.irq,x.smp_affinity_list,x.effective_affinity_list])}/>
    <Table caption="Packet steering masks" columns={['Interface','Queue','RPS mask','XPS mask']} rows={s.queues.map(x=>[x.interface,x.queue,x.rps_cpus,x.xps_cpus])}/>
   </>:<p>{r.data.steering_omitted?'Steering detail omitted by payload budget.':'Steering detail not reported.'}</p>}
   {m&&<>{Object.keys(m.accounting_kb).length?<Table caption="Memory accounting categories (KiB)" columns={['Category','Measured value']} rows={Object.entries(m.accounting_kb)}/>:<p>Memory accounting categories not reported; no breakdown can be inferred.</p>}
    {m.accounting_kb.counter_difference===undefined&&<p>Accounting residual unavailable; no unaccounted total can be inferred.</p>}
    <p>Counter difference is an accounting residual, not a measured owner or a leak. Page size: {fmt(m.page_kb)} KiB; device-tree RAM: {fmt(m.dt_ram_bytes)} bytes.</p>
    <details><summary>Detailed kernel memory and allocation</summary>
     <Table caption="Kernel memory gauges (KiB)" columns={['Gauge','Value']} rows={Object.entries(m.kernel_kb)}/>
     <Table caption="Memory zones (pages)" columns={['Zone','Free','Min','Low','High','Spanned','Present','Managed']} rows={m.zones.map(z=>[z.zone,z.free,z.min,z.low,z.high,z.spanned,z.present,z.managed])}/>
     <Table caption="Free block distribution" columns={['Zone','Largest order','Block counts by order (starting at 0)']} rows={m.free_blocks.map(z=>[z.zone,z.largest_order,z.blocks_by_order.join(', ')])}/>
     {m.reservations?.length?<Table caption="Device-tree reservations (bytes)" columns={['Reservation','Reported bytes','No map','Reusable']} rows={m.reservations.map(z=>[z.name,z.bytes,z.no_map,z.reusable])}/>:<p>Reservations not reported.</p>}
     {m.allocinfo?.length?<Table caption="Largest reported allocation sites" columns={['Site','Bytes','Allocations']} rows={m.allocinfo.map(z=>[z.name,z.allocated_bytes,z.allocations])}/>:<p>Allocation sites not reported.</p>}
     <Table caption="Swap gauges (KiB)" columns={['Gauge','Value']} rows={Object.entries(m.swap)}/>
     <Table caption="Compressed swap (bytes)" columns={['Device','Original','Compressed','Allocated','Limit','Peak']} rows={m.zram.map(z=>[z.name,z.original_bytes,z.compressed_bytes,z.allocated_bytes,z.limit_bytes,z.peak_bytes])}/>
     <Table caption="Socket accounting (kernel counters; memory in pages where reported)" columns={['Protocol','Counter','Value']} rows={Object.entries(m.sockets).flatMap(([k,v])=>typeof v==='number'?[[k,'used',v]]:Object.entries(v??{}).map(([field,value])=>[k,field,value]))}/>
    </details>
    {m.slab?.length?<Table caption="Largest reported slab caches (bytes)" columns={['Cache','Allocated','Active objects']} rows={m.slab.map(x=>[x.name,x.allocated_bytes,x.active_object_bytes])}/>:null}
   </>}
   {f?.length?<Table caption="CPU frequency policies (kHz)" columns={['Policy','Current','Minimum','Maximum']} rows={f.map(x=>[x.policy,x.scaling_cur_freq,x.scaling_min_freq,x.scaling_max_freq])}/>:null}
   {c?.complete?<Table caption="Connection-tracking event counters (cumulative)" columns={['Counter','Value']} rows={Object.entries(c.counters)}/>:<p>Connection-tracking event counters not reported completely.</p>}
   {r.data.cpu_softirq&&<Table caption="Cumulative software interrupt counters" columns={['Type','Count']} rows={Object.entries(r.data.cpu_softirq)}/>} {r.data.kernel_detail_omitted&&<p>Kernel detail omitted by payload budget.</p>}<Raw detail={detail}/></div>;}
 }
 return <div className="stack"><p>Structured summary unavailable for this retained payload. This dashboard cannot interpret it as the selected collector report.</p><Raw detail={detail}/></div>;
}
