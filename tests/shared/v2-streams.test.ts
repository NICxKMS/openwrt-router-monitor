import {readFileSync} from 'node:fs';
import {streamCodes,eventStreams} from '../../packages/shared/src/v2/streams';
import { describe,it,expect } from 'vitest';
import { balanced,streams,windowSlots,dueSlot,publicationPreview,validatePolicy,type StreamId,type SchedulePolicy } from '../../packages/shared/src/v2/streams';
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

  it('keeps all 21 native C scheduler registry codes aligned with shared policy',()=>{
    const source=readFileSync(new URL('../../openwrt/nicx-telemetry/src/schedule.c',import.meta.url),'utf8');
    const header=readFileSync(new URL('../../openwrt/nicx-telemetry/src/schedule.h',import.meta.url),'utf8');
    const registry=source.match(/const struct nv_definition nv_registry\[NV_STREAM_COUNT\] = \{([\s\S]*?)\};/)?.[1];
    expect(registry).toBeDefined();
    const all={...streams,...eventStreams};
    const expected=Object.entries(all).sort(([a],[b])=>streamCodes[a as keyof typeof streamCodes]-streamCodes[b as keyof typeof streamCodes]).map(([name,d])=>{
      const def=d as {sampleS?:number;publishS?:number;heartbeatS?:number;minSampleS?:number;maxSampleS?:number;maxPoints:number;maxItemBytes:number;priority:string};
      return [streamCodes[name as keyof typeof streamCodes],name,def.sampleS??0,def.publishS??def.heartbeatS??0,def.minSampleS??0,def.maxSampleS??0,def.maxPoints,def.maxItemBytes,def.priority.toUpperCase()].join(',');
    });
    // Strict line parser rejects unexpected/omitted rows rather than silently skipping them.
    const actual=registry!.trim().split('\n').map(line=>{
      const row=line.trim().match(/^ROW\(([^()]+)\),?$/);
      expect(row).not.toBeNull();
      return row![1].split(',').map(field=>field.trim()).join(',');
    });
    expect(actual).toEqual(expected);
    expect(header.match(/^#define NV_PERIODIC_COUNT (\d+)$/m)?.[1]).toBe(String(Object.keys(streams).length));
    expect(header.match(/^#define NV_STREAM_COUNT (\d+)$/m)?.[1]).toBe(String(Object.keys(all).length));
  });
});

it('keeps persisted collector codes aligned with SQL independently of label order',()=>{
 const sql=readFileSync(new URL('../../v2/schema/compact-runtime.sql',import.meta.url),'utf8');
 const names=sql.match(/array_position\(array\[([^\]]+)\],p\)/)?.[1].match(/'([^']+)'/g)?.map(v=>v.slice(1,-1));
 expect(names).toBeDefined();
 expect(Object.entries(streamCodes).sort((a,b)=>a[1]-b[1]).map(([name])=>name)).toEqual(names);
 expect(Object.values(streamCodes).sort((a,b)=>a-b)).toEqual(Array.from({length:21},(_,i)=>i+1));
});
describe('LuCI cadence resource estimator parity',()=>{
 it('matches registry, exact day slots and closed windows for interval/count policies',async()=>{
  const {readFileSync}=await import('node:fs');
  const source=readFileSync(new URL('../../openwrt/luci-app-nicx-telemetry/htdocs/luci-static/resources/view/nicx-telemetry.js',import.meta.url),'utf8');
  const {rows,preview}=new Function('rpc','ui','E','_',source.slice(0,source.indexOf('return view.extend('))+';return {rows:v2ScheduleRows,preview:previewV2Cadence};')({declare:()=>()=>{}},{},()=>{},(s:string)=>s) as {rows:unknown[][];preview:(r:unknown[][],get:(k:string)=>string|undefined)=>{attempts:number;published:number;deadlines:number;charge:number;invalid:string[];perStream:{name:StreamId;attempts:number;published:number;maxWindow:number;splitWindows:number;charge:number}[]}};
  expect(rows).toEqual(Object.entries(streams).map(([name,d])=>[name,d.sampleS,d.publishS,d.minSampleS,d.maxSampleS,d.maxPoints,d.maxItemBytes]));
  const cases:Partial<Record<StreamId,SchedulePolicy>>[]=[balanced,{
   cpu:{enabled:true,mode:'count',publishS:61,points:7},
   memory:{enabled:true,mode:'interval',publishS:71,sampleS:17},
   traffic:{enabled:true,mode:'interval',publishS:3600,sampleS:5},
   wifi:{enabled:false,mode:'interval',publishS:120,sampleS:30}
  },{cpu:{enabled:false,mode:'interval',publishS:60,sampleS:10}}];
  for(const policies of cases){
   const values:Record<string,string>={};
   for(const id of Object.keys(streams) as StreamId[]){
    const p=policies[id];values['v2_'+id+'_enabled']=p?.enabled?'1':'0';
    if(p){values['v2_'+id+'_publish']=String(p.publishS);if(p.mode==='count')values['v2_'+id+'_points']=String(p.points);else values['v2_'+id+'_sample']=String(p.sampleS);}
   }
   const x=preview(rows,k=>values[k]),expected=publicationPreview(policies);
   const deadlines=new Set(Array.from({length:1440},(_,i)=>(i+1)*60));
   expect(x.invalid).toEqual([]);
   let total=0,published=0,charge=0;
   for(const [id,p] of Object.entries(policies) as [StreamId,SchedulePolicy][]){
    if(!p.enabled)continue;
    const complete=Math.floor(86400/p.publishS),tail=windowSlots(id,p,complete).filter(t=>t<86400000).length;
    const count=expected.perStream[id]!.points,all=count+tail;
    // LuCI estimates charged JSON including the conservative 4-byte item overhead.
    expect(x.perStream.find(r=>r.name===id)).toMatchObject({attempts:all,published:count,splitWindows:expected.perStream[id]!.splitWindows,maxWindow:expected.perStream[id]!.maxWindowBytes/streams[id].maxItemBytes,charge:all*(streams[id].maxItemBytes+4)});
    for(let w=1;w<=complete;w++)deadlines.add(w*p.publishS);
    total+=all;published+=count;charge+=all*(streams[id].maxItemBytes+4);
   }
   expect(x).toMatchObject({attempts:total,published,charge,deadlines:deadlines.size});
  }
 });
});
