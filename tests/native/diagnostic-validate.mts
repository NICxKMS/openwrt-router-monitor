import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {batchV2Schema,observationSchema} from '../../packages/shared/src/v2/wire';
import {sanitizeCollectorDetail} from '../../packages/shared/src/v2/collector-detail';
for(const line of readFileSync(0,'utf8').trim().split('\n')){
 if(line.startsWith('PASS ')){console.log(line);continue;}
 const raw=JSON.parse(line);
 const rows=raw.items?batchV2Schema.parse(raw).items:[observationSchema.parse(raw)];
 for(const item of rows){
  assert.equal(item.stream,'diagnostics');
  assert.deepEqual(sanitizeCollectorDetail(item.stream,item.detail),item.detail);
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
console.log('PASS diagnostic snapshot schema and sanitizer');
