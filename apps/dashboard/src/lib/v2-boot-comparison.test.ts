import {describe,it,expect} from 'vitest';
import {compareBootSamples,validBootWindow,type BootRow} from './v2-boot-comparison';
const row=(ms:number,value:number|null,producer='9007199254740993'):BootRow=>({producer_key:producer,seq:ms,source_ms:ms,interval_start_ms:ms-1000,status:1,cpu_pct:value});
describe('matched uptime firmware comparison',()=>{
 it('aligns only matching bins and preserves zero versus missing',()=>{
  const r=compareBootSamples([row(1000,0),row(2000,20),row(61000,80),row(121000,null)],[row(3000,40),row(65000,null),row(121000,100)],'cpu',0,180);
  expect(r.points).toEqual([{start_s:0,end_s:60,a:10,b:40,a_count:2,b_count:1}]);
  expect(r).toMatchObject({a:{mean:10,min:10,max:10},b:{mean:40,min:40,max:40},possibleBins:3,aOmitted:1,bOmitted:1});
 });
 it('excludes ambiguous coincident producer samples instead of choosing one',()=>{
  const r=compareBootSamples([row(1000,10),row(1000,20,'9007199254740994'),row(2000,0)],[row(3000,30)],'cpu',0,60);
  expect(r.points[0]).toMatchObject({a:0,b:30,a_count:1});
  expect(r.aAmbiguous).toBe(2);
 });
 it('converts reported byte intervals to approximate Mbit/s, not totals',()=>{
  const a={...row(1000,null),interval_start_ms:0,rx_bytes_delta:'1000000'};
  const b={...row(2000,null),interval_start_ms:1000,rx_bytes_delta:'0'};
  expect(compareBootSamples([a],[b],'download',0,60).points[0]).toMatchObject({a:8,b:0});
  expect(compareBootSamples([{...a,interval_start_ms:-1}],[b],'download',0,60).points).toEqual([]);
 });
 it('refuses oversized, invalid and out-of-window requests',()=>{
  expect(validBootWindow(0,3600)).toBe(true);
  expect(validBootWindow(0,3601)).toBe(false);
  expect(()=>compareBootSamples(Array(501).fill(row(1000,10)),[],'cpu',0,60)).toThrow(/shorter/);
  expect(()=>compareBootSamples([row(60000,10)],[],'cpu',0,60)).toThrow(/outside/);
 });
});
