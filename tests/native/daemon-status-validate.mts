import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const rows=readFileSync(0,'utf8').trim().split('\n').map(x=>JSON.parse(x));
assert.equal(rows.length,2);
const [running,stopped]=rows;
const streams=['cpu','memory','traffic','pressure','temperature','connectivity','wifi','sqm','cake_tins','process_cpu','process_memory','conntrack','routing','services','hardware','filesystem','agent_health'];
for(const row of rows){
 assert.equal(row.protocol_version,2);assert.equal(row.native,true);
 assert.equal(row.boot_id,'11111111-1111-4111-8111-111111111111');
 assert.equal(row.device_id,'12345678-1234-4123-8123-123456789abc');
 assert.equal(row.producer_id,'22222222-2222-4222-8222-222222222222');
 assert.equal(row.destination_identity_verified,false);
 assert.deepEqual(Object.keys(row.applied_policies).sort(),[...streams].sort());
 assert.deepEqual(Object.keys(row.collector_attempts).sort(),[...streams].sort());
 assert.equal(row.applied_policies.cpu.enabled,true);
 assert.equal(row.applied_policies.memory.enabled,true);
 assert.equal(row.applied_policies.traffic.enabled,false);
 assert.deepEqual(row.collector_attempts.cpu,{finished_ms:row.collector_attempts.cpu.finished_ms,lag_ms:0,duration_ms:12,published:true});
 assert.equal(row.collector_attempts.memory,null);
 assert.equal(row.queue_record_count,0);assert.equal(row.queue_oldest_age_ms,null);
 assert.equal(row.last_ack_uptime_ms,0);
 assert.equal(row.last_receipt_encoding,null);
 assert(row.state_bytes>0&&row.state_bytes<=2097152);
 assert.equal(row.state_limit_bytes,2097152);
 assert.equal(row.skipped_slots,2);
 assert.equal(row.emergency_protection,false);
 assert.equal(row.last_error,'');
 assert.equal(typeof row.status_uptime_s,'number');
 assert(Number.isFinite(row.status_uptime_s)&&row.status_uptime_s>0);
 assert.equal('router_uptime_s' in row,false); // added by local RPC, not native
 assert(!JSON.stringify(row).includes('secret'));
}
assert.equal(running.running,true);
assert.equal(stopped.running,false);
assert(Number(stopped.status_uptime_s)>=Number(running.status_uptime_s));
console.log('PASS real native daemon status serializer with private synthetic scope, 17 policies/attempts, running/stopped, zero vs null and resource accounting');
