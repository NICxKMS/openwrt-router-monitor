import {describe,it,expect} from 'vitest';
import {HistoryCache,HISTORY_CACHE_ENTRIES,HISTORY_CACHE_BYTES,historyDeltaArgs,mergeHistory,type HistoryResult} from './v2-history-cache';
const base:HistoryResult={reset_required:false,revision:'9007199254740993',retention_epoch:'1',generation:'9007199254740994',rollup_epoch:'0',retention_floor:'2026-11-01T00:00:00Z',rows:[{bucket:'2026-11-01T00:00:00Z',mean:10},{bucket:'2026-11-02T00:00:00Z',mean:20}]};
const delta={...base,revision:'9007199254740995',retention_epoch:'2',rows:[{bucket:'2026-11-02T00:00:00Z',mean:30}]};
describe('V2 range cache safety',()=>{
 it('uses a distinct rollup epoch to retain unrelated rows across raw reclaim',()=>{
  expect(historyDeltaArgs(base,false)).toEqual({p_since:base.revision,p_epoch:'1',p_generation:base.generation,p_rollup_epoch:'0'});
  expect(mergeHistory(base,delta,false,2160)?.rows).toEqual([base.rows![0],delta.rows[0]]);
  expect(mergeHistory(base,{...delta,retention_floor:'2026-11-02T00:00:00Z'},false,2160)?.rows).toEqual(delta.rows);
 });
 it('rejects stale or missing epochs, producer changes, explicit erase, clock reversal, and invalid revisions',()=>{
  for(const r of [{...delta,rollup_epoch:'1'},{...delta,generation:'3'},{...delta,generation:undefined},
   {...delta,rollup_epoch:undefined},{...delta,retention_floor:undefined},{...delta,retention_floor:'2026-10-31T00:00:00Z'},
   {...delta,revision:'invalid'},{...delta,revision:'9223372036854775808'},{...delta,reset_required:true}])
   expect(mergeHistory(base,r,false,2160)).toBeNull();
  expect(mergeHistory({...base,generation:undefined,rollup_epoch:undefined},{...delta,generation:undefined,rollup_epoch:undefined},false,2160)).toBeNull();
 });
 it('keeps raw history on the global epoch and generation',()=>{
  const r={...base,rollup_epoch:undefined,rows:[{producer_key:'1',seq:1,effective_at:'2026-11-02T00:00:00Z'}]};
  expect(historyDeltaArgs(r,true)).not.toHaveProperty('p_rollup_epoch');
  expect(mergeHistory(r,{...r,retention_epoch:'2'},true,400)).toBeNull();
  expect(mergeHistory(r,{...r,generation:'3'},true,400)).toBeNull();
  expect(mergeHistory(r,{...r,revision:'9007199254740995',rows:[{producer_key:'1',seq:2,effective_at:'2026-11-01T00:00:00Z'}]},true,400)?.rows?.map(v=>v.seq)).toEqual([2,1]);
 });
 it('bounds memory, uses LRU, and never shares owner/range keys',()=>{
  const cache=new HistoryCache();
  for(let i=0;i<HISTORY_CACHE_ENTRIES;i++)cache.put('owner-a/device/cpu/'+i,base);
  expect(cache.get('owner-a/device/cpu/0')).toBe(base);
  cache.put('owner-a/device/cpu/new',base);
  expect(cache.get('owner-a/device/cpu/1')).toBeUndefined();
  expect(cache.get('owner-b/device/cpu/0')).toBeUndefined();
  expect(cache.get('owner-a/device/cpu/0')).toBe(base);
  cache.put('owner-a/device/cpu/0',{...base,has_more:true});
  expect(cache.get('owner-a/device/cpu/0')).toBeUndefined();
  const big={...base,rows:[{event:{message:'é'.repeat(HISTORY_CACHE_BYTES/3)}}]};
  cache.put('big-a',big);cache.put('big-b',big);
  expect(cache.get('big-a')).toBeUndefined();expect(cache.get('big-b')).toBe(big);
  cache.put('oversize',{...base,rows:[{event:{message:'é'.repeat(HISTORY_CACHE_BYTES)}}]});
  expect(cache.get('oversize')).toBeUndefined();
  cache.clear();expect(cache.get('big-b')).toBeUndefined();
 });
});
