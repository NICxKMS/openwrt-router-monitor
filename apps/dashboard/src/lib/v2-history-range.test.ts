import {describe,it,expect} from 'vitest';
import {alignedHistoryRange,pastHistorySnapshot,relativeHistoryRange,resolveHistoryRange,utcInput} from './v2-history-range';
const now=new Date('2026-12-02T12:34:56Z');
const span=(from:string,to:string)=>({from,to});
describe('bounded UTC history ranges',()=>{
 it('validates UTC inputs without local timezone or date normalization',()=>{
  expect(utcInput('2024-02-29T23:59')).toBe('2024-02-29T23:59:00.000Z');
  for(const v of ['2025-02-29T00:00','2026-04-31T01:00','2026-01-01T24:00','2026-01-01T01:00Z','invalid'])expect(utcInput(v)).toBeNull();
  expect(relativeHistoryRange(1,now)).toEqual(span('2026-12-02T11:35:00.000Z','2026-12-02T12:35:00.000Z'));
 });
 it('chooses a single sensible retained tier with a bounded point budget',()=>{
  for(const [hours,tier] of [[1,'raw'],[24,'hour'],[168,'hour'],[720,'day'],[2160,'day'],[8760,'week']] as const)
   expect(resolveHistoryRange(relativeHistoryRange(hours,now),'auto',now,true)?.tier).toBe(tier);
  expect(resolveHistoryRange(span('2026-11-20T10:00Z','2026-11-20T11:00Z'),'auto',now,true)?.tier).toBe('hour');
 });
 it('never silently substitutes or extends an explicitly selected raw window',()=>{
  const r=span('2026-11-20T10:01:00.000Z','2026-11-20T11:02:00.000Z');
  expect(resolveHistoryRange(r,'raw',now,true)).toEqual({tier:'raw',range:r,points:0});
  expect(resolveHistoryRange(relativeHistoryRange(168,now),'raw',now,true)).toBeNull();
  expect(resolveHistoryRange(relativeHistoryRange(168,now),'auto',now,false,true)?.tier).toBe('raw');
  expect(resolveHistoryRange(relativeHistoryRange(168,now),'auto',now,false)).toBeNull();
  expect(resolveHistoryRange(r,'day',now,false)).toBeNull();
 });
 it('aligns calendar boundaries including leap months and ISO weeks',()=>{
  expect(alignedHistoryRange(span('2024-02-15T12:00Z','2024-03-01T00:00Z'),'month')).toEqual({range:span('2024-02-01T00:00:00.000Z','2024-03-01T00:00:00.000Z'),points:1});
  expect(alignedHistoryRange(span('2026-11-29T23:00Z','2026-11-30T01:00Z'),'week')).toEqual({range:span('2026-11-23T00:00:00.000Z','2026-12-07T00:00:00.000Z'),points:2});
 });
 it('rejects reversed, invalid, oversized and over-point requests',()=>{
  expect(alignedHistoryRange(span('invalid','2026-12-02'),'day')).toBeNull();
  expect(alignedHistoryRange(span('2026-12-02','2026-12-01'),'day')).toBeNull();
  expect(alignedHistoryRange(relativeHistoryRange(2161,now),'hour')).toBeNull();
  expect(alignedHistoryRange(span('2014-01-01','2026-01-01'),'year')).toBeNull();
 });
 it('chooses the finest truly retained SQL tier across leap-year UTC calendar cutoffs',()=>{
  // PostgreSQL tier_cutoff subtracts 2/5 calendar years, not 730/1826
  // constant days. 2020 includes Feb 29, making the difference observable.
  const now=new Date('2020-03-20T12:00:00.000Z');
  const weekly=span('2018-03-21T00:00:00.000Z','2018-03-21T01:00:00.000Z');
  const monthly=span('2015-03-21T00:00:00.000Z','2015-03-21T01:00:00.000Z');
  expect(resolveHistoryRange(weekly,'auto',now,true)?.tier).toBe('week');
  expect(resolveHistoryRange(monthly,'auto',now,true)?.tier).toBe('month');
  // SQL rounds retention to whole UTC buckets: the bucket that contains
  // the cutoff is retained until its exclusive end, not discarded early.
  expect(resolveHistoryRange(span('2018-03-19T00:00:00.000Z','2018-03-19T01:00:00.000Z'),'auto',now,true)?.tier).toBe('week');
  expect(resolveHistoryRange(span('2015-03-01T00:00:00.000Z','2015-03-01T01:00:00.000Z'),'auto',now,true)?.tier).toBe('month');
  // Once outside the first retained bucket, auto must choose a coarser tier.
  expect(resolveHistoryRange(span('2018-03-18T00:00:00.000Z','2018-03-18T01:00:00.000Z'),'auto',now,true)?.tier).toBe('month');
  expect(resolveHistoryRange(span('2015-02-28T00:00:00.000Z','2015-02-28T01:00:00.000Z'),'auto',now,true)?.tier).toBe('year');
 });
 it('marks only sufficiently old windows as manual snapshots',()=>{
  expect(pastHistorySnapshot(span('2026-11-20','2026-11-23T12:34:56Z'),+now)).toBe(true);
  expect(pastHistorySnapshot(span('2026-11-20','2026-11-23T12:34:57Z'),+now)).toBe(false);
  expect(pastHistorySnapshot(span('2026-12-01','2026-12-02'),+now)).toBe(false);
 });
});

it('refuses Gregorian-invalid and timezone-less raw and rollup history ranges without normalization',()=>{
 for(const from of [
  '2026-02-30T12:00:00Z',
  '2026-04-31T12:00:00+05:30',
  '2026-03-01T12:00:00',
  '2026-03-01T12:00:00+24:00',
  '2026-03-01T12:00:00+00:60',
  '2026-02-30',
 ]){
  const range={from,to:'2026-12-05T23:00:00Z'};
  expect(alignedHistoryRange(range,'hour'),from+' aligned').toBeNull();
  expect(resolveHistoryRange(range,'auto',now,true),from+' resolved').toBeNull();
  expect(resolveHistoryRange(range,'raw',now,true),from+' explicit').toBeNull();
  expect(pastHistorySnapshot({from,to:'2026-03-10T12:00:00Z'},+now),from+' snapshot').toBe(false);
 }
 for(const invalidTo of ['2026-02-30T14:00:00Z','2026-03-01T12:00:00','2026-03-01T13:00:00+24:00']){
  const range={from:'2026-02-01T12:00:00Z',to:invalidTo};
  expect(alignedHistoryRange(range,'hour')).toBeNull();
  expect(resolveHistoryRange(range,'hour',now,true)).toBeNull();
  expect(pastHistorySnapshot(range,+now)).toBe(false);
 }
});
it('keeps true leap days, explicit offset, minute-only ISO and internally valid civil date ranges',()=>{
 const cases=[
  {from:'2024-02-29T12:00:00Z',to:'2024-03-01T00:00:00+00:00'},
  {from:'2026-11-20T10:00Z',to:'2026-11-20T11:00Z'},
  {from:'2026-11-20',to:'2026-11-21'},
 ];
 for(const r of cases){
  expect(alignedHistoryRange(r,'hour')).not.toBeNull();
  expect(resolveHistoryRange(r,'hour',now,true)).not.toBeNull();
  expect(pastHistorySnapshot(r,+now)).toBe(true);
 }
});
