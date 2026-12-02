import {describe,it,expect} from 'vitest';
import {mergeHistory} from './V2History';
const base={reset_required:false,revision:'10',retention_epoch:'2',has_more:false};
const point=(seq:number,at:string)=>({producer_key:'1',seq,effective_at:at,values:{cpu_pct:seq}});
describe('V2 bounded history deltas',()=>{
 it('merges late raw rows by identity and sorts by source chronology',()=>{
  const a=point(2,'2026-11-30T12:00:00Z'),b=point(1,'2026-11-30T11:00:00Z');
  expect(mergeHistory({...base,rows:[a]},{...base,revision:'11',rows:[b,a]},true,400)?.rows).toEqual([b,a]);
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
