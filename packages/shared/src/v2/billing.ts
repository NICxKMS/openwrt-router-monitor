import {z} from 'zod';
const decimal=z.string().regex(/^[0-9]+$/).nullable();
// Opaque configured ISP/accounting identity; never derive from ifindex or ifname.
export const uplinkScopeIdSchema=z.string().regex(/^uplink:[0-9a-f]{32}$/);
export const trafficScopeSchema=z.union([z.enum(['combined','wan','usbwan']),uplinkScopeIdSchema]);
// Provisional design bound, also enforced by SQL and native fixture contract.
export const maxConcurrentUplinks=4;
export const uplinkScopeIdsSchema=z.array(uplinkScopeIdSchema).max(maxConcurrentUplinks)
 .refine(ids=>new Set(ids).size===ids.length,{message:'Duplicate configured uplink identity'});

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
// SQL billing_bounds clamps each independent calendar month to its last
// real day. A one-month cycle is not a fixed number of hours or 30 days.
function billingCivilBoundary(start:string,day:number,shift:number){
 const at=new Date(start+'T00:00:00Z');
 at.setUTCDate(1);
 at.setUTCMonth(at.getUTCMonth()+shift);
 const last=new Date(at);
 last.setUTCMonth(last.getUTCMonth()+1);
 last.setUTCDate(0);
 at.setUTCDate(Math.min(day,last.getUTCDate()));
 return at.toISOString().slice(0,10);
}
export const monthlyUsageSchema=z.object({
 mode:z.enum(['calendar_month','billing_cycle']),scope:trafficScopeSchema.default('combined'),start_date:z.iso.date(),end_date:z.iso.date(),
 start_at:z.iso.datetime({offset:true}),end_at:z.iso.datetime({offset:true}),
 previous_start_date:z.iso.date(),timezone:z.string(),billing_start_day:z.number().int().min(1).max(31),
 // Preserve SQL-provided provenance when present. The gateway requires these
 // fields for its live response; optional here preserves local fixture parity.
 previous_start_at:z.iso.datetime({offset:true}).optional(),
 reference:z.iso.datetime({offset:true}).optional(),computed_at:z.iso.datetime({offset:true}).optional(),
 policy_effective_at:z.iso.datetime({offset:true}).nullable().optional(),start_day:z.number().int().min(1).max(31).optional(),
 quota_gb:z.number().int().positive().max(100000).nullable().optional(),policy_revision:z.string(),policy_scope:trafficScopeSchema.default('combined'),current:usageTotalsSchema,previous:usageTotalsSchema,
}).superRefine((v,ctx)=>{
 // SQL returns ordered civil calendar boundaries and offset-bearing instants.
 // Never display/export an impossible date or reversed cycle as valid usage.
 if(!(v.previous_start_date<v.start_date&&v.start_date<v.end_date)||
    !(Date.parse(v.start_at)<Date.parse(v.end_at))||
    v.previous_start_at!==undefined&&!(Date.parse(v.previous_start_at)<Date.parse(v.start_at)))
  ctx.addIssue({code:'custom',message:'Invalid monthly billing calendar chronology'});
 // Zod can run superRefine even after a malformed date field; don't throw
 // from Date/ISO conversion when returning the original invalid-field issue.
 if(!z.iso.date().safeParse(v.start_date).success||
    !z.iso.date().safeParse(v.previous_start_date).success||
    !z.iso.date().safeParse(v.end_date).success)return;
 const cycleDay=v.mode==='calendar_month'?1:v.billing_start_day;
 if((v.start_day!==undefined&&v.start_day!==cycleDay)||
    v.start_date!==billingCivilBoundary(v.start_date,cycleDay,0)||
    v.previous_start_date!==billingCivilBoundary(v.start_date,cycleDay,-1)||
    v.end_date!==billingCivilBoundary(v.start_date,cycleDay,1)||
    v.reference!==undefined&&
    !(Date.parse(v.start_at)<=Date.parse(v.reference)&&Date.parse(v.reference)<Date.parse(v.end_at)))
  ctx.addIssue({code:'custom',message:'Inconsistent monthly billing cycle boundaries'});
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


// Catalog pagination exposes retained opaque identities, including those
// absent from the last reported topology. No live-interface claim.
export const billingScopeCatalogQuerySchema=z.object({
 after:uplinkScopeIdSchema.optional(),limit:z.coerce.number().int().min(1).max(100).optional(),
}).strict();
const catalogRevision=z.string().regex(/^(0|[1-9][0-9]{0,18})$/);
export const billingScopeCatalogSchema=z.object({
 device_id:z.uuid(),observed_at:z.iso.datetime({offset:true}),
 reported_membership:z.object({
  producer_key:catalogRevision,source_ms:z.number().int().nonnegative().max(1e13),
  effective_at:z.iso.datetime({offset:true}),scope_ids:uplinkScopeIdsSchema,
 }).strict().nullable(),
 scopes:z.array(z.object({
  scope:uplinkScopeIdSchema,first_received_at:z.iso.datetime({offset:true}),configured:z.boolean().nullable(),
  policy_revision:catalogRevision,policy_scope:trafficScopeSchema,
  start_day:z.number().int().min(1).max(31),timezone:z.string().min(1).max(128),
  quota_gb:z.number().int().positive().max(100000).nullable(),
  policy_effective_at:z.iso.datetime({offset:true}).nullable(),
 }).strict()).max(100),next:uplinkScopeIdSchema.nullable(),has_more:z.boolean(),
}).strict().superRefine((v,c)=>{
 const bad=v.scopes.some((r,i)=>
  (i>0&&r.scope<=v.scopes[i-1].scope)||
  r.configured!==(v.reported_membership?v.reported_membership.scope_ids.includes(r.scope):null)||
  (r.policy_scope!=='combined'&&r.policy_scope!==r.scope)||
  (r.policy_scope!==r.scope&&r.quota_gb!==null)||
  (r.policy_revision==='0')!==(r.policy_effective_at===null));
 if(bad||v.has_more!==(v.next!==null)||(v.next!==null&&v.next!==v.scopes.at(-1)?.scope))
  c.addIssue({code:'custom',message:'Inconsistent scope catalog'});
});
