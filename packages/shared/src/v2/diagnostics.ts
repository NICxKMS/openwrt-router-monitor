import {z} from 'zod';
import {collectorDetails} from './collector-detail';
import {jsonStorageBytes} from '../index';
export const diagnosticKind=z.enum(['system','ppe','edma','packages']);
export const diagnosticJob=z.object({id:z.uuid(),kind:diagnosticKind,expires_at:z.iso.datetime({offset:true})}).strict();
export const diagnosticRequests=z.array(diagnosticJob.extend({
 created_at:z.iso.datetime({offset:true}),status:z.enum(['pending','claimed','expired','completed','cancelled','failed']),
 failure_reason:z.enum(['capture_unavailable','capacity_priority']).nullable().optional(),
 completed_at:z.iso.datetime({offset:true}).nullable(),producer_key:z.string().nullable(),
 result_seq:z.number().int().nonnegative().nullable(),
})).max(50);


// Match the actual bounded parsers, not arbitrary debugfs text. Numeric
// indices are hardware table/ring indices, not client identities.
const obj=<T extends z.ZodRawShape>(shape:T)=>z.object(shape).strict();
const count=z.number().int().nonnegative().max(1024);
const uptime=z.number().finite().nonnegative();
const uint=z.string().regex(/^(0|[1-9][0-9]{0,19})$/).refine(v=>v.length<20||v<='18446744073709551615');
const uint32=uint.refine(v=>v.length<10||(v.length===10&&v<='4294967295'));
const bounded=(max:number)=>uint32.refine(v=>Number(v)<=max);
const index=(max:number)=>z.number().int().min(0).max(max);
const ppeRow=(scope:string,max:number,counters:z.ZodRawShape)=>obj({scope:z.literal(scope),index:index(max),counters:obj(counters)});
const ppeSources={
 bm:z.union([ppeRow('silent_drop',255,{drops:uint32}),ppeRow('overflow_drop',255,{drops:uint32}),ppeRow('buffer',255,{used:bounded(2047),react:bounded(511)})]),
 parse:ppeRow('parse',255,{tunnel:uint32,ingress:uint32}),
 port_rx:z.union([ppeRow('port_rx',255,{rx:uint32,drops:uint32}),ppeRow('vport_rx',255,{rx:uint32,drops:uint32})]),
 vlan_rx:ppeRow('vlan_rx',63,{rx:uint32}),
 l2_forward:ppeRow('l2',63,{rx:uint32,drops:uint32}),
 cpu_code:z.union([ppeRow('cpu_code',255,{packets:uint32}),obj({scope:z.literal('drop_code'),index:index(7),code:index(127),counters:obj({packets:uint32})})]),
 vlan_tx:ppeRow('vlan_tx',63,{tx:uint32}),
 port_tx:z.union([ppeRow('port_tx',255,{tx:uint32,drops:uint32}),ppeRow('vport_tx',255,{tx:uint32,drops:uint32})]),
 qm:ppeRow('queue',299,{tx:uint32,pending:bounded(8191),drops:uint32}),
};
const edmaRow=(scope:string,counters:string[],errors=false)=>obj({
 scope:z.literal(scope),index:errors?z.null():index(255),
 counters:obj(Object.fromEntries(counters.map(key=>[key,uint.optional()]))).refine(v=>Object.keys(v).length>0),
});
const edmaSources={
 rx_ring_stats:z.union([edmaRow('rxdesc',['src_port_inval','src_port_inval_type','src_port_inval_netdev']),edmaRow('rxfill',['alloc_failed','page_alloc_failed'])]),
 tx_ring_stats:z.union([edmaRow('txcmpl',['invalid_buffer','errors','desc_with_more_bit','no_pending_desc']),edmaRow('txdesc',['no_desc_avail','tso_max_seg_exceed'])]),
 err_stats:edmaRow('errors',['axi_read_error','axi_write_error','Rx_descriptor_fifo_full','Rx_buffer_size_error','Tx_SRAM_full','Tx_data_length_error','Tx_timeout','Tx_completion_buffer_full'],true),
};
const expectedFields:Record<string,number>={errors:8,rxdesc:3,rxfill:2,txcmpl:4,txdesc:2};
const source=<T extends z.ZodType>(row:T,edma:boolean)=>z.union([
 obj({status:z.enum(['unavailable','read_failed_or_oversize','deadline_exceeded','report_budget_exceeded']),rows:z.array(z.never()).length(0)}),
 obj({status:z.enum(edma?['invalid_response','unrecognized']:['invalid_response']),total_rows:count,rows:z.array(z.never()).length(0)}),
 obj({status:z.enum(edma?['observed','observed_partial']:['observed_sparse']),total_rows:count,rows:z.array(row).max(edma?64:8)}).superRefine((v,c)=>{
  const rows=v.rows as {scope:string,index:number|null,code?:number,counters:Record<string,string>}[];
  if(v.total_rows<rows.length||new Set(rows.map(r=>r.scope+':'+r.index+':'+(r.code??''))).size!==rows.length||
     (v.status==='observed'&&rows.some(r=>Object.keys(r.counters).length!==expectedFields[r.scope])))
   c.addIssue({code:'custom',message:'Inconsistent diagnostic row coverage'});
 }),
]);
const snapshot=<T extends Record<string,z.ZodType>>(sources:T,edma:boolean)=>obj({
 started_uptime_s:uptime,finished_uptime_s:uptime,
 sources:obj(Object.fromEntries(Object.entries(sources).map(([k,v])=>[k,source(v,edma)]))),
}).refine(v=>v.finished_uptime_s>=v.started_uptime_s,'Diagnostic time moved backwards');
const unavailable=obj({status:z.literal('unavailable_or_oversize')});
// Bounded installed inventory, never arbitrary APK metadata or commands.
export const packageInventorySnapshot=z.union([unavailable,obj({
 status:z.enum(['observed','observed_partial']),
 started_uptime_s:uptime,finished_uptime_s:uptime,
 rows:z.array(obj({
  name:z.string().regex(/^[A-Za-z0-9_.+~-]{1,128}$/),
  version:z.string().regex(/^[A-Za-z0-9_.+~:-]{1,128}$/),
 })).max(256),
 total_rows:z.number().int().min(0).max(1024).nullable(),
}).superRefine((v,c)=>{
 if(v.finished_uptime_s<v.started_uptime_s||
    !v.rows.every((row,i)=>i===0||v.rows[i-1].name<row.name)||
    (v.status==='observed'?v.total_rows!==v.rows.length:v.total_rows!==null&&v.total_rows<=v.rows.length)||
    jsonStorageBytes(v)>12000)
  c.addIssue({code:'custom',message:'Inconsistent or oversized package inventory'});
})]);
export type PackageInventorySnapshot=z.infer<typeof packageInventorySnapshot>;
export const diagnosticSnapshots={
 system:z.union([unavailable,collectorDetails.hardware]),
 ppe:z.union([unavailable,snapshot(ppeSources,false)]),
 edma:z.union([unavailable,snapshot(edmaSources,true)]),
 packages:packageInventorySnapshot,
};
export function validateDiagnosticSnapshot(kind:z.infer<typeof diagnosticKind>,value:unknown){
 return diagnosticSnapshots[kind].safeParse(value).success;
}
export const diagnosticResult=obj({kind:diagnosticKind,request_id:z.uuid(),snapshot:z.record(z.string(),z.unknown())}).superRefine((v,c)=>{
 if(!validateDiagnosticSnapshot(v.kind,v.snapshot))c.addIssue({code:'custom',message:'Invalid diagnostic snapshot'});
}).nullable();
