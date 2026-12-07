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
  const log={...base,stream:'logs',interval_start_ms:null,detail:{severity:5,service:'kernel',message:'界'.repeat(700)}};
  expect(observationSchema.safeParse({...log,detail:{...log.detail,message:'界'.repeat(10)}}).success).toBe(true);
  const oversized=observationSchema.safeParse(log);expect(oversized.success).toBe(false);
  if(!oversized.success)expect(oversized.error.issues.some(i=>/byte/i.test(i.message))).toBe(true);
  expect(batchV2Schema.safeParse({...batch,unexpected:true}).success).toBe(false);
 });
});

it('admits bounded event classes and rejects invalid severity, state kind and event intervals',()=>{
 const common={...base,interval_start_ms:null};
 const log={...common,stream:'logs',detail:{severity:5,service:'kernel',message:'hello'}};
 const critical={...log,stream:'critical',detail:{...log.detail,severity:2}};
 const structural={...common,stream:'structural',detail:{kind:'timezone',payload:{zone:'Asia/Kolkata'}}};
 const diagnostic={...common,stream:'diagnostics',detail:{kind:'edma',request_id:id,snapshot:{status:'unavailable_or_oversize'}}};
 expect(batchV2Schema.safeParse({...batch,items:[log,critical,structural,diagnostic]}).success).toBe(true);
 for(const bad of [{...critical,detail:log.detail},{...structural,detail:{kind:'unknown',payload:{}}},{...diagnostic,interval_start_ms:0},{...log,status:'skipped'}])
  expect(observationSchema.safeParse(bad).success).toBe(false);
});

import {coverageStreams,coverageReasons,agentCoverageSchema} from '../../packages/shared/src/v2/coverage';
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
 const native=(file:string)=>readFileSync(new URL('../../openwrt/nicx-telemetry/src/'+file,import.meta.url),'utf8');
 const registry=native('schedule.c').match(/const struct nv_definition nv_registry\[NV_STREAM_COUNT\] = \{([\s\S]*?)\};/)?.[1];
 expect(registry).toBeDefined();
 const names=registry!.trim().split('\n').map(line=>{
  const row=line.trim().match(/^ROW\(\d+,([a-z_]+),[^()]+\),?$/);
  expect(row).not.toBeNull();
  return row![1];
 });
 // Only the historical shell ledger emitted "unknown". Keep that wire
 // admission case explicit; the current native producer emits registry rows.
 expect(coverageStreams).toEqual([...names,'unknown']);
 expect(native('schedule.h').match(/^#define NV_STREAM_COUNT (\d+)$/m)?.[1]).toBe(String(names.length));
 const header=native('spool.h');
 const reasons=header.match(/enum nv_loss_reason\s*\{([^}]+)\}/)?.[1].split(',').map(x=>x.trim());
 expect(reasons).toEqual([...coverageReasons.map(x=>'NV_'+x.toUpperCase()),'NV_LOSS_REASONS']);
 expect(header).toMatch(/^#define NV_LOSS_MAX UINT32_C\(999999999\)$/m);
 // Independent literal totals match the native driver regression, plus a
 // separate stream to distinguish cross-row accumulation from single rows.
 const mixed={...coverageDetail,coverage:{version:1,streams:{memory:[3,2,4,5,6,7],traffic:[8,1,2,3,4,5]}},
  local_loss_count:29,skipped_slots:11,server_rejected_count:10};
 expect(agentCoverageSchema.safeParse(mixed).success).toBe(true);
 for(const key of ['local_loss_count','skipped_slots','server_rejected_count'] as const)
  expect(agentCoverageSchema.safeParse({...mixed,[key]:mixed[key]+1}).success).toBe(false);
 const max=999999999,detail={...coverageDetail,coverage:{version:1,streams:Object.fromEntries(coverageStreams.map(s=>[s,Array(6).fill(max)]))},local_loss_count:max,skipped_slots:max,server_rejected_count:max};
 expect(agentCoverageSchema.safeParse(detail).success).toBe(true);
 expect(agentCoverageSchema.safeParse({...detail,uncertain_slow_streams:['wifi','hardware'],uncertain_fast_streams:['traffic','cpu']}).success).toBe(true);
 expect(agentCoverageSchema.safeParse({...detail,uncertain_fast_streams:['wifi']}).success).toBe(false);
 expect(agentCoverageSchema.safeParse({...detail,uncertain_fast_streams:['traffic','traffic']}).success).toBe(false);
 expect(agentCoverageSchema.safeParse({...detail,uncertain_slow_streams:['wifi','wifi']}).success).toBe(false);
 expect(agentCoverageSchema.safeParse({...detail,uncertain_slow_streams:['traffic']}).success).toBe(false);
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
 const d={nested:{'192.168.1.2':1,'aa:bb:cc:dd:ee:ff':2,wifiPsk:'fixture',cookie:'fixture', ['nxe_'+'a'.repeat(64)]:1,ok:'safe'}};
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
 const services={services:{dnsmasq:true,firewall:null},service_checks:{firewall:'nft_query_unknown','adblock-fast':'procd_status_unavailable'},source_uptime_s:10,adguard_stats_uptime_s:10,adguard_stats:{status:'observed',queries:100,blocked_filtering:0,requested_window_s:3600,blocked_pct:0}};
 expect(observationSchema.safeParse(item('services',services)).success).toBe(true);
 // The native C serializer never emits these independent source-impossible
 // shapes, even when the HTTP envelope and individual fields look valid.
 const fromSource={services:services.services,service_checks:services.service_checks,source_uptime_s:services.source_uptime_s};
 expect(observationSchema.safeParse(item('services',{...fromSource,adguard_stats_uptime_s:10})).success).toBe(false);
 expect(observationSchema.safeParse(item('services',{...fromSource,adguard_stats:services.adguard_stats})).success).toBe(false);
 expect(observationSchema.safeParse(item('services',{...fromSource,adguard_stats_omitted:'combined_byte_budget'})).success).toBe(true);
 expect(observationSchema.safeParse(item('services',{...services,adguard_stats_omitted:'combined_byte_budget'})).success).toBe(false);
 const rate={min_kbps:10000,base_kbps:25000,max_kbps:95000};
 const auto={...services,services:{'cake-autorate':true},cake_autorate_config:{status:'observed',download:rate,upload:rate}};
 expect(observationSchema.safeParse(item('services',auto)).success).toBe(true);
 const direction={achieved_kbps:0,controller_rate_kbps:25000,delay_count:2,average_owd_delta_us:-100};
 const summary={status:'observed',record_age_s:2,download:direction,upload:direction};
 const changes={status:'observed',record_age_s:0,tail_attempts:1,last_requested_kbps:25000};
 expect(observationSchema.safeParse(item('services',{...auto,cake_autorate_summary:summary,cake_autorate_changes:changes})).success).toBe(true);
 expect(observationSchema.safeParse(item('services',{...auto,services:{'cake-autorate':false},cake_autorate_summary:summary})).success).toBe(false);
 expect(observationSchema.safeParse(item('services',{...auto,cake_autorate_changes:{...changes,tail_attempts:0}})).success).toBe(false);
 const sample={status:'observed',records:1,responses:{noerror:1,nxdomain:0,servfail:0,refused:0,other:0,unknown:0},cache_known:1,cache_hits:0,latency_known:1,average_processing_ms:0};
 const ad={...services.adguard_stats,query_log_enabled:true,query_log_sample:sample,protection:{safe_browsing:0,safe_search:3}};
 expect(observationSchema.safeParse(item('services',{...services,adguard_stats:ad})).success).toBe(true);
 expect(observationSchema.safeParse(item('services',{...services,adguard_stats:{...ad,query_log_enabled:false}})).success).toBe(false);
 expect(observationSchema.safeParse(item('services',{...services,adguard_stats:{...ad,query_log_sample:{...sample,cache_hits:2}}})).success).toBe(false);
 expect(observationSchema.safeParse(item('services',{...services,adguard_stats:{...ad,query_log_sample:{...sample,client:'private'}}})).success).toBe(false);

 expect(observationSchema.safeParse(item('services',{...auto,cake_autorate_config:{...auto.cake_autorate_config,download:{...rate,min_kbps:30000}}})).success).toBe(false);
 expect(observationSchema.safeParse(item('services',{...auto,cake_autorate_config:{status:'unavailable',download:rate}})).success).toBe(false);
 expect(observationSchema.safeParse(item('services',{...auto,cake_autorate_config:{...auto.cake_autorate_config,log:'private'}})).success).toBe(false);

 expect(observationSchema.safeParse(item('services',{...services,adguard_stats:{...services.adguard_stats,top_queries:['private.example']}})).success).toBe(false);
 const failed={process_accounting:{reason:'scan timed out or unavailable'},process_groups:[],processes:[],processes_uptime_s:10};
 expect(observationSchema.safeParse(item('process_memory',failed,'unavailable')).success).toBe(true);
 expect(observationSchema.safeParse(item('process_memory',failed)).success).toBe(false);
});

