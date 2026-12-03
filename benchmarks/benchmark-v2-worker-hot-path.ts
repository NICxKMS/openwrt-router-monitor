/** Local process CPU and wall time only. No Cloudflare or Supabase calls.
 * Matched original two-pass oracle and candidate with identical values,
 * plus actual Hono gateway plain/gzip/replay/rejection fixtures. */
import assert from 'node:assert/strict';
import {performance} from 'node:perf_hooks';
import {gzipSync} from 'node:zlib';
import {canonicalizeV2Batch} from '../apps/worker/src/v2-canonical';
import {canonicalOracle} from '../tests/worker/v2-canonical-oracle';
import {canonicalFixtures} from '../tests/worker/v2-canonical-fixtures';
import {createApp} from '../apps/worker/src/app';
import {jsonStorageBytes,MAX_BODY_BYTES} from '../packages/shared/src/index';
import type {Fetcher} from '../apps/worker/src/db';
import type {BatchV2} from '../packages/shared/src/v2/wire';

const repeat=40,rounds=3;
const fixtures=canonicalFixtures();
const stat=(v:number[])=>{const a=[...v].sort((x,y)=>x-y);return {n:a.length,p50_ms:a[Math.floor(a.length/2)],p95_ms:a[Math.ceil(a.length*.95)-1],max_ms:a.at(-1)}};
const cpu=()=>process.cpuUsage(),elapsed=(a:NodeJS.CpuUsage)=>{const t=process.cpuUsage(a);return (t.user+t.system)/1000;};
const bench=(fn:()=>unknown,n=repeat)=>{const c:number[]=[],w:number[]=[];for(let i=0;i<n;i++){const t=performance.now(),p=cpu();fn();c.push(elapsed(p));w.push(performance.now()-t);}return {cpu:stat(c),wall:stat(w),cpu_total_ms:c.reduce((a,b)=>a+b,0)}};
const token='nxd_'+'a'.repeat(64);
const env={SUPABASE_URL:'https://fixture.invalid',SUPABASE_SECRET_KEY:'sb_secret_fixture',APP_ORIGIN:'https://fixture.invalid',EXPERIMENTAL_V2:'1'};
const start='https://fixture.invalid/api/v2/telemetry';
let calls=0,expected:BatchV2|null=null,reply:unknown=null,withHint=false,pending=false;
const backend:Fetcher=async(url,init)=>{
 assert.equal(String(url),env.SUPABASE_URL+'/rest/v1/rpc/'+(withHint?'ingest_with_diagnostic_hint':'ingest'));
 calls++;
 const body=JSON.parse(String(init?.body));
 assert.deepEqual(body.p_batch,expected);
 assert.match(body.p_token_hash,/^[a-f0-9]{64}$/);
 pending=!pending;
 return Response.json(withHint?{receipt:reply,diagnostic_pending:pending}:reply);
};
const app=createApp(backend);
async function gateway(bytes:Uint8Array,contentType:string,status:number,n=repeat,hint=false){
 withHint=hint;
 const c:number[]=[],w:number[]=[],before=calls;
 for(let i=0;i<n;i++){
  const t=performance.now(),p=cpu();
  const r=await app.fetch(new Request(start,{method:'POST',headers:{Authorization:'Bearer '+token,'Content-Type':contentType,...(hint?{'X-Nicx-Diagnostics':'1'}:{})},body:new Uint8Array(bytes)}),env);
  const result=await r.json();
  c.push(elapsed(p));w.push(performance.now()-t);
  assert.equal(r.status,status,JSON.stringify(result));if(status===200){assert.deepEqual(result,reply);if(hint)assert.equal(r.headers.get('X-Nicx-Diagnostic-Pending'),pending?'1':'0');}
 }
 assert.equal(calls-before,status===200?n:0);
 return {requests:n,rpc_calls:calls-before,wire_bytes:bytes.length,cpu:stat(c),wall:stat(w)};
}
async function main(){
 const matched:Record<string,unknown>={},gate:Record<string,unknown>={};
 for(const [name,input] of Object.entries(fixtures)){
  expected=canonicalOracle(input);assert.deepEqual(canonicalizeV2Batch(input),expected);
  for(let i=0;i<10;i++){canonicalOracle(input);canonicalizeV2Batch(input);}
  const runs=[];
  for(let i=0;i<rounds;i++){
   const variants=i%2?['candidate','original']:['original','candidate'];
   const pair:Record<string,unknown>={};
   for(const v of variants)pair[v]=bench(()=>v==='original'?canonicalOracle(input):canonicalizeV2Batch(input));
   runs.push(pair);
  }
  const bytes=new TextEncoder().encode(JSON.stringify(input)),gzip=new Uint8Array(gzipSync(bytes));
  matched[name]={items:input.items.length,wire_bytes:bytes.length,storage_bytes:jsonStorageBytes(input),canonical_storage_bytes:jsonStorageBytes(expected),runs};
  // Immutable receipt repeated verbatim across identical requests. A real
  // SQL replay/fence is covered by the integration tests, not this stub.
  reply={schema_version:2,device_id:input.device_id,batch_id:input.batch_id,items:input.items.map(x=>({stream:x.stream,seq:x.seq,status:'stored'}))};
  await gateway(bytes,'application/json',200,3);
  gate[name]={plain:await gateway(bytes,'application/json',200),gzip:await gateway(gzip,'application/gzip',200),hint_plain:await gateway(bytes,'application/json',200,repeat,true),hint_gzip:await gateway(gzip,'application/gzip',200,repeat,true)};
 }
 expected=null;reply=null;
 const oversized=new TextEncoder().encode(JSON.stringify({padding:'x'.repeat(MAX_BODY_BYTES)}));
 gate.rejected={
  plain:await gateway(oversized,'application/json',413),
  gzip:await gateway(new Uint8Array(gzipSync(oversized)),'application/gzip',413),
  invalid_gzip:await gateway(new Uint8Array([1,2,3]),'application/gzip',400),
  invalid_utf8:await gateway(new Uint8Array([0xff]),'application/json',400),
  duplicate:await gateway(new TextEncoder().encode(JSON.stringify({...fixtures.core,items:[fixtures.core.items[0],fixtures.core.items[0]]})),'application/json',400),
 };
 console.log(JSON.stringify({environment:{node:process.version,platform:process.platform,arch:process.arch},scope:'local Node process CPU and wall; fake DB, no provider CPU inference; exact SQL replay separately tested',matched,gateway:gate},null,2));
}
main().catch(e=>{console.error(e);process.exitCode=1;});
