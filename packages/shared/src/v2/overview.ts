import {z} from 'zod';
import {structuralDetails} from './collector-detail';
const timestamp=z.iso.datetime({offset:true});
const revision=z.string().regex(/^[1-9][0-9]{0,18}$/);
const monotonic=z.number().int().nonnegative().max(1e13);
const number=z.number().finite().nonnegative();
const count=number.int().max(Number.MAX_SAFE_INTEGER);
const selective=z.object({
 psi_some_avg10:number.max(100).nullable().optional(),psi_full_avg10:number.max(100).nullable().optional(),
 ipv4_latency_ms:number.nullable().optional(),ipv4_reachable:z.boolean().nullable().optional(),
 cake_peak_delay_ms:number.nullable().optional(),cake_avg_delay_ms:number.nullable().optional(),
 queue_allocated_kb:count.nullable().optional(),queue_record_count:count.nullable().optional(),
 queue_oldest_age_ms:monotonic.nullable().optional(),adaptive_active:z.boolean().nullable().optional(),
 local_loss_count:count.nullable().optional(),skipped_slots:count.nullable().optional(),server_rejected_count:count.nullable().optional(),
}).strict().refine(v=>v.queue_oldest_age_ms==null||(v.queue_record_count!=null&&v.queue_record_count>0),{message:'Queue age without retained records'});
const collector=z.object({
 revision,producer_key:revision,source_ms:z.number().int().nonnegative().max(1e13),
 effective_at:timestamp,status:z.number().int().min(1).max(5),clock_quality:z.number().int().min(0).max(2),
 values:z.record(z.string(),z.union([z.number().finite(),z.string(),z.null()])).nullable(),
 interval_start_ms:monotonic.nullable().optional(),policy_revision:count.nullable().optional(),
 selective:selective.nullable().optional(),
}).strict().refine(v=>v.interval_start_ms==null||v.interval_start_ms<v.source_ms,{message:'Invalid observation interval'});
export const overviewSchema=z.object({
 device_id:z.uuid(),observed_at:timestamp,heartbeat_ms:z.literal(60000),
 live:z.object({structure_revision:revision,active_producer_key:revision,last_active_receipt_at:timestamp.nullable(),registered_at:timestamp,summary:z.record(z.string(),collector)}).strict().nullable(),
 cadence:structuralDetails.cadence.nullable(),
 router_timezone:z.object({zone:z.string().min(1).max(128),producer_key:revision,source_ms:monotonic,effective_at:timestamp}).strict().nullable().optional(),
 maintenance:z.object({last_run_at:timestamp.nullable(),gap_started_at:timestamp.nullable(),gap_detected_at:timestamp.nullable(),status:z.enum(['current','delayed','never_run','clock_uncertain'])}).strict(),
}).strict().superRefine((v,c)=>{
 if(v.router_timezone&&v.router_timezone.producer_key!==v.live?.active_producer_key)
  c.addIssue({code:'custom',message:'Timezone not from current producer'});
 for(const row of Object.values(v.live?.summary??{})){
  if(row.selective!=null&&(row.producer_key!==v.live?.active_producer_key||row.status>2))
   c.addIssue({code:'custom',message:'Selective values not from valid current observation'});
 }
});
export type Overview=z.infer<typeof overviewSchema>;
export function receiptFreshness(o:Overview){
 if(!o.live)return 'Not registered';
 const received=o.live.last_active_receipt_at;
 const age=Date.parse(o.observed_at)-Date.parse(received??o.live.registered_at);
 if(!Number.isFinite(age)||age<0)return 'Receipt clock uncertain';
 if(!received&&age<=3*o.heartbeat_ms)return 'Awaiting first active upload';
 return age>3*o.heartbeat_ms?'No recent active receipt':'Recently connected';
}
export function collectorFreshness(o:Overview,stream:string,at?:string){
 const observation=o.live?.summary[stream];
 const prior=!!observation&&observation.producer_key!==o.live?.active_producer_key;
 const unprovenPolicy=!!observation&&o.cadence!==null&&
  (observation.policy_revision==null||observation.policy_revision!==o.cadence.revision);
 const applied=o.cadence?.streams[stream as keyof NonNullable<Overview['cadence']>['streams']];
 // Native cadence is a full enabled-stream map, but an earlier revision
 // cannot establish whether a newly reported observation was disabled.
 if(!at)return o.cadence&&!applied&&!prior&&!unprovenPolicy?'Disabled by reported policy':
  applied&&!prior&&!unprovenPolicy?'Awaiting first observation under reported policy':'Not received · applied cadence unknown';
 const age=Date.parse(o.observed_at)-Date.parse(at);
 if(!Number.isFinite(age)||age<0)return 'Observation clock uncertain';
 const elapsed=age<60000?Math.floor(age/1000)+' s ago':Math.floor(age/60000)+' min ago';
 if(prior)return elapsed+' · prior producer observation';
 if(unprovenPolicy)return elapsed+(observation?.policy_revision==null?
  ' · observation policy revision unavailable · applied cadence unknown':
  ' · different policy revision · applied cadence unknown');
 if(o.cadence&&!applied)return 'Disabled by reported policy · prior observation retained';
 return elapsed+(!applied?' · applied cadence unknown':age>2*applied.publish_ms?' · older than two reported publication intervals':'');
}
