import {describe,it,expect} from 'vitest';
import {mergeHistory,historyScalar,historyDisplayValue,historyPlotDomain,observedSpacing,stepViewport} from './V2History';
const base={reset_required:false,revision:'10',retention_epoch:'2',has_more:false};
const point=(seq:number,at:string)=>({producer_key:'1',seq,effective_at:at,values:{cpu_pct:seq}});
describe('V2 bounded history deltas',()=>{
 it('merges late raw rows by identity and sorts by source chronology',()=>{
  const a=point(2,'2026-11-30T12:00:00Z'),b=point(1,'2026-11-30T11:00:00Z');
  expect(mergeHistory({...base,rows:[a]},{...base,revision:'11',rows:[b]},true,400)?.rows).toEqual([b,a]);
 });
 it('replaces aggregate buckets and removes buckets outside retention',()=>{
  const a={bucket:'2026-11-01T00:00:00Z',mean:1},b={bucket:'2026-11-02T00:00:00Z',mean:2};
  expect(mergeHistory({...base,rows:[a,b]},{...base,revision:'11',retention_floor:b.bucket,rows:[{...b,mean:4}]},false,2160)?.rows).toEqual([{...b,mean:4}]);
 });
 it('requires full refresh for truncated pages, retention changes and oversized cache',()=>{
  const a=point(1,'2026-11-30T11:00:00Z'),b=point(2,'2026-11-30T12:00:00Z');
  for(const delta of [{...base,has_more:true},{...base,retention_epoch:'3'},{...base,revision:'9'},{...base,reset_required:true}])
   expect(mergeHistory({...base,rows:[a]},delta,true,400)).toBeNull();
  expect(mergeHistory({...base,rows:[a]},{...base,rows:[b]},true,1)).toBeNull();
 });
});

describe('V2 chart unit semantics',()=>{
 it('matches raw used-memory percentage to the SQL secondary rollup',()=>{
  expect(historyScalar({values:{mem_total_kb:1000,mem_available_kb:250}},'memory','secondary')).toBe(75);
  expect(historyScalar({bucket:'2026-12-01',secondary_mean:75},'memory','secondary')).toBe(75);
  expect(historyScalar({values:{mem_total_kb:0,mem_available_kb:0}},'memory','secondary')).toBeNull();
  expect(historyScalar({values:{mem_total_kb:1000,mem_available_kb:1000}},'memory','secondary')).toBe(0);
  expect(historyScalar({values:{mem_total_kb:1000,mem_available_kb:null}},'memory','secondary')).toBeNull();
 });
 it('keeps CPU window weighting distinct from sample mean',()=>{
  const row={bucket:'2026-12-01',mean:20,secondary_mean:0.5,cpu_interval_mean:35};
  expect(historyScalar(row,'cpu','primary')).toBe(20);
  expect(historyScalar(row,'cpu','secondary')).toBe(.5);
  expect(historyScalar(row,'cpu','weighted')).toBe(35);
 });
 it('plots both directions without substituting zero for absent bytes',()=>{
  const row={bucket:'2026-12-01',rx_bytes:'18446744073709551615',tx_bytes:'0'};
  expect(historyScalar(row,'traffic','primary')).toBe(Number(row.rx_bytes));
  expect(historyScalar(row,'traffic','secondary')).toBe(0);
  expect(historyScalar({bucket:'2026-12-01',tx_bytes:null},'traffic','secondary')).toBeNull();
 });
});

it('measures only comparable retained monotonic observations, not receipt times or missing slots',()=>{
 const row=(source_ms:number,policy_revision=1,producer_key='1',status=1)=>({source_ms,policy_revision,producer_key,status});
 expect(observedSpacing([row(30000),row(0),row(10000),row(10000),row(20000,1,'1',3),row(31000,2),row(50000,2,'2'),row(60000,2,'2',2)])).toEqual({pairs:3,min:10,median:10,max:20});
 expect(observedSpacing([row(0),row(1000,2),row(2000,1,'2'),row(500,1,'1',3)])).toBeNull();
});

it('rich tiers preserve independent numeric fields, missing and zero without inventing raw gauges',()=>{
 const row={bucket:'2026-12-01',mean:-70,secondary_mean:0,cpu_interval_mean:100};
 expect(historyScalar(row,'wifi','primary')).toBe(-70);
 expect(historyScalar(row,'wifi','secondary')).toBe(0);
 expect(historyScalar(row,'wifi','weighted')).toBeNull();
 expect(historyScalar({bucket:'2026-12-01',mean:null,secondary_mean:0},'wifi','primary')).toBeNull();
 expect(historyScalar({values:{rx_bytes_delta:'20'}},'wifi','primary')).toBeNull();
});

it('bounds local viewport zoom and pan, including edges and reset',()=>{
 let v=stepViewport({start:0,end:1},'in');
 expect(v).toEqual({start:.25,end:.75});
 expect(stepViewport(v,'left')).toEqual({start:0,end:.5});
 expect(stepViewport(v,'right')).toEqual({start:.5,end:1});
 for(let i=0;i<20;i++)v=stepViewport(v,'in');
 expect(v.end-v.start).toBe(1/16);
 for(let i=0;i<30;i++)v=stepViewport(v,'right');
 expect(v.end).toBe(1);
 expect(stepViewport(v,'reset')).toEqual({start:0,end:1});
});

it('keeps exact traffic literals in chart inspectors even above numeric precision',()=>{
 const row={bucket:'2026-12-01',rx_bytes:'18446744073709551615',tx_bytes:'0'};
 expect(historyDisplayValue(row,'traffic','primary')).toBe('18446744073709551615');
 expect(historyDisplayValue(row,'traffic','secondary')).toBe('0');
 expect(historyDisplayValue({values:{rx_bytes_delta:'9007199254740993'}},'traffic','primary')).toBe('9007199254740993');
 expect(historyDisplayValue({bucket:'2026-12-01',tx_bytes:null},'traffic','secondary')).toBe('—');
});

it('bounds padding only by the actual measure contract and never clamps reported values',()=>{
 expect(historyPlotDomain('wifi','secondary',0,0)).toEqual({low:0,high:1});
 expect(historyPlotDomain('wifi','secondary',100,100)).toEqual({low:99,high:100});
 expect(historyPlotDomain('connectivity','primary',0,0)).toEqual({low:0,high:1});
 expect(historyPlotDomain('pressure','primary',0,0)).toEqual({low:0,high:1});
 expect(historyPlotDomain('sqm','secondary',0,0)).toEqual({low:0,high:1});
 expect(historyPlotDomain('conntrack','secondary',105,105)).toEqual({low:104,high:106});
 expect(historyPlotDomain('wifi','primary',-70,-70)).toEqual({low:-71,high:-69});
 expect(historyPlotDomain('temperature','primary',-12,-5)).toEqual({low:-12,high:0});
 expect(historyPlotDomain('wifi','secondary',-2,3)).toEqual({low:-2,high:3});
 expect(historyPlotDomain('wifi','secondary',-2,-2)).toEqual({low:-3,high:-1});
 expect(historyPlotDomain('cpu','primary',0,0)).toEqual({low:0,high:100});
});
