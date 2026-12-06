import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {observationSchema} from '../../packages/shared/src/v2/wire';
import {sanitizeCollectorDetail} from '../../packages/shared/src/v2/collector-detail';
const rows=readFileSync(0,'utf8').trim().split('\n').map(line=>observationSchema.parse(JSON.parse(line)));
assert.equal(rows.length,7);
for(const r of rows){assert.equal(r.stream,'pressure');assert.deepEqual(sanitizeCollectorDetail(r.stream,r.detail!),r.detail);}
const m=rows[0].detail.memory_activity,s=rows[0].detail.softnet;
assert.equal(m.vm.find(x=>x.name==='pgfault').delta,10);
assert.equal(m.vm.find(x=>x.name==='pswpin').delta,null);
assert.equal(m.slab.reclaimable_delta_kb,-10);assert.equal(m.swap.free_kb,0);
assert.equal(m.psi.find(x=>x.resource==='memory'&&x.scope==='full').interval_pct,4);
assert.equal(m.psi.filter(x=>x.resource==='cpu').length,1);
assert.equal(m.zram[0].compression_ratio,2);
assert.equal(s.cores.find(x=>x.cpu===2).processed_delta,21);
assert.equal(s.cores.find(x=>x.cpu===0).dropped_delta,null);
assert.equal(s.softirq.find(x=>x.cpu===2).rx_delta,9);
assert.equal(s.invalid_rows,1);
assert.equal(rows[1].detail.memory_activity.window_s,null);
assert.equal(rows[1].detail.softnet.cores[0].processed_delta,null);
assert.equal(rows[2].detail.memory_activity.detail_omitted,'combined_byte_budget');
assert.equal(rows[3].detail.softnet_omitted,'combined_byte_budget');
assert.equal(rows[3].detail.softnet,undefined);
assert.equal(rows[3].detail.memory_activity.slab.total_kb,200);
assert.equal(rows[4].status,'unavailable');
assert.equal(rows[5].detail.softnet.window_s,null);
// An unavailable pressure envelope can still carry independently observed
// softnet source corruption (one bad CPU row), not a measured zero.
const invalid=rows[6];
assert.equal(invalid.status,'unavailable');
assert.equal(invalid.detail.softnet.invalid_rows,1);
assert.equal(invalid.detail.softnet.omitted_rows,0);
assert.deepEqual(invalid.detail.softnet.cores,[]);
assert.deepEqual(invalid.detail.softnet.softirq,[]);
assert.equal(invalid.detail.softnet.window_s,null);
assert.equal(invalid.detail.memory_activity.slab.total_kb,null);
console.log('PASS seven pressure wire cases, including unavailable envelope with independent malformed-row source evidence');
