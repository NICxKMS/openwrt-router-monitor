import {collectorDetails,coreDetails,structuralDetails} from '@nicx/shared/v2/collector-detail';
import {V2Coverage} from './V2Coverage';

const fmt=(v:unknown)=>v===null||v===undefined?'Not reported':typeof v==='number'?v.toLocaleString(undefined,{maximumFractionDigits:2}):typeof v==='boolean'?v?'Yes':'No':String(v);
function RawText({detail}:{detail:unknown}){
 return <pre tabIndex={0} role="region" aria-label="Raw retained detail scroll area" style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:'24rem',overflow:'auto'}}>{JSON.stringify(detail,null,2)}</pre>;
}
function Raw({detail}:{detail:unknown}){
 return <details><summary>Raw retained detail</summary><RawText detail={detail}/></details>;
}
function Table({caption,columns,rows}:{caption:string;columns:string[];rows:unknown[][]}){
 return <div role="region" aria-label={caption+' table scroll area'} tabIndex={0} style={{overflowX:'auto'}}><table><caption>{caption}</caption><thead><tr>{columns.map(c=><th key={c} scope="col">{c}</th>)}</tr></thead><tbody>{rows.map((r,i)=><tr key={i}>{r.map((v,j)=>j===0?<th key={j} scope="row">{fmt(v)}</th>:<td key={j}>{fmt(v)}</td>)}</tr>)}</tbody></table></div>;
}
export function V2StructuralDetail({kind,payload}:{kind:string;payload:unknown}){
 if(kind==='package_dependencies'){
  const r=structuralDetails.package_dependencies.safeParse(payload);
  if(r.success){const p=r.data;return <div className="stack">
   {p.package_dependency_omitted===null?<p>Package graph source unavailable; completeness unknown.</p>:<p>{p.package_dependencies.length} reported running packages · {p.package_dependency_omitted} omitted.</p>}
   {p.package_dependencies.length>0&&<Table caption="Reported running package dependencies" columns={['Package','Running dependencies','Resolved packages','Unresolved references','Limited']} rows={p.package_dependencies.map(x=>[x.package,x.running_dependencies.join(', ')||'None reported',x.resolved_package_count,x.unresolved_references,x.limited])}/>}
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
  if(r.success)return <div className="stack"><p>Router policy revision {r.data.revision}. Zero points means interval scheduling.</p><Table caption="Reported sampling and publication policy" columns={['Stream','Sample (s)','Publish (s)','Points per window']} rows={Object.entries(r.data.streams).map(([k,v])=>[k.replaceAll('_',' '),v.sample_ms/1000,v.publish_ms/1000,v.points])}/><Raw detail={payload}/></div>;
 }
 if(kind==='timezone'){
  const r=structuralDetails.timezone.safeParse(payload);
  if(r.success)return <p>Router timezone: {r.data.zone}. Billing calendar is independently configurable.</p>;
 }
 return <div className="stack"><p>Structured configuration view unavailable for this retained payload.</p><Raw detail={payload}/></div>;
}
export function V2CollectorDetail({stream,detail,labels={}}:{stream:string;detail:unknown;labels?:Record<string,string>}){
 if(detail===null||detail===undefined)return <p>No retained detail for this observation.</p>;
 if(typeof detail==='object'&&'collection_failure' in detail&&detail.collection_failure===true)return <p className="notice warn">{'reason' in detail&&detail.reason==='byte_budget'?'Collection exceeded its payload budget. No measurements were retained for this attempt.':'Collection failed. No measurements were reported for this attempt.'}</p>;
 if(stream==='structural'&&typeof detail==='object'&&'kind' in detail&&typeof detail.kind==='string'&&'payload' in detail)return <V2StructuralDetail kind={detail.kind} payload={detail.payload}/>;
 if(stream==='agent_health')return <V2Coverage detail={detail} labels={labels}/>;
 if((stream==='cpu'||stream==='memory')&&typeof detail==='object'&&'detail_omitted' in detail&&detail.detail_omitted==='byte_budget')return <p className="notice warn">Detailed measurements omitted by the payload budget. Core values are retained when available.</p>;
 if(stream==='cpu'){
  const r=coreDetails.cpu.safeParse(detail);
  if(r.success&&'cpu' in r.data){const c=r.data.cpu;return <div className="stack">
   <p>{Object.keys(c.cores).length} of {c.observed_cores} cores reported. Sampling window: {fmt(c.window_s)} seconds.</p>
   <Table caption="CPU utilization by core (%)" columns={['Core','Busy']} rows={Object.entries(c.cores)}/>
   <Table caption="Aggregate CPU time distribution (%)" columns={['Mode','Share']} rows={Object.entries(c.modes)}/>
   <Table caption="CPU scheduler counters (cumulative)" columns={['Counter','Value']} rows={Object.entries(c.scheduler)}/>
   <Raw detail={detail}/></div>;}
 }
 if(stream==='memory'){
  const r=coreDetails.memory.safeParse(detail);
  if(r.success){const m=r.data;return <div className="stack"><Table caption="Reported memory gauges (KiB)" columns={['Metric','Value']} rows={ [['Total',m.mem_total_kb],['Available',m.mem_available_kb],['Free',m.mem_free_kb],['Cached',m.cached_kb],['Slab',m.slab_kb],['Reclaimable slab',m.sreclaimable_kb],['Unreclaimable slab',m.sunreclaim_kb]]}/><p>These gauges overlap; do not add them to estimate total usage.</p><Raw detail={detail}/></div>;}
 }
 if(stream==='traffic'){
  const r=coreDetails.traffic.safeParse(detail);
  if(r.success){const t=r.data;return <div className="stack">
   {t.detail_omitted&&<p>Interface detail omitted by payload budget; accounting counters retained.</p>}
   {t.interfaces?.length?<Table caption="Interface counter observations (bytes)" columns={['Interface','Role','Rx total','Tx total','Rx Δ','Tx Δ','Elapsed (s)','Baseline reset']} rows={t.interfaces.map(x=>[x.name,x.role,x.rx_bytes,x.tx_bytes,x.rx_delta,x.tx_delta,x.elapsed_s,x.reset])}/>:<p>No interface detail reported.</p>}
   {t.uplinks&&<Table caption="Independent uplink interval bytes" columns={['Role','Ifindex','Rx bytes','Tx bytes']} rows={Object.entries(t.uplinks).map(([k,x])=>[k,x.ifindex,x.rx_bytes_delta,x.tx_bytes_delta])}/>}
   <p>{t.clock_proof?'Source reported clock evidence; calendar attribution is checked by the server.':'No interval clock evidence reported.'}</p><Raw detail={detail}/></div>;}
 }
 if(stream==='wifi'){
  const r=collectorDetails.wifi.safeParse(detail);
  if(r.success){
   const w=r.data.wifi;
   return <div className="stack">{!w.available?<p>Wi-Fi source unavailable.</p>:<>
    <Table caption="Wireless interfaces" columns={['Interface','Stations','Signal (dBm)','Frequency (MHz)','Channel busy (%)']} rows={w.radios.map(x=>[x.name,x.stations_available?x.stations:null,x.signal_avg_dbm,x.frequency,x.survey.interval_busy_pct])}/>
    {w.radios.map(x=><section className="stack" key={x.name}><strong>{x.name} clients</strong>{!x.stations_available?<p>Station enumeration unavailable.</p>:x.clients.length?<Table caption={x.name+' pseudonymous clients (reported subset)'} columns={['Client ID','Signal (dBm)','Rx (Mbps)','Tx (Mbps)']} rows={x.clients.map(c=>[c.client_id.slice(0,12),c.signal_dbm,c.rx_rate_mbps,c.tx_rate_mbps])}/>:<p>{x.stations===0?'No stations reported.':'No client detail reported.'}</p>}</section>)}
    {w.client_detail_omitted&&<p className="notice warn">Client detail omitted to fit the observation byte budget. Radio summaries and known station counts are retained.</p>}
    {w.interfaces_complete===false&&<p>Interface list was truncated.</p>}
   </>}<Raw detail={detail}/></div>;
  }
 }
 if(stream==='connectivity'){
  const r=collectorDetails.connectivity.safeParse(detail);
  if(r.success){
   const c=r.data.connectivity;
   return <div className="stack">{c.reason?<p>Optional probes disabled.</p>:<Table caption="Connectivity probes (not proof of internet availability)" columns={['Probe','Reachability','Latency (ms)','Loss (%)','Jitter (ms)']} rows={(['ipv4','ipv6','gateway','dns'] as const).map(k=>{const p=c[k];return [k,!p?.available?'Not reported':p.reachable?'Reachable':'Unreachable',p?.latency_ms,p?.loss_pct,p?.jitter_ms];})}/>}<Raw detail={detail}/></div>;
  }
 }
 if(stream==='process_cpu'){
  const r=collectorDetails.process_cpu.safeParse(detail);
  if(r.success){const c=r.data.process_cpu_coverage;return <div className="stack">
   {c&&<p>{c.status==='baseline_unavailable'?'Task CPU baseline unavailable.':c.status==='no_comparable_tasks'?'No comparable task identities in the interval.':c.active===0?'No positive CPU deltas among comparable tasks.':'Task CPU coverage is a measured subset.'} {c.matched} of {c.scanned} scanned tasks comparable; {c.active} active; {c.reported} ranked.{c.limited?' Scan limit reached.':''}</p>}
   {r.data.processes_cpu.length?<Table caption="Top reported tasks · share of total CPU capacity" columns={['Task','PID','CPU (%)']} rows={r.data.processes_cpu.map(x=>[x.name,x.pid,x.cpu_pct])}/>:!c&&<p>No ranked tasks reported; baseline or activity may be missing.</p>}<Raw detail={detail}/></div>;}
 }
 if(stream==='conntrack'){
  const r=collectorDetails.conntrack.safeParse(detail);
  if(r.success){const f=r.data.firewall;return <div className="stack"><Table caption="Connection tracking" columns={['Metric','Value']} rows={ [['Tracked connections',f.conntrack_count],['Capacity',f.conntrack_max],['Software offload',f.flow_offloading],['Hardware offload',f.flow_offloading_hw]]}/>{f.conntrack_count!==null&&f.conntrack_max!==null&&f.conntrack_max>0&&<p>{(100*f.conntrack_count/f.conntrack_max).toFixed(1)}% of reported capacity</p>}<Raw detail={detail}/></div>;}
 }
 if(stream==='filesystem'){
  const r=collectorDetails.filesystem.safeParse(detail);
  if(r.success)return <div className="stack"><Table caption="Reported filesystem allocation (KiB)" columns={['Volume','Total','Used','Available']} rows={(['overlay','tmp'] as const).map(k=>[k,r.data.storage[k]?.total_kb,r.data.storage[k]?.used_kb,r.data.storage[k]?.available_kb])}/><Raw detail={detail}/></div>;
 }
 if(stream==='sqm'){
  const r=collectorDetails.sqm.safeParse(detail);
  if(r.success)return <div className="stack">{r.data.qdiscs===null?<p>Queue measurements unavailable ({r.data.qdisc_status}).</p>:r.data.qdiscs.length===0?<p>No supported shapers reported.</p>:<Table caption="Kernel queue disciplines" columns={['Interface','Discipline','Rate (bit/s)','Rate mode','Backlog (B)','Drops','Peak tin delay (ms)']} rows={r.data.qdiscs.map(q=>[q.interface,q.kind,q.bandwidth_bps,q.rate_mode,q.backlog_bytes,q.drops,q.max_tin_peak_delay_ms])}/>}<Raw detail={detail}/></div>;
 }
 if(stream==='cake_tins'){
  const r=collectorDetails.cake_tins.safeParse(detail);
  if(r.success){const t=r.data.cake_tins;return <div className="stack">{!t?<p>CAKE tin detail unavailable.</p>:<>
   <p>{t.reported_count} of {t.queue_count} queues reported.</p>
   {t.queues.map((q,i)=><Table key={i} caption={q.interface+' CAKE '+q.handle} columns={['Tin','Bytes','Drops','ECN marks','Average delay (ms)','Peak delay (ms)']} rows={q.tins.map(t=>[t.name,t.bytes,t.drops,t.ecn_marks,t.avg_delay_ms,t.peak_delay_ms])}/>)}
  </>}<Raw detail={detail}/></div>;}
 }
 if(stream==='routing'){
  const r=collectorDetails.routing.safeParse(detail);
  if(r.success){const {routing_status:v,link_errors:l}=r.data;return <div className="stack"><p>{v.status==='observed'?v.rows.length+' of '+v.total_interfaces+' interface candidates reported.':'Routing query unavailable.'} Default route flags are not packet-routing decisions.</p>
   {v.rows.length>0&&<Table caption="Uplink and tunnel state" columns={['Interface','Protocol','Up','Default IPv4','Default IPv6','Recent peers','Handshake age (s)']} rows={v.rows.map(x=>[x.interface,x.protocol,x.up,x.default_ipv4,x.default_ipv6,x.peers_recent_handshake,x.youngest_handshake_age_s])}/>}
   {l?.rows?.length?<Table caption="Cumulative link error counters" columns={['Interface','Rx errors','Tx errors','Rx drops','Tx drops','Carrier','Speed (Mbps)']} rows={l.rows.map(x=>[x.interface,x.rx_errors,x.tx_errors,x.rx_dropped,x.tx_dropped,x.carrier,x.speed_mbps])}/>:<p>Link error detail not reported.</p>}<Raw detail={detail}/></div>;}
 }
 if(stream==='services'){
  const r=collectorDetails.services.safeParse(detail);
  if(r.success){const a=r.data.adguard_stats;return <div className="stack"><Table caption="Service checks" columns={['Service','Reported active']} rows={Object.entries(r.data.services)}/>
   <p>Firewall: {r.data.service_checks.firewall}. Adblock: {r.data.service_checks['adblock-fast']}.</p>
   {a&&<><p>AdGuard Home statistics: {a.status}</p>{a.status==='observed'&&<Table caption="Aggregate DNS statistics (requested one-hour window)" columns={['Metric','Value']} rows={ [['Queries',a.queries],['Blocked',a.blocked_filtering],['Blocked (%)',a.blocked_pct],['Processing (ms)',a.average_processing_ms]]}/>}</>}
   <Raw detail={detail}/></div>;}
 }
 if(stream==='process_memory'){
  const r=collectorDetails.process_memory.safeParse(detail);
  if(r.success){const a=r.data.process_accounting;return <div className="stack">{'reason' in a?<p>Process memory scan unavailable.</p>:<>
   <p>{a.scanned} of {a.observed} observed tasks scanned; PSS measured for {a.pss_measured}. RSS can double-count shared pages.</p>
   <Table caption="Reported process and service groups (KiB)" columns={['Group','Package','Tasks','PSS measured','RSS','PSS']} rows={r.data.process_groups.map(g=>[g.name,g.package,g.count,g.pss_count,g.rss_kb,g.pss_kb])}/>
   <p>Omitted group tasks: {fmt(r.data.process_group_omitted_count)}. Group totals include measured children even when member details are truncated.</p>
   {r.data.process_groups.filter(g=>g.members.length>0).map((g,i)=><details key={i}><summary>{g.name} reported members ({g.members.length}/{g.count})</summary><Table caption={g.name+' member memory (KiB)'} columns={['Task','PID','RSS','PSS','USS']} rows={g.members.map(m=>[m.name,m.pid,m.rss_kb,m.pss_kb,m.uss_kb])}/></details>)}
   <Table caption="Largest reported individual tasks (KiB)" columns={['Task','PID','RSS','PSS','USS','Swap']} rows={r.data.processes.map(m=>[m.name,m.pid,m.rss_kb,m.pss_kb,m.uss_kb,m.swap_kb])}/>
  </>}<Raw detail={detail}/></div>;}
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
    <Table caption="Per-CPU network processing" columns={['CPU','Processed Δ','Dropped Δ','Time squeeze Δ','RPS Δ','Backlog']} rows={t.cores.map(x=>[x.cpu,x.processed_delta,x.dropped_delta,x.time_squeeze_delta,x.received_rps_delta,x.backlog])}/>
    {t.softirq.length>0&&<Table caption="Network softirq interval counts" columns={['CPU','Rx Δ','Tx Δ']} rows={t.softirq.map(x=>[x.cpu,x.rx_delta,x.tx_delta])}/>}
   </>}<Raw detail={detail}/></div>;}
 }
 if(stream==='hardware'){
  const r=collectorDetails.hardware.safeParse(detail);
  if(r.success){const {hardware:h,steering:s,memory:m,conntrack_events:c,cpu_frequency:f}=r.data;return <div className="stack">
   {'irq_cpu_ids' in h?<><p>IRQ window: {fmt(h.irq_window_s)} seconds; {h.irq_omitted} omitted and {h.irq_invalid} invalid rows.</p>
    <Table caption="Network interrupt interval counts" columns={['IRQ','Action',...h.irq_cpu_ids.map(id=>'CPU '+id)]} rows={h.irq_rows.map(x=>[x.irq,x.action,...x.delta])}/></>:<p>IRQ source unavailable.</p>}
   {s&&!s.reason?<><p>{s.queue_files_reported} of {s.queue_files_seen} queue masks reported.</p>
    <Table caption="IRQ affinity (read-only)" columns={['IRQ','Configured CPUs','Effective CPUs']} rows={s.irqs.map(x=>[x.irq,x.smp_affinity_list,x.effective_affinity_list])}/>
    <Table caption="Packet steering masks" columns={['Interface','Queue','RPS mask','XPS mask']} rows={s.queues.map(x=>[x.interface,x.queue,x.rps_cpus,x.xps_cpus])}/>
   </>:<p>Steering detail not reported.</p>}
   {m&&<><Table caption="Memory accounting categories (KiB)" columns={['Category','Measured value']} rows={Object.entries(m.accounting_kb)}/>
    <p>Counter difference is an accounting residual, not a measured owner or a leak.</p>
    {m.slab?.length?<Table caption="Largest reported slab caches (bytes)" columns={['Cache','Allocated','Active objects']} rows={m.slab.map(x=>[x.name,x.allocated_bytes,x.active_object_bytes])}/>:null}
   </>}
   {f?.length?<Table caption="CPU frequency policies (kHz)" columns={['Policy','Current','Minimum','Maximum']} rows={f.map(x=>[x.policy,x.scaling_cur_freq,x.scaling_min_freq,x.scaling_max_freq])}/>:null}
   {c?.complete?<Table caption="Connection-tracking event counters (cumulative)" columns={['Counter','Value']} rows={Object.entries(c.counters)}/>:<p>Connection-tracking event counters not reported completely.</p>}
   {r.data.kernel_detail_omitted&&<p>Kernel detail omitted by payload budget.</p>}<Raw detail={detail}/></div>;}
 }
 return <div className="stack"><p className="small muted">Structured summary unavailable for this retained payload.</p><RawText detail={detail}/></div>;
}
