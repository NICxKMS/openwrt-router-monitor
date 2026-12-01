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
const iface=z.string().regex(/^[A-Za-z0-9_.:-]{1,15}$/).refine(v=>v!=='.'&&v!=='..');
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
export const collectorDetails={wifi,connectivity,process_cpu,conntrack,filesystem} as const;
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
