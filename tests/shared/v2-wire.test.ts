import {describe,it,expect} from 'vitest';
import {batchV2Schema,observationSchema} from '../../packages/shared/src/v2/wire';
const id='11111111-1111-4111-8111-111111111111';
const base={seq:1,policy_revision:1,source_ms:10000,interval_start_ms:0,observed_at:null,status:'valid'};
const traffic={...base,stream:'traffic',values:{rx_bytes_delta:'18446744073709551615',tx_bytes_delta:'0'}};
const batch={schema_version:2,device_id:id,boot_id:id,producer_id:id,batch_id:id,sent_uptime_ms:60000,items:[traffic]};
describe('V2 observation envelope',()=>{
 it('preserves exact unsigned counter strings and independent identities',()=>{
  expect(batchV2Schema.parse({...batch,items:[traffic,{...base,stream:'cpu',values:{cpu_pct:0,load1:0}}]}).items[0]).toEqual(traffic);
 });
 it('rejects invalid unsigned counter values and noncanonical encodings',()=>{
  for(const value of ['18446744073709551616','00','-1',9007199254740992])
   expect(observationSchema.safeParse({...traffic,values:{...traffic.values,rx_bytes_delta:value}}).success).toBe(false);
 });
 it('rejects fabricated counter intervals, duplicate IDs and future source timestamps',()=>{
  expect(observationSchema.safeParse({...traffic,interval_start_ms:null}).success).toBe(false);
  expect(batchV2Schema.safeParse({...batch,items:[traffic,traffic]}).success).toBe(false);
  expect(batchV2Schema.safeParse({...batch,sent_uptime_ms:9999}).success).toBe(false);
 });
 it('distinguishes missing measurements from zero and rejects foreign typed fields',()=>{
  expect(observationSchema.safeParse({...traffic,status:'unavailable'}).success).toBe(false);
  expect(observationSchema.safeParse({...traffic,status:'unavailable',values:{rx_bytes_delta:null,tx_bytes_delta:null}}).success).toBe(true);
  expect(observationSchema.safeParse({...base,stream:'cpu',values:{cpu_pct:0,load1:0,temp_c:10}}).success).toBe(false);
  expect(observationSchema.safeParse({...base,stream:'memory',values:{mem_total_kb:null,mem_available_kb:1}}).success).toBe(false);
 });
 it('bounds per-stream points, detail bytes and unknown fields',()=>{
  expect(batchV2Schema.safeParse({...batch,items:Array.from({length:13},(_,i)=>({...traffic,seq:i}))}).success).toBe(false);
  expect(observationSchema.safeParse({...base,stream:'wifi',detail:{data:'x'.repeat(13000)}}).success).toBe(false);
  expect(batchV2Schema.safeParse({...batch,unexpected:true}).success).toBe(false);
 });
});

it('admits bounded event classes and rejects invalid severity, state kind and event intervals',()=>{
 const common={...base,interval_start_ms:null};
 const log={...common,stream:'logs',detail:{severity:5,service:'kernel',message:'hello'}};
 const critical={...log,stream:'critical',detail:{...log.detail,severity:2}};
 const structural={...common,stream:'structural',detail:{kind:'timezone',payload:{zone:'Asia/Kolkata'}}};
 const diagnostic={...common,stream:'diagnostics',detail:{kind:'edma',request_id:id,snapshot:{rows:[]}}};
 expect(batchV2Schema.safeParse({...batch,items:[log,critical,structural,diagnostic]}).success).toBe(true);
 for(const bad of [{...critical,detail:log.detail},{...structural,detail:{kind:'unknown',payload:{}}},{...diagnostic,interval_start_ms:0},{...log,status:'skipped'}])
  expect(observationSchema.safeParse(bad).success).toBe(false);
});
