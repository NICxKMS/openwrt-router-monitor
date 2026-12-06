import {it,expect} from 'vitest';
import {comparisonSnapshot} from './v2-comparison';
const range={from:'2026-12-04T00:00:00.000Z',to:'2026-12-04T03:00:00.000Z'};
const row={bucket:range.from,bucket_end:'2026-12-04T01:00:00.000Z',mean:0,min:0,max:0,count:1,sample_count:1,valid_status_count:1,rx_bytes:'18446744073709551615',tx_bytes:null,rx_count:1,tx_count:0};
const snapshot={reset_required:false,revision:'8',retention_epoch:'0',generation:'1',rollup_epoch:'0',stream:'traffic',resolution:'hour',...range,retention_floor:range.from,range_truncated:false,rows:[row]};
const parse=(value:unknown)=>comparisonSnapshot(value,'traffic','hour',range);
it('retains exact bytes and missing directions; absent buckets remain absent',()=>{
 expect(parse(snapshot).rows).toEqual([row]);
 expect(parse({...snapshot,rows:[]}).rows).toEqual([]);
});
it('rejects wrong identity, reset, absent fences, or inconsistent retention',()=>{
 for(const patch of [{stream:'cpu'},{resolution:'day'},{from:range.to},{generation:'0'},{rollup_epoch:undefined},{reset_required:true},{range_truncated:true},{revision:'-1'}])expect(()=>parse({...snapshot,...patch})).toThrow();
});
it('rejects duplicate, overlapping, unaligned, out-of-range and malformed bucket values',()=>{
 for(const rows of [[row,row],[{...row,bucket_end:range.to}],[{...row,bucket:range.to}],[{...row,rx_bytes:'1e6'}],[{...row,tx_count:1}],[{...row,mean:null}],[{...row,count:2}]])expect(()=>parse({...snapshot,rows})).toThrow();
});

it('allows accumulated floating-point error but rejects material extrema violations',()=>{
 for(const mean of [0.10000000000000002,0.09999999999999999])expect(parse({...snapshot,rows:[{...row,min:0.1,max:0.1,mean}]}).rows[0].mean).toBe(mean);
 for(const bounds of [{min:.1,max:.1,mean:.11},{min:.1,max:.1,mean:.09},{min:.2,max:.1,mean:.15},{min:0,max:0,mean:1e-20}])expect(()=>parse({...snapshot,rows:[{...row,...bounds}]})).toThrow();
});

it('rejects impossible contributor counts and extrema on an empty gauge bucket',()=>{
 for(const patch of [{rx_count:2},{tx_count:2,tx_bytes:'0'},{count:0,mean:null,min:0,max:0}])expect(()=>parse({...snapshot,rows:[{...row,...patch}]})).toThrow();
 expect(parse({...snapshot,rows:[{...row,count:0,mean:null,min:null,max:null}]}).rows).toHaveLength(1);
});


it('rejects owner rollup timestamps whose impossible Gregorian day normalizes into a real aligned bucket',()=>{
 const window={from:'2026-03-02T00:00:00.000Z',to:'2026-03-02T03:00:00.000Z'};
 const aligned={...row,bucket:window.from,bucket_end:'2026-03-02T01:00:00.000Z'};
 const coherent={...snapshot,...window,retention_floor:window.from,rows:[aligned]};
 expect(comparisonSnapshot(coherent,'traffic','hour',window).rows).toHaveLength(1);
 const invalid=[
  {...coherent,retention_floor:'2026-02-30T00:00:00Z'},
  {...coherent,from:'2026-02-30T00:00:00Z'},
  {...coherent,to:'2026-02-30T03:00:00Z'},
  {...coherent,rows:[{...aligned,bucket:'2026-02-30T00:00:00Z'}]},
  {...coherent,rows:[{...aligned,bucket_end:'2026-02-30T01:00:00Z'}]},
 ];
 for(const value of invalid)expect(()=>comparisonSnapshot(value,'traffic','hour',window)).toThrow(/Comparison snapshot unavailable/);
});

it('accepts offset-bearing equivalent SQL bucket instants and exact uint64 values without silently rounding',()=>{
 const window={from:'2026-03-02T00:00:00.000Z',to:'2026-03-02T03:00:00.000Z'};
 const raw={...snapshot,from:'2026-03-02T01:00:00.000000+01:00',to:'2026-03-02T04:00:00.000000+01:00',
  retention_floor:'2026-03-02T00:00:00.000000+00:00',range_truncated:false,rows:[
   {...row,bucket:'2026-03-02T01:00:00.000000+01:00',bucket_end:'2026-03-02T02:00:00.000000+01:00'}
  ]};
 const observed=comparisonSnapshot(raw,'traffic','hour',window);
 expect(observed.rows).toHaveLength(1);
 expect(observed.rows[0].rx_bytes).toBe('18446744073709551615');
 expect(observed.rows[0].bucket).toBe('2026-03-02T01:00:00.000000+01:00');
});
