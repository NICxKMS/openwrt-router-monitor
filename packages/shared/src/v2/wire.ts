import {z} from 'zod';
import {agentCoverageSchema} from './coverage';
import {validateDiagnosticSnapshot} from './diagnostics';
import {validateCollectorDetail,collectionFailure,validateCoreDetail,validateStructuralDetail,fixedUplinkCountersSchema,dynamicUplinkCountersSchema} from './collector-detail';
import {uplinkScopeIdsSchema} from './billing';
import {jsonObject,jsonStorageBytes,MAX_BODY_BYTES} from '../index';
import {streams,allStreams,type ObservationStreamId,type StreamId} from './streams';

const integer=z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);
const monotonic=integer.max(1e13);
const uint64=z.string().regex(/^(0|[1-9][0-9]{0,19})$/).refine(v=>v.length<20||v<='18446744073709551615');
const base={
 seq:integer,policy_revision:integer,source_ms:monotonic,interval_start_ms:monotonic.nullable(),
 observed_at:z.iso.datetime({offset:true}).nullable(),
 status:z.enum(['valid','partial','unavailable','unsupported','skipped']),
};
const detail=jsonObject.optional();
const clockProofSchema=z.object({start_epoch:z.uuid(),end_epoch:z.uuid(),start_sync_ms:monotonic,end_sync_ms:monotonic}).strict();

