import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {observationSchema} from '../../packages/shared/src/v2/wire';
import {sanitizeCollectorDetail} from '../../packages/shared/src/v2/collector-detail';
const rows=readFileSync(0,'utf8').trim().split('\n');
assert.equal(rows.length,82);
for(const line of rows){
 const item=observationSchema.parse(JSON.parse(line));
 observationSchema.parse({...item,detail:sanitizeCollectorDetail(item.stream,item.detail)});
}
console.log('PASS 82 core wire rows and post-sanitizer validation');
