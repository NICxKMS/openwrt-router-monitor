import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {observationSchema} from '../../packages/shared/src/v2/wire';
import {agentCoverageSchema} from '../../packages/shared/src/v2/coverage';
import {sanitizeCollectorDetail} from '../../packages/shared/src/v2/collector-detail';
const rows=readFileSync(0,'utf8').trim().split('\n').map(x=>observationSchema.parse(JSON.parse(x)));
assert.equal(rows.length,2);
for(const row of rows){
 assert.equal(row.stream,'agent_health');assert.equal(row.status,'valid');
 assert.deepEqual(sanitizeCollectorDetail('agent_health',row.detail),row.detail);
 agentCoverageSchema.parse(row.detail);
}
const [positive,empty]=rows.map(x=>x.detail);
const names=['cpu','memory','traffic','pressure','temperature','connectivity','wifi','sqm','cake_tins','process_cpu','process_memory','conntrack','routing','services','hardware','filesystem','agent_health','structural','logs','critical','diagnostics'];
assert.deepEqual(Object.keys(positive.coverage.streams).sort(),[...names].sort());
for(const [i,name] of names.entries()){
 const tuple=positive.coverage.streams[name];assert.equal(tuple.length,6);
 assert.equal(tuple.reduce((sum,v)=>sum+v,0),i+1+(i===0?2:0)+(i===1?3:0));
 assert.equal(tuple[i%6],i+1+(i===0?2:0)+(i===1?3:0));
}
assert.equal(positive.reader_dropped_occurrences,7);
assert.equal(positive.session_gap_uncertain,true);
assert.deepEqual(positive.uncertain_fast_streams,['cpu']);
assert.deepEqual(positive.uncertain_slow_streams,['sqm']);
assert.equal(positive.queue_record_count,0);assert.equal(positive.queue_oldest_age_ms,null);
assert.equal(empty.reader_dropped_occurrences,null);
assert.equal(empty.reader_backlog_discard_uncertain,true);
assert.deepEqual(empty.coverage.streams,{});
assert.equal(empty.local_loss_count,0);assert.equal(empty.skipped_slots,0);
console.log('PASS actual native agent health snapshot/serializer 21 streams x 6 loss counters, omitted-zero, reader known/unknown');
