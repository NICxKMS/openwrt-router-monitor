import {collectorDetails} from '@nicx/shared/v2/collector-detail';
import {V2Coverage} from './V2Coverage';

const fmt=(v:unknown)=>v===null||v===undefined?'Not reported':typeof v==='number'?v.toLocaleString(undefined,{maximumFractionDigits:2}):typeof v==='boolean'?v?'Yes':'No':String(v);
function Raw({detail}:{detail:unknown}){
 return <details><summary>Raw retained detail</summary><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:'24rem',overflow:'auto'}}>{JSON.stringify(detail,null,2)}</pre></details>;
}
function Table({caption,columns,rows}:{caption:string;columns:string[];rows:unknown[][]}){
 return <div style={{overflowX:'auto'}}><table><caption>{caption}</caption><thead><tr>{columns.map(c=><th key={c} scope="col">{c}</th>)}</tr></thead><tbody>{rows.map((r,i)=><tr key={i}>{r.map((v,j)=>j===0?<th key={j} scope="row">{fmt(v)}</th>:<td key={j}>{fmt(v)}</td>)}</tr>)}</tbody></table></div>;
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
 return <div className="stack"><p className="small muted">Structured summary unavailable for this retained payload.</p><pre style={{whiteSpace:'pre-wrap',overflowWrap:'anywhere',maxHeight:'24rem',overflow:'auto'}}>{JSON.stringify(detail,null,2)}</pre></div>;
}
