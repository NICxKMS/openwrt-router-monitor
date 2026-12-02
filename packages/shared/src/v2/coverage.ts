import {z} from 'zod';
import {allStreams,type ObservationStreamId} from './streams';

export const coverageReasons=['skipped','failed','evicted','privacy','rejected','quarantined'] as const;
export const coverageStreams=[...Object.keys(allStreams) as ObservationStreamId[],'unknown' as const];
const counter=z.number().int().min(0).max(999999999);
const counts=z.tuple([counter,counter,counter,counter,counter,counter]);
export const coverageSchema=z.object({
 version:z.literal(1),
 streams:z.partialRecord(z.enum(coverageStreams),counts),
}).strict();
export const agentCoverageSchema=z.object({
 coverage:coverageSchema,local_loss_count:counter,skipped_slots:counter,server_rejected_count:counter,
 reader_dropped_occurrences:counter.nullable(),reader_backlog_discard_uncertain:z.boolean().optional(),reader_epoch:z.uuid().nullable().optional(),
 session_epoch:z.uuid().nullable().optional(),session_gap_uncertain:z.boolean().optional(),
 uncertain_fast_streams:z.array(z.enum(['cpu','memory','traffic','temperature'])).max(4).refine(v=>new Set(v).size===v.length).optional(),
 uncertain_slow_streams:z.array(z.enum(['pressure','connectivity','wifi','sqm','cake_tins','process_cpu','process_memory','conntrack','routing','services','hardware','filesystem','agent_health'])).max(13).refine(v=>new Set(v).size===v.length).optional(),
 queue_allocated_kb:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),
 queue_record_count:counter.nullable().optional(),queue_oldest_age_ms:z.number().int().min(0).max(1e13).nullable().optional(),
 adaptive_active:z.union([z.literal(0),z.literal(1)]),source_uptime_s:z.number().finite().nonnegative().max(1e10),
}).strict().superRefine((v,ctx)=>{
 if((v.queue_record_count===undefined)!==(v.queue_oldest_age_ms===undefined)||
  (v.queue_oldest_age_ms!=null&&(v.queue_record_count==null||v.queue_record_count===0)))
  ctx.addIssue({code:'custom',message:'Inconsistent observed queue metadata'});
 const totals=[0,0,0,0,0,0];
 for(const row of Object.values(v.coverage.streams))if(row)row.forEach((n,i)=>totals[i]+=n);
 const sat=(n:number)=>Math.min(n,999999999);
 if(v.local_loss_count!==sat(totals[1]+totals[2]+totals[3]+totals[5])||
  v.skipped_slots!==sat(totals[0])||v.server_rejected_count!==sat(totals[4]))
  ctx.addIssue({code:'custom',message:'Inconsistent coverage counters'});
});
export type AgentCoverage=z.infer<typeof agentCoverageSchema>;
