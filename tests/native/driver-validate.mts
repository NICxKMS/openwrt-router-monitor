import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {observationSchema,batchV2Schema} from '../../packages/shared/src/v2/wire';
import {sanitizeCollectorDetail} from '../../packages/shared/src/v2/collector-detail';
import {agentCoverageSchema} from '../../packages/shared/src/v2/coverage';
const batch=batchV2Schema.parse(JSON.parse(readFileSync(0,'utf8')));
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
agentCoverageSchema.parse(batch.items.find(i=>i.stream==='agent_health').detail);
console.log('PASS integrated core batch and health through shared schema');
