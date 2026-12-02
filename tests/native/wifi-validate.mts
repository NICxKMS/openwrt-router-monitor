import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {readFileSync} from 'node:fs';
import {observationSchema} from '../../packages/shared/src/v2/wire';
import {sanitizeCollectorDetail} from '../../packages/shared/src/v2/collector-detail';
const rows=readFileSync(0,'utf8').trim().split('\n').map(x=>observationSchema.parse(JSON.parse(x)));
assert.equal(rows.length,9);
for(const row of rows){
 assert.equal(row.stream,'wifi');
 assert.deepEqual(sanitizeCollectorDetail('wifi',row.detail),row.detail);
 assert(!JSON.stringify(row).includes('02:00:00:00:00:01'));
}
const [initial,delta,reset,reconnect,index,channel,empty,unavailable,cap]=rows.map(r=>r.detail.wifi);
const id=createHash('sha256').update('a'.repeat(64)+'02:00:00:00:00:01'+'a'.repeat(64)).digest('hex').slice(0,32);
assert.equal(initial.radios[0].clients[0].client_id,id);
assert.equal(initial.radios[0].clients[0].rx_bytes,'9007199254740999');
assert.equal(initial.radios[0].clients[0].signal_dbm,-115);
assert.equal(initial.radios[0].clients[0].rx_phy,'HE/MCS11/NSS2/80MHz/GI1');
assert.equal(delta.radios[0].clients[0].rx_bytes_delta,'9');
assert.equal(delta.radios[0].clients[0].tx_bytes_delta,'3');
assert.equal(delta.radios[0].survey.interval_busy_pct,40);
for(const row of [reset,reconnect,index])assert.equal(row.radios[0].clients[0].interval_s,undefined);
for(const row of [index,channel])assert.equal(row.radios[0].survey.interval_busy_pct,undefined);
assert.equal(empty.available,true);assert.equal(unavailable.available,false);
assert.equal(cap.radios[0].stations,24);
assert(cap.radios[0].clients.length<=24);
assert(cap.phy_detail_reported<=8);
console.log('PASS Wi-Fi anonymization, exact counters, unavailable/empty, interval resets, PHY cap and schema');
