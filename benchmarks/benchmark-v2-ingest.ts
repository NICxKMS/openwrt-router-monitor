import {PGlite} from '@electric-sql/pglite';
import {readFileSync} from 'node:fs';
import {createHash} from 'node:crypto';
import {performance} from 'node:perf_hooks';
import assert from 'node:assert/strict';
import {balanced,streams,windowSlots,type StreamId} from '../packages/shared/src/v2/streams';
import {batchV2Schema,type BatchV2,type ObservationV2} from '../packages/shared/src/v2/wire';
import {sanitizeCollectorDetail} from '../packages/shared/src/v2/collector-detail';
import {jsonStorageBytes,MAX_BODY_BYTES} from '../packages/shared/src/index';

const windows=Number(process.argv[2]??120);
const emitOnly=process.argv.includes('--emit-only');
const compact=process.argv.includes('--compact')||emitOnly;
const uplinks=Number(process.argv.find(a=>a.startsWith('--uplinks='))?.split('=')[1]??0);
const dynamicUplinks=process.argv.includes('--dynamic-uplinks');
// Stable across cohorts but not artificially similar/low entropy; all
// matched variants receive exactly the same fixture identities.
const scopeIds=Array.from({length:uplinks},(_,i)=>'uplink:'+createHash('sha256')
 .update('nicx-capacity-fixture-uplink:'+i).digest('hex').slice(0,32));
if(!(dynamicUplinks?[1,2,3,4]:[0,1,2]).includes(uplinks)||(uplinks>0&&!compact))
 throw new Error('legacy uplinks 0–2; dynamic uplinks 1–4; scoped ledger requires --compact');
if(!Number.isInteger(windows)||windows<10||windows>4320||!process.argv[3])throw new Error('Usage: node --import tsx benchmarks/benchmark-v2-ingest.ts <10–4320 minute windows> <native fixture>');
const input=JSON.parse(readFileSync(process.argv[3],'utf8'));
// Accept the recovered V2 envelope as well as the older flat fixture.
// Only actual source fields are copied; the rest of this workload is synthetic.
const fixture=Array.isArray(input.items)?{
 detail:input.items.find((x:{stream:string})=>x.stream==='cpu')?.detail,
 interfaces:input.items.find((x:{stream:string})=>x.stream==='traffic')?.detail?.interfaces,
 ...input.items.find((x:{stream:string})=>x.stream==='memory')?.detail,
}:input;
if(!fixture.detail?.cpu||!Array.isArray(fixture.interfaces))
 throw new Error('fixture must contain CPU detail and traffic interface rows');
