import {expect,it} from 'vitest';
import {readableBytes,decimalGB,formatCoverage} from './v2-format';
it('keeps positive byte quantities and SI rollover accurate with exact integers',()=>{
 expect(readableBytes('1')).toBe('1 B');
 expect(readableBytes('0')).toBe('0 B');
 expect(readableBytes(null)).toBe('Not reported');
 expect(readableBytes('4999999')).toBe('≈5 MB');
 expect(readableBytes('5000000')).toBe('5 MB');
 expect(readableBytes('999999')).toBe('≈1 MB');
 expect(readableBytes('18446744073709551615')).toBe('≈18.45 EB');
 expect(readableBytes('36893488147419103230')).toBe('≈36.89 EB');
 expect(decimalGB('1')).toBe('<0.01 GB');
});
it('keeps exact lower-bound coverage distinct from missing and never rounds incomplete to full',()=>{
 expect(formatCoverage('1','86400000').label).toBe('<0.01%');
 expect(formatCoverage('1','86400000').progress).toBeGreaterThan(0);
 expect(formatCoverage('0','86400000')).toEqual({label:'0.00%',progress:0});
 expect(formatCoverage('99999','100000').label).toBe('99.99%');
 expect(formatCoverage('100000','100000')).toEqual({label:'100.00%',progress:100});
 expect(formatCoverage('0','0')).toEqual({label:'No elapsed time',progress:null});
 expect(formatCoverage(null,'100')).toEqual({label:'Not reported',progress:null});
 expect(formatCoverage('101','100')).toEqual({label:'Not reported',progress:null});
});
