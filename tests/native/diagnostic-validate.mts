import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {batchV2Schema,observationSchema} from '../../packages/shared/src/v2/wire';
import {sanitizeCollectorDetail} from '../../packages/shared/src/v2/collector-detail';
const packagesSeen:Array<{status:string,total_rows:number,rows:Array<{name:string,version:string}>}>=[];
let sawNativeSealedBatch=false;
for(const line of readFileSync(0,'utf8').trim().split('\n')){
 if(line.startsWith('PASS ')){console.log(line);continue;}
 const raw=JSON.parse(line);
 if(raw.items)sawNativeSealedBatch=true;
 const rows=raw.items?batchV2Schema.parse(raw).items:[observationSchema.parse(raw)];
 for(const item of rows){
  assert.equal(item.stream,'diagnostics');
  assert.deepEqual(sanitizeCollectorDetail(item.stream,item.detail),item.detail);
  if(raw.items&&item.detail.kind==='system'&&item.detail.snapshot.status==='unavailable_or_oversize'){
   assert.deepEqual(item.detail.snapshot,{status:'unavailable_or_oversize'});
  }
  if(raw.items&&item.detail.kind==='system'&&item.detail.snapshot.hardware){
   const h=item.detail.snapshot;
   assert.equal(h.hardware.irq_rows[0].counts[0],'9007199254740993');
   assert.deepEqual(h.hardware.irq_rows[0].delta,[null,null]);
   assert.equal(h.hardware.irq_window_s,null);
   assert.equal(h.conntrack_events.counters.insert_failed,'8589934590');
   assert.deepEqual(h.conntrack_events.counters,{insert_failed:'8589934590',drop:'4',invalid:'6',early_drop:'8',error:'10',icmp_error:'12',search_restart:'14',clashres:'16',chainlength:'18'});
   assert.equal(h.cpu_softirq.NET_RX,'9007199254740994');
   assert.deepEqual(h.cpu_frequency[0],{policy:'policy0',scaling_cur_freq:1800000,scaling_min_freq:400000,scaling_max_freq:2000000});
   for(const key of ['HI','TIMER','NET_TX','NET_RX','BLOCK','IRQ_POLL','TASKLET','SCHED','HRTIMER','RCU'])assert.equal(typeof h.cpu_softirq[key],'string');
   assert.equal(h.cpu_softirq.HI,'0');
   assert.equal(h.steering.queues[0].rps_cpus,'f');
   assert.equal(h.steering.queues[1].xps_cpus,'3');
   assert.equal(h.memory.sockets.used,15);
   assert.equal(h.memory.sockets.TCP.inuse,1);
   assert.equal(h.memory.sockets.TCP.orphan,0);
   assert.equal(h.memory.sockets.TCP.tw,2);
   assert.equal(h.memory.sockets.TCP.alloc,3);
   assert.equal(h.memory.sockets.TCP.mem,4);
   assert.equal(h.memory.sockets.UDP.inuse,2);
   assert.equal(h.memory.sockets.UDP.mem,0);
   assert.equal(h.memory.sockets.UDPLITE.inuse,1);
   assert.equal(h.memory.sockets.RAW.inuse,0);
   assert.equal(h.memory.sockets.FRAG.inuse,1);
   assert.equal(h.memory.sockets.FRAG.memory,4);
  }
  if(raw.items&&item.detail.kind==='packages'){
   const p=item.detail.snapshot;
   packagesSeen.push(p);
   if(p.status==='observed_partial'){
    assert.equal(p.total_rows,3);
    assert.deepEqual(p.rows.map((r:{name:string})=>r.name),['base-files','busybox']);
    assert.equal(p.total_rows-p.rows.length,1);
   }else if(p.status==='observed'&&p.total_rows===2){
    assert.deepEqual(p.rows,[{name:'base-files',version:'2:1-r1'},{name:'busybox',version:'1-r1'}]);
    assert(!p.rows.some((r:{name:string})=>r.name==='adguardhome'));
   }else if(p.status==='observed'&&p.total_rows===0){
    assert.deepEqual(p.rows,[]);
   }else assert.fail('Unexpected native package inventory source state');
  }
  if(raw.items&&item.detail.kind==='edma'&&item.detail.snapshot.status==='unavailable_or_oversize'){
   assert.deepEqual(item.detail.snapshot,{status:'unavailable_or_oversize'});
  }
  if(raw.items&&item.detail.kind==='edma'&&item.detail.snapshot.sources){
   const sources=item.detail.snapshot.sources;
   assert.equal(sources.tx_ring_stats.status,'observed');
   assert.deepEqual(sources.tx_ring_stats.rows,[{scope:'txdesc',index:31,counters:{no_desc_avail:'9007199254740993',tso_max_seg_exceed:'0'}}]);
   assert.deepEqual(sources.rx_ring_stats,{status:'unavailable',rows:[]});
   assert.deepEqual(sources.err_stats,{status:'unavailable',rows:[]});
  }
 }
}
// Presence truth is source-bounded, not inferred from missing service names.
if(sawNativeSealedBatch){
assert.equal(packagesSeen.length,4);
const present=(p:typeof packagesSeen[number],name:string)=>p.rows.some(r=>r.name===name)?'installed':p.status==='observed'?'not_installed':'unknown';
assert.equal(present(packagesSeen[0],'private-version'),'unknown');
assert.equal(present(packagesSeen[1],'adguardhome'),'unknown');
assert.equal(present(packagesSeen[2],'busybox'),'installed');
assert.equal(present(packagesSeen[2],'adguardhome'),'not_installed');
assert.equal(present(packagesSeen[3],'adguardhome'),'not_installed');
console.log('PASS actual native sealed package source: complete/empty/partial and installed vs verified absent vs unknown; sanitized child environment');
}else assert.equal(packagesSeen.length,0);
console.log('PASS diagnostic snapshot schema and sanitizer');