it('validates pressure baseline, directional CPU identity and fixed kernel projections',()=>{
 const item=(stream:string,detail:unknown,status='partial')=>({...base,stream,interval_start_ms:null,status,detail});
 const m={uptime_s:10,window_s:null,vm:[{name:'pgfault',total:100,delta:null,per_s:null}],slab:{total_kb:100,reclaimable_kb:20,unreclaimable_kb:80,reclaimable_delta_kb:null,unreclaimable_delta_kb:null},swap:{total_kb:0,free_kb:0},psi:[],zram:[]};
 const core={cpu:3,processed_delta:null,dropped_delta:null,time_squeeze_delta:null,received_rps_delta:null,flow_limit_delta:null,backlog:0,input_queue:0,process_queue:0};
 const t={uptime_s:11,window_s:null,cores:[core],softirq:[],invalid_rows:0,omitted_rows:0};
 const p={memory_activity:m,softnet:t,source_uptime_s:12};
 expect(observationSchema.safeParse(item('pressure',p)).success).toBe(true);
 expect(observationSchema.safeParse(item('pressure',{...p,softnet:{...t,cores:[core,core]}})).success).toBe(false);
 expect(observationSchema.safeParse(item('pressure',{...p,memory_activity:{...m,vm:[{...m.vm[0],delta:1}]}})).success).toBe(false);
 expect(observationSchema.safeParse(item('pressure',{...p,memory_activity:{...m,psi:[{resource:'cpu',scope:'full',avg10:0,avg60:0,avg300:0,total_usec:0,delta_usec:null,interval_pct:null}]}})).success).toBe(false);
 const missing={uptime_s:10,window_s:null,reason:'unavailable_or_timeout'};
 expect(observationSchema.safeParse(item('pressure',{memory_activity:missing,softnet:{...missing,cores:[]},source_uptime_s:10},'unavailable')).success).toBe(true);
 const irq={irq:100,action:'DP_EXT_IRQ-1',counts:['200','0'],delta:[10,0]};
 const h={hardware:{irq_rows:[irq],irq_omitted:0,irq_invalid:0,irq_cpu_count:2,irq_window_s:10,irq_cpu_ids:[0,3]},conntrack_events:null,hardware_uptime_s:10};
 expect(observationSchema.safeParse(item('hardware',h)).success).toBe(true);
 expect(observationSchema.safeParse(item('hardware',{...h,hardware:{...h.hardware,irq_rows:[{...irq,counts:['200']}]}})).success).toBe(false);
 expect(observationSchema.safeParse(item('hardware',{...h,private_key:'secret'})).success).toBe(false);
 expect(observationSchema.safeParse(item('hardware',{...h,steering:{irqs:[],queues:[{interface:'eth0',queue:'rx-0',rps_cpus:'f'}],queue_files_seen:1,queue_files_reported:1},steering_uptime_s:10})).success).toBe(true);
 expect(observationSchema.safeParse(item('hardware',{collection_failure:true,reason:'byte_budget'},'unavailable')).success).toBe(true);
});

