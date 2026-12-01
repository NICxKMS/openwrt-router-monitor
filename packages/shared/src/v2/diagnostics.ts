import {z} from 'zod';
export const diagnosticKind=z.enum(['system','ppe','edma']);
export const diagnosticJob=z.object({id:z.uuid(),kind:diagnosticKind,expires_at:z.iso.datetime({offset:true})}).strict();
export const diagnosticRequests=z.array(diagnosticJob.extend({
 created_at:z.iso.datetime({offset:true}),status:z.enum(['pending','claimed','expired','completed','cancelled','failed']),
 failure_reason:z.enum(['capture_unavailable','capacity_priority']).nullable().optional(),
 completed_at:z.iso.datetime({offset:true}).nullable(),producer_key:z.string().nullable(),
 result_seq:z.number().int().nonnegative().nullable(),
})).max(50);
export const diagnosticResult=z.object({kind:diagnosticKind,request_id:z.uuid(),snapshot:z.record(z.string(),z.unknown())}).strict().nullable();
