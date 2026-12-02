import {z} from 'zod';
import {structuralDetails} from './collector-detail';
const timestamp=z.iso.datetime({offset:true});
const revision=z.string().regex(/^[1-9][0-9]{0,18}$/);
const collector=z.object({
 revision,producer_key:revision,source_ms:z.number().int().nonnegative().max(1e13),
 effective_at:timestamp,status:z.number().int().min(1).max(5),clock_quality:z.number().int().min(0).max(2),
 values:z.record(z.string(),z.union([z.number().finite(),z.string(),z.null()])).nullable(),
}).strict();
export const overviewSchema=z.object({
 device_id:z.uuid(),observed_at:timestamp,heartbeat_ms:z.literal(60000),
 live:z.object({structure_revision:revision,active_producer_key:revision,last_active_receipt_at:timestamp.nullable(),registered_at:timestamp,summary:z.record(z.string(),collector)}).strict().nullable(),
 cadence:structuralDetails.cadence.nullable(),
 maintenance:z.object({last_run_at:timestamp.nullable(),gap_started_at:timestamp.nullable(),gap_detected_at:timestamp.nullable(),status:z.enum(['current','delayed','never_run','clock_uncertain'])}).strict(),
}).strict();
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
 const applied=o.cadence?.streams[stream as keyof NonNullable<Overview['cadence']>['streams']];
 if(o.cadence&&!applied)return 'Disabled by reported policy'+(at?' · prior observation retained':'');
 if(!at)return applied?'Awaiting first observation under reported policy':'Not received · applied cadence unknown';
 const age=Date.parse(o.observed_at)-Date.parse(at);
 if(!Number.isFinite(age)||age<0)return 'Observation clock uncertain';
 const prior=o.live?.summary[stream]?.producer_key!==o.live?.active_producer_key;
 const elapsed=age<60000?Math.floor(age/1000)+' s ago':Math.floor(age/60000)+' min ago';
 return elapsed+(prior?' · prior producer observation':!applied?' · applied cadence unknown':age>2*applied.publish_ms?' · older than two reported publication intervals':'');
}
