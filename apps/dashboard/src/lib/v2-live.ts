import type {Overview} from '@nicx/shared/v2/overview';

export type LiveObservation=NonNullable<Overview['live']>['summary'][string];
export type AppliedCadence=NonNullable<Overview['cadence']>['streams'][keyof NonNullable<Overview['cadence']>['streams']];
const quality=['Unknown','Valid','Partial','Unavailable','Unsupported','Skipped'] as const;

export function observationState(o:Overview,stream:string){
 const observation=o.live?.summary[stream];
 const applied=o.cadence?.streams[stream as keyof NonNullable<Overview['cadence']>['streams']];
 const prior=!!observation&&observation.producer_key!==o.live?.active_producer_key;
 const policyUnverified=!!observation&&o.cadence!==null&&observation.policy_revision==null;
 const priorPolicy=!!observation&&o.cadence!==null&&observation.policy_revision!==o.cadence.revision;
 // A retained observation with an absent or contradictory policy revision
 // cannot prove whether its reported schedule currently enables this stream.
 const policy=o.cadence===null||priorPolicy?'unknown':applied?'enabled':'disabled';
 const age=observation?Date.parse(o.observed_at)-Date.parse(observation.effective_at):NaN;
 const ageMs=Number.isFinite(age)&&age>=0?age:null;
 const freshness=!observation?'never observed':prior?'prior producer observation':ageMs===null||observation.clock_quality===0?'observation clock uncertain':priorPolicy?(policyUnverified?'observation policy revision not reported · freshness threshold unknown':'different policy revision · freshness threshold unknown'):!applied?'freshness threshold unknown':ageMs>2*applied.publish_ms?'stale':'within reported publication window';
 return {observation,applied,policy,prior,priorPolicy,ageMs,freshness,quality:observation?quality[observation.status]??'Unknown':'Never observed'};
}
export function ageLabel(age:number|null){
 if(age===null)return 'Age unknown';
 const s=Math.floor(age/1000);
 return (s<60?s+' s':s<3600?Math.floor(s/60)+' min':Math.floor(s/3600)+' h')+' before snapshot';
}
export function cadenceLabel(policy:AppliedCadence){
 if(!policy)return 'Applied cadence unknown';
 return policy.points>0
  ? policy.points+' points / '+policy.publish_ms/1000+' s · nominal spacing '+Number((policy.publish_ms/1000/policy.points).toFixed(2))+' s'
  : 'Sample every '+policy.sample_ms/1000+' s · publish every '+policy.publish_ms/1000+' s';
}
export function coreValues(o:Overview,stream:string){
 const c=o.live?.summary[stream];
 // SQL retains latest rows from earlier producers after a same-device
 // replacement. They remain valid history, NOT current router vitals.
 return c&&c.producer_key===o.live?.active_producer_key&&(c.status===1||c.status===2)?c.values:null;
}
export function memoryUsed(values:ReturnType<typeof coreValues>){
 const t=values?.mem_total_kb,a=values?.mem_available_kb;
 return typeof t==='number'&&Number.isSafeInteger(t)&&t>0&&typeof a==='number'&&Number.isSafeInteger(a)&&a>=0&&a<=t?100*(1-a/t):null;
}
export function exactBytes(v:unknown):string|null{
 return typeof v==='string'&&/^(0|[1-9][0-9]{0,19})$/.test(v)&&BigInt(v)<=18446744073709551615n?v:null;
}
// Three decimal places in Mbps, with integer arithmetic. Only measured
// interval duration is acceptable; never substitute configured cadence.
export function intervalMbps(bytes:unknown,seconds:unknown){
 const b=exactBytes(bytes);
 if(b===null||typeof seconds!=='number'||!Number.isFinite(seconds)||seconds<=0||seconds>3600)return null;
 const ms=Math.round(seconds*1000);
 if(ms<1||Math.abs(seconds*1000-ms)>1e-6)return null;
 const m=BigInt(ms),n=(BigInt(b)*8n+m/2n)/m;
 return (n/1000n).toString()+'.'+String(n%1000n).padStart(3,'0');
}

// A structural pointer can survive a same-boot producer replacement.
// Its zone is useful as history but is not evidence of the active producer's setting.
export function currentStructuralZone(entry:unknown,activeProducer:string):unknown{
 if(!entry||typeof entry!=='object'||!('producer_key' in entry)||entry.producer_key!==activeProducer||!('payload' in entry))return null;
 const payload=entry.payload;
 return payload&&typeof payload==='object'&&'zone' in payload?payload.zone:null;
}

// The timestamp pair uses the same producer monotonic clock. Never use a
// wall clock delta, heartbeat or configured publication spacing for throughput.
export function measuredInterval(observation:LiveObservation|undefined){
 if(!observation||observation.status>2||observation.interval_start_ms==null)return null;
 const elapsed=observation.source_ms-observation.interval_start_ms;
 return Number.isSafeInteger(elapsed)&&elapsed>0?elapsed/1000:null;
}
// Do not reuse an old producer's valid monotonic interval as the current
// WAN rate denominator. Keep measuredInterval() usable for explicit history.
export function currentMeasuredInterval(o:Overview,stream:string){
 const observation=o.live?.summary[stream];
 return observation&&observation.producer_key===o.live?.active_producer_key?measuredInterval(observation):null;
}
export function currentSelective(o:Overview,stream:string){
 const c=o.live?.summary[stream];
 return c&&c.producer_key===o.live?.active_producer_key&&(c.status===1||c.status===2)?c.selective??null:null;
}
export function reportedQueue(o:Overview){
 const v=currentSelective(o,'agent_health');
 return {count:v?.queue_record_count??null,oldestMs:v?.queue_oldest_age_ms??null,allocatedKiB:v?.queue_allocated_kb??null,adaptive:v?.adaptive_active??null};
}

// The read model exposes effective_at, not necessarily a source capture time.
export function observationTimeLabel(quality:number){
 return quality===2?'Observation time (reported clock)':quality===1?'Estimated observation time':'Observation effective time (clock uncertain)';
}