const coreStreams=['cpu','memory','traffic','temperature'] as const;
const extraStreams=Object.keys(streams).filter(id=>!coreStreams.includes(id as typeof coreStreams[number])) as [Exclude<StreamId,typeof coreStreams[number]>,...Exclude<StreamId,typeof coreStreams[number]>[]];
export const structuralKinds=['cadence','timezone','capabilities','package_dependencies','sqm_config','inventory'] as const;
const pgText=(s:string)=>!s.includes('\u0000')&&!/[\uD800-\uDFFF]/u.test(s);
const logFields={severity:z.number().int().min(0).max(7),service:z.string().max(80).refine(pgText),message:z.string().min(1).max(1024).refine(pgText),message_omitted:z.literal('byte_budget').optional(),count:z.number().int().min(1).max(1000000).optional(),first_at:z.iso.datetime({offset:true}).optional(),last_at:z.iso.datetime({offset:true}).optional()};
const typed=<T extends z.ZodRawShape>(shape:T)=>z.object(shape).strict();
export const observationSchema=z.discriminatedUnion('stream',[
 typed({...base,stream:z.literal('cpu'),values:typed({cpu_pct:z.number().min(0).max(100).nullable(),load1:z.number().finite().nonnegative().nullable()}),detail}),
 typed({...base,stream:z.literal('memory'),values:typed({mem_total_kb:integer.positive().nullable(),mem_available_kb:integer.nullable()}),detail}),
 typed({...base,stream:z.literal('traffic'),interval_start_at:z.iso.datetime({offset:true}).nullable().optional(),values:typed({rx_bytes_delta:uint64.nullable(),tx_bytes_delta:uint64.nullable()}),detail}),
 typed({...base,stream:z.literal('temperature'),values:typed({temp_c:z.number().min(-100).max(200).nullable()}),detail}),
 typed({...base,stream:z.enum(extraStreams),detail:jsonObject}),
 typed({...base,stream:z.literal('structural'),detail:typed({kind:z.enum(structuralKinds),payload:jsonObject})}),
 typed({...base,stream:z.literal('logs'),detail:typed({...logFields,severity:z.number().int().min(4).max(7)})}),
 typed({...base,stream:z.literal('critical'),detail:typed({...logFields,severity:z.number().int().min(0).max(3)})}),
 typed({...base,stream:z.literal('diagnostics'),detail:typed({kind:z.enum(['system','ppe','edma']),request_id:z.uuid(),snapshot:jsonObject})}),
]).superRefine((item,ctx)=>{
 const fail=(message:string)=>ctx.addIssue({code:'custom',message});
 if(item.interval_start_ms!==null&&item.interval_start_ms>=item.source_ms)fail('Invalid observation interval');
 if(item.stream in allStreams && !(item.stream in streams) && (item.status!=='valid'||item.interval_start_ms!==null))fail('Events require a valid instantaneous observation');
 if((item.stream==='logs'||item.stream==='critical')&&item.detail.first_at&&item.detail.last_at&&Date.parse(item.detail.first_at)>Date.parse(item.detail.last_at))fail('Invalid log timestamp order');
 if((item.stream==='logs'||item.stream==='critical')&&item.detail.message_omitted&&item.detail.message!=='[message omitted: byte budget]')fail('Invalid log omission marker');
 if(item.stream==='diagnostics'&&!validateDiagnosticSnapshot(item.detail.kind,item.detail.snapshot))fail('Invalid diagnostic snapshot');
 if(!validateCoreDetail(item.stream,item.detail))fail('Invalid core detail');
 if((item.stream==='cpu'||item.stream==='memory'||item.stream==='traffic')&&item.detail?.detail_omitted==='byte_budget'&&item.status==='valid')fail('Omitted core detail must not claim full availability');
 if(item.stream==='structural'&&!validateStructuralDetail(item.detail.kind,item.detail.payload))fail('Invalid structural detail');
 if('values' in item){
  const values=item.values as Record<string,unknown>;
  const hasValues=Object.values(values).some(v=>v!==null);
  if(!['valid','partial'].includes(item.status)&&hasValues)fail('Unavailable observation contains measurements');
  if(item.status==='valid'&&!hasValues)fail('Valid core observation needs a measurement');
  if(item.stream==='traffic'&&hasValues&&item.interval_start_ms!==null&&item.source_ms-item.interval_start_ms>3600000)fail('Traffic interval exceeds admission bound');
  if((values.cpu_pct!=null||values.rx_bytes_delta!=null||values.tx_bytes_delta!=null)&&item.interval_start_ms===null)fail('Counter measurement needs interval');
  if(typeof values.mem_available_kb==='number'&&(typeof values.mem_total_kb!=='number'||values.mem_available_kb>values.mem_total_kb))fail('Invalid memory total');
 }
 if(item.stream==='traffic'&&item.detail&&'clock_proof' in item.detail&&!clockProofSchema.nullable().safeParse(item.detail.clock_proof).success)fail('Invalid traffic clock proof');
 if(item.stream==='traffic'&&item.detail&&('uplinks' in item.detail||'uplink_scope_ids' in item.detail)){
  const dynamic='uplink_scope_ids' in item.detail;
  const expected=dynamic?uplinkScopeIdsSchema.safeParse(item.detail.uplink_scope_ids):null;
  const parsed=dynamic?dynamicUplinkCountersSchema.safeParse(item.detail.uplinks):fixedUplinkCountersSchema.safeParse(item.detail.uplinks);
  if(!parsed.success||(dynamic&&!expected?.success))fail('Invalid uplink counters or expected membership');
  else {
   const rows=Object.values(parsed.data);
   if(new Set(rows.map(r=>r.ifindex)).size!==rows.length)fail('Shared uplink device');
   if(rows.length&&(item.interval_start_ms===null||item.source_ms-item.interval_start_ms>3600000||!['valid','partial'].includes(item.status)))fail('Invalid uplink interval');
   if(dynamic&&expected?.success&&Object.keys(parsed.data).some(k=>!expected.data.includes(k)))fail('Observed uplink not configured');
   for(const field of ['rx_bytes_delta','tx_bytes_delta'] as const){
    const value=item.values[field];
    const sum=rows.reduce((total,row)=>total+BigInt(row[field]),0n);
    if(dynamic&&expected?.success){
     const exact=rows.length>0&&rows.length===expected.data.length&&sum<=18446744073709551615n?sum.toString():null;
     if(value!==exact||(exact===null&&item.status==='valid'))fail('Aggregate does not match complete configured membership');
    }else if(value!==null&&(!uint64.safeParse(value).success||!rows.length||sum!==BigInt(value)))fail('Aggregate differs from uplink counters');
   }
  }
 }
 if(item.stream in streams&&!validateCollectorDetail(item.stream,item.status,item.detail))fail('Invalid collector detail');
 if(item.stream==='agent_health'&&!collectionFailure.safeParse(item.detail).success&&!agentCoverageSchema.safeParse(item.detail).success)
  fail('Invalid agent coverage snapshot');
 if(jsonStorageBytes(item)>allStreams[item.stream].maxItemBytes)fail('Stream item exceeds byte budget');
});

export const batchV2Schema=z.object({
 schema_version:z.literal(2),device_id:z.uuid().transform(v=>v.toLowerCase()),boot_id:z.uuid().transform(v=>v.toLowerCase()),producer_id:z.uuid().transform(v=>v.toLowerCase()),batch_id:z.uuid().transform(v=>v.toLowerCase()),
 sent_uptime_ms:monotonic,items:z.array(observationSchema).max(128),
}).strict().superRefine((batch,ctx)=>{
 const fail=(message:string)=>ctx.addIssue({code:'custom',message});
 const ids=new Set<string>(),counts=new Map<ObservationStreamId,number>();
 for(const item of batch.items){
  const id=item.stream+':'+item.seq;
  if(ids.has(id))fail('Duplicate item in batch');
  ids.add(id);
  if(item.source_ms>batch.sent_uptime_ms)fail('Observation after batch seal');
  const count=(counts.get(item.stream)||0)+1;counts.set(item.stream,count);
  if(count>allStreams[item.stream].maxPoints)fail('Stream batch point limit');
 }
 if(jsonStorageBytes(batch)>MAX_BODY_BYTES)fail('Expanded batch exceeds byte budget');
});
export type ObservationV2=z.infer<typeof observationSchema>;
export type BatchV2=z.infer<typeof batchV2Schema>;