it('rejects arbitrary core detail and private cadence/timezone payloads',()=>{
 const memory={...base,stream:'memory',interval_start_ms:null,values:{mem_total_kb:1000,mem_available_kb:300},detail:{mem_total_kb:1000,mem_available_kb:300,slab_kb:50}};
 expect(observationSchema.safeParse(memory).success).toBe(true);
 expect(observationSchema.safeParse({...memory,detail:{...memory.detail,hostname:'private'}}).success).toBe(false);
 expect(observationSchema.safeParse({...base,stream:'temperature',values:{temp_c:40},detail:{address:'private'}}).success).toBe(false);
 const iface={name:'eth0',role:'wan',rx_bytes:'18446744073709551615',tx_bytes:'0',rx_delta:0,tx_delta:0,elapsed_s:10,reset:false};
 expect(observationSchema.safeParse({...traffic,detail:{interfaces:[iface]}}).success).toBe(true);
 expect(observationSchema.safeParse({...traffic,detail:{interfaces:[{...iface,mac:'aa:bb:cc:dd:ee:ff'}]}}).success).toBe(false);
 const state={...base,stream:'structural',interval_start_ms:null,detail:{kind:'cadence',payload:{revision:1,streams:{cpu:{publish_ms:60000,sample_ms:10000,points:0}}}}};
 expect(observationSchema.safeParse(state).success).toBe(true);
 expect(observationSchema.safeParse({...state,detail:{...state.detail,payload:{...state.detail.payload,secret:'private'}}}).success).toBe(false);
 expect(observationSchema.safeParse({...state,detail:{kind:'timezone',payload:{zone:'Asia/Kolkata',hostname:'private'}}}).success).toBe(false);
});

it('enforces bounded structural inventory, capabilities and dependency metadata',()=>{
 const item=(kind:string,payload:unknown)=>({...base,stream:'structural',interval_start_ms:null,detail:{kind,payload}});
 const inv={agent_version:'1.2.0',model:'JIDU',kernel:'6.18.65',version:'SNAPSHOT',revision:'r1',target:'qualcommax/be1',description:'OpenWrt',kernel_config:{PSI:'y'}};
 expect(observationSchema.safeParse(item('inventory',inv)).success).toBe(true);
 expect(observationSchema.safeParse(item('inventory',{...inv,serial_number:'secret'})).success).toBe(false);
 expect(observationSchema.safeParse(item('inventory',{...inv,kernel_config:{UNKNOWN:'y'}})).success).toBe(false);
 const dep={package_dependencies:[{package:'dnsmasq-1.0',running_dependencies:[],resolved_package_count:1,unresolved_references:0,limited:false}],package_dependency_omitted:0};
 expect(observationSchema.safeParse(item('package_dependencies',dep)).success).toBe(true);
 expect(observationSchema.safeParse(item('package_dependencies',{...dep,configuration:'private'})).success).toBe(false);
 const sqm={sqm_config:{queue_count:1,reported_count:1,queues:[{section:'@queue[0]',interface:'wan',enabled:true,ingress_kbps:27000,egress_kbps:26000,qdisc:'cake',script:'piece_of_cake.qos'}]},sqm_config_status:'observed'};
 expect(observationSchema.safeParse(item('sqm_config',sqm)).success).toBe(true);
 expect(observationSchema.safeParse(item('sqm_config',{...sqm,sqm_config_status:'unavailable'})).success).toBe(false);
});

