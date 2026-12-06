import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {batchV2Schema} from '../../packages/shared/src/v2/wire';
const rows=batchV2Schema.parse(JSON.parse(readFileSync(0,'utf8'))).items;
assert.equal(rows.length,2);
const inventory=rows.find(r=>r.detail.kind==='inventory')!.detail.payload;
const caps=rows.find(r=>r.detail.kind==='capabilities')!.detail.payload.kernel_capabilities;
assert.equal(inventory.model,'JIDU 6111');
assert.deepEqual(inventory.kernel_config,{PROC_PAGE_MONITOR:'y',PSI:'y',MEMCG:'n',CPU_FREQ_STAT:'y',TASKSTATS:'y',TASK_DELAY_ACCT:'y',SCHEDSTATS:'y',MEM_ALLOC_PROFILING:'y',IRQ_TIME_ACCOUNTING:'y'});
assert.equal(inventory.kernel_config.CPU_FREQ_STAT,'y');
assert.equal(inventory.kernel_config.TASKSTATS,'y');
assert.equal(inventory.kernel_config.SCHEDSTATS,'y');
assert.equal(inventory.kernel_config.IRQ_TIME_ACCOUNTING,'y');
assert.equal(inventory.kernel_config.NET_FLOW_LIMIT,undefined); // schema-only, not native emitter
assert.equal(caps.scheduler_stats.compiled,'y');
assert.equal(caps.scheduler_stats.state,'interface_unavailable');
assert.equal(inventory.description,'');assert.equal(caps.pss.state,'active');assert.equal(caps.service_memory.state,'not_compiled');
assert.equal(caps.slab.compiled,'unknown');
console.log('PASS inventory and kernel capabilities schema, receipt witness, bounded unknown handling');
