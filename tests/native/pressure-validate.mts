import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {observationSchema} from '../../packages/shared/src/v2/wire';
import {sanitizeCollectorDetail} from '../../packages/shared/src/v2/collector-detail';
const rows=readFileSync(0,'utf8').trim().split('\n').map(line=>observationSchema.parse(JSON.parse(line)));
assert.equal(rows.length,16);
for(const r of rows){assert.equal(r.stream,'pressure');assert.deepEqual(sanitizeCollectorDetail(r.stream,r.detail!),r.detail);}
const m=rows[0].detail.memory_activity,s=rows[0].detail.softnet;
assert.equal(m.vm.find(x=>x.name==='pgfault').delta,10);
assert.equal(m.vm.find(x=>x.name==='pswpin').delta,null);
assert.equal(m.slab.reclaimable_delta_kb,-10);assert.equal(m.swap.free_kb,0);
assert.equal(m.psi.find(x=>x.resource==='memory'&&x.scope==='full').interval_pct,4);
assert.equal(m.psi.filter(x=>x.resource==='cpu').length,1);
assert.equal(m.zram[0].compression_ratio,2);
assert.equal(m.reason,undefined);  // observed memory data must not claim unavailable source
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
assert.deepEqual(rows[4].detail.memory_activity,{uptime_s:20,window_s:null,reason:'unavailable_or_timeout'});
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
assert.deepEqual(invalid.detail.memory_activity,{uptime_s:20,window_s:null,reason:'unavailable_or_timeout'});
const partial=rows[7];
assert.equal(partial.status,'partial');
// Independently valid softnet data never upgrades an unavailable memory source
// or masks its explicit missing-source reason.
assert.deepEqual(partial.detail.memory_activity,{uptime_s:20,window_s:null,reason:'unavailable_or_timeout'});
assert.equal(partial.detail.softnet.invalid_rows,1);
assert.equal(partial.detail.softnet.cores.length,1);
assert.equal(partial.detail.softnet.cores[0].cpu,0);
assert.equal(partial.detail.softnet.cores[0].backlog,4);
assert.equal(partial.detail.softnet.cores[0].processed_delta,null);
assert.equal(partial.detail.softnet.window_s,null);
// Explicit observed zero is not treated as source failure or unknown.
const zeroGauge=rows[8];
assert.equal(zeroGauge.status,'partial');
assert.equal(zeroGauge.detail.memory_activity.reason,undefined);
assert.equal(zeroGauge.detail.memory_activity.slab.total_kb,0);
assert.equal(zeroGauge.detail.memory_activity.slab.reclaimable_kb,null);
assert.equal(zeroGauge.detail.memory_activity.swap.free_kb,null);
// Independent source-present VM counter proves partial even when unrelated
// memory sources are missing, and cannot be coerced into missingMemory.
const vmOnly=rows[9];
assert.equal(vmOnly.status,'partial');
assert.equal(vmOnly.detail.memory_activity.reason,undefined);
assert.deepEqual(vmOnly.detail.memory_activity.vm.map((row:any)=>[row.name,row.total,row.delta]),[['pgfault',0,null]]);
assert.equal(vmOnly.detail.memory_activity.slab.total_kb,null);
const avgOnly=rows[10];
assert.equal(avgOnly.status,'partial');
assert.equal(avgOnly.detail.memory_activity.reason,undefined);
assert.equal(avgOnly.detail.memory_activity.psi.length,2);
assert.deepEqual(avgOnly.detail.memory_activity.psi.map((p:any)=>[p.scope,p.avg10,p.total_usec,p.delta_usec,p.interval_pct]),[
 ['some',1.23,null,null,null],['full',0.04,null,null,null]]);
assert.equal(avgOnly.detail.memory_activity.window_s,null);
const avgWithSoftnet=rows[11];
assert.equal(avgWithSoftnet.status,'partial');
assert.equal(avgWithSoftnet.detail.memory_activity.psi[0].avg10,1.23);
assert.equal(avgWithSoftnet.detail.softnet.cores[0].backlog,4);
const invalidTotal=rows[12];
assert.equal(invalidTotal.status,'partial');
assert.deepEqual(invalidTotal.detail.memory_activity.psi.map((p:any)=>[p.resource,p.scope,p.avg10,p.total_usec,p.delta_usec,p.interval_pct]),[
 ['io','some',8.5,null,null,null]]);
const noPsi=rows[13];
assert.equal(noPsi.status,'unavailable');
assert.deepEqual(noPsi.detail.memory_activity,{uptime_s:20,window_s:null,reason:'unavailable_or_timeout'});
const knownPrevious=rows[14];
assert.equal(knownPrevious.status,'partial');
assert.equal(knownPrevious.detail.memory_activity.window_s,10);
assert.deepEqual(knownPrevious.detail.memory_activity.psi.map((p:any)=>[p.total_usec,p.delta_usec,p.interval_pct]),[[null,null,null],[null,null,null]]);
const knownCurrent=rows[15];
assert.equal(knownCurrent.status,'partial');
assert.equal(knownCurrent.detail.memory_activity.window_s,10);
assert.deepEqual(knownCurrent.detail.memory_activity.psi.map((p:any)=>[p.total_usec,p.delta_usec,p.interval_pct]),[[1100,null,null]]);
console.log('PASS sixteen pressure wire cases: valid avg-only PSI survives null total, both asymmetric baseline directions deny invented rate, malformed/no source unavailable, real 0 retained');