it('accepts only source-matched bounded Qualcomm diagnostic projections',()=>{
 const good={...base,stream:'diagnostics',interval_start_ms:null,detail:{kind:'edma',request_id:id,snapshot:{started_uptime_s:1,finished_uptime_s:2,sources:{
 rx_ring_stats:{status:'observed',total_rows:1,rows:[{scope:'rxfill',index:4,counters:{alloc_failed:'18446744073709551615',page_alloc_failed:'0'}}]},
 tx_ring_stats:{status:'unavailable',rows:[]},err_stats:{status:'unavailable',rows:[]}}}}};
 expect(observationSchema.safeParse(good).success).toBe(true);
 const bad=structuredClone(good);bad.detail.snapshot.sources.rx_ring_stats.rows[0].counters.alloc_failed='192.168.0.1';
 expect(observationSchema.safeParse(bad).success).toBe(false);
 for(const change of [{scope:'txdesc'},{index:256},{counters:{alloc_failed:'0',secret:'1'}},{counters:{alloc_failed:'0'}}]){
  const v=structuredClone(good);
  Object.assign(v.detail.snapshot.sources.rx_ring_stats.rows[0],change);
  expect(observationSchema.safeParse(v).success).toBe(false);
 }
 for(const status of ['deadline_exceeded','report_budget_exceeded']){
  const limited=structuredClone(good) as any;
  limited.detail.snapshot.sources.rx_ring_stats={status,rows:[]};
  expect(observationSchema.safeParse(limited).success).toBe(true);
  expect(observationSchema.safeParse({...limited,detail:sanitizeCollectorDetail('diagnostics',limited.detail)}).success).toBe(true);
  limited.detail.snapshot.sources.rx_ring_stats.rows=good.detail.snapshot.sources.rx_ring_stats.rows;
  expect(observationSchema.safeParse(limited).success).toBe(false);
 }
 expect(observationSchema.safeParse({...good,detail:{...good.detail,kind:'system'}}).success).toBe(false);
 expect(observationSchema.safeParse({...good,detail:{...good.detail,snapshot:{raw:'private config'}}}).success).toBe(false);
 const system={...good,detail:{kind:'system',request_id:id,snapshot:{hardware:{irq_rows:[]},conntrack_events:null,hardware_uptime_s:10}}};
 expect(observationSchema.safeParse(system).success).toBe(true);
});

it('requires partial quality for budget-omitted core details',()=>{
 const cpu={...base,stream:'cpu',status:'partial',values:{cpu_pct:25,load1:1},detail:{detail_omitted:'byte_budget'}};
 expect(observationSchema.safeParse(cpu).success).toBe(true);
 expect(observationSchema.safeParse({...cpu,status:'valid'}).success).toBe(false);
 const memory={...base,stream:'memory',interval_start_ms:null,status:'partial',values:{mem_total_kb:1000,mem_available_kb:0},detail:{detail_omitted:'byte_budget'}};
 expect(observationSchema.safeParse(memory).success).toBe(true);
 expect(observationSchema.safeParse({...memory,status:'valid'}).success).toBe(false);
 expect(observationSchema.safeParse({...cpu,detail:{detail_omitted:'byte_budget',secret:'private'}}).success).toBe(false);
});

it('rejects contradictory task CPU coverage and distinguishes absent baselines',()=>{
 const detail={processes_cpu:[],processes_uptime_s:10,process_cpu_coverage:{status:'baseline_unavailable',scanned:3,matched:0,active:0,reported:0,limited:false}};
 const item={...base,stream:'process_cpu',interval_start_ms:null,status:'unavailable',detail};
 expect(observationSchema.safeParse(item).success).toBe(true);
 expect(observationSchema.safeParse({...item,status:'valid'}).success).toBe(false);
 const zero={...item,status:'partial',detail:{...detail,process_cpu_coverage:{...detail.process_cpu_coverage,status:'observed',matched:3}}};
 expect(observationSchema.safeParse(zero).success).toBe(true);
 expect(observationSchema.safeParse({...zero,detail:{...zero.detail,process_cpu_coverage:{...zero.detail.process_cpu_coverage,active:4}}}).success).toBe(false);
});

it('retains typed inventory metadata while bounding descriptive redaction expansion',()=>{
 const payload={agent_version:'1.2.0',model:'JIDU',kernel:'6.18.65',version:'SNAPSHOT',revision:'r1',target:'qualcommax/be1',
  description:'password=x '.repeat(22),kernel_config:{PSI:'y'},source_commit:'a'.repeat(40)};
 const item={...base,stream:'structural',interval_start_ms:null,detail:{kind:'inventory',payload}};
 expect(observationSchema.safeParse(item).success).toBe(true);
 const cleaned=sanitizeCollectorDetail('structural',item.detail);
 expect(observationSchema.safeParse({...item,detail:cleaned}).success).toBe(true);
 expect(cleaned.payload).toMatchObject({description:'[description omitted after redaction]',source_commit:payload.source_commit,kernel_config:{PSI:'y'}});
});

it('rejects PostgreSQL-incompatible log text but preserves valid Unicode',()=>{
 const log={...base,stream:'logs',interval_start_ms:null,detail:{severity:5,service:'kernel',message:'Hello 😀 नमस्ते'}};
 expect(observationSchema.parse(log)).toEqual(log);
 for(const text of ['a\u0000b','\uD800','\uDC00']){
  expect(observationSchema.safeParse({...log,detail:{...log.detail,message:text}}).success).toBe(false);
  expect(observationSchema.safeParse({...log,detail:{...log.detail,service:text}}).success).toBe(false);
 }
});
it('canonicalizes UUID identity before persistence',()=>{
 const upper='AAAAAAAA-AAAA-4AAA-8AAA-AAAAAAAAAAAA';
 const result=batchV2Schema.parse({...batch,device_id:upper,boot_id:upper,producer_id:upper,batch_id:upper});
 expect([result.device_id,result.boot_id,result.producer_id,result.batch_id]).toEqual(Array(4).fill(upper.toLowerCase()));
});

