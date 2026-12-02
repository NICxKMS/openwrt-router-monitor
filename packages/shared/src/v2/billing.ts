import {z} from 'zod';
const decimal=z.string().regex(/^[0-9]+$/).nullable();
export const trafficScopeSchema=z.enum(['combined','wan','usbwan']);
export type TrafficScope=z.infer<typeof trafficScopeSchema>;
const duration=z.string().regex(/^(0|[1-9][0-9]{0,20})$/);
export const wallCoverageSchema=z.object({
 elapsed_ms:duration,rx_observed_wall_ms:duration,tx_observed_wall_ms:duration,
 rx_unconfirmed_ms:duration,tx_unconfirmed_ms:duration,
 rx_fragment_limit:z.boolean(),tx_fragment_limit:z.boolean(),retention_limited:z.boolean(),
}).strict().superRefine((v,ctx)=>{
 if([v.elapsed_ms,v.rx_observed_wall_ms,v.tx_observed_wall_ms,v.rx_unconfirmed_ms,v.tx_unconfirmed_ms].some(n=>!duration.safeParse(n).success))return;
 const elapsed=BigInt(v.elapsed_ms);
 if(BigInt(v.rx_observed_wall_ms)+BigInt(v.rx_unconfirmed_ms)!==elapsed||
    BigInt(v.tx_observed_wall_ms)+BigInt(v.tx_unconfirmed_ms)!==elapsed)
  ctx.addIssue({code:'custom',message:'Inconsistent wall coverage durations'});
});
export const usageTotalsSchema=z.object({
 rx_bytes_exact:decimal,tx_bytes_exact:decimal,
 rx_possible_additional:decimal,tx_possible_additional:decimal,
 rx_reported_interval_ms:duration.optional(),tx_reported_interval_ms:duration.optional(),
 rx_count:z.number().int().nonnegative().optional(),tx_count:z.number().int().nonnegative().optional(),
 wall_coverage:wallCoverageSchema.optional(),
 unallocated_all_retained:z.object({rx_bytes:decimal,tx_bytes:decimal,rx_count:z.number().int().nonnegative().optional(),tx_count:z.number().int().nonnegative().optional(),rx_reported_interval_ms:duration.optional(),tx_reported_interval_ms:duration.optional()}),
});
export const monthlyUsageSchema=z.object({
 mode:z.enum(['calendar_month','billing_cycle']),scope:trafficScopeSchema.default('combined'),start_date:z.string(),end_date:z.string(),
 start_at:z.iso.datetime({offset:true}),end_at:z.iso.datetime({offset:true}),
 previous_start_date:z.string(),timezone:z.string(),billing_start_day:z.number().int().min(1).max(31),
 quota_gb:z.number().int().positive().max(100000).nullable().optional(),policy_revision:z.string(),policy_scope:trafficScopeSchema.default('combined'),current:usageTotalsSchema,previous:usageTotalsSchema,
}).refine(v=>v.policy_scope==='combined'||v.policy_scope===v.scope,{message:'Mismatched billing policy scope'});
export type UsageTotals=z.infer<typeof usageTotalsSchema>;
