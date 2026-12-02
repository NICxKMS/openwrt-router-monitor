import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {batchV2Schema} from '../../packages/shared/src/v2/wire';
const batch=batchV2Schema.parse(JSON.parse(readFileSync(0,'utf8')));
assert.equal(batch.items.length,3);
assert.equal(batch.items[0].stream,'critical');
assert.deepEqual(batch.items.filter(x=>x.stream==='memory').map(x=>x.seq),[1,2]);
assert.equal(batch.sent_uptime_ms,60000);
console.log('PASS native spool envelope through shared V2 batch schema');
