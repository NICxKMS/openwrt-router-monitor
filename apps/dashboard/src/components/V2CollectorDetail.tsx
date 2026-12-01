import {collectorDetails} from '@nicx/shared/v2/collector-detail';
import {V2Coverage} from './V2Coverage';

const fmt=(v:unknown)=>v===null||v===undefined?'Not reported':typeof v==='number'?v.toLocaleString(undefined,{maximumFractionDigits:2}):typeof v==='boolean'?v?'Yes':'No':String(v);
function Raw({detail}:{detail:unknown}){
 return <details><summary>Raw retained detail</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:'24rem',overflow:'auto'}}>{JSON.stringify(detail,null,2)}</pre></details>;
}
function Table({caption,columns,rows}:{caption:string;columns:string[];rows:unknown[][]}){
 return <div role="region" aria-label={caption+' table scroll area'} tabIndex={0} style={{overflowX:'auto'}}><table><caption>{caption}</caption><thead><tr>{columns.map(c=><th key={c} scope="col">{c}</th>)}</tr></thead><tbody>{rows.map((r,i)=><tr key={i}>{r.map((v,j)=>j===0?<th key={j} scope="row">{fmt(v)}</th>:<td key={j}>{fmt(v)}</td>)}</tr>)}</tbody></table></div>;
}
export function V2CollectorDetail({stream,detail,labels={}}:{stream:string;detail:unknown;labels?:Record<string,string>}){
 if(detail===null||detail===undefined)return <p>No retained detail for this observation.</p>;
 if(typeof detail==='object'&&'collection_failure' in detail&&detail.collection_failure===true)return <p className="notice warn">Collection failed. No measurements were reported for this attempt.</p>;
 if(stream==='agent_health')return <V2Coverage detail={detail} labels={labels}/>;
 if(stream==='wifi'){
  const r=collectorDetails.wifi.safeParse(detail);
  if(r.success){
   const w=r.data.wifi;
   return <div className="stack">{!w.available?<p>Wi-Fi source unavailable.</p>:<>
    <Table caption="Wireless interfaces" columns={['Interface','Stations','Signal (dBm)','Frequency (MHz)','Channel busy (%)']} rows={w.radios.map(x=>[x.name,x.stations_available?x.stations:null,x.signal_avg_dbm,x.frequency,x.survey.interval_busy_pct])}/>
    {w.radios.map(x=><section className="stack" key={x.name}><strong>{x.name} clients</strong>{!x.stations_available?<p>Station enumeration unavailable.</p>:x.clients.length?<Table caption="Pseudonymous clients (reported subset)" columns={['Client ID','Signal (dBm)','Rx (Mbps)','Tx (Mbps)']} rows={x.clients.map(c=>[c.client_id.slice(0,12),c.signal_dbm,c.rx_rate_mbps,c.tx_rate_mbps])}/>:<p>{x.stations===0?'No stations reported.':'No client detail reported.'}</p>}</section>)}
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
  if(r.success)return <div className="stack">{r.data.processes_cpu.length?<Table caption="Top reported tasks · share of total CPU capacity" columns={['Task','PID','CPU (%)']} rows={r.data.processes_cpu.map(x=>[x.name,x.pid,x.cpu_pct])}/>:<p>No ranked tasks reported; baseline or activity may be missing.</p>}<Raw detail={detail}/></div>;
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
 return <div className="stack"><p className="small muted">Structured summary unavailable for this retained payload.</p><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:'24rem',overflow:'auto'}}>{JSON.stringify(detail,null,2)}</pre></div>;
}
