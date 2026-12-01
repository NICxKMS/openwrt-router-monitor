import {z} from 'zod';
const decimal=z.string().regex(/^[0-9]+$/).nullable();
export const usageTotalsSchema=z.object({
 rx_bytes_exact:decimal,tx_bytes_exact:decimal,
 rx_possible_additional:decimal,tx_possible_additional:decimal,
 unallocated_all_retained:z.object({rx_bytes:decimal,tx_bytes:decimal}),
});
export const monthlyUsageSchema=z.object({
 mode:z.enum(['calendar_month','billing_cycle']),start_date:z.string(),end_date:z.string(),
 start_at:z.iso.datetime({offset:true}),end_at:z.iso.datetime({offset:true}),
 previous_start_date:z.string(),timezone:z.string(),billing_start_day:z.number().int().min(1).max(31),
 quota_gb:z.number().int().positive().max(100000).nullable().optional(),policy_revision:z.string(),current:usageTotalsSchema,previous:usageTotalsSchema,
});
export type UsageTotals=z.infer<typeof usageTotalsSchema>;
