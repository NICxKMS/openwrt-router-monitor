import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {observationSchema,batchV2Schema} from '../../packages/shared/src/v2/wire';
import {sanitizeCollectorDetail} from '../../packages/shared/src/v2/collector-detail';
import {agentCoverageSchema} from '../../packages/shared/src/v2/coverage';
const batch=batchV2Schema.parse(JSON.parse(readFileSync(0,'utf8')));
if(process.argv.includes('--delayed-clock')){
  assert.equal(batch.items.length,1);
  const item=batch.items[0];assert.equal(item.stream,'traffic');
  assert.equal(item.values.rx_bytes_delta,'2');
  assert(item.observed_at&&item.interval_start_ms!==null&&item.detail.clock_proof);
  assert.equal(item.detail.clock_proof.start_epoch,item.detail.clock_proof.end_epoch);
  console.log('PASS delayed second role sweep retains source-time evidence through real driver and shared schema');
}else{
const streams=['agent_health','cake_tins','connectivity','conntrack','cpu','filesystem','hardware','memory','pressure','process_cpu','process_memory','routing','services','sqm','temperature','wifi'];
if(process.argv.includes('--traffic'))streams.push('traffic','structural');
assert.deepEqual(batch.items.map(i=>i.stream).sort(),streams.sort());
if(process.argv.includes('--traffic')){
 const t=batch.items.find(i=>i.stream==='traffic');
 assert.equal(t.interval_start_ms,null);
 assert.equal(t.values.rx_bytes_delta,null);
 assert.equal(t.detail.interfaces.length,2);
 assert(t.detail.interfaces.every(x=>x.rx_bytes==='9007199254740993'&&x.reset));
}
assert(batch.items.every(i=>i.policy_revision===1));
for(const item of batch.items)observationSchema.parse({...item,detail:sanitizeCollectorDetail(item.stream,item.detail)});
const mem=batch.items.find(i=>i.stream==='memory');
assert.equal(mem.values.mem_available_kb,144192);
const c=batch.items.find(i=>i.stream==='conntrack');
assert.equal(c.detail.firewall.conntrack_count,0);
assert.equal(c.detail.firewall.flow_offloading_hw,null);
const temp=batch.items.find(i=>i.stream==='temperature');
assert.equal(temp.values.temp_c,42);
assert.equal(batch.items.find(i=>i.stream==='process_cpu').detail.process_cpu_coverage.status,'baseline_unavailable');
const health=agentCoverageSchema.parse(batch.items.find(i=>i.stream==='agent_health').detail);
assert(Number.isInteger(health.queue_record_count)&&health.queue_record_count>=0&&health.queue_record_count<=128);
assert(health.queue_record_count===0?health.queue_oldest_age_ms===null:Number.isInteger(health.queue_oldest_age_ms)&&health.queue_oldest_age_ms>=0);
console.log('PASS integrated core batch and health through shared schema');
}
