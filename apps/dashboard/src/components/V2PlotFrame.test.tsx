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

it('keeps the shared bounds and marks aligned at narrow and wide dimensions',()=>{
 for(const [width,height,left,bottom] of [[280,164,70,48],[1120,238,88,34]]){
  const s=plotScale(100,200,0,100,width,height,left,bottom);
  expect(s.x(100)).toBe(s.left);expect(s.x(200)).toBe(s.right);
  expect(s.y(0)).toBe(s.bottom);expect(s.y(100)).toBe(s.top);
  expect(s.x(150)).toBe((s.left+s.right)/2);
 }
});
