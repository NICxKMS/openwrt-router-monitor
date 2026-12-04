import {expect,it} from 'vitest';
import {axisTicks,plotScale} from './V2PlotFrame';
it('keeps distinct labels at large narrow ranges and at small fractional values',()=>{
 for(const [lo,hi] of [[999999,1000001],[0,.000001],[1e18,1e18+1024],[-52.02,-52]]){
  const ticks=axisTicks(lo,hi);
  expect(new Set(ticks.map(t=>t.label)).size).toBe(ticks.length);
  expect(ticks[0].value).toBe(lo);
  expect(ticks.at(-1)?.value).toBe(hi);
 }
});
it('uses finite positions and one label on a degenerate range',()=>{
 expect(axisTicks(5,5)).toHaveLength(1);
 expect(Number.isFinite(plotScale(1,1,5,5).y(5))).toBe(true);
});
