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

import {coverageStreams,agentCoverageSchema} from '../../packages/shared/src/v2/coverage';
import {readFileSync} from 'node:fs';
const coverageDetail={coverage:{version:1,streams:{traffic:[2,1,3,0,4,1]}},local_loss_count:5,skipped_slots:2,server_rejected_count:4,reader_dropped_occurrences:null,queue_allocated_kb:16,adaptive_active:0,source_uptime_s:10};
it('validates typed coverage snapshots and rejects unknown keys, negative and inconsistent counts',()=>{
 const health={...base,stream:'agent_health',interval_start_ms:null,status:'partial',detail:coverageDetail};
 expect(observationSchema.safeParse(health).success).toBe(true);
 for(const detail of [
  {local_loss_count:0},
  {...coverageDetail,local_loss_count:0},
  {...coverageDetail,coverage:{version:1,streams:{arbitrary:[2,1,3,0,4,1]}}},
  {...coverageDetail,coverage:{version:1,streams:{traffic:[2,-1,3,0,4,1]}}},
  {...coverageDetail,coverage:{version:1,streams:{traffic:[2,1,3,0,4,1,1]}}},
  {...coverageDetail,hostname:'private'},
 ])expect(observationSchema.safeParse({...health,detail}).success).toBe(false);
});
it('keeps native ledger streams aligned with wire and bounds the saturated snapshot',()=>{
 const awk=readFileSync(new URL('../../openwrt/nicx-telemetry/files/usr/lib/nicx-telemetry/v2-coverage.awk',import.meta.url),'utf8');
 expect(awk.match(/count=split\("([^"]+)"/)?.[1].split(' ')).toEqual(coverageStreams);
 const max=999999999,detail={...coverageDetail,coverage:{version:1,streams:Object.fromEntries(coverageStreams.map(s=>[s,Array(6).fill(max)]))},local_loss_count:max,skipped_slots:max,server_rejected_count:max};
 expect(agentCoverageSchema.safeParse(detail).success).toBe(true);
 expect(observationSchema.safeParse({...base,stream:'agent_health',interval_start_ms:null,status:'partial',detail}).success).toBe(true);
});

it('validates independent uplink counters and exact aggregate equality without coercing strings',()=>{
 const wan={ifindex:1,rx_bytes_delta:'18446744073709551615',tx_bytes_delta:'0'};
 const usbwan={ifindex:2,rx_bytes_delta:'0',tx_bytes_delta:'0'};
 const good={...traffic,detail:{uplinks:{wan,usbwan}}};
 expect(observationSchema.safeParse(good).success).toBe(true);
 const partial={...good,status:'partial',values:{rx_bytes_delta:null,tx_bytes_delta:null},detail:{uplinks:{wan}}};
 expect(observationSchema.safeParse(partial).success).toBe(true);
 for(const bad of [
  {...good,values:{...good.values,rx_bytes_delta:'not-an-integer'}},
  {...good,detail:{uplinks:{wan:{...wan,ifindex:0}}}},
  {...partial,interval_start_ms:null},
  {...partial,status:'unavailable'},
  {...good,detail:{uplinks:{wan,usbwan:{...usbwan,ifindex:1}}}},
  {...good,detail:{uplinks:{wan,usbwan:{...usbwan,rx_bytes_delta:'1'}}}},
  {...good,detail:{uplinks:{wan:{...wan,rx_bytes_delta:'00'}}}},
  {...good,detail:{uplinks:{wan:{...wan,rx_bytes_delta:'18446744073709551616'}}}},
  {...good,detail:{uplinks:{lan:wan}}},
  {...good,detail:{uplinks:{}}},
 ])expect(observationSchema.safeParse(bad).success).toBe(false);
});

it('validates clock provenance shape while permitting downgrade of stale evidence',()=>{
 const clock_proof={start_epoch:id,end_epoch:id,start_sync_ms:0,end_sync_ms:0};
 expect(observationSchema.safeParse({...traffic,detail:{clock_proof}}).success).toBe(true);
 expect(observationSchema.safeParse({...traffic,detail:{clock_proof:null}}).success).toBe(true);
 expect(observationSchema.safeParse({...traffic,detail:{clock_proof:{...clock_proof,end_sync_ms:10001}}}).success).toBe(true);
 for(const proof of [{...clock_proof,start_epoch:'invalid'},{...clock_proof,start_sync_ms:-1},{...clock_proof,end_sync_ms:'10000'},{...clock_proof,extra:true}])
  expect(observationSchema.safeParse({...traffic,detail:{clock_proof:proof}}).success).toBe(false);
});

import {wallCoverageSchema} from '../../packages/shared/src/v2/billing';
it('validates wall coverage as exact nonnegative integer durations with reconciled gaps',()=>{
 const v={elapsed_ms:'100000',rx_observed_wall_ms:'75000',tx_observed_wall_ms:'100000',rx_unconfirmed_ms:'25000',tx_unconfirmed_ms:'0',rx_fragment_limit:false,tx_fragment_limit:false,retention_limited:false};
 expect(wallCoverageSchema.safeParse(v).success).toBe(true);
 for(const bad of [{...v,rx_observed_wall_ms:'100001'},{...v,tx_unconfirmed_ms:'1'},{...v,elapsed_ms:'invalid'},{...v,rx_observed_wall_ms:'-1'},{...v,tx_unconfirmed_ms:0},{...v,extra:true}])
  expect(wallCoverageSchema.safeParse(bad).success).toBe(false);
});

import {sanitizeCollectorDetail} from '../../packages/shared/src/v2/collector-detail';
it('requires pseudonymous Wi-Fi clients and fixed collector shapes',()=>{
 const radio={name:'wlan0',stations_available:true,stations:1,clients:[{client_id:'a'.repeat(32),signal_dbm:-45,rx_bytes:'18446744073709551615'}],survey:{}};
 const item={...base,stream:'wifi',interval_start_ms:null,status:'partial',detail:{wifi:{available:true,radios:[radio]},wifi_uptime_s:10}};
 expect(observationSchema.safeParse(item).success).toBe(true);
 for(const extra of [{ssid:'private'}, {client_id:'aa:bb:cc:dd:ee:ff'}, {rx_bytes:123}]){
  expect(observationSchema.safeParse({...item,detail:{...item.detail,wifi:{available:true,radios:[{...radio,clients:[{...radio.clients[0],...extra}]}]}}}).success).toBe(false);
 }
 const unavailable={...item,detail:{wifi:{available:false,radios:[]},wifi_uptime_s:10}};
 expect(observationSchema.safeParse(unavailable).success).toBe(false);
 expect(observationSchema.safeParse({...unavailable,status:'unavailable'}).success).toBe(true);
});
it('distinguishes disabled probes, unavailable sources and valid zero counts',()=>{
 const item=(stream:string,status:string,detail:unknown)=>({...base,stream,interval_start_ms:null,status,detail});
 const disabled={connectivity:{reason:'optional probes disabled'},connectivity_uptime_s:10};
 expect(observationSchema.safeParse(item('connectivity','skipped',disabled)).success).toBe(true);
 expect(observationSchema.safeParse(item('connectivity','valid',disabled)).success).toBe(false);
 const f={firewall:{conntrack_count:0,conntrack_max:null,flow_offloading:null,flow_offloading_hw:null},source_uptime_s:10};
 expect(observationSchema.safeParse(item('conntrack','partial',f)).success).toBe(true);
 expect(observationSchema.safeParse(item('conntrack','valid',f)).success).toBe(false);
 const fs={storage:{tmp:{total_kb:100,used_kb:10,available_kb:90}},source_uptime_s:10};
 expect(observationSchema.safeParse(item('filesystem','partial',fs)).success).toBe(true);
 expect(observationSchema.safeParse(item('filesystem','valid',fs)).success).toBe(false);
 expect(observationSchema.safeParse(item('process_cpu','partial',{processes_cpu:[{name:'task',pid:1,cpu_pct:50,cmdline:'private'}],processes_uptime_s:10})).success).toBe(false);
 for(const stream of ['wifi','filesystem','agent_health','process_cpu','hardware']){
  expect(observationSchema.safeParse(item(stream,'unavailable',{collection_failure:true})).success).toBe(true);
  expect(observationSchema.safeParse(item(stream,'valid',{collection_failure:true})).success).toBe(false);
 }
});
it('removes address keys recursively and preserves typed log timestamps',()=>{
 const d={nested:{'192.168.1.2':1,'aa:bb:cc:dd:ee:ff':2,ok:'safe'}};
 expect(sanitizeCollectorDetail('hardware',d)).toEqual({nested:{ok:'safe'}});
 const event={severity:5,service:'kernel',message:'client 192.168.1.2',first_at:'2026-12-01T08:00:20Z',last_at:'2026-12-01T08:00:25Z'};
 const cleaned=sanitizeCollectorDetail('logs',event);
 expect(cleaned).toEqual({...event,message:'client [ip]'});
 expect(observationSchema.safeParse({...base,stream:'logs',interval_start_ms:null,detail:cleaned}).success).toBe(true);
});

it('validates rich queue, service, routing and process projections without private source fields',()=>{
 const item=(stream:string,detail:unknown,status='partial')=>({...base,stream,interval_start_ms:null,status,detail});
 const q={qdiscs:null,qdisc_status:'oversize',qdisc_uptime_s:10};
 expect(observationSchema.safeParse(item('sqm',q,'unavailable')).success).toBe(true);
 expect(observationSchema.safeParse(item('sqm',q)).success).toBe(false);
 const tin={cake_tins:{queues:[{interface:'wan0',handle:'1:',tins:[{name:'Voice',bytes:'0',avg_delay_ms:0}]}],queue_count:1,reported_count:1},cake_tins_uptime_s:10};
 expect(observationSchema.safeParse(item('cake_tins',tin)).success).toBe(true);
 expect(observationSchema.safeParse(item('cake_tins',{...tin,cake_tins:{...tin.cake_tins,reported_count:2}})).success).toBe(false);
 const route={routing_status:{status:'observed',total_interfaces:1,rows:[{interface:'wan',protocol:'dhcp',up:true}]},routing_status_uptime_s:10};
 expect(observationSchema.safeParse(item('routing',route)).success).toBe(true);
 expect(observationSchema.safeParse(item('routing',{...route,routing_status:{...route.routing_status,rows:[{...route.routing_status.rows[0],address:'192.168.0.1'}]}})).success).toBe(false);
 const services={services:{dnsmasq:true,firewall:null},service_checks:{firewall:'nft_query_unknown','adblock-fast':'procd_status_unavailable'},source_uptime_s:10,adguard_stats:{status:'observed',queries:100,blocked_filtering:0,requested_window_s:3600,blocked_pct:0}};
 expect(observationSchema.safeParse(item('services',services)).success).toBe(true);
 expect(observationSchema.safeParse(item('services',{...services,adguard_stats:{...services.adguard_stats,top_queries:['private.example']}})).success).toBe(false);
 const failed={process_accounting:{reason:'scan timed out or unavailable'},process_groups:[],processes:[],processes_uptime_s:10};
 expect(observationSchema.safeParse(item('process_memory',failed,'unavailable')).success).toBe(true);
 expect(observationSchema.safeParse(item('process_memory',failed)).success).toBe(false);
});
