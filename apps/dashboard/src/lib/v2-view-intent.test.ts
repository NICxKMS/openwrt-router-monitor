import {describe,it,expect} from 'vitest';
import {parseViewHash,viewHash,incidentView,viewPages,quotaInvestigation,exactCycleInstant} from './v2-view-intent';
const now=new Date('2026-12-02T12:00:00.000Z');
describe('bounded V2 bookmarks',()=>{
 it('accepts native bookmarks and rejects legacy page aliases',()=>{
  for(const page of viewPages)expect(parseViewHash('#v2/'+page,now).page).toBe(page);
  for(const hash of ['#Memory','#Network','#Memory/'+encodeURIComponent('Available memory')])
   expect(parseViewHash(hash,now)).toMatchObject({page:'Home',notice:expect.any(String)});
 });
 it('roundtrips only supported canonical view fields and rejects malformed ranges',()=>{
  const view={page:'History' as const,stream:'memory',range:{from:'2026-12-02T10:00:00.000Z',to:'2026-12-02T11:00:00.000Z'},tier:'raw' as const};
  expect(parseViewHash(viewHash(view),now)).toEqual(view);
  for(const hash of ['#%FF','#v2/History?stream=cpu&stream=memory','#v2/Overview?detail=unknown','#v2/History?device=private','#v2/History?from=bad&to=bad','#v2/History?tier=year','#v2/Settings?detail=cpu',viewHash({...view,range:{...view.range,to:'2026-12-03T11:00:00.000Z'}}),viewHash({...view,range:{from:'2026-11-01T10:00:00.000Z',to:view.range.to}})])expect(parseViewHash(hash,now)).toMatchObject({page:'Home',notice:expect.any(String)});
 });
 it('maps incident evidence by actual detection time without making a causal claim',()=>{
  expect(incidentView('oom','2026-12-02T11:50:00Z',+now)).toMatchObject({page:'History',stream:'pressure',range:{from:'2026-12-02T10:20:00.000Z',to:'2026-12-02T12:00:00.000Z'}});
  expect(incidentView('unknown','2026-12-02T11:50:00Z',+now)).toMatchObject({page:'Logs',stream:'critical'});
  expect(incidentView('billing_quota','2026-12-02T11:50:00Z',+now)).toMatchObject({page:'Usage',notice:expect.any(String)});
  expect(incidentView('cpu','2026-12-03T00:00:00Z',+now)).toBeNull();
 });
});

it('keeps exact incident billing context in memory rather than bookmark URLs',()=>{
 const q=quotaInvestigation('uplink:'+'a'.repeat(32),'2026-11-08T00:00:00+00:00','2026-12-08T00:00:00Z','9007199254740993');
 expect(q).toEqual({scope:'uplink:'+'a'.repeat(32),start:'2026-11-08T00:00:00.000Z',end:'2026-12-08T00:00:00.000Z',revision:'9007199254740993'});
 const view=incidentView('billing_quota','2026-12-02T11:50:00Z',+now,q)!;
 expect(view.billing).toEqual(q);expect(viewHash(view)).toBe('#v2/Usage');
 expect(quotaInvestigation('invalid','2026-11-08T00:00:00Z','2026-12-08T00:00:00Z','1')).toBeNull();
 expect(exactCycleInstant('2026-11-08T00:00:00.123456Z')).toBeNull();
});

it('validates product routes, sections and bounded comparison bookmarks',()=>{
 expect(parseViewHash('',now)).toEqual({page:'Home'});
 expect(parseViewHash('#v2/Network?section=wifi',now)).toEqual({page:'Network',section:'wifi'});
 expect(parseViewHash('#v2/Settings?section=alerts',now)).toEqual({page:'Settings',section:'alerts'});
 expect(parseViewHash('#v2/Usage?section=period&cycle=1',now)).toEqual({page:'Usage',section:'period',cycle:true});
 const view={page:'Explore' as const,tracks:['traffic','connectivity'],range:{from:'2026-12-02T10:00:00.000Z',to:'2026-12-02T11:00:00.000Z'},tier:'hour' as const};
 expect(parseViewHash(viewHash(view),now)).toMatchObject(view);
 for(const hash of ['#v2/Network?section=private','#v2/Explore?tracks=cpu,cpu','#v2/Explore?tracks=cpu,process_memory','#v2/Reporting?device=secret','#v2/System?section=tasks&section=resources'])expect(parseViewHash(hash,now)).toMatchObject({page:'Home',notice:expect.any(String)});
});

it('keeps a chart direction in a canonical history bookmark without introducing query parameters',()=>{
 const view={page:'Explore' as const,stream:'traffic',chartMetric:'secondary' as const};
 expect(parseViewHash(viewHash(view),now)).toEqual(view);
 for(const hash of ['#v2/Explore?stream=traffic&metric=secondary&metric=secondary','#v2/History?stream=temperature&metric=secondary','#v2/Logs?metric=secondary','#v2/Explore?stream=traffic&metric=weighted','#v2/Explore?tracks=traffic,cpu&metric=secondary'])expect(parseViewHash(hash,now)).toMatchObject({page:'Home',notice:expect.any(String)});
});


it('refuses malformed source timestamps rather than normalizing a nonexistent quota cycle or incident time',()=>{
 const invalid=['2026-02-30T00:00:00Z','2026-04-31T00:00:00+05:30','2026-03-02T00:00:00','2026-03-02T00:00:00+24:00'];
 for(const at of invalid){
  expect(exactCycleInstant(at)).toBeNull();
  expect(quotaInvestigation('combined',at,'2026-05-20T00:00:00Z','1')).toBeNull();
  expect(incidentView('oom',at,Date.parse('2026-05-20T00:00:00Z'))).toBeNull();
 }
});

it('retains genuine leap-day offset instants, source microseconds, and exact billing cycle identity',()=>{
 const start='2024-02-29T05:30:00.123000+05:30',end='2024-03-29T05:30:00+05:30';
 expect(exactCycleInstant(start)).toBe('2024-02-29T00:00:00.123Z');
 expect(quotaInvestigation('combined',start,end,'9007199254740993')).toEqual({
  scope:'combined',start:'2024-02-29T00:00:00.123Z',end:'2024-03-29T00:00:00.000Z',revision:'9007199254740993'
 });
 expect(incidentView('oom','2024-02-29T05:30:00.123456+05:30',Date.parse('2024-02-29T07:00:00Z'))?.range).toEqual({
  from:'2024-02-28T22:30:00.123Z',to:'2024-02-29T00:30:00.123Z'
 });
});
