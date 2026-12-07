import {z} from 'zod';
import {redact,sensitiveDetailKey} from '../index';
import type {PackageInventorySnapshot} from './diagnostics';
import {uplinkScopeIdSchema,uplinkScopeIdsSchema,maxConcurrentUplinks} from './billing';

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
const phy=z.string().regex(/^(?:HT|VHT|HE|EHT)\/MCS(?:[0-9]|[1-6][0-9]|7[0-6])(?:\/NSS(?:[1-9]|1[0-6]))?(?:\/(?:5|10|20|40|80|160|320|80\+80)MHz)?(?:\/(?:GI[012]|short-GI))?$/);
const client=obj({
 client_id:z.string().regex(/^[a-f0-9]{32}$/),signal_dbm:signed.optional(),
 rx_bytes:uint.optional(),tx_bytes:uint.optional(),tx_retries:uint.optional(),tx_failed:uint.optional(),
 rx_rate_mbps:n.max(100000).optional(),tx_rate_mbps:n.max(100000).optional(),connected_s:uint.refine(v=>v.length<10||(v.length===10&&v<="4294967295")).optional(),
 rx_phy:phy.optional(),tx_phy:phy.optional(),interval_s:n.positive().max(1800).optional(),
 rx_bytes_delta:uint.optional(),tx_bytes_delta:uint.optional(),tx_retries_delta:uint.optional(),tx_failed_delta:uint.optional(),
}).superRefine((v,c)=>{
 const pairs=[[v.rx_bytes,v.rx_bytes_delta],[v.tx_bytes,v.tx_bytes_delta],[v.tx_retries,v.tx_retries_delta],[v.tx_failed,v.tx_failed_delta]];
 const hasDelta=pairs.some(([,delta])=>delta!==undefined);
 if(hasDelta!==(v.interval_s!==undefined)||pairs.some(([total,delta])=>delta!==undefined&&(total===undefined||!uint.safeParse(total).success||!uint.safeParse(delta).success||BigInt(delta)>BigInt(total))))
  c.addIssue({code:'custom',message:'Inconsistent Wi-Fi counter interval'});
});
const radio=obj({
 name:iface,stations_available:z.boolean(),stations:count.optional(),signal_samples:count.optional(),clients_complete:z.boolean().optional(),
 frequency:count.optional(),width_mhz:count.optional(),signal_avg_dbm:signed.optional(),
 clients:z.array(client).max(24),survey:obj({active_ms:uint.optional(),busy_ms:uint.optional(),frequency:count.optional(),noise_dbm:signed.optional(),window_s:n.positive().max(1800).optional(),interval_busy_pct:pct.optional()}).superRefine((v,c)=>{if((v.window_s===undefined)!==(v.interval_busy_pct===undefined))c.addIssue({code:"custom",message:"Incomplete survey interval"});}),
});
const wifi=obj({wifi:obj({available:z.boolean(),radios:z.array(radio).max(4),interfaces_complete:z.boolean().optional(),country:z.string().regex(/^[A-Z]{2}$/).optional(),phy_detail_limit:count.max(8).optional(),phy_detail_reported:count.max(8).optional(),client_detail_omitted:z.literal('byte_budget').optional()}),wifi_uptime_s:n}).superRefine((v,c)=>{
 const w=v.wifi,phy=w.radios.reduce((sum,r)=>sum+r.clients.filter(c=>c.rx_phy!==undefined||c.tx_phy!==undefined).length,0);
 if((w.phy_detail_reported!==undefined&&w.phy_detail_reported!==phy)||(w.phy_detail_limit!==undefined&&phy>w.phy_detail_limit)||(w.client_detail_omitted&&(w.phy_detail_reported!==0||w.radios.some(r=>r.clients.length>0)))||(!w.available&&w.radios.length>0)||w.radios.reduce((a,r)=>a+r.clients.length,0)>24||new Set(w.radios.map(r=>r.name)).size!==w.radios.length||w.radios.some(r=>
  !r.stations_available&&(r.stations!==undefined||r.signal_samples!==undefined||r.signal_avg_dbm!==undefined||r.clients.length>0)||
  r.stations!==undefined&&(r.clients.length>r.stations||(r.signal_samples??0)>r.stations)||
  r.clients_complete!==undefined&&(!r.stations_available||r.stations===undefined||r.clients_complete!==(r.clients.length===r.stations))||
  r.signal_samples===0&&r.signal_avg_dbm!==undefined||
  new Set(r.clients.map(client=>client.client_id)).size!==r.clients.length))
  c.addIssue({code:'custom',message:'Inconsistent Wi-Fi availability'});
});
const probe=obj({observation_uptime_s:n,available:z.boolean(),reachable:z.boolean().optional(),packets_sent:count.optional(),packets_received:count.optional(),loss_pct:pct.optional(),latency_ms:n.optional(),jitter_ms:n.optional(),reason:z.literal('probe_failed_or_incomplete').optional()}).superRefine((v,c)=>{
 if((!v.available&&[v.reachable,v.packets_sent,v.packets_received,v.loss_pct,v.latency_ms,v.jitter_ms].some(x=>x!==undefined))||(v.available&&(v.reachable===undefined||v.reason!==undefined))||(v.packets_received!==undefined&&(v.packets_sent===undefined||v.packets_received>v.packets_sent)))
 c.addIssue({code:'custom',message:'Inconsistent probe availability'});
});
const connectivity=obj({connectivity:obj({ipv4:probe.optional(),ipv6:probe.optional(),gateway:probe.optional(),dns:probe.optional(),reason:z.literal('optional probes disabled').optional(),interpretation:z.literal('Reachability hints; ICMP may be filtered; DNS includes local caching; spread is max minus min of two successful replies.').optional()}),connectivity_uptime_s:n});
const process_cpu=obj({processes_cpu:z.array(obj({name:z.string().regex(/^[A-Za-z0-9_.:\/-]{1,64}$/),pid:count.positive(),cpu_pct:pct})).max(8),processes_uptime_s:n,process_cpu_coverage:obj({
 status:z.enum(['baseline_unavailable','no_comparable_tasks','observed']),scanned:count.max(512),matched:count.max(512),active:count.max(512),reported:count.max(8),limited:z.boolean(),
}).optional()}).superRefine((v,c)=>{
 const p=v.process_cpu_coverage;
 if(new Set(v.processes_cpu.map(row=>row.pid)).size!==v.processes_cpu.length||p&&(p.matched>p.scanned||p.active>p.matched||p.reported!==Math.min(8,p.active)||p.reported!==v.processes_cpu.length||(p.status==='observed')!==(p.matched>0)))
  c.addIssue({code:'custom',message:'Inconsistent task CPU coverage'});
});
const conntrack=obj({firewall:obj({conntrack_count:nullableCount,conntrack_max:nullableCount,flow_offloading:z.boolean().nullable(),flow_offloading_hw:z.boolean().nullable()}),source_uptime_s:n});
const volume=obj({total_kb:count,used_kb:count,available_kb:count}).superRefine((v,c)=>{
 if(v.used_kb>v.total_kb||v.available_kb>v.total_kb)c.addIssue({code:'custom',message:'Invalid filesystem total'});
});
const filesystem=obj({storage:obj({overlay:volume.optional(),tmp:volume.optional()}),source_uptime_s:n});
// Rich projections emitted by the existing read-only OpenWrt collectors.
const handle=z.string().regex(/^[0-9a-fA-F]{1,8}:$/);
const logicalName=z.string().regex(/^[A-Za-z0-9_.:-]{1,32}$/).refine(v=>v!=='.'&&v!=='..'&&redact(v)===v);
const taskName=z.string().regex(/^[A-Za-z0-9_.:+@-]{1,80}$/).refine(v=>redact(v)===v);
// The typed APK identifier may contain a numeric dotted version which
// resembles an IPv4 address. Keep the generic address redactor strict;
// permit only an unredacted package-name prefix and a numeric APK version
// with an explicit release suffix in these exact metadata fields.
const packageName=z.string().regex(/^[A-Za-z0-9_.:+@~-]{1,160}$/).refine(v=>{
 if(redact(v)===v)return true;
 const match=/^([A-Za-z0-9][A-Za-z0-9_.+-]*)-([0-9]+(?:\.[0-9]+){3,}(?:[a-z])?(?:_(?:alpha|beta|pre|rc|cvs|svn|git|hg|p)[0-9]*)*(?:~[a-fA-F0-9]+)?-r[0-9]+)$/.exec(v);
 return !!match&&redact(match[1])===match[1]&&redact(v,false)===v;
});
const counter=uint.nullable();
const qdisc=obj({
 kind:z.enum(['cake','fq_codel']),interface:logicalName,handle,attachment:z.enum(['root','parent','unknown']),
 bytes:uint,packets:uint,drops:counter,overlimits:counter,requeues:counter,backlog_bytes:counter,
 backlog_packets:counter,ecn_marks:counter,bandwidth_bps:nullableCount,
 rate_mode:z.enum(['unknown','limited','unlimited','kernel_autorate_ingress']),
 capacity_estimate_bps:nullableCount,max_tin_avg_delay_ms:n.nullable(),max_tin_peak_delay_ms:n.nullable(),
});
const sqm=obj({qdiscs:z.array(qdisc).max(12).nullable(),qdisc_status:z.enum(['unavailable','query_failed','observed','oversize']),qdisc_uptime_s:n,qdisc_incomplete:z.boolean().optional()}).superRefine((v,c)=>{
 if((v.qdisc_status==='observed')!==(v.qdiscs!==null))c.addIssue({code:'custom',message:'Inconsistent qdisc availability'});
});
const tin=obj({name:z.enum(['Bulk','Best Effort','Video','Voice','Tin 0','Tin 1','Tin 2','Tin 3','Tin 4','Tin 5','Tin 6','Tin 7']),packets:counter.optional(),bytes:counter.optional(),drops:counter.optional(),ecn_marks:counter.optional(),avg_delay_ms:n.nullable().optional(),peak_delay_ms:n.nullable().optional()});
const cake_tins=obj({cake_tins:obj({queues:z.array(obj({interface:iface,handle,tins:z.array(tin).min(1).max(8)})).max(4),queue_count:count,reported_count:count}).nullable(),cake_tins_uptime_s:n}).superRefine((v,c)=>{
 const t=v.cake_tins;if(t&&(t.reported_count!==t.queues.length||t.queue_count<t.reported_count||t.queues.some(q=>new Set(q.tins.map(t=>t.name)).size!==q.tins.length)))c.addIssue({code:'custom',message:'Inconsistent queue count'});
});
const routeRow=obj({interface:logicalName,protocol:z.enum(['static','dhcp','dhcpv6','pppoe','wireguard','wwan','qmi','mbim','ncm','3g','pptp','l2tp','6in4','6rd','dslite','none','other']),
 up:z.boolean().optional(),pending:z.boolean().optional(),available:z.boolean().optional(),uptime_s:count.optional(),device:iface.optional(),
 default_ipv4:z.boolean().optional(),default_ipv6:z.boolean().optional(),handshake_status:z.enum(['observed','unavailable','query_failed']).optional(),
 peers:count.max(256).optional(),peers_ever_handshaken:count.max(256).optional(),peers_never_handshaken:count.max(256).optional(),peers_recent_handshake:count.max(256).optional(),youngest_handshake_age_s:n.optional()}).superRefine((v,c)=>{
 const fields=[v.peers,v.peers_ever_handshaken,v.peers_never_handshaken,v.peers_recent_handshake,v.youngest_handshake_age_s];
 const hasStats=fields.some(x=>x!==undefined);
 if((v.protocol!=='wireguard'&&(v.handshake_status!==undefined||hasStats))||
  (v.handshake_status!=='observed'&&hasStats)||
  (v.handshake_status==='observed'&&(v.peers===undefined||v.peers_ever_handshaken===undefined||v.peers_never_handshaken===undefined||
   v.peers_ever_handshaken+v.peers_never_handshaken!==v.peers||(v.peers_recent_handshake??0)>v.peers_ever_handshaken||
   (v.peers_ever_handshaken===0&&v.youngest_handshake_age_s!==undefined))))
  c.addIssue({code:'custom',message:'Inconsistent WireGuard peer counts'});
});
const linkRow=obj({interface:iface,rx_errors:uint,rx_dropped:uint,rx_fifo:uint,tx_errors:uint,tx_dropped:uint,tx_fifo:uint,collisions:uint,tx_carrier_errors:uint,device_backed_ethernet:z.boolean().optional(),carrier:z.boolean().optional(),speed_mbps:count.positive().optional(),duplex:z.enum(['full','half']).optional()});
const routing=obj({routing_status:obj({status:z.enum(['observed','query_failed']),total_interfaces:count,rows:z.array(routeRow).max(12)}),routing_status_uptime_s:n,
 link_errors:obj({status:z.enum(['observed','query_failed']),total_interfaces:count.optional(),rows:z.array(linkRow).max(12).optional()}).optional(),link_errors_uptime_s:n.optional(),link_errors_omitted:z.literal('combined_byte_budget').optional()}).superRefine((v,c)=>{
 const r=v.routing_status,l=v.link_errors;
 if(r.rows.length>r.total_interfaces||(r.status!=='observed'&&(r.rows.length||r.total_interfaces))||(l?.rows&&l.rows.length>(l.total_interfaces??-1))||(l?.status==='query_failed'&&(l.rows!==undefined||l.total_interfaces!==undefined)))
 c.addIssue({code:'custom',message:'Inconsistent routing availability'});
});
const serviceFlag=z.boolean().nullable().optional();
const autorateRate=obj({min_kbps:count.positive().max(1000000000),base_kbps:count.positive().max(1000000000),max_kbps:count.positive().max(1000000000)}).refine(v=>v.min_kbps<=v.base_kbps&&v.base_kbps<=v.max_kbps);
const autorateConfig=z.union([obj({status:z.literal('observed'),download:autorateRate,upload:autorateRate}),obj({status:z.enum(['unavailable','unsupported'])})]);
const autorateSummaryDirection=obj({achieved_kbps:count.max(1000000000),controller_rate_kbps:count.positive().max(1000000000),delay_count:count.max(1000000),average_owd_delta_us:z.number().int().min(-200000000).max(200000000)});
const autorateSummary=z.union([obj({status:z.literal('observed'),record_age_s:count.max(120),download:autorateSummaryDirection,upload:autorateSummaryDirection}),obj({status:z.enum(['unavailable','no_recent_record','stale'])})]);
const autorateChanges=z.union([obj({status:z.literal('observed'),record_age_s:count.max(120),tail_attempts:count.positive().max(1170),last_requested_kbps:count.positive().max(1000000000)}),obj({status:z.enum(['unavailable','no_recent_record','stale'])})]);
const dnsSample=z.union([obj({status:z.literal('unavailable')}),obj({status:z.literal('observed'),records:count.max(16),responses:obj({noerror:count.max(16),nxdomain:count.max(16),servfail:count.max(16),refused:count.max(16),other:count.max(16),unknown:count.max(16)}),cache_known:count.max(16),cache_hits:count.max(16),latency_known:count.max(16),average_processing_ms:n.max(3600000).optional()}).refine(v=>Object.values(v.responses).reduce((a,b)=>a+b,0)===v.records&&v.cache_known<=v.records&&v.cache_hits<=v.cache_known&&v.latency_known<=v.records&&(v.latency_known>0)===(v.average_processing_ms!==undefined))]);
const services=obj({services:obj({dnsmasq:serviceFlag,odhcpd:serviceFlag,sysntpd:serviceFlag,'https-dns-proxy':serviceFlag,adguardhome:serviceFlag,hostapd:serviceFlag,rpcd:serviceFlag,network:serviceFlag,uhttpd:serviceFlag,firewall:serviceFlag,'adblock-fast':serviceFlag,'cake-autorate':serviceFlag}),
 service_checks:obj({firewall:z.enum(['nft_unavailable','nft_table_present','nft_query_unknown','nft_table_absent']),'adblock-fast':z.enum(['procd_status_unavailable','procd_status_success','procd_status_stopped','procd_status_failed','procd_status_transition'])}),
 source_uptime_s:n,cake_autorate_config:autorateConfig.optional(),cake_autorate_summary:autorateSummary.optional(),cake_autorate_changes:autorateChanges.optional(),adguard_stats:obj({status:z.enum(['disabled','invalid_configuration','query_failed','invalid_response','observed','authentication_required']),queries:count.optional(),blocked_filtering:count.optional(),requested_window_s:z.literal(3600).optional(),blocked_pct:pct.optional(),average_processing_ms:n.max(3600000).optional(),protection:obj({safe_browsing:count.optional(),safe_search:count.optional(),parental:count.optional()}).refine(v=>Object.keys(v).length>0).optional(),query_log_enabled:z.boolean().nullable().optional(),query_log_sample:dnsSample.optional()}).optional(),adguard_stats_uptime_s:n.optional(),adguard_stats_omitted:z.literal('combined_byte_budget').optional()}).superRefine((v,c)=>{
 if((v.cake_autorate_summary?.status==='observed'||v.cake_autorate_changes?.status==='observed')&&v.services['cake-autorate']!==true)c.addIssue({code:'custom',message:'Controller summary requires running service evidence'});
 // Native C wire emits this omission marker only if it cannot include any DNS
 // aggregate. Never accept an HTTP200 row that claims both measured and omitted.
 if(v.adguard_stats_omitted&&(v.adguard_stats!==undefined||v.adguard_stats_uptime_s!==undefined))c.addIssue({code:'custom',message:'DNS statistics cannot be both omitted and reported'});
 // Production C emits an aggregate and its source uptime as one observation.
 // Neither is a valid stand-alone source for an authenticated HTTP200 detail.
 if((v.adguard_stats===undefined)!==(v.adguard_stats_uptime_s===undefined))c.addIssue({code:'custom',message:'DNS aggregate requires matching source uptime'});
 const a=v.adguard_stats;if(!a)return;
 if(a.status==='observed'?(a.queries===undefined||a.blocked_filtering===undefined||a.blocked_filtering>a.queries||a.requested_window_s!==3600):[a.queries,a.blocked_filtering,a.requested_window_s,a.blocked_pct,a.average_processing_ms,a.protection,a.query_log_enabled,a.query_log_sample].some(x=>x!==undefined))
 c.addIssue({code:'custom',message:'Inconsistent DNS statistics'});
 if(a.query_log_sample&&a.query_log_enabled!==true)c.addIssue({code:'custom',message:'Query sample requires enabled query logging'});
 if(a.protection&&Object.values(a.protection).some(n=>n!==undefined&&n>(a.queries??-1)))c.addIssue({code:'custom',message:'Invalid protection counts'});
 if(a.queries===0&&(a.blocked_pct!==undefined||a.average_processing_ms!==undefined))c.addIssue({code:'custom',message:'No requests for percentage/latency'});
 if(a.blocked_pct!==undefined&&a.queries&&a.blocked_filtering!==undefined&&Math.abs(a.blocked_pct-100*a.blocked_filtering/a.queries)>0.001)c.addIssue({code:'custom',message:'Inconsistent blocked percentage'});

});
const memberFields={pid:count.positive(),ppid:count,name:taskName,rss_kb:nullableCount,pss_kb:nullableCount,uss_kb:nullableCount};
const group=obj({name:taskName,kind:z.enum(['service','process']),package:packageName.nullable(),count,pss_count:count,rss_kb:count,pss_kb:nullableCount,members:z.array(obj(memberFields)).max(12)});
const procAccounting=z.union([obj({reason:z.literal('scan timed out or unavailable')}),obj({observed:count,scanned:count,pss_measured:count,omitted:count,rss_kb:count,measured_pss_kb:nullableCount})]);
const serviceResourceRow=obj({name:z.string().regex(/^[A-Za-z0-9_.+@-]{1,80}$/).refine(v=>v!=='.'&&v!=='..'&&redact(v)===v),usage_usec:nullableCount,user_usec:nullableCount,system_usec:nullableCount,memory_bytes:nullableCount,peak_bytes:nullableCount,swap_bytes:nullableCount,anon_bytes:nullableCount,file_bytes:nullableCount,kernel_bytes:nullableCount,slab_bytes:nullableCount,oom:nullableCount,oom_kill:nullableCount,memory_state:z.enum(['unavailable','inactive','partial','active']),verified_instances:count.min(1).max(96),memory_instances:count.max(96),window_s:n.positive().nullable(),core_equivalent_pct:n.max(6400).nullable(),cpu_pct:pct.nullable()}).superRefine((v,c)=>{
 if(v.memory_instances>v.verified_instances||(['active','partial'].includes(v.memory_state)!==(v.memory_bytes!==null))||((v.window_s===null)!==(v.cpu_pct===null))||((v.window_s===null)!==(v.core_equivalent_pct===null)))c.addIssue({code:'custom',message:'Inconsistent cgroup measurement'});
});
const serviceResources=obj({scope:z.literal('procd_parent'),online_cores:count.max(64),discovered_services:count.max(96),reported_services:count.max(24),omitted_or_unverified:count.max(96),mapping_limit_reached:z.boolean(),agent_membership_verified:z.boolean(),rows:z.array(serviceResourceRow).max(24)}).superRefine((v,c)=>{
 if(v.reported_services!==v.rows.length||v.reported_services+v.omitted_or_unverified!==v.discovered_services||new Set(v.rows.map(r=>r.name)).size!==v.rows.length||(v.agent_membership_verified&&!v.rows.some(r=>r.name==='nicx-telemetry')))c.addIssue({code:'custom',message:'Inconsistent cgroup coverage'});
 for(const [i,r] of v.rows.entries()){
  if(r.cpu_pct===null||r.core_equivalent_pct===null)continue;
  // Both rates are rounded independently to three decimal places.
  const tolerance=0.0005*(v.online_cores+1)+1e-9;
  if(v.online_cores===0||Math.abs(r.core_equivalent_pct-r.cpu_pct*v.online_cores)>tolerance)
   c.addIssue({code:'custom',path:['rows',i,'cpu_pct'],message:'Inconsistent cgroup CPU rate and topology'});
 }
});
const process_memory=obj({process_accounting:procAccounting,process_groups:z.array(group).max(32),process_group_omitted_count:count.optional(),process_group_omitted_rss_kb:count.optional(),process_group_omitted_pss_kb:nullableCount.optional(),processes:z.array(obj({...memberFields,pss_anon_kb:nullableCount,pss_file_kb:nullableCount,pss_shmem_kb:nullableCount,swap_pss_kb:nullableCount,private_hugetlb_kb:nullableCount,swap_kb:nullableCount})).max(8),processes_uptime_s:n,service_resources:serviceResources.optional(),service_resources_uptime_s:n.optional(),service_resources_omitted:z.literal('combined_byte_budget').optional()}).superRefine((v,c)=>{
 const a=v.process_accounting;
 if(('reason' in a&&(v.process_groups.length||v.processes.length))||(!('reason' in a)&&(a.pss_measured>a.scanned||a.scanned+a.omitted!==a.observed||(a.pss_measured===0)!==(a.measured_pss_kb===null)))||
 v.process_groups.some(g=>g.pss_count>g.count||g.members.length>g.count||(g.pss_count===0)!==(g.pss_kb===null)||new Set(g.members.map(m=>m.pid)).size!==g.members.length)||
 new Set(v.processes.map(p=>p.pid)).size!==v.processes.length||v.process_groups.reduce((sum,g)=>sum+g.members.length,0)>64)
 c.addIssue({code:'custom',message:'Inconsistent process accounting'});
});
const vmName=z.enum(['pgmajfault','pgfault','pswpin','pswpout','oom_kill','pgscan_kswapd','pgsteal_kswapd','pgscan_direct','pgsteal_direct','pgscan_proactive','pgsteal_proactive','compact_stall','compact_fail','compact_success','workingset_refault_anon','workingset_refault_file','allocstall_dma','allocstall_dma32','allocstall_normal','allocstall_movable','allocstall_highmem','allocstall_device']);
const signedCount=z.number().int().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER);
const zramName=z.string().regex(/^zram[0-9]{1,6}$/);
const zramBase={name:zramName,original_bytes:count,compressed_bytes:count,allocated_bytes:count};
const memActivity=obj({uptime_s:n,window_s:n.positive().nullable(),detail_omitted:z.literal('combined_byte_budget').optional(),vm:z.array(obj({name:vmName,total:count,delta:nullableCount,per_s:n.nullable()})).max(22),
 slab:obj({total_kb:nullableCount,reclaimable_kb:nullableCount,unreclaimable_kb:nullableCount,reclaimable_delta_kb:signedCount.nullable(),unreclaimable_delta_kb:signedCount.nullable()}),
 swap:obj({total_kb:nullableCount,free_kb:nullableCount}),
 psi:z.array(obj({resource:z.enum(['cpu','memory','io']),scope:z.enum(['some','full']),avg10:pct.nullable(),avg60:pct.nullable(),avg300:pct.nullable(),total_usec:nullableCount,delta_usec:nullableCount,interval_pct:pct.nullable()}).superRefine((v,c)=>{
  // Independent valid PSI averages must survive an absent cumulative total.
  // No total means no delta/interval, and a wholly empty row is not evidence.
  if(v.total_usec===null&&(v.delta_usec!==null||v.interval_pct!==null||
     [v.avg10,v.avg60,v.avg300].every(x=>x===null)))
   c.addIssue({code:'custom',message:'Incomplete PSI source cannot claim an interval or empty row'});
 })).max(5),
 zram:z.array(obj({...zramBase,limit_bytes:nullableCount,peak_bytes:nullableCount,same_pages:nullableCount,pages_compacted:nullableCount,huge_pages:nullableCount,huge_pages_since:nullableCount,compression_ratio:n.nullable(),effective_ratio:n.nullable(),failed_reads:nullableCount.optional(),failed_writes:nullableCount.optional(),invalid_io:nullableCount.optional(),notify_free:nullableCount.optional()})).max(4),
}).superRefine((v,c)=>{
 if((v.detail_omitted&&(v.vm.length!==0||v.zram.length!==0))||new Set(v.vm.map(x=>x.name)).size!==v.vm.length||new Set(v.psi.map(x=>x.resource+':'+x.scope)).size!==v.psi.length||v.psi.some(x=>x.resource==='cpu'&&x.scope==='full')||new Set(v.zram.map(x=>x.name)).size!==v.zram.length||
 (v.window_s===null&&(v.vm.some(x=>x.delta!==null||x.per_s!==null)||v.psi.some(x=>x.delta_usec!==null||x.interval_pct!==null)||v.slab.reclaimable_delta_kb!==null||v.slab.unreclaimable_delta_kb!==null)))
 c.addIssue({code:'custom',message:'Inconsistent memory activity baseline'});
});
const missingMemory=obj({uptime_s:n,window_s:z.null(),reason:z.literal('unavailable_or_timeout')});
const cpuId=count.max(4095),u32=count.max(4294967295),delta32=u32.nullable();
const softnetData=obj({uptime_s:n,window_s:n.positive().max(1800).nullable(),cores:z.array(obj({cpu:cpuId,processed_delta:delta32,dropped_delta:delta32,time_squeeze_delta:delta32,received_rps_delta:delta32,flow_limit_delta:delta32,backlog:u32,input_queue:u32,process_queue:u32})).max(16),invalid_rows:count,omitted_rows:count,softirq:z.array(obj({cpu:cpuId,rx_delta:delta32,tx_delta:delta32})).max(16)}).superRefine((v,c)=>{
 const ids=new Set(v.cores.map(x=>x.cpu));
 if(ids.size!==v.cores.length||new Set(v.softirq.map(x=>x.cpu)).size!==v.softirq.length||v.softirq.some(x=>!ids.has(x.cpu))||(v.window_s===null&&(v.cores.some(x=>[x.processed_delta,x.dropped_delta,x.time_squeeze_delta,x.received_rps_delta,x.flow_limit_delta].some(y=>y!==null))||v.softirq.some(x=>x.rx_delta!==null||x.tx_delta!==null))))
 c.addIssue({code:'custom',message:'Inconsistent softnet baseline'});
});
const missingSoftnet=obj({uptime_s:n,window_s:z.null(),cores:z.array(z.never()).max(0),reason:z.literal('unavailable_or_timeout')});
const pressure=obj({memory_activity:z.union([memActivity,missingMemory]),softnet:z.union([softnetData,missingSoftnet]).optional(),softnet_omitted:z.literal('combined_byte_budget').optional(),source_uptime_s:n}).superRefine((v,c)=>{
 if(!!v.softnet===!!v.softnet_omitted)c.addIssue({code:'custom',message:'Expected softnet data or omission'});
});
const irqRow=obj({irq:count.max(999999999),action:z.string().max(128).regex(/^(DP_EXT_IRQ[-_0-9]*|ce[0-9]+|ath11k[-_a-zA-Z0-9]*|ppe[-_a-zA-Z0-9]*|edma[-_a-zA-Z0-9]*)$/),counts:z.array(uint).max(8),delta:z.array(nullableCount).max(8)});
const irqSummary=z.union([obj({irq_rows:z.array(z.never()).max(0)}),obj({irq_rows:z.array(irqRow).max(24),irq_omitted:count,irq_invalid:count,irq_cpu_count:count.max(8),irq_window_s:n.positive().max(7200).nullable(),irq_cpu_ids:z.array(cpuId).max(8)}).superRefine((v,c)=>{
 if(v.irq_cpu_ids.length!==v.irq_cpu_count||new Set(v.irq_cpu_ids).size!==v.irq_cpu_count||v.irq_rows.some(x=>x.counts.length!==v.irq_cpu_count||x.delta.length!==v.irq_cpu_count||(v.irq_window_s===null&&x.delta.some(y=>y!==null))))
 c.addIssue({code:'custom',message:'Inconsistent IRQ CPU layout'});
})]);
const connEvents=obj({cpu_rows:count.max(64),complete:z.boolean(),counters:z.partialRecord(z.enum(['insert_failed','drop','early_drop','invalid','error','icmp_error','search_restart','clashres','chainlength']),uint)}).superRefine((v,c)=>{if(!v.complete&&Object.keys(v.counters).length)c.addIssue({code:'custom',message:'Incomplete conntrack counters'});});
const steering=obj({irqs:z.array(obj({irq:count,smp_affinity_list:z.string().max(128).regex(/^[0-9,-]+$/).optional(),effective_affinity_list:z.string().max(128).regex(/^[0-9,-]+$/).optional()})).max(24),queues:z.array(obj({interface:iface,queue:z.string().regex(/^(rx|tx)-[0-9]{1,12}$/),rps_cpus:z.string().max(128).regex(/^[0-9a-fA-F,]+$/).optional(),xps_cpus:z.string().max(128).regex(/^[0-9a-fA-F,]+$/).optional()})).max(48),queue_files_seen:count.optional(),queue_files_reported:count.optional(),reason:z.literal('unavailable_or_oversize').optional()}).superRefine((v,c)=>{
 if(v.reason?(v.irqs.length>0||v.queues.length>0):v.queue_files_reported!==v.queues.length||(v.queue_files_seen??-1)<v.queues.length)c.addIssue({code:'custom',message:'Inconsistent steering counts'});
});
const accountingKeys=z.enum(['free','anonymous','shared_and_tmpfs','file_cache','block_buffers','slab','other_reclaimable_kernel','kernel_stacks','shadow_call_stacks','page_tables','secondary_page_tables','per_cpu','hugetlb','total','available','measured_categories','counter_difference']);
const kernelKeys=z.enum(['Active','Inactive','Active(anon)','Inactive(anon)','Active(file)','Inactive(file)','Unevictable','Mlocked','Dirty','Writeback','Mapped','SwapCached','SReclaimable','SUnreclaim','VmallocUsed','CmaTotal','CmaFree','AnonHugePages','ShmemHugePages','FileHugePages','KernelStack','PageTables','SecPageTables','Percpu','KReclaimable','Bounce','HardwareCorrupted','Zswap','Zswapped']);
const socketCounters=obj({used:count.optional(),inuse:count.optional(),orphan:count.optional(),tw:count.optional(),alloc:count.optional(),mem:count.optional(),memory:count.optional()});
const zoneName=z.string().regex(/^[0-9]{1,6}_[A-Za-z0-9_]{1,32}$/);
const kernelMemory=obj({page_kb:count.optional(),accounting_kb:z.partialRecord(accountingKeys,signedCount).refine(v=>Object.entries(v).every(([k,x])=>k==='counter_difference'||x>=0)),kernel_kb:z.partialRecord(kernelKeys,count),dt_ram_bytes:count.optional(),
 reservations:z.array(obj({id:z.string().regex(/^reservation-[0-9a-f]{16}$/).optional(),name:z.string().regex(/^[A-Za-z0-9_.,-]{1,64}$/),bytes:count,no_map:z.boolean().optional(),reusable:z.boolean().optional()})).max(32).optional(),
 zones:z.array(obj({zone:zoneName,free:count.optional(),min:count.optional(),low:count.optional(),high:count.optional(),spanned:count.optional(),present:count.optional(),managed:count.optional()})).max(16),
 free_blocks:z.array(obj({zone:zoneName,largest_order:z.number().int().min(-1).max(19),blocks_by_order:z.array(count).min(1).max(20)})).max(16),
 slab:z.array(obj({name:z.string().regex(/^[A-Za-z0-9_.:-]{1,64}$/),allocated_bytes:count,active_object_bytes:count})).max(12).optional(),
 allocinfo:z.array(obj({name:z.string().regex(/^[A-Za-z0-9_./+-]+:[0-9]+$/).max(160),allocated_bytes:count,allocations:uint})).max(12).optional(),
 swap:obj({total_kb:count.optional(),free_kb:count.optional()}),zram:z.array(obj({...zramBase,limit_bytes:count.optional(),peak_bytes:count.optional()})).max(4),
 sockets:obj({used:count.optional(),TCP:socketCounters.optional(),UDP:socketCounters.optional(),UDPLITE:socketCounters.optional(),RAW:socketCounters.optional(),FRAG:socketCounters.optional()})});
