import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
import {observationSchema} from '../../packages/shared/src/v2/wire';
import {sanitizeCollectorDetail} from '../../packages/shared/src/v2/collector-detail';
const raw=readFileSync(0,'utf8');
assert(!/private\.example|192\.0\.2\.1|AAAAAAA|BBBBBBB|CCCCCCC/.test(raw));
const rows=raw.trim().split('\n').map(l=>{
 const v=observationSchema.parse(JSON.parse(l));
 return observationSchema.parse({...v,detail:sanitizeCollectorDetail(v.stream,v.detail)});
});
assert.equal(rows.length,3);
assert.deepEqual(rows[0].detail.routing_status.rows[0],{interface:'vpn',device:'wg0',protocol:'wireguard',up:true,handshake_status:'observed',peers:3,peers_ever_handshaken:2,peers_never_handshaken:1,peers_recent_handshake:2,youngest_handshake_age_s:1});
assert.equal(rows[0].detail.link_errors_uptime_s,1.001);
assert.equal(rows[1].status,'partial');
assert.deepEqual(rows[1].detail.adguard_stats,{status:'observed',queries:100,blocked_filtering:23,requested_window_s:3600,blocked_pct:23,average_processing_ms:1.5});
assert.deepEqual(rows[2].detail.adguard_stats,{status:'observed',queries:0,blocked_filtering:0,requested_window_s:3600});
console.log('PASS native WireGuard/AdGuard aggregate-only source, exact zero/missing, time provenance and post-sanitizer schema');
