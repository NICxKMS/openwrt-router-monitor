import {expect,it} from 'vitest';
import {axisTicks,plotScale,measureTicks,plotUnitLabel} from './V2PlotFrame';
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

it('uses discrete byte ticks and one readable SI multiplier at uint64 scale',()=>{
 expect(measureTicks(0,1,true,true).ticks.map(t=>t.value)).toEqual([0,1]);
 const axis=measureTicks(0,Number('18446744073709551615'),true,true);
 expect(axis.unit).toBe('EB');
 expect(axis.ticks.every(t=>Number.isInteger(t.value)&&t.label.length<8)).toBe(true);
 expect(measureTicks(0,1,false).ticks.some(t=>!Number.isInteger(t.value))).toBe(true);
});

it('uses readable continuous reference ticks and preserves signed domains',()=>{
 const ticks=measureTicks(-71,-49).ticks;
 expect(ticks.every(t=>t.value>=-71&&t.value<=-49)).toBe(true);
 expect(ticks.map(t=>t.value)).toEqual([-70,-60,-50]);
 expect(measureTicks(0,100).ticks.map(t=>t.value)).toEqual([0,25,50,75,100]);
});

it('labels adaptive byte axes with a single unit and retains the measured direction',()=>{
 expect(plotUnitLabel(true,'MB','B')).toBe('MB');
 expect(plotUnitLabel(true,'EB','upload bytes')).toBe('Upload (EB)');
 expect(plotUnitLabel(true,'B','download bytes')).toBe('Download (B)');
 expect(plotUnitLabel(false,'','ms')).toBe('ms');
});
