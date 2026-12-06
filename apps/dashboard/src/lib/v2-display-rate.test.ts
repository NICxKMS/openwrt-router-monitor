import {describe,it,expect} from 'vitest';
import {formatMbps,formatMeasuredRate,formatIntervalRate,quotaUsage} from './v2-display-rate';
describe('operational display quantities',()=>{
 it('uses explicit rate units and keeps small measured rates distinct from zero',()=>{
  expect(formatMbps(null)).toBe('—');
  expect(formatMbps('0.000')).toBe('0 Mbps');
  expect(formatMbps('0.001')).toBe('1 kbps');
  expect(formatMbps('125.250')).toBe('125.25 Mbps');
  expect(formatMbps('1000.000')).toBe('1 Gbps');
  expect(formatMbps('147573952589676.413')).toBe('≈147.57 Ebps');
 });
 it('keeps exact quota arithmetic, clamps only the progress indicator',()=>{
  expect(quotaUsage('1500000000',1000)).toEqual({progress:.15,label:'0.15%'});
  expect(quotaUsage('1',1000)?.label).toBe('<0.01%');
  expect(quotaUsage('1',1000)?.progress).toBeGreaterThan(0);
  expect(quotaUsage('999999999',1)?.progress).toBeLessThan(100);
  expect(quotaUsage('0',1000)).toEqual({progress:0,label:'0.00%'});
  expect(quotaUsage('2000000000',1)).toEqual({progress:100,label:'200.00%'});
 });
});

it('chooses interval rate units before rounding with exact counters',()=>{
 expect(formatMeasuredRate('1',60)).toBe('≈0.13 bps');
 expect(formatMeasuredRate('100',60)).toBe('≈13.33 bps');
 expect(formatMeasuredRate('0',60)).toBe('0 Mbps');
 expect(formatIntervalRate('125',1000)).toBe('1 kbps');
 expect(formatIntervalRate('125000',1000)).toBe('1 Mbps');
 expect(formatIntervalRate('18446744073709551615',1)).toBe('≈147.57 Zbps');
 expect(formatIntervalRate('1',3600000)).toBe('<0.01 bps');
 expect(formatMeasuredRate('1',null)).toBe('—');
 expect(formatMeasuredRate('1',0.0001)).toBe('—');
 expect(formatMeasuredRate('18446744073709551616',1)).toBe('—');
 expect(formatMbps(' ')).toBe('—');
 expect(formatMbps('0.000000000001')).toBe('<0.01 bps');
 expect(quotaUsage('1',0)).toBeNull();
});