it('accepts bounded flow-limit inventory from the router collector',()=>{
 const payload={agent_version:'1.0.0',model:'fixture',kernel:'6.18',version:'fixture',revision:'fixture',target:'fixture',description:'fixture',kernel_config:{PSI:'y',NET_FLOW_LIMIT:'y'}};
 const item={...base,stream:'structural',interval_start_ms:null,detail:{kind:'inventory',payload}};
 expect(observationSchema.safeParse(item).success).toBe(true);
 expect(observationSchema.safeParse({...item,detail:{...item.detail,payload:{...payload,kernel_config:{...payload.kernel_config,UNEXPECTED:'y'}}}}).success).toBe(false);
});
it('accepts only actual iw PHY projection and matches log class to severity',()=>{
 const item={...base,stream:'wifi',status:'partial',interval_start_ms:null,detail:{wifi:{available:true,radios:[{name:'wlan0',stations_available:true,stations:1,clients:[{client_id:'a'.repeat(32),rx_phy:'EHT/MCS13/NSS16/320MHz/GI2'}],survey:{}}]},wifi_uptime_s:10}};
 expect(observationSchema.safeParse(item).success).toBe(true);
 for(const rx_phy of ['private.example','HE/MCS77','HE/MCS1/NSS0','HE/MCS1/80MHz/secret']){
  const copy=structuredClone(item);copy.detail.wifi.radios[0].clients[0].rx_phy=rx_phy;
  expect(observationSchema.safeParse(copy).success).toBe(false);
 }
 const log={...base,stream:'logs',interval_start_ms:null,detail:{severity:3,service:'kernel',message:'hello'}};
 expect(observationSchema.safeParse(log).success).toBe(false);
 expect(observationSchema.safeParse({...log,detail:{...log.detail,severity:4}}).success).toBe(true);
 expect(observationSchema.safeParse({...log,detail:{...log.detail,severity:4,first_at:'2026-12-01T00:00:01Z',last_at:'2026-12-01T00:00:00Z'}}).success).toBe(false);
});
it('redacts alternate log credential forms and keeps session uncertainty separate',()=>{
 for(const message of ['refresh_token=fixture','SSID=private-network','ghp_fixture','sb_secret_fixture','BEGIN RSA PRIVATE KEY','AKIA'+'A'.repeat(16),'AIza'+'A'.repeat(35),'sk_live_fixture','npm_fixture','ssh-ed25519 AAAAfixture','ftp://private.example/path','admin@private.example','password is fixture']){
  const cleaned=sanitizeCollectorDetail('logs',{severity:5,service:'kernel',message});
  expect(cleaned.message).toBe('[credential-bearing log redacted]');
 }
 expect(agentCoverageSchema.safeParse({...coverageDetail,session_epoch:id,session_gap_uncertain:true}).success).toBe(true);
 expect(agentCoverageSchema.safeParse({...coverageDetail,session_epoch:'bad',session_gap_uncertain:true}).success).toBe(false);
});

it('withholds DNS backend free text at ingress without changing grouped event identity',()=>{
 const item={...base,stream:'logs',interval_start_ms:null,detail:{severity:5,service:'AdGuardHome',message:'query private.example',count:7}};
 const cleaned=sanitizeCollectorDetail('logs',item.detail);
 expect(cleaned.message).toBe('[DNS log content withheld]');
 expect(cleaned.count).toBe(7);
 expect(observationSchema.safeParse({...item,detail:cleaned}).success).toBe(true);
 expect(sanitizeCollectorDetail('logs',{...item.detail,service:'dnsmasq',message:'started, version 2.90 cachesize 1000'}).message).toBe('started, version 2.90 cachesize 1000');
 expect(sanitizeCollectorDetail('logs',{...item.detail,service:'dnsmasq',message:'unknown format private.example'}).message).toBe('[DNS log content withheld]');
});

it('rejects contradictory populated Wi-Fi counter intervals without throwing on malformed decimal strings',()=>{
 const client={client_id:'a'.repeat(32),rx_bytes:'18446744073709551615',rx_bytes_delta:'1',interval_s:30,connected_s:'4294967295',rx_rate_mbps:2402};
 const radio={name:'wlan0',stations_available:true,stations:1,signal_samples:1,signal_avg_dbm:-42,clients:[client],survey:{window_s:30,interval_busy_pct:0}};
 const item={...base,stream:'wifi',status:'partial',interval_start_ms:null,detail:{wifi:{available:true,radios:[radio]},wifi_uptime_s:10}};
 expect(observationSchema.safeParse(item).success).toBe(true);
 for(const patch of [{interval_s:undefined},{rx_bytes:undefined},{rx_bytes:'0'},{rx_bytes:'invalid'},{rx_bytes_delta:'invalid'},{connected_s:'4294967296'},{rx_rate_mbps:100001},{interval_s:1801}]){
  const copy=structuredClone(item);Object.assign(copy.detail.wifi.radios[0].clients[0],patch);
  expect(observationSchema.safeParse(copy).success).toBe(false);
 }
 for(const patch of [{signal_samples:2},{stations_available:false},{survey:{window_s:30}},{clients:[client,client],stations:2}]){
  const copy=structuredClone(item);Object.assign(copy.detail.wifi.radios[0],patch);
  expect(observationSchema.safeParse(copy).success).toBe(false);
 }
 expect(observationSchema.safeParse({...item,detail:{...item.detail,wifi:{...item.detail.wifi,radios:[radio,radio]}}}).success).toBe(false);
});

