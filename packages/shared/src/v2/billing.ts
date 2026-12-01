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

export const dailyUsageQuerySchema=z.object({
 from:z.iso.date(),to:z.iso.date(),timezone:z.string().min(1).max(128),scope:trafficScopeSchema,
}).strict().refine(v=>{
 const days=(Date.parse(v.to)-Date.parse(v.from))/86400000;
 return v.from>='1900-01-01'&&v.to<='9999-12-31'&&days>=1&&days<=31;
},{message:'Select 1–31 calendar days'});
export const dailyUsageHistorySchema=z.object({
 device_id:z.uuid(),scope:trafficScopeSchema,timezone:z.string(),from:z.iso.date(),to:z.iso.date(),computed_at:z.iso.datetime({offset:true}),
 rows:z.array(z.object({
  day:z.iso.date(),start_at:z.iso.datetime({offset:true}),end_at:z.iso.datetime({offset:true}),
  totals:usageTotalsSchema.omit({unallocated_all_retained:true}).extend({wall_coverage:wallCoverageSchema}).nullable(),
 }).strict()).min(1).max(31),
}).strict().superRefine((v,c)=>{
 const query=dailyUsageQuerySchema.safeParse({from:v.from,to:v.to,timezone:v.timezone,scope:v.scope});
 if(!query.success){c.addIssue({code:'custom',message:'Invalid range'});return;}
 const start=Date.parse(v.from);
 if(v.rows.length!==(Date.parse(v.to)-start)/86400000||
  v.rows.some((r,i)=>r.day!==new Date(start+i*86400000).toISOString().slice(0,10)||
   (r.totals===null)!==(Date.parse(r.end_at)<=Date.parse(r.start_at))||
   (i>0&&Date.parse(r.start_at)!==Date.parse(v.rows[i-1].end_at))))
  c.addIssue({code:'custom',message:'Invalid daily usage boundaries'});
});
