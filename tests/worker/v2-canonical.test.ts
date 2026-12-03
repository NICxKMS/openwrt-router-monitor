import {describe,it,expect} from 'vitest';
import {canonicalizeV2Batch} from '../../apps/worker/src/v2-canonical';
import {canonicalOracle} from './v2-canonical-oracle';
import {canonicalFixtures,envelope} from './v2-canonical-fixtures';
import {jsonStorageBytes,MAX_BODY_BYTES} from '../../packages/shared/src/index';
const evaluate=(f:(v:unknown)=>unknown,v:unknown)=>{try{return {accepted:true,result:f(v)}}catch{return {accepted:false}}};
describe('V2 canonicalization differential',()=>{
 it('matches full two-pass validation at representative, rich and maximum legal bounds',()=>{
  const cases=canonicalFixtures();
  expect(jsonStorageBytes(cases.max)).toBeGreaterThan(MAX_BODY_BYTES-250);
  expect(cases.maxCount.items).toHaveLength(128);
  for(const body of Object.values(cases)){
   const actual=evaluate(canonicalizeV2Batch,body),expected=evaluate(canonicalOracle,body);
   expect(actual.accepted).toBe(true);expect(expected.accepted).toBe(true);expect(actual).toEqual(expected);
  }
 });
 it('rejects a 129th item and malformed dynamic accounting on both canonical paths',()=>{
  const {maxCount,scoped}=canonicalFixtures();
  const excess={...maxCount,items:[...maxCount.items,{...scoped.items[0],seq:13}]};
  const invalids=[excess];
  for(const mutate of [
    (x:any)=>{x.values.rx_bytes_delta='3';},
    (x:any)=>{x.detail.uplink_scope_ids.push(x.detail.uplink_scope_ids[0]);},
    (x:any)=>{x.detail.uplinks[x.detail.uplink_scope_ids[1]].ifindex=1;},
    (x:any)=>{delete x.detail.uplinks[x.detail.uplink_scope_ids[3]];},
  ]){
   const x=structuredClone(scoped);mutate(x.items[0]);invalids.push(x);
  }
  for(const x of invalids)for(const f of [canonicalizeV2Batch,canonicalOracle])expect(evaluate(f,x)).toEqual({accepted:false});
 });
 it('matches exact canonical values and rejects mutated metadata/invalid counters/budgets',()=>{
  const {core,rich,expansion}=canonicalFixtures();
  const invalid=[
   {...core,extra:1},{...core,items:[core.items[0],core.items[0]]},
   {...core,sent_uptime_ms:0},{...core,items:[{...core.items[0],source_ms:0}]},
   {...core,items:[{...core.items[0],values:{rx_bytes_delta:'18446744073709551616',tx_bytes_delta:'0'}}]},
   {...rich,items:[...rich.items,rich.items[0]]},
   {...expansion,items:[...expansion.items,expansion.items[0]]},
  ];
  for(const input of invalid){expect(evaluate(canonicalizeV2Batch,input)).toEqual({accepted:false});expect(evaluate(canonicalOracle,input)).toEqual({accepted:false});}
  for(let i=0;i<100;i++){
   const b=structuredClone(expansion);b.items=b.items.slice(0,i+1);
   const item=b.items[i];if(item.stream==='logs')item.detail.message=['normal','password=x','aa:bb:cc:dd:ee:ff','query example.test','🔒'.repeat(250),'password=x '.repeat(80)][i%6];
   expect(evaluate(canonicalizeV2Batch,b)).toEqual(evaluate(canonicalOracle,b));
  }
 });
});

