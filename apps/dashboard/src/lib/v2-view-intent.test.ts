import {describe,it,expect} from 'vitest';
import {parseViewHash,viewHash,incidentView,viewPages,quotaInvestigation,exactCycleInstant} from './v2-view-intent';
const now=new Date('2026-12-02T12:00:00.000Z');
describe('bounded V2 bookmarks',()=>{
 it('maps all old pages and supported deep links without arbitrary targets',()=>{
  for(const page of ['Overview','CPU & system','Memory','Network','Wi-Fi','Internet & ISP','DNS & adblock','Logs','Diagnostics','Firmware comparison','Alerts','Settings'])expect(viewPages).toContain(parseViewHash('#'+encodeURIComponent(page),now).page);
  expect(parseViewHash('#Memory/'+encodeURIComponent('Top processes (RSS)'),now)).toMatchObject({page:'Overview',detail:'process_memory'});
  expect(parseViewHash('#'+encodeURIComponent('CPU & system')+'/'+encodeURIComponent('Processor utilization'),now)).toMatchObject({page:'History',stream:'cpu'});
  expect(parseViewHash('#Network/unknown',now)).toMatchObject({page:'Usage',notice:expect.any(String)});
 });
 it('roundtrips only supported canonical view fields and rejects malformed ranges',()=>{
  const view={page:'History' as const,stream:'memory',range:{from:'2026-12-02T10:00:00.000Z',to:'2026-12-02T11:00:00.000Z'},tier:'raw' as const};
  expect(parseViewHash(viewHash(view),now)).toEqual(view);
  for(const hash of ['#%FF','#v2/History?stream=cpu&stream=memory','#v2/Overview?detail=unknown','#v2/History?device=private','#v2/History?from=bad&to=bad','#v2/History?tier=year','#v2/Settings?detail=cpu',viewHash({...view,range:{...view.range,to:'2026-12-03T11:00:00.000Z'}}),viewHash({...view,range:{from:'2026-11-01T10:00:00.000Z',to:view.range.to}})])expect(parseViewHash(hash,now)).toMatchObject({page:'Overview',notice:expect.any(String)});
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
