import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {observationSchema} from '../../packages/shared/src/v2/wire';
import {sanitizeCollectorDetail} from '../../packages/shared/src/v2/collector-detail';
const rows=readFileSync(0,'utf8').trim().split('\n');
assert.equal(rows.length,10);
for(const l of rows){
 const row=observationSchema.parse(JSON.parse(l));
 assert.equal(row.status,'partial');
 observationSchema.parse({...row,detail:sanitizeCollectorDetail(row.stream,row.detail)});
}
// Rows 2-3 are ACTUAL native C output from a Linux-shaped socket source.
// Missing protocol-specific counters must remain omitted, never zero-filled.
const measured=(observationSchema.parse(JSON.parse(rows[2])).detail as any).memory.sockets;
assert.deepEqual(measured,{
 used:15,TCP:{inuse:1,orphan:0,tw:2,alloc:3,mem:4},
 UDP:{inuse:2,mem:0},UDPLITE:{inuse:1},RAW:{inuse:0},
 FRAG:{inuse:1,memory:4},
});
assert.equal('used' in measured.TCP,false);
assert.equal('alloc' in measured.UDP,false);
assert.equal('orphan' in measured.RAW,false);
// Missing sockstat and malformed socket counters are not healthy zeros; all
// independent kernel memory evidence remains observed as measured.
for(const i of [4,6]){
 const detail=(observationSchema.parse(JSON.parse(rows[i])).detail as any);
 assert.deepEqual(detail.memory.sockets,{});
 assert.equal(detail.memory.swap.total_kb,221180);
}
assert.deepEqual((observationSchema.parse(JSON.parse(rows[0])).detail as any).memory.sockets,
 {used:15,TCP:{inuse:1,orphan:0,tw:2,alloc:3,mem:4},UDP:{inuse:2,mem:0}});
console.log('PASS 10 native C kernel-memory source snapshots, Linux-shaped optional TCP/UDP/UDPLITE/RAW/FRAG nonzero/zero/missing/malformed sources and independent swap; strict sanitized schema');