// Frozen pre-optimization sensitive-log predicate. Compare output, not performance.
const originalSensitive=/(?:sb_secret_|sb_publishable_|refresh[ _-]*token|access[ _-]*key|client[ _-]*secret|passphrase|ssid[=: ]|wpa[ _-]*key|private[ _-]*key|begin [a-z ]*private key|gh[pousr]_[a-z0-9]|github_pat_|xox[baprs]-|(?:AKIA|ASIA)[A-Z0-9]{16}|AIza[A-Za-z0-9_-]{35}|sk_(?:live|test)_[A-Za-z0-9]+|npm_[A-Za-z0-9]+|(?:password|passwd|secret|token|psk|api[_ -]?key|authorization)\s+(?:is\s+)?[^\s,;]+|ssh-(?:rsa|ed25519)\s+|[a-z][a-z0-9+.-]*:\/\/|[A-Z0-9._%+-]+@[A-Z0-9.-]+\.[A-Z]{2,})/i;

it('keeps the exact credential-bearing log redaction predicate, including long URI and email runs',async()=>{
 const {sanitizeCollectorDetail}=await import('../../packages/shared/src/v2/collector-detail');
 const {redact}=await import('../../packages/shared/src/index');
 const cases=['a://x','9+.-a://x','9+.-://x','user@example.test','@example.test','x@a..com','x@.com','x'.repeat(1024),'x'.repeat(1000)+'@a.co','x'.repeat(1000)+'://','9'.repeat(1000)+'://','password=x','private key','DNS query example.test','é://','ß://','x@例.test','hello aa:bb:cc:dd:ee:ff','sb_secret_test','abc@foo.com trailing','http://example.test'];
 let seed=0x12345678;
 const chars='abcXYZ09_.%+-@:/ !é';
 for(let i=0;i<1000;i++){
  let value='';
  for(let j=0;j<80;j++){seed=(Math.imul(seed,1664525)+1013904223)>>>0;value+=chars[seed%chars.length];}
  cases.push(value);
 }
 for(const v of cases){
  const detail=sanitizeCollectorDetail('logs',{severity:5,service:'kernel',message:v});
  const message=originalSensitive.test(v)?'[credential-bearing log redacted]':redact(v);
  expect(detail.message).toBe(message.length>1024?'[message omitted: byte budget]':message);
 }
});

it('matches the old two-pass generic detail redaction including forbidden and colliding keys',async()=>{
 const {sanitizeCollectorDetail}=await import('../../packages/shared/src/v2/collector-detail');
 const {redact,sanitizeJson,sensitiveDetailKey}=await import('../../packages/shared/src/index');
 function oldKeys(v:unknown):unknown{
  if(Array.isArray(v))return v.map(oldKeys);
  if(v&&typeof v==='object')return Object.fromEntries(Object.entries(v).filter(([k])=>redact(k)===k&&!sensitiveDetailKey(k)).map(([k,x])=>[k,oldKeys(x)]));
  return v;
 }
 const fixtures=canonicalFixtures();
 const cases:Record<string,unknown>[]=[JSON.parse('{"__proto__":{"evil":1},"constructor":5,"nested":{"secret":"raw","aa:bb:cc:dd:ee:ff":"hidden","label":"bearer raw-value","ip":"192.168.0.1","counter":"18446744073709551615"},"null":null,"arr":[true,1,0,"x"]}')];
 let nested:Record<string,unknown>={value:'secret=x'};for(let i=0;i<10;i++)nested={nested};cases.push(nested);
 for(const item of fixtures.rich.items)if(item.detail)cases.push(item.detail);
 for(const detail of cases)expect(sanitizeCollectorDetail('wifi',detail)).toEqual(sanitizeJson(oldKeys(detail)));
});

it('preserves a dotted APK version with a hash suffix in typed package metadata',()=>{
 const pkg='dnsmasq-full-1.2.3.4~abcd-r1';
 const body=envelope([{seq:1,source_ms:10000,policy_revision:1,observed_at:null,status:'valid',stream:'structural',interval_start_ms:null,
  detail:{kind:'package_dependencies',payload:{package_dependencies:[{package:pkg,running_dependencies:[],resolved_package_count:0,unresolved_references:0,limited:false}],package_dependency_omitted:0}}}]);
 const actual=canonicalizeV2Batch(body);
 expect(actual).toEqual(canonicalOracle(body));
 expect(actual.items[0].detail).toEqual(body.items[0].detail);
});
