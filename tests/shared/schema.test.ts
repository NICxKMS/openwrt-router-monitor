import { describe, it, expect } from 'vitest';
import { batchSchema, configSchema, counterDelta, jsonStorageBytes, redact, sanitizeJson, csv, selectResolution, estimateUsage } from '../../packages/shared/src/index';

const sample = { seq:1,uptime_s:10,observed_at:null,cpu_pct:null,load1:0.2,mem_total_kb:400000,mem_available_kb:200000,temp_c:null,rx_bytes_delta:null,tx_bytes_delta:null,elapsed_s:null };
const batch = {schema_version:1,device_id:'00000000-0000-4000-8000-000000000001',boot_id:'00000000-0000-4000-8000-000000000002',batch_id:'00000000-0000-4000-8000-000000000003',sent_at:null,clock_synced:false,samples:[sample],logs:[]};
describe('telemetry wire validation', () => {
  it('validates complete compact memory observations without changing legacy objects',()=>{
    const full={...sample,mem_free_kb:0,cached_kb:200,slab_kb:300,sreclaimable_kb:100,sunreclaim_kb:200};
    const marker={_from_sample_columns:true};
    const check=(row:unknown)=>batchSchema.safeParse({...batch,samples:[row]}).success;
    expect(check({...full,detail:{meminfo:marker}})).toBe(true);
    expect(check({...sample,detail:{meminfo:marker}})).toBe(false);
    expect(check({...full,mem_available_kb:null,detail:{meminfo:marker}})).toBe(false);
    expect(check({...full,detail:{meminfo:{...marker,cached_kb:7}}})).toBe(false);
    expect(check({...full,detail:{meminfo:{_from_sample_columns:false}}})).toBe(false);
    expect(check({...sample,detail:{meminfo:{mem_available_kb:null}}})).toBe(true);
  });
  it('preserves unavailable values and accepts unsynchronized clock', () => expect(batchSchema.parse(batch).samples[0].cpu_pct).toBeNull());
  it('rejects expensive and unknown remote controls', () => {expect(configSchema.safeParse({sample_interval:0}).success).toBe(false);expect(configSchema.safeParse({command:'reboot'}).success).toBe(false);});
  it('rejects invalid ranges and unbounded detail', () => {expect(batchSchema.safeParse({...batch,samples:[{...sample,cpu_pct:101}]}).success).toBe(false);expect(batchSchema.safeParse({...batch,diagnostics:{value:'x'.repeat(20000)}}).success).toBe(false);});
  it('rejects duplicate sequence numbers within a batch', () => expect(batchSchema.safeParse({...batch,samples:[sample,sample]}).success).toBe(false));
  it('counts UTF-8 bytes in diagnostic objects',()=>expect(batchSchema.safeParse({...batch,diagnostics:{value:'界'.repeat(6000)}}).success).toBe(false));
  it('counts the full expanded length of numbers as PostgreSQL JSONB does', () => {
    expect(jsonStorageBytes({value:1e308})).toBe(new TextEncoder().encode('{"value": '+ '1'+'0'.repeat(308)+'}').length);
    expect(jsonStorageBytes([-1.23e-30])).toBe(('[-0.'+'0'.repeat(29)+'123]').length);
    const detail=Object.fromEntries(Array.from({length:64},(_,i)=>['value'+i,1e308]));
    expect(batchSchema.safeParse({...batch,samples:[{...sample,detail}]}).success).toBe(false);
  });
  it('accepts positive or unavailable counter durations', () => {
    expect(batchSchema.safeParse({...batch,samples:[{...sample,elapsed_s:0}]}).success).toBe(false);
    expect(batchSchema.safeParse({...batch,samples:[{...sample,elapsed_s:0.01}]}).success).toBe(true);
    expect(batchSchema.safeParse(batch).success).toBe(true);
  });
  it('accepts Wi-Fi and process intervals up to the router limits', () => {
    expect(configSchema.safeParse({wifi_interval:900,process_interval:1800}).success).toBe(true);
    expect(configSchema.safeParse({wifi_interval:901}).success).toBe(false);
    expect(configSchema.safeParse({process_interval:1801}).success).toBe(false);
  });
  it('redacts API credentials from diagnostic keys',()=>expect(sanitizeJson({api_key:'secret',apiKey:'secret',API_KEY:'secret'})).toEqual({api_key:'[redacted]',apiKey:'[redacted]',API_KEY:'[redacted]'}));
  it('protects structured cookie/PSK values and secrets or addresses used as keys',()=>{
    const key='nxd_'+'b'.repeat(64),jwt='eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature';
    const input={nested:{wifiPsk:'fixture password',cookie:'sid=fixture',set_cookie:['fixture'],[key]:1,[jwt]:2,'192.0.2.3':'private',safe:0}};
    expect(sanitizeJson(input)).toEqual({nested:{wifiPsk:'[redacted]',cookie:'[redacted]',set_cookie:'[redacted]',safe:0}});
    expect(sanitizeJson(input,false)).toEqual({nested:{wifiPsk:'[redacted]',cookie:'[redacted]',set_cookie:'[redacted]','192.0.2.3':'private',safe:0}});
  });
  it('rejects integer-precision losing network counters', () => expect(batchSchema.safeParse({...batch,samples:[{...sample,interfaces:[{name:'wan',role:'wan',rx_bytes:123,tx_bytes:'1',rx_delta:null,tx_delta:null,elapsed_s:null,reset:true}]}]}).success).toBe(false));
});
describe('telemetry semantics', () => {
  it('calculates exact deltas beyond JS safe integer absolute counters', () => expect(counterDelta('9007199254741001','9007199254740993',10,false)).toEqual({delta:8,perSecond:0.8,reset:false}));
  it('never interprets reboots, unknown wraparound or missing time as traffic', () => {expect(counterDelta('2','90',10,false).delta).toBeNull();expect(counterDelta('100','90',0,false).delta).toBeNull();expect(counterDelta('100','90',10,true).delta).toBeNull();});
  it('redacts bare JWTs, cookie headers and PSKs even with address export enabled',()=>{
    const jwt='eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature';
    const raw=redact('jwt '+jwt+' psk="private wifi" 192.0.2.25\nCookie: sid=private-cookie; refresh=other-secret',false);
    expect(raw).not.toContain(jwt);
    expect(raw).not.toContain('private wifi');
    expect(raw).not.toContain('private-cookie');
    expect(raw).not.toContain('other-secret');
    expect(raw).toContain('192.0.2.25');
    expect(JSON.parse(redact('{"cookie":"secret value","psk":"private wifi","action":"keep"}'))).toEqual({cookie:'[redacted]',psk:'[redacted]',action:'keep'});
  });
  it('redacts keys, auth headers, MACs and IP addresses', () => {const text = redact('Authorization: Bearer abcdef password=secret private_key=qwerty 192.168.1.10 aa:bb:cc:dd:ee:ff 2001:db8::1'); expect(text).not.toMatch(/abcdef|secret|qwerty|192\.168|aa:bb|2001:db8/);});
  it('redacts quoted credential assignments while preserving the rest of the log', () => {
    const log=JSON.stringify({password:'prefix"suffix\\end',authorization:'Basic base64value',action:'wifi update'});
    expect(JSON.parse(redact(log))).toEqual({password:'[redacted]',authorization:'[redacted]',action:'wifi update'});
    expect(redact('detail password=plain api_key="two words" action=keep')).toBe('detail password=[redacted] api_key=[redacted] action=keep');
  });
  it('escapes spreadsheet formulas and quotes', () => expect(csv([['=1+1','a"b']])).toBe('"\'=1+1","a""b"\r\n'));
  it('caps retained raw rows per router and distinguishes monthly writes from storage',()=>{
    const result=estimateUsage({routers:2,sampleInterval:10,uploadInterval:60,rawDays:7,rowBytes:2000,viewers:1});
    expect(result.retainedRowsPerRouter).toBe(30000);
    expect(result.rawDatabaseBytes).toBe(120000000);
    expect(result.monthlyRawRowBytes).toBe(1036800000);
    expect(result.rawCoverageDays).toBeCloseTo(3.4722);
  });
  it('chooses age-aware bounded history like the database and labels cost estimates', () => {expect(selectResolution(30*86400)).toBe(3600);expect(selectResolution(1800,60*86400)).toBe(900);expect(selectResolution(3600)).toBe(10);expect(estimateUsage({routers:1,sampleInterval:10,uploadInterval:30,rawDays:3,rowBytes:600,viewers:1}).requestsPerDay).toBe(2880);});
});

it('accepts automatic and IANA billing timezones, not malformed zones',()=>{
 expect(configSchema.safeParse({billing_timezone:'router'}).success).toBe(true);
 expect(configSchema.safeParse({billing_timezone:'Asia/Kolkata'}).success).toBe(true);
 expect(configSchema.safeParse({billing_timezone:'not/a/zone'}).success).toBe(false);
});
