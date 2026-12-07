import {describe,expect,it} from 'vitest';
import {monthlyUsageSchema} from '../../packages/shared/src/v2/billing';

const period={rx_bytes_exact:'18446744073709551615',tx_bytes_exact:'0',
 rx_possible_additional:null,tx_possible_additional:null,
 unallocated_all_retained:{rx_bytes:null,tx_bytes:null}};
const valid={mode:'billing_cycle',scope:'combined',policy_scope:'combined',
 start_date:'2024-02-29',end_date:'2024-03-29',previous_start_date:'2024-01-29',
 start_at:'2024-02-28T18:30:00Z',end_at:'2024-03-28T18:30:00Z',
 previous_start_at:'2024-01-28T18:30:00Z',timezone:'Asia/Kolkata',
 billing_start_day:29,start_day:29,policy_revision:'1',
 policy_effective_at:'2024-01-01T00:00:00Z',
 current:period,previous:period};

describe('authoritative SQL monthly billing calendar provenance',()=>{
 it('preserves leap-day civil dates, exact uint64 bytes and full ordered offset instants',()=>{
  expect(monthlyUsageSchema.parse(valid)).toEqual(valid);
  expect(monthlyUsageSchema.parse({...valid,previous_start_at:undefined}).previous_start_at).toBeUndefined();
 });
 it('rejects a valid but mismatched one-month cycle, day-of-month and out-of-cycle reference',()=>{
  for(const altered of [
   {start_date:'2024-02-28'},{end_date:'2024-04-29'},
   {previous_start_date:'2023-12-29'},{billing_start_day:30},
   {start_day:30},{reference:'2024-05-01T00:00:00Z'},
  ])expect(monthlyUsageSchema.safeParse({...valid,...altered}).success).toBe(false);
 });
 it('calendar-month mode keeps day-one bounds even with a different saved policy day',()=>{
  const calendar={...valid,mode:'calendar_month',start_date:'2024-02-01',
   end_date:'2024-03-01',previous_start_date:'2024-01-01',
   start_at:'2024-01-31T18:30:00Z',end_at:'2024-02-29T18:30:00Z',
   previous_start_at:'2023-12-31T18:30:00Z',start_day:1};
  expect(monthlyUsageSchema.parse(calendar)).toEqual(calendar);
  expect(monthlyUsageSchema.safeParse({...calendar,start_day:29}).success).toBe(false);
 });

 it('rejects impossible civil dates and reverse chronological SQL calendar boundaries',()=>{
  for(const broken of [
   {start_date:'2026-02-30'},{end_date:'2026-04-31'},
   {previous_start_date:'1900-02-29'},{start_date:'not-a-date'},
   {end_date:'2024-01-29'},{previous_start_date:'2024-03-29'},
   {end_at:'2024-01-28T18:30:00Z'},
   {previous_start_at:'2024-03-01T00:00:00Z'},
  ])expect(monthlyUsageSchema.safeParse({...valid,...broken}).success).toBe(false);
 });
});
