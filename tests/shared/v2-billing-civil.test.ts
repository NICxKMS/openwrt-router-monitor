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