const hardware=obj({hardware:irqSummary,conntrack_events:connEvents.nullable(),hardware_uptime_s:n,
 steering:steering.optional(),steering_uptime_s:n.optional(),steering_omitted:z.literal('combined_byte_budget').optional(),
 memory:kernelMemory.optional(),cpu_frequency:z.array(obj({policy:z.string().regex(/^policy[0-9]{1,6}$/),scaling_cur_freq:count.optional(),scaling_min_freq:count.optional(),scaling_max_freq:count.optional()})).max(16).optional(),
 cpu_softirq:z.partialRecord(z.enum(['HI','TIMER','NET_TX','NET_RX','BLOCK','IRQ_POLL','TASKLET','SCHED','HRTIMER','RCU']),uint).optional(),
 diagnostic_uptime_s:n.optional(),memory_uptime_s:n.optional(),kernel_detail_omitted:z.literal('combined_byte_budget').optional()});
const cpuKey=z.string().regex(/^cpu[0-9]{1,6}$/);
const modes=z.enum(['user','nice','system','idle','iowait','irq','softirq','steal','guest','guest_nice']);
const cpuData=obj({cpu_pct:pct.nullable(),cores:z.record(cpuKey,pct.nullable()).refine(v=>Object.keys(v).length<=16),
 modes:z.partialRecord(modes,pct),core_modes:z.record(cpuKey,z.array(pct).length(10)).refine(v=>Object.keys(v).length<=16),
 scheduler:z.partialRecord(z.enum(['ctxt','intr','softirq','procs_running','procs_blocked','processes']),uint),
 window_s:n.positive().nullable(),observed_cores:count.max(64),core_limit:z.literal(16)});
