import {z} from 'zod';
import {trafficScopeSchema} from './billing';

export const alertRuleMetrics=['cpu','memory','temperature','mem_available_kb','latency_ms','loss_pct','memory_psi_full_avg10','conntrack_pct'] as const;
export const alertMetricSchema=z.enum([...alertRuleMetrics,'offline','cloud_gap','reachability_ipv4','reachability_ipv6','reachability_dns','reboot','oom','allocation_failure','ath11k','billing_quota']);
export const maxAlertRules=64;
export const alertRuleSchema=z.object({
 rule_id:z.uuid().optional(),
 metric:z.enum(alertRuleMetrics),enabled:z.boolean(),
 operator:z.enum(['gt','lt']).default('gt'),
 threshold:z.number().finite().min(-Number.MAX_SAFE_INTEGER).max(Number.MAX_SAFE_INTEGER),
 hysteresis:z.number().finite().min(0).max(Number.MAX_SAFE_INTEGER),
 duration_s:z.number().int().min(0).max(86400),
 max_gap_s:z.number().int().min(10).max(10800),
 cooldown_s:z.number().int().min(0).max(604800).default(0),
}).strict();
export type AlertRuleInput=z.input<typeof alertRuleSchema>;
export type AlertRule=Required<z.output<typeof alertRuleSchema>>&{default_rule:boolean};

// Exact, immutable incident identity with optional source provenance and
// decimal quota evidence; never parse quota bytes through Number.
const exactBytes=z.string().regex(/^(0|[1-9][0-9]{0,39})$/);
export const eventTimeQualitySchema=z.enum(['receipt_inferred','estimated','synchronized']);
export const incidentContextShape={
 rule_id:z.uuid().optional(),
 billing_scope:trafficScopeSchema.optional(),
 quota_lower_bound_bytes:exactBytes.optional(),
 quota_limit_bytes:exactBytes.optional(),
 event_boot_id:z.uuid().optional(),
 event_time_quality:eventTimeQualitySchema.optional(),
};
export function validIncidentContext(x:{metric:string;rule_id?:string;billing_scope?:string;quota_lower_bound_bytes?:string;quota_limit_bytes?:string;event_boot_id?:string;event_time_quality?:string}){
 const quota=x.billing_scope!==undefined||x.quota_lower_bound_bytes!==undefined||x.quota_limit_bytes!==undefined;
 if(x.metric==='billing_quota'){
  if(!x.billing_scope||!x.quota_lower_bound_bytes||!x.quota_limit_bytes||
   !exactBytes.safeParse(x.quota_lower_bound_bytes).success||!exactBytes.safeParse(x.quota_limit_bytes).success||
   BigInt(x.quota_limit_bytes)<=0n||BigInt(x.quota_lower_bound_bytes)<BigInt(x.quota_limit_bytes))return false;
 }else if(quota)return false;
 if((x.event_boot_id===undefined)!==(x.event_time_quality===undefined))return false;
 return x.event_boot_id===undefined||['reboot','oom','allocation_failure','ath11k'].includes(x.metric);
}
