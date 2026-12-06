import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {observationSchema} from '../../packages/shared/src/v2/wire';
import {sanitizeCollectorDetail} from '../../packages/shared/src/v2/collector-detail';
const rows=readFileSync(0,'utf8').trim().split('\n');
assert.equal(rows.length,4);
for(const l of rows){
 const row=observationSchema.parse(JSON.parse(l));
 observationSchema.parse({...row,detail:sanitizeCollectorDetail(row.stream,row.detail)});
}
const fixture=JSON.parse(rows[0]);
const noCores=structuredClone(fixture);
noCores.detail.service_resources.online_cores=0;
assert(!observationSchema.safeParse(noCores).success);
for(const row of noCores.detail.service_resources.rows){row.cpu_pct=row.core_equivalent_pct=row.window_s=null;}
assert(observationSchema.safeParse(noCores).success);
const mismatch=structuredClone(fixture);
mismatch.detail.service_resources.rows[0].cpu_pct=80;
assert(!observationSchema.safeParse(mismatch).success);
const rounded=structuredClone(fixture);
rounded.detail.service_resources.online_cores=3;
rounded.detail.service_resources.rows[0].cpu_pct=16.667;
rounded.detail.service_resources.rows[1].cpu_pct=16.667;
assert(observationSchema.safeParse(rounded).success);
const partial=JSON.parse(rows[3]);
assert.equal(partial.detail.service_resources.online_cores,0);
assert(partial.detail.service_resources.rows.some(r=>r.memory_bytes===123456));
for(const row of partial.detail.service_resources.rows){
 assert.equal(row.cpu_pct,null);assert.equal(row.core_equivalent_pct,null);
}
console.log('PASS 4 cgroup observations, strict sanitized wire and incomplete CPU topology never fabricates service CPU share');
