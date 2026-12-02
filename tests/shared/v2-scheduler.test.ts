import {describe,it,expect} from 'vitest';
import {StreamSchedule} from '../../packages/shared/src/v2/scheduler';
const p={enabled:true,mode:'count',points:5,publishS:60} as const;
describe('V2 reference monotonic scheduler',()=>{
 it('counts half-open slots and separates boundary publication from next sample',()=>{
  const s=new StreamSchedule('cpu',p,0);
  expect(s.tick(0)).toEqual({collectAt:0,skipped:0,publicationAt:null,elapsedPublicationWindows:0});
  for(const t of [12000,24000,36000,48000])expect(s.tick(t).collectAt).toBe(t);
  expect(s.tick(60000)).toEqual({collectAt:60000,skipped:0,publicationAt:60000,elapsedPublicationWindows:1});
  expect(s.tick(60000).collectAt).toBeNull();
 });
 it('handles days of missed windows without synthetic catch-up observations',()=>{
  const s=new StreamSchedule('cpu',p,0);s.tick(0);
  expect(s.tick(86400000)).toEqual({collectAt:86400000,skipped:7199,publicationAt:86400000,elapsedPublicationWindows:1440});
 });
 it('avoids overlapping collectors and counts missed attempts while busy',()=>{
  const s=new StreamSchedule('cpu',p,0);s.tick(0);
  expect(s.tick(25000,true)).toMatchObject({collectAt:null,skipped:2});
  expect(s.tick(36000)).toMatchObject({collectAt:36000,skipped:0});
 });
 it('keeps interval phases independent of publication boundaries',()=>{
  const s=new StreamSchedule('cpu',{enabled:true,mode:'interval',sampleS:17,publishS:60},50000);
  expect(s.tick(51000).collectAt).toBe(51000);
  expect(s.tick(60000)).toMatchObject({collectAt:null,publicationAt:60000});
  expect(s.tick(68000)).toMatchObject({collectAt:68000,publicationAt:null});
 });
 it('does not repeat an attempted slot when policy changes and never backfills disabled time',()=>{
  const s=new StreamSchedule('cpu',p,0);s.tick(0);
  s.update({...p,points:6},0);
  expect(s.tick(0).collectAt).toBeNull();
  s.update({...p,enabled:false},10000);
  expect(s.tick(60000)).toMatchObject({collectAt:null,skipped:0,publicationAt:null});
  s.update(p,60000);
  expect(s.tick(60000)).toMatchObject({collectAt:60000,skipped:0,publicationAt:null});
  expect(()=>s.tick(59999)).toThrow(/backwards/);
 });
});

it('never re-attempts a busy boundary after a policy update',()=>{
 const s=new StreamSchedule('cpu',p,0);expect(s.tick(0,true).skipped).toBe(1);
 s.update({...p,points:6},0);expect(s.tick(0).collectAt).toBeNull();
});
