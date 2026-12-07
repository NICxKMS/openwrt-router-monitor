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


it('rejects malformed owner delta retention floors without silently pruning legitimate reported buckets',()=>{
 const current={...base,retention_floor:'2026-02-01T00:00:00Z',rows:[
  {bucket:'2026-02-28T00:00:00Z',mean:10},
  {bucket:'2026-03-01T00:00:00Z',mean:20},
 ]};
 const next={...delta,retention_floor:'2026-02-30T00:00:00Z',rows:[{bucket:'2026-03-03T00:00:00Z',mean:30}]};
 const cache=new HistoryCache(),key='owner/selected-router/memory/hour';
 cache.put(key,current);
 expect(mergeHistory(current,next,false,2160)).toBeNull();
 expect(mergeHistory(current,{...next,retention_floor:'2026-02-28T00:00:00'},false,2160)).toBeNull();
 expect(cache.get(key)).toEqual(current);
 expect(cache.get(key)?.retention_epoch).toBe('1');
 expect(cache.get(key)?.rows).toHaveLength(2);
 expect(current.rows).toHaveLength(2);
});

it('rejects invalid raw observed_at in a purported latest delta without merging false records',()=>{
 const current={...base,rollup_epoch:undefined,rows:[{producer_key:'1',seq:1,effective_at:'2026-02-28T00:00:00Z'}]};
 const next={...current,revision:'9007199254740995',rows:[{producer_key:'1',seq:2,effective_at:'2026-02-30T00:00:00Z'}]};
 expect(mergeHistory(current,next,true,400)).toBeNull();
 expect(mergeHistory(current,{...next,rows:[{producer_key:'1',seq:2,effective_at:'2026-02-28T00:00:00'}]},true,400)).toBeNull();
});

it('preserves real leap days, timezone offsets and fractional PostgreSQL timestamps during history merge',()=>{
 const current={...base,retention_floor:'2024-02-28T00:00:00+05:30',rows:[
  {bucket:'2024-02-29T00:00:00.123456+05:30',mean:10},
 ]};
 const next={...delta,retention_floor:'2024-02-29T00:00:00+05:30',rows:[
  {bucket:'2024-03-01T00:00:00.123456-08:00',mean:30},
 ]};
 expect(mergeHistory(current,next,false,2160)?.rows).toEqual([...current.rows,...next.rows]);
 const raw={...base,rollup_epoch:undefined,rows:[{producer_key:'1',seq:1,effective_at:'2024-02-29T00:00:00.123456+05:30'}]};
 expect(mergeHistory(raw,{...raw,revision:'9007199254740995',rows:[{producer_key:'1',seq:2,effective_at:'2024-03-01T00:00:00.123456-08:00'}]},true,400)?.rows).toHaveLength(2);
});
