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
 }
}
console.log('PASS diagnostic snapshot schema and sanitizer');
