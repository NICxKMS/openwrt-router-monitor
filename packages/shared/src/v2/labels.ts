import {z} from 'zod';
export const clientIdSchema=z.string().regex(/^[a-f0-9]{32}$/);
export const displayNameSchema=(max:number)=>z.string().trim().min(1).max(max).refine(v=>!/[\x00-\x1f\x7f-\x9f]/.test(v));
export const clientNameSchema=z.object({client_id:clientIdSchema,name:displayNameSchema(80)}).strict();
export const clientNamesSchema=z.array(clientNameSchema).max(256).refine(v=>new Set(v.map(x=>x.client_id)).size===v.length);