it('rejects contradictory populated PSS counts and duplicate CAKE tin labels',()=>{
 const detail={process_accounting:{observed:2,scanned:2,pss_measured:1,omitted:0,rss_kb:100,measured_pss_kb:20},
 process_groups:[{name:'dnsmasq',kind:'service',package:'dnsmasq',count:2,pss_count:1,rss_kb:100,pss_kb:20,members:[]}],
 processes:[],processes_uptime_s:10};
 const item={...base,stream:'process_memory',interval_start_ms:null,status:'partial',detail};
 expect(observationSchema.safeParse(item).success).toBe(true);
 for(const patch of [{observed:3},{pss_measured:0},{measured_pss_kb:null}]){
  expect(observationSchema.safeParse({...item,detail:{...detail,process_accounting:{...detail.process_accounting,...patch}}}).success).toBe(false);
 }
 expect(observationSchema.safeParse({...item,detail:{...detail,process_groups:[{...detail.process_groups[0],pss_count:0}]}}).success).toBe(false);
 const cake={...base,stream:'cake_tins',interval_start_ms:null,status:'partial',detail:{cake_tins:{queue_count:1,reported_count:1,queues:[{interface:'wan',handle:'1:',tins:[{name:'Voice',bytes:'0'},{name:'Voice',bytes:'1'}]}]},cake_tins_uptime_s:10}};
 expect(observationSchema.safeParse(cake).success).toBe(false);
});

it('accepts only coherent WireGuard handshake aggregates and no peer identifiers',()=>{
 const row={interface:'wg0',protocol:'wireguard',handshake_status:'observed',peers:2,peers_ever_handshaken:1,peers_never_handshaken:1,peers_recent_handshake:1,youngest_handshake_age_s:30};
 const item=(r:unknown)=>({...base,stream:'routing',status:'partial',interval_start_ms:null,detail:{routing_status:{status:'observed',total_interfaces:1,rows:[r]},routing_status_uptime_s:10}});
 expect(observationSchema.safeParse(item(row)).success).toBe(true);
 for(const patch of [{protocol:'dhcp'},{handshake_status:'query_failed'},{peers:3},{peers_recent_handshake:2},{peer_key:'private'}])
  expect(observationSchema.safeParse(item({...row,...patch})).success).toBe(false);
});

it('keeps task names in the source grammar after privacy projection and rejects duplicate PIDs',()=>{
 const detail={processes_cpu:[{name:'kworker/0:1',pid:1,cpu_pct:10},{name:'sb_secret_fixture',pid:2,cpu_pct:5}],processes_uptime_s:10};
 const item={...base,stream:'process_cpu',status:'partial',interval_start_ms:null,detail};
 expect(observationSchema.safeParse(item).success).toBe(true);
 const clean=sanitizeCollectorDetail('process_cpu',detail);
 expect(clean.processes_cpu).toEqual([{name:'kworker/0:1',pid:1,cpu_pct:10},{name:'task',pid:2,cpu_pct:5}]);
 expect(observationSchema.safeParse({...item,detail:clean}).success).toBe(true);
 for(const row of [{...detail.processes_cpu[0],name:'arbitrary command argument'},{...detail.processes_cpu[0],pid:2}]){
  expect(observationSchema.safeParse({...item,detail:{...detail,processes_cpu:[row,detail.processes_cpu[1]]}}).success).toBe(false);
 }
});


it('retains explicit failed routing and service provenance without implying observations',()=>{
 const base={seq:1,policy_revision:1,source_ms:10000,interval_start_ms:null,observed_at:null};
 const failed={routing_status:{status:'query_failed',total_interfaces:0,rows:[]},routing_status_uptime_s:10};
 const service={services:{dnsmasq:null,firewall:null},service_checks:{firewall:'nft_query_unknown','adblock-fast':'procd_status_unavailable'},source_uptime_s:10,adguard_stats_uptime_s:10,adguard_stats:{status:'disabled'}};
 for(const [stream,detail] of [['routing',failed],['services',service]] as const){
  const item={...base,stream,detail,status:'unavailable'};
  expect(observationSchema.safeParse(item).success).toBe(true);
  expect(observationSchema.safeParse({...item,status:'partial'}).success).toBe(false);
 }
 expect(observationSchema.safeParse({...base,stream:'routing',status:'partial',detail:{...failed,routing_status:{...failed.routing_status,status:'observed'}}}).success).toBe(true);
 expect(observationSchema.safeParse({...base,stream:'services',status:'partial',detail:{...service,services:{dnsmasq:false}}}).success).toBe(true);
});


