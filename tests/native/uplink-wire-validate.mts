import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
import {observationSchema,batchV2Schema} from '../../packages/shared/src/v2/wire';
const rows=readFileSync(0,'utf8').trim().split('\n').map(s=>JSON.parse(s));
const items=process.argv.includes('--driver')?rows.flatMap(b=>batchV2Schema.parse(b).items).sort((a,b)=>a.seq-b.seq):rows.map(i=>observationSchema.parse(i));
assert(items.every(i=>i.stream==='traffic'&&Array.isArray(i.detail.uplink_scope_ids)&&!JSON.stringify(i).includes('provider_')&&!JSON.stringify(i).includes('backup_')));
if(process.argv.includes('--driver')){
 assert.equal(items.length,4);
 assert.deepEqual(items.map(i=>i.seq),[1,2,3,4]);
 assert.equal(items[1].interval_start_ms,items[0].source_ms);
 assert.equal(items[2].interval_start_ms,items[1].source_ms);
 assert.equal(items[0].interval_start_ms,null);
 assert.equal(items[1].values.rx_bytes_delta,'46');
 assert.equal(items[1].values.tx_bytes_delta,'11');
 assert.equal(items[2].values.rx_bytes_delta,null);
 assert.equal(Object.keys(items[2].detail.uplinks).length,3);
 assert.equal(items[3].interval_start_ms,null);
 assert.equal(items[3].detail.uplink_scope_ids[0],'uplink:55555555555555555555555555555555');
}else{
 assert.equal(items.length,9);
 assert.deepEqual(items[7].detail.uplink_scope_ids,[]);
 assert.equal(items[3].values.rx_bytes_delta,null);assert.equal(items[3].values.tx_bytes_delta,'86');
 assert.equal(items[4].values.rx_bytes_delta,'46');assert.equal(items[4].values.tx_bytes_delta,null);
}
console.log('PASS scoped native traffic exact wire, privacy, membership and reset');
