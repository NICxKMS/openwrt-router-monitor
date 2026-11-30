import {validatePolicy,type SchedulePolicy,type StreamId} from './streams';

const safe=(n:number)=>Number.isSafeInteger(n)&&n>=0;
function assertTime(n:number){if(!safe(n))throw new RangeError('invalid monotonic time');}

/** Largest planned slot ordinal at or before a boot-relative monotonic time.
 * This is O(log(points per window)) even after days of suspension. */
function ordinalAt(p:SchedulePolicy,ms:number):number{
 if(ms<0)return -1;
 if(p.mode==='interval')return Math.floor(ms/(p.sampleS*1000));
 const span=p.publishS*1000;
 const window=Math.floor(ms/span),phase=ms%span;
 let lo=0,hi=p.points;
 while(lo+1<hi){
  const mid=Math.floor((lo+hi)/2);
  if(Math.floor(mid*span/p.points)<=phase)lo=mid;else hi=mid;
 }
 return window*p.points+lo;
}
function slotAt(p:SchedulePolicy,ordinal:number):number{
 if(p.mode==='interval')return ordinal*p.sampleS*1000;
 const span=p.publishS*1000;
 return Math.floor(ordinal/p.points)*span+Math.floor((ordinal%p.points)*span/p.points);
}

export type ScheduleTick={
 collectAt:number|null;
 skipped:number;
 publicationAt:number|null;
 elapsedPublicationWindows:number;
};

/** Deterministic reference scheduler, not the router process implementation.
 * Absolute boot-relative monotonic slots, independently due publication.
 * Never creates catch-up samples. Busy collectors skip instead of overlap.
 */
export class StreamSchedule{
 private policy:SchedulePolicy;
 private nextOrdinal:number;
 private lastPublicationWindow:number;
 private lastNow:number;
 private lastAttempt:number|null=null;
 constructor(private readonly id:StreamId,policy:SchedulePolicy,nowMs:number){
  assertTime(nowMs);validatePolicy(id,policy);this.policy={...policy};
  this.lastNow=nowMs;
  this.nextOrdinal=ordinalAt(policy,nowMs-1)+1;
  this.lastPublicationWindow=Math.floor(nowMs/(policy.publishS*1000));
 }
 update(policy:SchedulePolicy,nowMs:number){
  this.checkTime(nowMs);validatePolicy(this.id,policy);
  this.policy={...policy};
  // Changing cadence affects future slots; an attempted boundary is never
  // repeated, nor are pre-activation slots treated as newly missed points.
  this.nextOrdinal=ordinalAt(policy,this.lastAttempt===nowMs?nowMs:nowMs-1)+1;
  this.lastPublicationWindow=Math.floor(nowMs/(policy.publishS*1000));
  this.lastNow=nowMs;
 }
 private checkTime(nowMs:number){
  assertTime(nowMs);if(nowMs<this.lastNow)throw new RangeError('monotonic time moved backwards');
 }
 tick(nowMs:number,busy=false):ScheduleTick{
  this.checkTime(nowMs);this.lastNow=nowMs;
  const none={collectAt:null,skipped:0,publicationAt:null,elapsedPublicationWindows:0};
  if(!this.policy.enabled)return none;
  const last=ordinalAt(this.policy,nowMs);
  const due=Math.max(0,last-this.nextOrdinal+1);
  const collectAt=due>0&&!busy?slotAt(this.policy,last):null;
  if(due>0)this.nextOrdinal=last+1;
  if(collectAt!==null)this.lastAttempt=nowMs;
  const span=this.policy.publishS*1000;
  const window=Math.floor(nowMs/span),elapsedPublicationWindows=window-this.lastPublicationWindow;
  this.lastPublicationWindow=window;
  return {collectAt,skipped:due-(collectAt===null?0:1),
   publicationAt:elapsedPublicationWindows>0?window*span:null,elapsedPublicationWindows};
 }
}