it('distinguishes empty hardware placeholders from observed zero counters',()=>{
 const base={seq:1,policy_revision:1,source_ms:10000,interval_start_ms:null,observed_at:null,stream:'hardware'};
 const missing={hardware:{irq_rows:[]},conntrack_events:null,hardware_uptime_s:10,
  memory:{accounting_kb:{},kernel_kb:{},zones:[],free_blocks:[],swap:{},zram:[],sockets:{TCP:{}}},
  cpu_frequency:[{policy:'policy0'}]};
 expect(observationSchema.safeParse({...base,status:'unavailable',detail:missing}).success).toBe(true);
 expect(observationSchema.safeParse({...base,status:'partial',detail:missing}).success).toBe(false);
 for(const detail of [
  {...missing,conntrack_events:{cpu_rows:1,complete:true,counters:{drop:'0'}}},
  {...missing,memory:{...missing.memory,accounting_kb:{free:0}}},
  {...missing,steering:{irqs:[],queues:[],queue_files_seen:0,queue_files_reported:0}},
  {...missing,cpu_frequency:[{policy:'policy0',scaling_cur_freq:800000}]},
  {...missing,cpu_softirq:{NET_RX:'0'}},
 ]){
  expect(observationSchema.safeParse({...base,status:'partial',detail}).success).toBe(true);
  expect(observationSchema.safeParse({...base,status:'unavailable',detail}).success).toBe(false);
 }
});


it('retains independent partial PSI averages without fabricating cumulative totals or intervals',()=>{
 const base={seq:1,policy_revision:1,source_ms:10000,interval_start_ms:null,observed_at:null,stream:'pressure'};
 const mem={uptime_s:10,window_s:null,vm:[],
  slab:{total_kb:null,reclaimable_kb:null,unreclaimable_kb:null,reclaimable_delta_kb:null,unreclaimable_delta_kb:null},
  swap:{total_kb:null,free_kb:null},zram:[]};
 const avg={resource:'memory',scope:'some',avg10:1.23,avg60:0.5,avg300:0.12,
  total_usec:null,delta_usec:null,interval_pct:null};
 const softnet={uptime_s:10,window_s:null,cores:[],softirq:[],invalid_rows:0,omitted_rows:0};
 const make=(source:unknown,status='partial')=>({...base,status,detail:{source_uptime_s:10,memory_activity:source,softnet}});
 const partial={...mem,psi:[avg]};
 expect(observationSchema.safeParse(make(partial)).success).toBe(true);
 expect(observationSchema.safeParse(make({...partial,window_s:10})).success).toBe(true);
 expect(observationSchema.safeParse(make(partial,'unavailable')).success).toBe(false);
 const impossible=[
  {...avg,avg10:null,avg60:null,avg300:null},
  {...avg,delta_usec:0},
  {...avg,interval_pct:0},
  {...avg,delta_usec:3,interval_pct:2},
  {...avg,resource:'cpu',scope:'full'},
  {...avg,total_usec:-1},
 ];
 for(const p of impossible)expect(observationSchema.safeParse(make({...mem,psi:[p]})).success).toBe(false);
 // A genuinely known cumulative zero remains different from a missing one.
 expect(observationSchema.safeParse(make({...mem,psi:[{...avg,total_usec:0}]})).success).toBe(true);
 // Missing averages and missing total together cannot establish a sample.
 expect(observationSchema.safeParse(make({...mem,psi:[]})).success).toBe(false);
});

it('does not count pressure timestamps or invalid rows as measured data',()=>{
 const base={seq:1,policy_revision:1,source_ms:10000,interval_start_ms:null,observed_at:null,stream:'pressure'};
 const missing={memory_activity:{uptime_s:10,window_s:null,vm:[],psi:[],zram:[],slab:{total_kb:null,reclaimable_kb:null,unreclaimable_kb:null,reclaimable_delta_kb:null,unreclaimable_delta_kb:null},swap:{total_kb:null,free_kb:null}},softnet:{uptime_s:10,window_s:null,cores:[],softirq:[],invalid_rows:1,omitted_rows:0},source_uptime_s:10};
 expect(observationSchema.safeParse({...base,status:'unavailable',detail:missing}).success).toBe(true);
 expect(observationSchema.safeParse({...base,status:'partial',detail:missing}).success).toBe(false);
 const zero={...missing,memory_activity:{...missing.memory_activity,swap:{total_kb:0,free_kb:0}}};
 expect(observationSchema.safeParse({...base,status:'partial',detail:zero}).success).toBe(true);
 expect(observationSchema.safeParse({...base,status:'unavailable',detail:zero}).success).toBe(false);
});


it('accepts measured queue metadata as an optional pair without inventing age',()=>{
 for(const fields of [{queue_record_count:0,queue_oldest_age_ms:null},
  {queue_record_count:2,queue_oldest_age_ms:1000},{queue_record_count:null,queue_oldest_age_ms:null},
  {queue_record_count:1,queue_oldest_age_ms:null}])
  expect(agentCoverageSchema.safeParse({...coverageDetail,...fields}).success).toBe(true);
 for(const fields of [{queue_record_count:1},{queue_oldest_age_ms:null},
  {queue_record_count:0,queue_oldest_age_ms:1},{queue_record_count:null,queue_oldest_age_ms:1},
  {queue_record_count:2,queue_oldest_age_ms:-1},{queue_record_count:2,queue_oldest_age_ms:0.5}])
  expect(agentCoverageSchema.safeParse({...coverageDetail,...fields}).success).toBe(false);
});