const uplinkCounterDetail=obj({ifindex:count.positive().max(2147483647),rx_bytes_delta:uint,tx_bytes_delta:uint});
export const fixedUplinkCountersSchema=obj({wan:uplinkCounterDetail.optional(),usbwan:uplinkCounterDetail.optional()});
export const dynamicUplinkCountersSchema=z.record(uplinkScopeIdSchema,uplinkCounterDetail)
 .refine(rows=>Object.keys(rows).length<=maxConcurrentUplinks,{message:'Too many observed uplinks'});
export const coreDetails={
 cpu:z.union([obj({cpu:cpuData}),obj({detail_omitted:z.literal('byte_budget')})]),
 memory:obj({mem_total_kb:nullableCount.optional(),mem_available_kb:nullableCount.optional(),mem_free_kb:count.optional(),cached_kb:count.optional(),slab_kb:count.optional(),sreclaimable_kb:count.optional(),sunreclaim_kb:count.optional(),detail_omitted:z.literal('byte_budget').optional()}),
 traffic:obj({interfaces:z.array(obj({name:iface,role:z.enum(['wan','usbwan','lan']),rx_bytes:uint,tx_bytes:uint,rx_delta:nullableCount,tx_delta:nullableCount,elapsed_s:n.positive().nullable(),reset:z.boolean()})).max(3).optional(),
 rx_bytes_delta:nullableCount.optional(),tx_bytes_delta:nullableCount.optional(),elapsed_s:n.positive().nullable().optional(),uplink_elapsed_s:n.positive().nullable().optional(),
 uplinks:z.union([fixedUplinkCountersSchema,dynamicUplinkCountersSchema]).optional(),uplink_scope_ids:uplinkScopeIdsSchema.optional(),
 clock_proof:obj({start_epoch:z.uuid(),end_epoch:z.uuid(),start_sync_ms:count.max(1e13),end_sync_ms:count.max(1e13)}).nullable().optional(),detail_omitted:z.literal('byte_budget').optional()}),
 temperature:obj({}),
} as const;
export function validateCoreDetail(stream:string,detail:unknown){
 if(!Object.hasOwn(coreDetails,stream)||detail===undefined)return true;
 return coreDetails[stream as keyof typeof coreDetails].safeParse(detail).success;
}
// Fixed structural projections for scheduling and timezone. Other kinds
// still require populated router fixtures before strict enforcement.
const cadence=obj({revision:count,streams:z.partialRecord(z.enum(['cpu','memory','traffic','pressure','temperature','connectivity','wifi','sqm','cake_tins','process_cpu','process_memory','conntrack','routing','services','hardware','filesystem','agent_health']),obj({publish_ms:count.min(15000).max(3600000),sample_ms:count.min(1000).max(3600000),points:count.max(720)}))});
const timezone=obj({zone:z.string().min(1).max(128).regex(/^[A-Za-z0-9_+/-]+$/)});
const compiled=z.enum(['y','m','n','unknown']);
const capability=obj({compiled,state:z.enum(['active','inactive','interface_exposed','interface_unavailable','permission_unavailable','not_compiled','temporarily_unavailable','unknown'])});
const capabilities=obj({kernel_capabilities:obj({pss:capability,psi:capability,slab:capability,allocation_profiling:capability,task_delay:capability,scheduler_stats:capability,service_memory:capability})});
const inventory=obj({agent_version:z.string().max(80).regex(/^[A-Za-z0-9_.+~-]+$/),model:z.string().max(256),kernel:z.string().max(256),version:z.string().max(256),revision:z.string().max(256),target:z.string().max(256),description:z.string().max(256),source_commit:z.string().regex(/^[a-f0-9]{40}$/).optional(),build_id:z.string().regex(/^[a-f0-9]{32}$/).optional(),radio_profile:z.enum(['dual-band','wcss-off']).optional(),kernel_config:z.partialRecord(z.enum(['PROC_PAGE_MONITOR','PSI','MEMCG','SLUB_DEBUG','CPU_FREQ_STAT','TASKSTATS','TASK_DELAY_ACCT','SCHEDSTATS','MEM_ALLOC_PROFILING','IRQ_TIME_ACCOUNTING','NET_FLOW_LIMIT']),z.enum(['y','m','n']))});
const sqmConfigData=obj({queue_count:count,reported_count:count,queues:z.array(obj({section:z.string().max(64).regex(/^([A-Za-z0-9_]+|@queue\[[0-9]+\])$/),interface:iface.nullable(),enabled:z.boolean().nullable(),ingress_kbps:count.max(1000000000).nullable(),egress_kbps:count.max(1000000000).nullable(),qdisc:z.string().max(32).regex(/^[A-Za-z0-9_.:-]+$/).nullable(),script:z.string().max(64).regex(/^[A-Za-z0-9_.:-]+$/).nullable()})).max(12)}).superRefine((v,c)=>{
 if(v.reported_count!==v.queues.length||v.reported_count>v.queue_count)c.addIssue({code:'custom',message:'Inconsistent SQM configuration count'});
});
const sqm_config=obj({sqm_config:sqmConfigData.nullable(),sqm_config_status:z.enum(['observed','unavailable','query_failed'])}).superRefine((v,c)=>{
 if((v.sqm_config!==null)!==(v.sqm_config_status==='observed'))c.addIssue({code:'custom',message:'Inconsistent SQM configuration status'});
});
const package_dependencies=obj({package_dependencies:z.array(obj({package:packageName,running_dependencies:z.array(packageName).max(12),resolved_package_count:count.max(128),unresolved_references:count,limited:z.boolean()})).max(24),package_dependency_omitted:nullableCount});
export const structuralDetails={cadence,timezone,capabilities,inventory,sqm_config,package_dependencies} as const;
export function validateStructuralDetail(kind:string,payload:unknown){
 return Object.hasOwn(structuralDetails,kind)&&structuralDetails[kind as keyof typeof structuralDetails].safeParse(payload).success;
}
export const collectorDetails={wifi,connectivity,process_cpu,conntrack,filesystem,sqm,cake_tins,routing,services,process_memory,pressure,hardware} as const;
export const collectionFailure=obj({collection_failure:z.literal(true),reason:z.literal('byte_budget').optional()});
export function validateCollectorDetail(stream:string,status:string,detail:unknown):boolean{
 if(collectionFailure.safeParse(detail).success)return status==='unavailable';
 if(!Object.hasOwn(collectorDetails,stream))return true;
 const parsed=collectorDetails[stream as keyof typeof collectorDetails].safeParse(detail);
 if(!parsed.success)return false;
 // Status claims may be conservative (partial), but cannot turn known
 // unavailable sources into valid measurements or vice versa.
 if(stream==='wifi'){
  const w=(parsed.data as z.infer<typeof wifi>).wifi;
  return w.available?['valid','partial'].includes(status):status==='unavailable';
 }
 if(stream==='connectivity'){
  const c=(parsed.data as z.infer<typeof connectivity>).connectivity;
  const available=[c.ipv4,c.ipv6,c.gateway,c.dns].some(p=>p?.available);
  if(c.reason)return !available&&status==='skipped';
  return available?['valid','partial'].includes(status):status==='unavailable';
 }
 if(stream==='conntrack'){
  const f=(parsed.data as z.infer<typeof conntrack>).firewall;
  const present=f.conntrack_count!==null||f.conntrack_max!==null;
  return status==='valid'?f.conntrack_count!==null&&f.conntrack_max!==null&&f.conntrack_max>0:status==='partial'?present:status==='unavailable'&&!present;
 }
 if(stream==='filesystem'){
  const v=(parsed.data as z.infer<typeof filesystem>).storage;
  return status==='valid'?!!v.overlay&&!!v.tmp:status==='partial'?!!v.overlay||!!v.tmp:status==='unavailable'&&!v.overlay&&!v.tmp;
 }
 if(stream==='sqm')return (parsed.data as z.infer<typeof sqm>).qdiscs===null?status==='unavailable':status==='partial';
 if(stream==='cake_tins')return (parsed.data as z.infer<typeof cake_tins>).cake_tins===null?status==='unavailable':status==='partial';
 if(stream==='process_cpu'){const p=(parsed.data as z.infer<typeof process_cpu>).process_cpu_coverage;return !p?['valid','partial'].includes(status):p.status!=='observed'?status==='unavailable':status==='partial';}
 if(stream==='process_memory'){const p=parsed.data as z.infer<typeof process_memory>;return !('reason' in p.process_accounting)||(p.service_resources?.rows.length??0)>0?status==='partial':status==='unavailable';}
 if(stream==='pressure'){
  const p=(parsed.data as z.infer<typeof pressure>),m=p.memory_activity,t=p.softnet;
  const measured=(!('reason' in m)&&(m.vm.length>0||m.psi.length>0||m.zram.length>0||
   [m.slab.total_kb,m.slab.reclaimable_kb,m.slab.unreclaimable_kb,m.swap.total_kb,m.swap.free_kb].some(v=>v!==null)))||
   (!!t&&!('reason' in t)&&t.cores.length>0);
  return status===(measured?'partial':'unavailable');
 }
 if(stream==='routing'){
  const r=(parsed.data as z.infer<typeof routing>);
  return status===(r.routing_status.status==='observed'||r.link_errors?.status==='observed'?'partial':'unavailable');
 }
 if(stream==='services'){
  const s=(parsed.data as z.infer<typeof services>);
  return status===(Object.values(s.services).some(v=>typeof v==='boolean')||s.adguard_stats?.status==='observed'||s.cake_autorate_config?.status==='observed'?'partial':'unavailable');
 }
 if(stream==='hardware'){
  const h=(parsed.data as z.infer<typeof hardware>),m=h.memory;
  const hasKeys=(v:object|undefined)=>!!v&&Object.keys(v).length>0;
  const measured=('irq_cpu_count' in h.hardware&&h.hardware.irq_cpu_count>0)||
   (h.conntrack_events?.complete&&hasKeys(h.conntrack_events.counters))||
   (h.steering&&!h.steering.reason&&h.steering.queue_files_seen!==undefined)||
   (m&&(m.page_kb!==undefined||m.dt_ram_bytes!==undefined||
    [m.accounting_kb,m.kernel_kb,m.zones,m.free_blocks,m.slab,m.allocinfo,m.reservations,m.swap,m.zram].some(hasKeys)||
    Object.values(m.sockets).some(v=>typeof v==='number'||hasKeys(v))))||
   hasKeys(h.cpu_softirq)||h.cpu_frequency?.some(p=>p.scaling_cur_freq!==undefined||p.scaling_min_freq!==undefined||p.scaling_max_freq!==undefined);
  return status===(measured?'partial':'unavailable');
 }
 return ['valid','partial'].includes(status);
}

