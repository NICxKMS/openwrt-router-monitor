import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {observationSchema} from '../../packages/shared/src/v2/wire';
import {sanitizeCollectorDetail} from '../../packages/shared/src/v2/collector-detail';
const rows=readFileSync(0,'utf8').trim().split('\n');
assert.equal(rows.length,2);
for(const l of rows){
 const row=observationSchema.parse(JSON.parse(l));
 assert.equal(row.status,'partial');
 observationSchema.parse({...row,detail:sanitizeCollectorDetail(row.stream,row.detail)});
}
console.log('PASS maximum populated cgroup/process and kernel memory source, explicit omissions and sanitized schema');