const db=emitOnly?null:new PGlite();
const id=()=>crypto.randomUUID();
const owner=id(),device=id(),boot=id(),producer=id(),clockEpoch=id(),token='a'.repeat(64);
const ageDays=Number(process.argv.find(a=>a.startsWith('--age-days='))?.split('=')[1]??0);
if(!Number.isFinite(ageDays)||ageDays<0||ageDays>6.9||(!emitOnly&&ageDays!==0))throw new Error('age-days must be 0–6.9');
const explicitEpoch=process.argv.find(a=>a.startsWith('--epoch-ms='))?.split('=')[1];
if(explicitEpoch!==undefined&&(!emitOnly||!/^\d{13}$/.test(explicitEpoch)))throw new Error('epoch-ms requires emit-only and a millisecond epoch');
const epoch=explicitEpoch===undefined?Math.round(Date.now()-ageDays*86400000-windows*60000-10000):Number(explicitEpoch);
const q=async(sql:string,args:unknown[]=[]) => (await db!.query(sql,args)).rows as Record<string,unknown>[];
let total=0,requests=0,wireBytes=0;const durations:number[]=[];
const counts:Partial<Record<StreamId,number>>={};
function observation(stream:StreamId,slot:number):ObservationV2{
 const seq=(counts[stream]??0)+1;counts[stream]=seq;
 const base={stream,seq,policy_revision:1,source_ms:slot+1,interval_start_ms:null,observed_at:new Date(epoch+slot+1).toISOString(),status:'valid'};
 const detail=fixture.detail;
 let raw:unknown;
 const subset=(...keys:string[])=>Object.fromEntries(keys.filter(k=>detail[k]!==undefined).map(k=>[k,detail[k]]));
 switch(stream){
  case 'cpu':raw={...base,interval_start_ms:slot>=10000?slot-9999:null,values:{cpu_pct:slot>=10000?(seq%83):null,load1:0.1+seq%10/10},detail:{cpu:{...detail.cpu,cpu_pct:slot>=10000?(seq%83):null}}};break;
  case 'memory':raw={...base,values:{mem_total_kb:444272,mem_available_kb:140000-seq%2000},detail:{slab_kb:fixture.slab_kb??0,cached_kb:fixture.cached_kb??0}};break;
  case 'traffic':raw={...base,interval_start_at:slot>=10000?new Date(epoch+slot-9999).toISOString():null,interval_start_ms:slot>=10000?slot-9999:null,status:slot>=10000?'valid':'partial',values:{rx_bytes_delta:slot>=10000?String(seq*307):null,tx_bytes_delta:slot>=10000?String(seq*91):null},detail:{interfaces:fixture.interfaces.map((v:Record<string,unknown>)=>({...v,rx_bytes:String(13542333793+seq*307),tx_bytes:String(13542333793+seq*91)}))}};break;
  case 'temperature':raw={...base,values:{temp_c:48+seq%10/10}};break;
  case 'pressure':raw={...base,status:'partial',detail:{memory_activity:{uptime_s:slot/1000,window_s:30,vm:[{name:'pgfault',total:seq*100,delta:100,per_s:100/30}],slab:{total_kb:10000,reclaimable_kb:1000,unreclaimable_kb:9000,reclaimable_delta_kb:0,unreclaimable_delta_kb:0},swap:{total_kb:0,free_kb:0},psi:[],zram:[]},softnet:{uptime_s:slot/1000,window_s:30,cores:[],softirq:[],invalid_rows:0,omitted_rows:0},source_uptime_s:slot/1000}};break;
  case 'process_memory':raw={...base,status:'partial',detail:{process_accounting:{observed:48,scanned:48,pss_measured:48,omitted:0,rss_kb:96000,measured_pss_kb:48000},process_groups:Array.from({length:12},(_,i)=>({name:'fixture-service-'+i,kind:'service',package:'fixture-service-'+i,count:4,pss_count:4,pss_kb:1000+i*400+seq%64,rss_kb:2000+i*400+seq%64,members:Array.from({length:4},(_,j)=>({name:'fixture-task',pid:i*10+j+100,ppid:1,pss_kb:250+i*100+seq%16,rss_kb:500+i*100+seq%16,uss_kb:null}))})),process_group_omitted_count:0,process_group_omitted_rss_kb:0,process_group_omitted_pss_kb:0,processes:[],processes_uptime_s:slot/1000}};break;
  case 'connectivity':raw={...base,detail:{connectivity:{ipv4:{observation_uptime_s:slot/1000,available:true,reachable:true,packets_sent:2,packets_received:2,loss_pct:0,latency_ms:10+seq%7}},connectivity_uptime_s:slot/1000}};break;
  case 'wifi':raw={...base,detail:{wifi:{available:true,interfaces_complete:true,radios:[{name:'wlan0',stations_available:true,stations:6,signal_samples:6,clients:Array.from({length:6},(_,i)=>({client_id:i.toString(16).padStart(32,'0'),signal_dbm:-40-i-seq%8,rx_rate_mbps:1200-i*10,tx_rate_mbps:600+i*10,rx_bytes:String(seq*341+i),tx_bytes:String(seq*211+i),tx_retries:String(seq%17)})),survey:{}}]},wifi_uptime_s:slot/1000}};break;
  case 'sqm':raw={...base,status:'partial',detail:{qdiscs:[{kind:'cake',interface:'wan0',handle:'1:',attachment:'root',bytes:String(seq*307),packets:String(seq),drops:String(seq%17),overlimits:'0',requeues:'0',backlog_bytes:String(seq%1024),backlog_packets:'0',ecn_marks:null,bandwidth_bps:27000000+seq%10*100000,rate_mode:'limited',capacity_estimate_bps:null,max_tin_avg_delay_ms:1,max_tin_peak_delay_ms:3}],qdisc_status:'observed',qdisc_uptime_s:slot/1000}};break;
  case 'cake_tins':raw={...base,status:'partial',detail:{cake_tins:{queue_count:1,reported_count:1,queues:[{interface:'wan0',handle:'1:',tins:Array.from({length:4},(_,i)=>({name:'Tin '+i,bytes:String(seq*1900+i),drops:String(seq%19)}))}]},cake_tins_uptime_s:slot/1000}};break;
  case 'process_cpu':raw={...base,detail:{processes_cpu:Array.from({length:8},(_,i)=>({name:'fixture-process-'+i,pid:i+100,cpu_pct:(seq+i)%11})),processes_uptime_s:slot/1000}};break;
  case 'conntrack':raw={...base,detail:{firewall:{conntrack_count:30+seq%37,conntrack_max:16384,flow_offloading:true,flow_offloading_hw:null},source_uptime_s:slot/1000}};break;
  case 'routing':raw={...base,status:'partial',detail:{routing_status:{status:'observed',total_interfaces:1,rows:[{interface:'wan',protocol:'dhcp',up:true,available:true,default_ipv4:true}]},routing_status_uptime_s:slot/1000}};break;
  case 'services':raw={...base,status:'partial',detail:{services:{dnsmasq:true,firewall:true,'adblock-fast':true},service_checks:{firewall:'nft_table_present','adblock-fast':'procd_status_success'},adguard_stats:{status:'disabled'},adguard_stats_uptime_s:slot/1000,source_uptime_s:slot/1000}};break;
  case 'hardware':raw={...base,status:'partial',detail:{hardware:{irq_rows:[{irq:100,action:'DP_EXT_IRQ',counts:[String(seq*100),'0'],delta:[100,0]}],irq_omitted:0,irq_invalid:0,irq_cpu_count:2,irq_window_s:300,irq_cpu_ids:[0,1]},conntrack_events:null,hardware_uptime_s:slot/1000}};break;
  case 'filesystem':raw={...base,status:'partial',detail:{storage:{tmp:{total_kb:220000,used_kb:1000+seq,available_kb:219000-seq}},source_uptime_s:slot/1000}};break;
  case 'agent_health':raw={...base,detail:{queue_allocated_kb:4+seq%4,adaptive_active:0,source_uptime_s:slot/1000,reader_dropped_occurrences:null,local_loss_count:0,skipped_slots:0,server_rejected_count:0,coverage:{version:1,streams:{}}}};break;
 }
 if(stream==='traffic'&&compact&&slot>=10000){
  const item=raw as {detail:Record<string,unknown>};
  item.detail.clock_proof={start_epoch:clockEpoch,end_epoch:clockEpoch,start_sync_ms:Math.floor((slot-9999)/600000)*600000,end_sync_ms:Math.floor((slot+1)/600000)*600000};
 }
 if(stream==='traffic'&&uplinks){
  const item=raw as {detail:Record<string,unknown>};
  const rx=seq*307,tx=seq*91,secondRx=uplinks===2?Math.floor(rx/3):0,secondTx=uplinks===2?Math.floor(tx/3):0;
  if(dynamicUplinks){
   item.detail.uplink_scope_ids=scopeIds;
   item.detail.uplinks=slot<10000?{}:Object.fromEntries(scopeIds.map((scope,i)=>[scope,{
    ifindex:i+1,rx_bytes_delta:String(Math.floor(rx/uplinks)+(i<rx%uplinks?1:0)),
    tx_bytes_delta:String(Math.floor(tx/uplinks)+(i<tx%uplinks?1:0)),
   }]));
  }else item.detail.uplinks=slot<10000?{}:{wan:{ifindex:1,rx_bytes_delta:String(rx-secondRx),tx_bytes_delta:String(tx-secondTx)},...(uplinks===2?{usbwan:{ifindex:2,rx_bytes_delta:String(secondRx),tx_bytes_delta:String(secondTx)}}:{})};
 }
 return raw as ObservationV2;
}
try{
 if(emitOnly)console.log(JSON.stringify({type:'workload',epoch,windows,uplinks,dynamicUplinks,scopeIds:dynamicUplinks?scopeIds:undefined,owner,device,boot,producer,token}));
 else{
 await db!.exec("create role anon;create role authenticated;create role service_role bypassrls;create schema auth;create table auth.users(id uuid primary key);create function auth.uid() returns uuid language sql stable as $$select null::uuid$$;grant usage on schema auth to authenticated;grant execute on function auth.uid() to authenticated;");
 for(const file of compact?['compact-runtime.sql','compact-billing.sql','compact-live.sql','compact-history.sql','compact-control.sql','compact-ingest.sql','compact-reclaim.sql']:['foundation.sql','ingest.sql','reclaim.sql'])await db!.exec(readFileSync(new URL('../v2/schema/'+file,import.meta.url),'utf8'));
 await q('insert into auth.users values($1)',[owner]);
 await q("insert into monitor_v2.devices values($1,$2,'benchmark')",[device,owner]);
 await q('insert into monitor_v2.credentials(device_id,token_hash) values($1,$2)',[device,token]);
 if(compact){await q('select monitor_v2.register_producer($1,$2,$3,$4,$5)',[token,device,boot,producer,windows*60000+10000]);}
 else await q('insert into monitor_v2.boot_anchors values($1,$2,$3)',[device,boot,new Date(epoch)]);
 }
 for(let minute=1;minute<=windows;minute++){
  const sent=minute*60000;
  const due:ObservationV2[]=[];
  for(const [key,p] of Object.entries(balanced)){
   const stream=key as StreamId;
   if(sent%(p.publishS*1000))continue;
   for(const slot of windowSlots(stream,p,sent/(p.publishS*1000)-1))due.push(observation(stream,slot));
  }
  if(emitOnly){
   const base={seq:minute,source_ms:sent-1,policy_revision:1,interval_start_ms:null,observed_at:new Date(epoch+sent-1).toISOString(),status:'valid' as const};
   due.push({...base,stream:'logs',detail:{severity:5,service:'fixture',message:'Operational fixture '+minute%13,count:2}});
   if(minute%30===0)due.push({...base,stream:'critical',detail:{severity:3,service:'fixture',message:'Synthetic error '+minute%7,count:1}});
   if(minute===1||minute%30===0)due.push({...base,stream:'structural',detail:{kind:'timezone',payload:{zone:'Asia/Kolkata'}}});
  }
  // Each simulated minute is a new rate-limit window, without waiting in wall time.
  if(!emitOnly)await q('update monitor_v2.credentials set window_count=0 where device_id=$1',[device]);
  const envelope=(items:ObservationV2[]):BatchV2=>({schema_version:2,device_id:device,boot_id:boot,producer_id:producer,batch_id:id(),sent_uptime_ms:sent,items});
  let batch=envelope([]);
  const send=async()=>{
   if(!batch.items.length)return;
   const parsed=batchV2Schema.parse(batch);
   if(emitOnly)for(const item of parsed.items)if(item.detail)item.detail=sanitizeCollectorDetail(item.stream,item.detail);
   const serialized=JSON.stringify(emitOnly?batchV2Schema.parse(parsed):parsed);
   if(emitOnly){console.log(serialized);return;}
   const start=performance.now();
   const reply=(await q('select monitor_v2.ingest($1,$2::jsonb) result',[token,serialized]))[0].result as {items:{status:string}[]};
   durations.push(performance.now()-start);
   assert.ok(reply.items.every(x=>x.status==='stored'));
   assert.equal(reply.items.length,batch.items.length);
   total+=batch.items.length;requests++;wireBytes+=Buffer.byteLength(serialized);
  };
  for(const item of due){
   if(batch.items.length>=128||jsonStorageBytes({...batch,items:[...batch.items,item]})>MAX_BODY_BYTES){await send();batch=envelope([]);}
   batch.items.push(item);
  }
  await send();
 }
 if(!emitOnly){
 const sizes=await q("select c.relname,pg_total_relation_size(c.oid) bytes from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='monitor_v2' and c.relkind='r' order by bytes desc");
 const rows={};for(const r of sizes)Object.assign(rows,{[String(r.relname)]:Number((await q('select count(*)::int n from monitor_v2.'+r.relname))[0].n)});
 const allocated=sizes.reduce((sum,r)=>sum+Number(r.bytes),0);
 if(compact){
  const admission=(await q('select admitted_bytes,ordinary_bytes,accounting_bytes,control_bytes from monitor_v2.credentials where device_id=$1',[device]))[0];
  durations.sort((a,b)=>a-b);
  console.log(JSON.stringify({layout:'compact runtime',uplinks,windows,total,requests,wireBytes,counts,rows,sizes,allocated,admission,ingestMedianMs:durations[Math.floor(durations.length/2)],ingestP95Ms:durations[Math.floor(durations.length*0.95)]},null,2));
 }else{
 await db!.exec(readFileSync(new URL('../v2/schema/compact-layout-experiment.sql',import.meta.url),'utf8'));
 const compactSizes=await q("select c.relname,pg_total_relation_size(c.oid) bytes from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='compact' and c.relkind='r' order by bytes desc");
 const compactAllocated=compactSizes.reduce((sum,r)=>sum+Number(r.bytes),0);
 assert.equal(Number((await q('select count(*) n from compact.observations'))[0].n),total);
 // Verify each accepted identity, fingerprint, original values and detail.
 const mismatches=await q(`select count(*)::int n from compact.observations o join compact.producers p on p.id=o.producer_key
 join monitor_v2.item_receipts i on (i.device_id,i.boot_id,i.producer_id,i.stream,i.seq)=(p.device_id,p.boot_id,p.producer_id,(array['cpu','memory','traffic','pressure','temperature','connectivity','wifi','sqm','cake_tins','process_cpu','process_memory','conntrack','routing','services','hardware','filesystem','agent_health'])[o.stream_id],o.seq)
 left join monitor_v2.sample_core c on (c.device_id,c.boot_id,c.producer_id,c.stream,c.seq)=(i.device_id,i.boot_id,i.producer_id,i.stream,i.seq)
 left join monitor_v2.collector_events e on (e.device_id,e.boot_id,e.producer_id,e.stream,e.seq)=(i.device_id,i.boot_id,i.producer_id,i.stream,i.seq)
 left join compact.blocks b on b.id=o.block_key
 left join monitor_v2.observation_blocks ob on (ob.device_id,ob.boot_id,ob.producer_id,ob.batch_id)=(i.device_id,i.boot_id,i.producer_id,e.block_id)
 where o.fingerprint is distinct from i.fingerprint or o.source_ms is distinct from i.source_ms
 or (o.cpu_pct,o.load1,o.mem_total_kb,o.mem_available_kb,o.temp_c,o.rx_bytes_delta,o.tx_bytes_delta) is distinct from (c.cpu_pct,c.load1,c.mem_total_kb,c.mem_available_kb,c.temp_c,c.rx_bytes_delta,c.tx_bytes_delta)
 or (b.items->o.detail_offset) is distinct from (ob.items->e.item_index)`);
 assert.equal(Number(mismatches[0].n),0);
 durations.sort((a,b)=>a-b);
 console.log(JSON.stringify({windows,total,requests,wireBytes,counts,rows,sizes,allocated,compactSizes,compactAllocated,roughThreeDayAllocated:Math.round(allocated*4320/windows),ingestMedianMs:durations[Math.floor(durations.length/2)],ingestP95Ms:durations[Math.floor(durations.length*0.95)]},null,2));
 }
 }
}finally{await db?.close();}
