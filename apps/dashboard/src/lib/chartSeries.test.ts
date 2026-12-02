import {describe,it,expect} from 'vitest';
import {prepareTimeline,projectSeries} from './chartSeries';
import type {Sample} from './model';

const start=Date.parse('2026-11-25T00:00:00Z');
const sample=(offset:number,cpu:number|null,min:number|null):Sample=>({
  bucket:new Date(start+offset*1000).toISOString(),uptime_s:offset,cpu_pct:cpu,cpu_min:min,
  mem_available_kb:null,temp_c:null,rx_bytes_delta:null,tx_bytes_delta:null,elapsed_s:10,sample_count:6,
});
describe('shared chart timeline',()=>{
  it('preserves sorting, equal-time order, gaps and independent null patterns',()=>{
    const data=[sample(100,5,null),sample(10,4,1),sample(0,0,null),sample(10,null,2),sample(20,null,3),{...sample(40,7,1),bucket:'invalid'}];
    const timeline=prepareTimeline(data);
    const mean=projectSeries(timeline,d=>d.cpu_pct),min=projectSeries(timeline,d=>d.cpu_min??null);
    expect(mean.map(p=>Array.isArray(p)?p:p.value)).toEqual([[start,0],[start+10000,4],[start+10000,null],[start+20000,null],[start+30000,null],[start+100000,5]]);
    expect(min.map(p=>Array.isArray(p)?p:p.value)).toEqual([[start,null],[start+10000,1],[start+10000,2],[start+20000,3],[start+30000,null],[start+100000,null]]);
    expect(mean.at(-1)).toMatchObject({showSymbol:true,symbolSize:5,sampleCount:6,elapsedS:10});
    expect(min[1]).not.toHaveProperty('showSymbol');
    expect(data[0].cpu_pct).toBe(5);
    expect(projectSeries(timeline,d=>d.cpu_pct)).toEqual(mean);
    expect(projectSeries(timeline,d=>d.cpu_pct)).not.toBe(mean);
  });
  it('computes gaps separately for filtered probes and uptime comparisons',()=>{
    const data=[sample(0,1,1),sample(10,2,null),sample(20,3,3),sample(30,4,null),sample(80,5,5)];
    const subset=data.filter(d=>d.cpu_min!==null);
    expect(projectSeries(prepareTimeline(subset),d=>d.cpu_min??null).map(p=>Array.isArray(p)?p:p.value)).toEqual([[start,1],[start+20000,3],[start+80000,5]]);
    expect(projectSeries(prepareTimeline(data,'uptime'),d=>d.cpu_pct).map(p=>Array.isArray(p)?p:p.value)).toEqual([[0,1],[10,2],[20,3],[30,4],[40,null],[80,5]]);
    expect(projectSeries(prepareTimeline([]),d=>d.cpu_pct)).toEqual([]);
  });
});