it('admits arbitrary immutable uplink IDs and exact combined totals only with complete membership',()=>{
 const ids=['a','b','c','d'].map(x=>'uplink:'+x.repeat(32));
 const rows=Object.fromEntries(ids.map((x,i)=>[x,{ifindex:i+1,rx_bytes_delta:i===0?'9007199254740993':'1',tx_bytes_delta:'2'}]));
 const complete={...traffic,values:{rx_bytes_delta:'9007199254740996',tx_bytes_delta:'8'},detail:{uplink_scope_ids:ids,uplinks:rows}};
 const partial={...complete,status:'partial',values:{rx_bytes_delta:null,tx_bytes_delta:null},detail:{...complete.detail,uplinks:{[ids[0]]:rows[ids[0]]}}};
 const empty={...partial,status:'unavailable',interval_start_ms:null,detail:{...partial.detail,uplinks:{}}};
 const overflow={...complete,status:'partial',values:{rx_bytes_delta:null,tx_bytes_delta:'8'},detail:{...complete.detail,uplinks:{...rows,[ids[0]]:{...rows[ids[0]],rx_bytes_delta:'18446744073709551615'}}}};
 for(const good of [complete,partial,empty,overflow,{...empty,detail:{uplink_scope_ids:[],uplinks:{}}}])expect(observationSchema.safeParse(good).success).toBe(true);
 for(const bad of [
  {...partial,values:{rx_bytes_delta:'9007199254740993',tx_bytes_delta:'2'}},
  {...overflow,status:'valid'},
  {...empty,status:'partial',values:{rx_bytes_delta:'0',tx_bytes_delta:'0'},interval_start_ms:0,detail:{uplink_scope_ids:[],uplinks:{}}},
  {...complete,values:{rx_bytes_delta:null,tx_bytes_delta:'8'}},
  {...complete,detail:{...complete.detail,uplink_scope_ids:[ids[0],ids[0]]}},
  {...complete,detail:{...complete.detail,uplink_scope_ids:[...ids,'uplink:'+'e'.repeat(32)]}},
  {...complete,detail:{...complete.detail,uplinks:{...rows,[ids[1]]:{...rows[ids[1]],ifindex:1}}}},
  {...partial,detail:{...partial.detail,uplinks:{wan:rows[ids[0]]}}},
  {...partial,detail:{...partial.detail,uplinks:{['uplink:'+'f'.repeat(32)]:rows[ids[0]]}}},
  {...partial,detail:{uplinks:partial.detail.uplinks}},
  {...partial,detail:{uplink_scope_ids:ids}},
  {...partial,detail:{...partial.detail,uplinks:{[ids[0]]:{...rows[ids[0]],rx_bytes_delta:'01'}}}},
 ])expect(observationSchema.safeParse(bad).success).toBe(false);
});

it('validates bounded package inventory coverage, ordering, privacy and byte limits',()=>{
 const row=(name:string,version='1.2.3-r1')=>({name,version});
 const snapshot={status:'observed',started_uptime_s:1,finished_uptime_s:2,rows:[row('a'),row('b','2:1.2-r1')],total_rows:2};
 const diagnostic=(value:unknown)=>({...base,stream:'diagnostics',interval_start_ms:null,detail:{kind:'packages',request_id:id,snapshot:value}});
 const valid=(value:unknown)=>observationSchema.safeParse(diagnostic(value)).success;
 const shortRows=Array.from({length:256},(_,i)=>row('p'+String(i).padStart(3,'0'),'1'));
 for(const value of [snapshot,{...snapshot,rows:[],total_rows:0},
  {...snapshot,status:'observed_partial',total_rows:3},{...snapshot,status:'observed_partial',total_rows:null},
  {status:'unavailable_or_oversize'},{...snapshot,rows:shortRows,total_rows:256}])expect(valid(value)).toBe(true);
 for(const value of [{...snapshot,metadata:'private'}, {...snapshot,rows:[{...row('a'),description:'private'},row('b')]},
  {...snapshot,rows:[row('b'),row('a')]},{...snapshot,rows:[row('a'),row('a')]},
  {...snapshot,rows:[row('a/b'),row('b')]},{...snapshot,rows:[row('a','x y'),row('b')]},
  {...snapshot,rows:[row('a'.repeat(129)),row('b')]},{...snapshot,finished_uptime_s:0},
  {...snapshot,total_rows:null},{...snapshot,status:'observed_partial'},{...snapshot,total_rows:1025},
  {...snapshot,rows:[...shortRows,row('z')],total_rows:257},
  {...snapshot,rows:shortRows.map(r=>({...r,version:'v'.repeat(128)})),total_rows:256},
  {status:'unavailable_or_oversize',rows:[]}])expect(valid(value)).toBe(false);
 const privateRows={...snapshot,rows:[row('a','1.2.3.4'),row('b'),row('c','nxd_'+'a'.repeat(64))],total_rows:3};
 const original=diagnostic(privateRows);
 expect(observationSchema.safeParse(original).success).toBe(true);
 const clean=sanitizeCollectorDetail('diagnostics',original.detail);
 expect(clean.snapshot).toEqual({...privateRows,status:'observed_partial',rows:[row('b')]});
 expect(observationSchema.safeParse({...original,detail:clean}).success).toBe(true);
 expect(sanitizeCollectorDetail('diagnostics',clean)).toEqual(clean);
 const unknown=diagnostic({...privateRows,status:'observed_partial',total_rows:null});
 expect(sanitizeCollectorDetail('diagnostics',unknown.detail).snapshot).toEqual({...privateRows,status:'observed_partial',rows:[row('b')],total_rows:null});
 expect(sanitizeCollectorDetail('diagnostics',diagnostic(snapshot).detail)).toEqual(diagnostic(snapshot).detail);
});
