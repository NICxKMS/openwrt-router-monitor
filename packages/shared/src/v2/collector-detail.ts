import {z} from 'zod';
import {redact,sanitizeJson} from '../index';

// Fixed collector shapes: no arbitrary names, SSIDs, addresses, DNS
// targets, command lines or private application response bodies.
const n=z.number().finite().nonnegative();
const count=n.int().max(Number.MAX_SAFE_INTEGER);
const nullableCount=count.nullable();
const pct=n.max(100);
const signed=z.number().finite().min(-200).max(0);
const uint=z.string().regex(/^(0|[1-9][0-9]{0,19})$/).refine(v=>v.length<20||v<='18446744073709551615');
const iface=z.string().regex(/^[A-Za-z0-9_.:-]{1,15}$/).refine(v=>v!=='.'&&v!=='..'&&redact(v)===v);
const obj=<T extends z.ZodRawShape>(shape:T)=>z.object(shape).strict();
const client=obj({
 client_id:z.string().regex(/^[a-f0-9]{32}$/),signal_dbm:signed.optional(),
 rx_bytes:uint.optional(),tx_bytes:uint.optional(),tx_retries:uint.optional(),tx_failed:uint.optional(),
 rx_rate_mbps:n.optional(),tx_rate_mbps:n.optional(),connected_s:uint.optional(),
 rx_phy:z.string().max(128).optional(),tx_phy:z.string().max(128).optional(),interval_s:n.positive().optional(),
 rx_bytes_delta:uint.optional(),tx_bytes_delta:uint.optional(),tx_retries_delta:uint.optional(),tx_failed_delta:uint.optional(),
});
const radio=obj({
 name:iface,stations_available:z.boolean(),stations:count.optional(),signal_samples:count.optional(),
 frequency:count.optional(),width_mhz:count.optional(),signal_avg_dbm:signed.optional(),
 clients:z.array(client).max(24),survey:obj({active_ms:uint.optional(),busy_ms:uint.optional(),frequency:count.optional(),noise_dbm:signed.optional(),window_s:n.positive().optional(),interval_busy_pct:pct.optional()}),
});
const wifi=obj({wifi:obj({available:z.boolean(),radios:z.array(radio).max(4),interfaces_complete:z.boolean().optional(),country:z.string().regex(/^[A-Z]{2}$/).optional(),phy_detail_limit:count.optional(),phy_detail_reported:count.optional()}),wifi_uptime_s:n}).superRefine((v,c)=>{
 const w=v.wifi;
 if((!w.available&&w.radios.length>0)||w.radios.reduce((a,r)=>a+r.clients.length,0)>24||w.radios.some(r=>!r.stations_available&&(r.stations!==undefined||r.clients.length>0)||r.stations!==undefined&&r.clients.length>r.stations))
  c.addIssue({code:'custom',message:'Inconsistent Wi-Fi availability'});
});
const probe=obj({observation_uptime_s:n,available:z.boolean(),reachable:z.boolean().optional(),packets_sent:count.optional(),packets_received:count.optional(),loss_pct:pct.optional(),latency_ms:n.optional(),jitter_ms:n.optional(),reason:z.literal('probe_failed_or_incomplete').optional()}).superRefine((v,c)=>{
 if((!v.available&&[v.reachable,v.packets_sent,v.packets_received,v.loss_pct,v.latency_ms,v.jitter_ms].some(x=>x!==undefined))||(v.available&&v.reachable===undefined)||(v.packets_received!==undefined&&(v.packets_sent===undefined||v.packets_received>v.packets_sent)))
 c.addIssue({code:'custom',message:'Inconsistent probe availability'});
});
const connectivity=obj({connectivity:obj({ipv4:probe.optional(),ipv6:probe.optional(),gateway:probe.optional(),dns:probe.optional(),reason:z.literal('optional probes disabled').optional(),interpretation:z.literal('Reachability hints; ICMP may be filtered; DNS includes local caching; spread is max minus min of two successful replies.').optional()}),connectivity_uptime_s:n});
const process_cpu=obj({processes_cpu:z.array(obj({name:z.string().min(1).max(64),pid:count.positive(),cpu_pct:pct})).max(8),processes_uptime_s:n});
const conntrack=obj({firewall:obj({conntrack_count:nullableCount,conntrack_max:nullableCount,flow_offloading:z.boolean().nullable(),flow_offloading_hw:z.boolean().nullable()}),source_uptime_s:n});
const volume=obj({total_kb:count,used_kb:count,available_kb:count}).superRefine((v,c)=>{
 if(v.used_kb>v.total_kb||v.available_kb>v.total_kb)c.addIssue({code:'custom',message:'Invalid filesystem total'});
});
const filesystem=obj({storage:obj({overlay:volume.optional(),tmp:volume.optional()}),source_uptime_s:n});
// Rich projections emitted by the existing read-only OpenWrt collectors.
const handle=z.string().regex(/^[0-9a-fA-F]{1,8}:$/);
const logicalName=z.string().regex(/^[A-Za-z0-9_.:-]{1,32}$/).refine(v=>v!=='.'&&v!=='..'&&redact(v)===v);
const taskName=z.string().regex(/^[A-Za-z0-9_.:+@-]{1,80}$/).refine(v=>redact(v)===v);
const packageName=z.string().regex(/^[A-Za-z0-9_.:+@~-]{1,160}$/).refine(v=>redact(v)===v);
const counter=uint.nullable();
const qdisc=obj({
 kind:z.enum(['cake','fq_codel']),interface:logicalName,handle,attachment:z.enum(['root','parent','unknown']),
 bytes:uint,packets:uint,drops:counter,overlimits:counter,requeues:counter,backlog_bytes:counter,
 backlog_packets:counter,ecn_marks:counter,bandwidth_bps:nullableCount,
 rate_mode:z.enum(['unknown','limited','unlimited','kernel_autorate_ingress']),
 capacity_estimate_bps:nullableCount,max_tin_avg_delay_ms:n.nullable(),max_tin_peak_delay_ms:n.nullable(),
});
const sqm=obj({qdiscs:z.array(qdisc).max(12).nullable(),qdisc_status:z.enum(['unavailable','query_failed','observed','oversize']),qdisc_uptime_s:n}).superRefine((v,c)=>{
 if((v.qdisc_status==='observed')!==(v.qdiscs!==null))c.addIssue({code:'custom',message:'Inconsistent qdisc availability'});
});
const tin=obj({name:z.enum(['Bulk','Best Effort','Video','Voice','Tin 0','Tin 1','Tin 2','Tin 3','Tin 4','Tin 5','Tin 6','Tin 7']),packets:counter.optional(),bytes:counter.optional(),drops:counter.optional(),ecn_marks:counter.optional(),avg_delay_ms:n.nullable().optional(),peak_delay_ms:n.nullable().optional()});
const cake_tins=obj({cake_tins:obj({queues:z.array(obj({interface:iface,handle,tins:z.array(tin).min(1).max(8)})).max(4),queue_count:count,reported_count:count}).nullable(),cake_tins_uptime_s:n}).superRefine((v,c)=>{
 const t=v.cake_tins;if(t&&(t.reported_count!==t.queues.length||t.queue_count<t.reported_count))c.addIssue({code:'custom',message:'Inconsistent queue count'});
});
const routeRow=obj({interface:logicalName,protocol:z.enum(['static','dhcp','dhcpv6','pppoe','wireguard','wwan','qmi','mbim','ncm','3g','pptp','l2tp','6in4','6rd','dslite','none','other']),
 up:z.boolean().optional(),pending:z.boolean().optional(),available:z.boolean().optional(),uptime_s:count.optional(),device:iface.optional(),
 default_ipv4:z.boolean().optional(),default_ipv6:z.boolean().optional(),handshake_status:z.enum(['observed','unavailable','query_failed']).optional(),
 peers:count.optional(),peers_ever_handshaken:count.optional(),peers_never_handshaken:count.optional(),peers_recent_handshake:count.optional(),youngest_handshake_age_s:n.optional()});
