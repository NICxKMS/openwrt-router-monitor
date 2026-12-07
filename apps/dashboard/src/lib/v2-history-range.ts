import {validOffsetInstant} from './v2-date-guard';
// Calendar-aligned requests match the server's retention and point bounds.
// Explicit raw windows are never expanded or silently substituted.
export type HistoryTier='raw'|'hour'|'day'|'week'|'month'|'year';
export type HistoryRange={from:string;to:string};
export type ResolutionChoice=HistoryTier|'auto';
const day=86400000;
const durationRetentionDays={raw:3,hour:30,day:180} as const;
// SQL tier_cutoff subtracts calendar years for the longer resolutions.
// Fixed 730/1826/3653-day estimates lose retained weeks/months across leap
// days and can select a coarser chart although the finer source is present.
function calendarYearsEarlier(now:Date,years:number){
 const d=new Date(now),originalDay=d.getUTCDate();
 d.setUTCDate(1);
 d.setUTCFullYear(d.getUTCFullYear()-years);
 d.setUTCMonth(d.getUTCMonth()+1,0);
 d.setUTCDate(Math.min(originalDay,d.getUTCDate()));
 return +d;
}
function retentionCutoff(tier:HistoryTier,now:Date){
 if(tier==='raw')return +now-durationRetentionDays.raw*day;
 const cutoff=tier==='week'?calendarYearsEarlier(now,2):
  tier==='month'?calendarYearsEarlier(now,5):
  tier==='year'?calendarYearsEarlier(now,10):
  +now-durationRetentionDays[tier]*day;
 // rollup_history returns date_trunc(tier,tier_cutoff) and reclaims only
 // full buckets that end before the cutoff. The first partial week/month/
 // year remains retained, even if its start predates the unrounded cutoff.
 return +utcFloor(new Date(cutoff),tier);
}
const ms:Record<'raw'|'hour'|'day'|'week',number>={raw:3600000,hour:3600000,day,week:7*day};
const tiers:HistoryTier[]=['raw','hour','day','week','month','year'];
export function utcFloor(t:Date,tier:HistoryTier){
 const d=new Date(t);
 if(tier==='raw'||tier==='hour'){d.setUTCMinutes(0,0,0);return d;}
 d.setUTCHours(0,0,0,0);
 if(tier==='week')d.setUTCDate(d.getUTCDate()-(d.getUTCDay()+6)%7);
 if(tier==='month'||tier==='year')d.setUTCDate(1);
 if(tier==='year')d.setUTCMonth(0);
 return d;
}
export function utcShift(t:Date,tier:HistoryTier,n:number){
 const d=new Date(t);
 if(tier==='month'){d.setUTCMonth(d.getUTCMonth()+n);return d;}
 if(tier==='year'){d.setUTCFullYear(d.getUTCFullYear()+n);return d;}
 return new Date(+d+n*ms[tier]);
}
// Internal date-only intent bounds are UTC civil days; external snapshots
// and owner responses must use unambiguous offset-bearing Gregorian instants.
// Date.parse alone silently normalizes Feb 30 and assumes local time when the
// offset is missing, which can select a nonexistent retained history bucket.
function validRangeInstant(value:string){
 if(/^\d{4}-\d{2}-\d{2}$/.test(value)){
  const d=new Date(value);
  return Number.isFinite(+d)&&d.toISOString().slice(0,10)===value;
 }
 const compact=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2})(Z|[+-]\d{2}:\d{2})$/.exec(value);
 return validOffsetInstant(compact?compact[1]+':00'+compact[2]:value);
}
const valid=(r:HistoryRange)=>validRangeInstant(r.from)&&validRangeInstant(r.to)&&Date.parse(r.from)<Date.parse(r.to);
// Form fields are explicitly UTC; never parse them in the browser's local zone.
export function utcInput(value:string):string|null{
 if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value))return null;
 const d=new Date(value+':00Z');
 return Number.isFinite(+d)&&d.toISOString().slice(0,16)===value?d.toISOString():null;
}
export function relativeHistoryRange(hours:number,now:Date):HistoryRange{
 // End on the next UTC minute to include the current partial minute.
 const to=Math.floor(+now/60000)*60000+60000;
 return {from:new Date(to-hours*3600000).toISOString(),to:new Date(to).toISOString()};
}
export function alignedHistoryRange(request:HistoryRange,tier:HistoryTier,events=false):{range:HistoryRange;points:number}|null{
 if(!valid(request))return null;
 const start=new Date(request.from),end=new Date(request.to);
 if(tier==='raw'){
  if(+end-+start>(events?7:3)*day)return null;
  return {range:{from:start.toISOString(),to:end.toISOString()},points:0};
 }
 const a=utcFloor(start,tier),b0=utcFloor(end,tier),b=+b0===+end?b0:utcShift(b0,tier,1);
 // Bounded iteration; same calendar units as the SQL point limit.
 let points=0,t=a;
 while(+t<+b&&points<=2160){t=utcShift(t,tier,1);points++;}
 // PostgreSQL compares elapsed intervals against 144 thirty-day months.
 if(points>2160||+b-+a>4320*day)return null;
 return {range:{from:a.toISOString(),to:b.toISOString()},points};
}
export function resolveHistoryRange(request:HistoryRange,choice:ResolutionChoice,now:Date,rollups:boolean,events=false){
 if(!valid(request)||!Number.isFinite(+now))return null;
 if(choice!=='auto'){
  if(choice!=='raw'&&!rollups)return null;
  const a=alignedHistoryRange(request,choice,events);
  return a?{tier:choice,...a}:null;
 }
 if(!rollups){
  const a=alignedHistoryRange(request,'raw',events);
  return a?{tier:'raw' as const,...a}:null;
 }
 const start=Date.parse(request.from),end=Date.parse(request.to);
 for(const tier of tiers){
  // Only auto-select raw for a short recent window. Explicit raw override
  // remains available even outside retention so gaps can be inspected.
  if(tier==='raw'&&end-start>3600000)continue;
  if(start<retentionCutoff(tier,now))continue;
  const a=alignedHistoryRange(request,tier,events);
  if(a&&(tier==='raw'||a.points<=360))return {tier,...a};
 }
 // Older than the longest retained horizon: show the coarsest bounded
 // request and its server-reported retention warning, not a fabricated value.
 const a=alignedHistoryRange(request,'year',events);
 return a?{tier:'year' as const,...a}:null;
}
// SQL admits observations at most eight days late. A conservative extra
// day makes this a client-side refresh optimization, not a retention proof.
// Old views are explicitly snapshots and are revalidated on manual/resume.
export function pastHistorySnapshot(range:HistoryRange,now=Date.now()){
 return Number.isFinite(now)&&valid(range)&&Date.parse(range.to)<=now-9*day;
}
