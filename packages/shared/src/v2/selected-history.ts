import {z} from 'zod';
import {redact} from '../index';

// Mirrors the existing typed source projections; a selection is an identity,
// not an arbitrary JSON path or command. All reads are explicit owner RPCs.
const obj=<T extends z.ZodRawShape>(shape:T)=>z.object(shape).strict();
const n=z.number().finite().nonnegative();
const count=n.int().max(Number.MAX_SAFE_INTEGER);
const int64=z.string().regex(/^(0|[1-9][0-9]{0,18})$/).refine(v=>v.length<19||v<='9223372036854775807');
const positiveId=int64.refine(v=>v!=='0');
const uint64=z.string().regex(/^(0|[1-9][0-9]{0,19})$/).refine(v=>v.length<20||v<='18446744073709551615');
const timestamp=z.iso.datetime({offset:true});
const safeName=(v:string)=>v!=='.'&&v!=='..'&&redact(v)===v;
export const selectedServiceName=z.string().regex(/^[A-Za-z0-9_.+@-]{1,80}$/).refine(safeName);
export const selectedQueueIdentity=obj({
 interface:z.string().regex(/^[A-Za-z0-9_.:-]{1,32}$/).refine(safeName),
 handle:z.string().regex(/^[0-9a-fA-F]{1,8}:$/),
 kind:z.enum(['cake','fq_codel']),attachment:z.enum(['root','parent','unknown']),
});
export const selectedServiceNames=z.array(selectedServiceName).min(1).max(2).refine(v=>new Set(v).size===v.length);
export const selectedQueueIdentities=z.array(selectedQueueIdentity).min(1).max(2).refine(v=>new Set(v.map(x=>[x.interface,x.handle,x.kind,x.attachment].join('|'))).size===v.length);
const serviceValue=obj({
 cpu_pct:n.max(100).nullable(),core_equivalent_pct:n.max(6400).nullable(),window_s:n.positive().nullable(),
 memory_bytes:count.nullable(),memory_state:z.enum(['unavailable','inactive','partial','active']),
 verified_instances:count.min(1).max(96),memory_instances:count.max(96),
}).refine(v=>v.memory_instances<=v.verified_instances&&
 (['active','partial'].includes(v.memory_state)===(v.memory_bytes!==null))&&
 (v.window_s===null)===(v.cpu_pct===null)&&(v.window_s===null)===(v.core_equivalent_pct===null));
const queueValue=obj({
 bytes:uint64,bandwidth_bps:count.nullable(),rate_mode:z.enum(['unknown','limited','unlimited','kernel_autorate_ingress']),
 capacity_estimate_bps:count.nullable(),max_tin_avg_delay_ms:n.nullable(),max_tin_peak_delay_ms:n.nullable(),
});
const fence={revision:int64,retention_epoch:int64,generation:positiveId};
const row={
 producer_key:positiveId,seq:count,source_ms:count.max(1e13),interval_start_ms:count.max(1e13).nullable(),
 effective_at:timestamp,observed_at:timestamp.nullable(),clock_quality:z.union([z.literal(1),z.literal(2)]),
 status:count.min(1).max(5),policy_revision:count,revision:positiveId,values:z.null(),event:z.null(),detail_source_uptime_s:n.nullable(),
};
const page={reset_required:z.literal(false),...fence,from:timestamp,to:timestamp,has_more:z.boolean(),
 cursor:obj({at:timestamp,producer:positiveId,seq:count}).nullable()};
const servicePage=obj({...page,stream:z.literal('process_memory'),selectors:selectedServiceNames,
 rows:z.array(obj({...row,selected:z.array(serviceValue.nullable()).min(1).max(2)})).max(240)});
const queuePage=obj({...page,stream:z.literal('sqm'),selectors:selectedQueueIdentities,
 rows:z.array(obj({...row,selected:z.array(queueValue.nullable()).min(1).max(2)})).max(240)});
export const selectedHistorySchema=z.union([obj({reset_required:z.literal(true),...fence}),servicePage,queuePage]).superRefine((v,c)=>{
 if(v.reset_required)return;
 const last=v.rows.at(-1),cursor=v.cursor;
 const from=Date.parse(v.from),to=Date.parse(v.to);
 if(from>=to||to-from>3*86400000||
  (last===undefined)!==(cursor===null)||(v.has_more&&!last)||
  (last&&cursor&&(cursor.at!==last.effective_at||cursor.producer!==last.producer_key||cursor.seq!==last.seq))||
  v.rows.some(r=>r.selected.length!==v.selectors.length||Date.parse(r.effective_at)<from||Date.parse(r.effective_at)>=to||
   (r.status>2&&(r.detail_source_uptime_s!==null||r.selected.some(x=>x!==null)))||
   (r.interval_start_ms!==null&&r.interval_start_ms>=r.source_ms)))
  c.addIssue({code:'custom',message:'Inconsistent selected history page'});
});
export type SelectedHistory=z.infer<typeof selectedHistorySchema>;
export type SelectedQueueIdentity=z.infer<typeof selectedQueueIdentity>;