const linkRow=obj({interface:iface,rx_errors:uint,rx_dropped:uint,rx_fifo:uint,tx_errors:uint,tx_dropped:uint,tx_fifo:uint,collisions:uint,tx_carrier_errors:uint,device_backed_ethernet:z.boolean().optional(),carrier:z.boolean().optional(),speed_mbps:count.positive().optional(),duplex:z.enum(['full','half']).optional()});
const routing=obj({routing_status:obj({status:z.enum(['observed','query_failed']),total_interfaces:count,rows:z.array(routeRow).max(12)}),routing_status_uptime_s:n,
 link_errors:obj({status:z.enum(['observed','query_failed']),total_interfaces:count.optional(),rows:z.array(linkRow).max(12).optional()}).optional(),link_errors_uptime_s:n.optional(),link_errors_omitted:z.literal('combined_byte_budget').optional()}).superRefine((v,c)=>{
 const r=v.routing_status,l=v.link_errors;
 if(r.rows.length>r.total_interfaces||(r.status!=='observed'&&(r.rows.length||r.total_interfaces))||(l?.rows&&l.rows.length>(l.total_interfaces??-1))||(l?.status==='query_failed'&&(l.rows!==undefined||l.total_interfaces!==undefined)))
 c.addIssue({code:'custom',message:'Inconsistent routing availability'});
});
const serviceFlag=z.boolean().nullable().optional();
const services=obj({services:obj({dnsmasq:serviceFlag,odhcpd:serviceFlag,sysntpd:serviceFlag,'https-dns-proxy':serviceFlag,adguardhome:serviceFlag,hostapd:serviceFlag,rpcd:serviceFlag,network:serviceFlag,uhttpd:serviceFlag,firewall:serviceFlag,'adblock-fast':serviceFlag}),
 service_checks:obj({firewall:z.enum(['nft_unavailable','nft_table_present','nft_query_unknown','nft_table_absent']),'adblock-fast':z.enum(['procd_status_unavailable','procd_status_success','procd_status_stopped','procd_status_failed','procd_status_transition'])}),
 source_uptime_s:n,adguard_stats:obj({status:z.enum(['disabled','invalid_configuration','query_failed','invalid_response','observed','authentication_required']),queries:count.optional(),blocked_filtering:count.optional(),requested_window_s:z.literal(3600).optional(),blocked_pct:pct.optional(),average_processing_ms:n.optional()}).optional(),adguard_stats_uptime_s:n.optional(),adguard_stats_omitted:z.literal('combined_byte_budget').optional()}).superRefine((v,c)=>{
 const a=v.adguard_stats;if(!a)return;
 if(a.status==='observed'?(a.queries===undefined||a.blocked_filtering===undefined||a.blocked_filtering>a.queries||a.requested_window_s!==3600):[a.queries,a.blocked_filtering,a.requested_window_s,a.blocked_pct,a.average_processing_ms].some(x=>x!==undefined))
 c.addIssue({code:'custom',message:'Inconsistent DNS statistics'});
});
const memberFields={pid:count.positive(),ppid:count,name:taskName,rss_kb:nullableCount,pss_kb:nullableCount,uss_kb:nullableCount};
const group=obj({name:taskName,kind:z.enum(['service','process']),package:packageName.nullable(),count,pss_count:count,rss_kb:count,pss_kb:nullableCount,members:z.array(obj(memberFields)).max(12)});
const procAccounting=z.union([obj({reason:z.literal('scan timed out or unavailable')}),obj({observed:count,scanned:count,pss_measured:count,omitted:count,rss_kb:count,measured_pss_kb:nullableCount})]);
const process_memory=obj({process_accounting:procAccounting,process_groups:z.array(group).max(32),process_group_omitted_count:count.optional(),process_group_omitted_rss_kb:count.optional(),process_group_omitted_pss_kb:nullableCount.optional(),processes:z.array(obj({...memberFields,pss_anon_kb:nullableCount,pss_file_kb:nullableCount,pss_shmem_kb:nullableCount,swap_pss_kb:nullableCount,private_hugetlb_kb:nullableCount,swap_kb:nullableCount})).max(8),processes_uptime_s:n}).superRefine((v,c)=>{
 const a=v.process_accounting;
 if(('reason' in a&&(v.process_groups.length||v.processes.length))||(!('reason' in a)&&(a.pss_measured>a.scanned||a.scanned>a.observed))||v.process_groups.some(g=>g.pss_count>g.count||g.members.length>g.count)||v.process_groups.reduce((sum,g)=>sum+g.members.length,0)>64)
 c.addIssue({code:'custom',message:'Inconsistent process accounting'});
});
export const collectorDetails={wifi,connectivity,process_cpu,conntrack,filesystem,sqm,cake_tins,routing,services,process_memory} as const;
export const collectionFailure=obj({collection_failure:z.literal(true)});
export function validateCollectorDetail(stream:string,status:string,detail:unknown):boolean{
 if(collectionFailure.safeParse(detail).success)return status==='unavailable';
 if(!Object.hasOwn(collectorDetails,stream))return true;
 const parsed=collectorDetails[stream as keyof typeof collectorDetails].safeParse(detail);
 if(!parsed.success)return false;
 // Status claims may be conservative (partial), but cannot turn known
 // unavailable sources into valid measurements or vice versa.
 if(stream==='wifi'){
  const w=wifi.parse(detail).wifi;
  return w.available?['valid','partial'].includes(status):status==='unavailable';
 }
 if(stream==='connectivity'){
  const c=connectivity.parse(detail).connectivity;
  const available=[c.ipv4,c.ipv6,c.gateway,c.dns].some(p=>p?.available);
  if(c.reason)return !available&&status==='skipped';
  return available?['valid','partial'].includes(status):status==='unavailable';
 }
 if(stream==='conntrack'){
  const f=conntrack.parse(detail).firewall;
  const present=f.conntrack_count!==null||f.conntrack_max!==null;
  return status==='valid'?f.conntrack_count!==null&&f.conntrack_max!==null&&f.conntrack_max>0:status==='partial'?present:status==='unavailable'&&!present;
 }
 if(stream==='filesystem'){
  const v=filesystem.parse(detail).storage;
  return status==='valid'?!!v.overlay&&!!v.tmp:status==='partial'?!!v.overlay||!!v.tmp:status==='unavailable'&&!v.overlay&&!v.tmp;
 }
 if(stream==='sqm')return sqm.parse(detail).qdiscs===null?status==='unavailable':status==='partial';
 if(stream==='cake_tins')return cake_tins.parse(detail).cake_tins===null?status==='unavailable':status==='partial';
 if(stream==='process_memory')return 'reason' in process_memory.parse(detail).process_accounting?status==='unavailable':status==='partial';
 if(stream==='routing'||stream==='services')return status==='partial';
 return ['valid','partial'].includes(status);
}

// Avoid changing typed event timestamps or numeric strings. Generic
// collector/diagnostic dictionaries may contain sensitive dynamic keys;
// drop those keys rather than replacing them with a colliding key.
function cleanKeys(value:unknown):unknown {
 if(Array.isArray(value))return value.map(cleanKeys);
 if(value&&typeof value==='object')return Object.fromEntries(Object.entries(value).filter(([k])=>redact(k)===k&&!/password|passwd|secret|token|api[_-]?key|private[_-]?key|preshared[_-]?key|authorization/i.test(k)).map(([k,v])=>[k,cleanKeys(v)]));
 return value;
}
export function sanitizeCollectorDetail(stream:string,detail:Record<string,unknown>):Record<string,unknown>{
 if(stream==='logs'||stream==='critical'){
  // The wire schema has already validated the exact event shape.
  return {...detail,service:redact(String(detail.service)),message:redact(String(detail.message))};
 }
 // Clock proofs and strict numeric/UUID metadata must survive redaction.
 const cleaned=sanitizeJson(cleanKeys(detail)) as Record<string,unknown>;
 if(stream==='traffic'&&Object.hasOwn(detail,'clock_proof'))cleaned.clock_proof=detail.clock_proof;
 return cleaned;
}
