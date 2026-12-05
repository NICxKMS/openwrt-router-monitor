import {describe,it,expect} from 'vitest';
import {formatMbps,quotaUsage} from './v2-display-rate';
describe('operational display quantities',()=>{
 it('uses explicit rate units and keeps small measured rates distinct from zero',()=>{
  expect(formatMbps(null)).toBe('—');
  expect(formatMbps('0.000')).toBe('0 Mbps');
  expect(formatMbps('0.001')).toBe('0.001 Mbps');
  expect(formatMbps('125.250')).toBe('125.25 Mbps');
  expect(formatMbps('1000.000')).toBe('1 Gbps');
  expect(formatMbps('147573952589676.413')).toBe('≈147.57 Ebps');
 });
 it('keeps exact quota arithmetic, clamps only the progress indicator',()=>{
  expect(quotaUsage('1500000000',1000)).toEqual({progress:.15,label:'0.15%'});
  expect(quotaUsage('1',1000)).toEqual({progress:0,label:'<0.01%'});
  expect(quotaUsage('0',1000)).toEqual({progress:0,label:'0.00%'});
  expect(quotaUsage('2000000000',1)).toEqual({progress:100,label:'200.00%'});
 });
});