// Avoid changing typed event timestamps or numeric strings. Generic
// collector/diagnostic dictionaries may contain sensitive dynamic keys;
// drop those keys rather than replacing them with a colliding key.
// Fuse the two old generic redaction traversals. Repeated schema keys
// are checked once per detail; no persistent cache of input or secrets.
// Preserve key removal (not replacement), prototype filtering, the
// depth limit, string redaction, and all scalar JSON types.
function cleanDetail(value:unknown,keys:Map<string,boolean>,depth=0):unknown{
 if(depth>8)return null;
 if(typeof value==='string')return redact(value);
 if(Array.isArray(value))return value.map(v=>cleanDetail(v,keys,depth+1));
 if(value!==null&&typeof value==='object'){
  const entries:[string,unknown][]=[];
  for(const [k,v] of Object.entries(value)){
   let safe=keys.get(k);
   if(safe===undefined){
    safe=!['__proto__','constructor','prototype'].includes(k)&&!sensitiveDetailKey(k)&&redact(k)===k;
    keys.set(k,safe);
   }
   if(safe)entries.push([k,cleanDetail(v,keys,depth+1)]);
  }
  return Object.fromEntries(entries);
 }
 return value;
}
// Equivalent existence test for /[a-z][a-z0-9+.-]*:\/\//i without
// scanning every suffix of a long scheme-like word. Only inspect runs
// adjacent to actual separators; disjoint runs imply linear work.
function hasUriScheme(value:string):boolean{
 for(let pos=value.indexOf('://');pos!==-1;pos=value.indexOf('://',pos+3)){
  for(let i=pos-1;i>=0;i--){
   const c=value.charCodeAt(i);
   if(c>=65&&c<=90||c>=97&&c<=122)return true;
   if(!(c>=48&&c<=57||c===43||c===45||c===46))break;
  }
 }
 return false;
}
export function sanitizeCollectorDetail(stream:string,detail:Record<string,unknown>):Record<string,unknown>{
 if(stream==='logs'||stream==='critical'){
  // The wire schema has already validated the exact event shape.
  const sensitive=/(?:sb_secret_|sb_publishable_|refresh[ _-]*token|access[ _-]*key|client[ _-]*secret|passphrase|ssid[=: ]|wpa[ _-]*key|private[ _-]*key|begin [a-z ]*private key|gh[pousr]_[a-z0-9]|github_pat_|xox[baprs]-|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{35}|sk_(?:live|test)_[A-Za-z0-9]+|npm_[A-Za-z0-9]+|(?:password|passwd|secret|token|psk|api[_ -]?key|authorization)\s+(?:is\s+)?[^\s,;]+|ssh-(?:rsa|ed25519)\s+)/i;
  const clean=(v:string)=>sensitive.test(v)||hasUriScheme(v)||/[A-Z0-9._%+-]@[A-Z0-9.-]+\.[A-Z]{2,}/i.test(v)
   ?'[credential-bearing log redacted]':redact(v);
  const service=clean(String(detail.service));
  const dns=/(?:^|\/)(?:dnsmasq|adguardhome|unbound|smartdns|dnscrypt-proxy|stubby|https-dns-proxy|named)(?:[.-]|$)/i;
  const dnsmasq=/(?:^|\/)dnsmasq(?:[.-]|$)/i;
  const operational=/^(?:started, version [0-9.]+ (?:cachesize [0-9]+|cache disabled)|exiting on receipt of SIG(?:TERM|INT)|compile time options: (?:[a-zA-Z0-9_-]+ ?)+)$/;
  const raw=String(detail.message);
  const message=detail.message_omitted==='byte_budget'?raw:dns.test(String(detail.service))&&!(dnsmasq.test(String(detail.service))&&operational.test(raw))
   ?'[DNS log content withheld]':clean(raw);
  return {...detail,service:service.length>80?'[service redacted]':service,
   ...(message.length>1024?{message:'[message omitted: byte budget]',message_omitted:'byte_budget'}:{message})};
 }
 if(stream==='process_cpu'&&!collectionFailure.safeParse(detail).success){
  const p=process_cpu.parse(detail);
  return {...p,processes_cpu:p.processes_cpu.map(row=>({...row,name:redact(row.name)===row.name?row.name:'task'}))};
 }
 if(stream==='process_memory'&&!collectionFailure.safeParse(detail).success){
  const p=process_memory.parse(detail);
  const cleaned=cleanDetail(detail,new Map()) as typeof p;
  return {...cleaned,process_groups:cleaned.process_groups.map((g,i)=>({...g,package:p.process_groups[i].package}))};
 }
 if(stream==='structural'&&detail.kind==='package_dependencies'){
  package_dependencies.parse(detail.payload);
  // All labels have passed the exact typed packageName validator.
  return {...detail,payload:detail.payload};
 }
 if(stream==='structural'&&detail.kind==='inventory'){
  const p=inventory.parse(detail.payload);
  const safe=(v:string)=>{const r=redact(v);return r.length<=256?r:'[description omitted after redaction]';};
  return {...detail,payload:{...p,agent_version:redact(p.agent_version)===p.agent_version?p.agent_version:'redacted',model:safe(p.model),kernel:safe(p.kernel),version:safe(p.version),revision:safe(p.revision),target:safe(p.target),description:safe(p.description)}};
 }
 if(stream==='diagnostics'&&detail.kind==='packages'){
  // This detail was strictly validated by the wire schema. Do not turn
  // a private label into a fake package name/version or claim completeness.
  const snapshot=detail.snapshot as PackageInventorySnapshot;
  if(snapshot.status==='unavailable_or_oversize')return detail;
  const rows=snapshot.rows.filter(r=>redact(r.name)===r.name&&redact(r.version)===r.version);
  if(rows.length===snapshot.rows.length)return detail;
  return {...detail,snapshot:{...snapshot,status:'observed_partial',rows}};
 }
 // Clock proofs and strict numeric/UUID metadata must survive redaction.
 const cleaned=cleanDetail(detail,new Map()) as Record<string,unknown>;
 if(stream==='traffic'&&Object.hasOwn(detail,'clock_proof'))cleaned.clock_proof=detail.clock_proof;
 return cleaned;
}
