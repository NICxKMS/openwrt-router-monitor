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

describe('firmware comparison numeric source bounds',()=>{
 const base=(ms:number,values:Partial<BootRow>,status=1):BootRow=>({
  producer_key:'9007199254740993',seq:ms,source_ms:ms,interval_start_ms:ms-1000,status,...values,
 });
 it.each([
  ['CPU percentage below SQL minimum','cpu',{cpu_pct:-0.01},{cpu_pct:0}],
  ['CPU percentage above SQL maximum','cpu',{cpu_pct:100.01},{cpu_pct:100}],
  ['negative available-memory bigint','memory',{mem_available_kb:-1,mem_total_kb:100},{mem_available_kb:0,mem_total_kb:100}],
  ['fractional available-memory bigint','memory',{mem_available_kb:0.5,mem_total_kb:100},{mem_available_kb:0,mem_total_kb:100}],
  ['unsafe rounded available-memory bigint','memory',{mem_available_kb:Number.MAX_SAFE_INTEGER+1,mem_total_kb:100},{mem_available_kb:0,mem_total_kb:100}],
  ['unreported total memory with reported available memory','memory',{mem_available_kb:0},{mem_available_kb:0,mem_total_kb:100}],
  ['available memory greater than total','memory',{mem_available_kb:101,mem_total_kb:100},{mem_available_kb:0,mem_total_kb:100}],
  ['invalid total memory equal to zero','memory',{mem_available_kb:0,mem_total_kb:0},{mem_available_kb:0,mem_total_kb:100}],
  ['CPU utilization with missing required interval start','cpu',{cpu_pct:30,interval_start_ms:null},{cpu_pct:0}],
  ['CPU utilization with negative interval start','cpu',{cpu_pct:30,interval_start_ms:-1},{cpu_pct:0}],
  ['CPU utilization with interval start equal to source uptime','cpu',{cpu_pct:30,interval_start_ms:1000},{cpu_pct:0}],
  ['temperature below SQL minimum','temperature',{temp_c:-100.01},{temp_c:-100}],
  ['temperature above SQL maximum','temperature',{temp_c:200.01},{temp_c:200}],
 ] as const)('rejects out-of-range numeric HTTP200 readings: %s',(_label,metric,left,right)=>{
  const result=compareBootSamples([base(1000,left)],[base(2000,right)],metric,0,60);
  expect(result.points).toEqual([]);
  expect(result).toMatchObject({aRows:1,bRows:1,aOmitted:1,bOmitted:0,aBins:0,bBins:1});
 });
 it('preserves source-valid zero, upper bound, partial status, and negative in-range temperature',()=>{
  for(const [metric,left,right] of [
   ['cpu',{cpu_pct:0},{cpu_pct:100}],
   ['memory',{mem_available_kb:0,mem_total_kb:100},{mem_available_kb:0,mem_total_kb:100}],
   ['temperature',{temp_c:-100},{temp_c:200}],
  ] as const){
   const result=compareBootSamples([base(1000,left,2)],[base(2000,right)],metric,0,60);
   expect(result.points).toHaveLength(1);
   expect(result.points[0]).toMatchObject({a:metric==='temperature'?-100:0,b:metric==='temperature'?200:metric==='cpu'?100:0,a_count:1,b_count:1});
  }
 });
});
