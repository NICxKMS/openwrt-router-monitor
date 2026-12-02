import {readFileSync} from 'node:fs';
import {streamCodes} from '../../packages/shared/src/v2/streams';
import { describe,it,expect } from 'vitest';
import { balanced,streams,windowSlots,dueSlot,publicationPreview,validatePolicy } from '../../packages/shared/src/v2/streams';
describe('V2 independent stream policy',()=>{
  it('validates all balanced defaults and coalesces their daily publication windows',()=>{
    for(const [id,p] of Object.entries(balanced))validatePolicy(id as keyof typeof streams,p);
    const result=publicationPreview(balanced);
    expect(result.ordinaryDeadlines).toBe(1440);
    expect(result.perStream.cpu?.points).toBe(8640);
    expect(result.perStream.wifi?.points).toBe(2880);
    expect(result.perStream.process_memory?.points).toBe(720);
    expect(result.perStream.hardware?.points).toBe(288);
    expect(Object.values(result.perStream).every(x=>x.splitWindows===0)).toBe(true);
  });
  it('supports 1/30, 5/60 and 12/120 without duplicate boundary slots',()=>{
    expect(windowSlots('cpu',{enabled:true,mode:'count',points:1,publishS:30},0)).toEqual([0]);
    const p={enabled:true,mode:'count',points:5,publishS:60} as const;
    expect(windowSlots('cpu',p,0)).toEqual([0,12000,24000,36000,48000]);
    expect(windowSlots('cpu',p,1)).toEqual([60000,72000,84000,96000,108000]);
    expect(windowSlots('cpu',{enabled:true,mode:'count',points:12,publishS:120},0)).toHaveLength(12);
  });
  it('does not round an independently scheduled interval to a publication window',()=>{
    const p={enabled:true,mode:'interval',sampleS:17,publishS:60} as const;
    expect(windowSlots('cpu',p,0)).toEqual([0,17000,34000,51000]);
    expect(windowSlots('cpu',p,1)).toEqual([68000,85000,102000,119000]);
    expect(windowSlots('cpu',p,2)).toEqual([136000,153000,170000]);
  });
  it('bounds fractional count spacing and rejects impossible heavy schedules',()=>{
    const p={enabled:true,mode:'count',points:7,publishS:60} as const;
    expect(windowSlots('cpu',p,0)).toEqual([0,8571,17142,25714,34285,42857,51428]);
    expect(()=>windowSlots('process_memory',{enabled:true,mode:'count',points:5,publishS:60},0)).toThrow();
    expect(()=>validatePolicy('cpu',{enabled:true,mode:'interval',sampleS:NaN,publishS:60})).toThrow();
    expect(()=>windowSlots('cpu',p,-1)).toThrow();
  });
  it('skips missed ticks rather than collecting a burst',()=>{
    const slots=windowSlots('cpu',balanced.cpu,0);
    expect(dueSlot(slots,0,31000)).toEqual({slot:30000,skipped:3,cursor:4});
    expect(dueSlot(slots,4,39000)).toEqual({slot:null,skipped:0,cursor:4});
  });
  it('preserves distinct due windows and exposes split pressure',()=>{
    const preview=publicationPreview({cpu:{enabled:true,mode:'interval',sampleS:5,publishS:120},wifi:{enabled:true,mode:'interval',sampleS:30,publishS:30}},120);
    expect(preview.ordinaryDeadlines).toBe(4);
    expect(preview.perStream.cpu).toMatchObject({points:24,splitWindows:1});
    expect(windowSlots('wifi',{...balanced.wifi,enabled:false},0)).toEqual([]);
  });

  it('keeps the native scheduler registry exactly aligned with the shared policy',async()=>{
    const {readFileSync}=await import('node:fs');
    const file=readFileSync(new URL('../../openwrt/nicx-telemetry/files/usr/lib/nicx-telemetry/v2-streams.tsv',import.meta.url),'utf8');
    const priorities={accounting:'a',core:'k',normal:'n',optional:'o'};
    const expected=Object.entries(streams).map(([name,d])=>[name,d.sampleS,d.publishS,d.minSampleS,d.maxSampleS,d.maxPoints,d.maxItemBytes,priorities[d.priority]].join(' '));
    expect(file.trim().split('\n')).toEqual(expected);
  });
});

it('keeps persisted collector codes aligned with SQL independently of label order',()=>{
 const sql=readFileSync(new URL('../../v2/schema/compact-runtime.sql',import.meta.url),'utf8');
 const names=sql.match(/array_position\(array\[([^\]]+)\],p\)/)?.[1].match(/'([^']+)'/g)?.map(v=>v.slice(1,-1));
 expect(names).toBeDefined();
 expect(Object.entries(streamCodes).sort((a,b)=>a[1]-b[1]).map(([name])=>name)).toEqual(names);
 expect(Object.values(streamCodes).sort((a,b)=>a-b)).toEqual(Array.from({length:21},(_,i)=>i+1));
});
