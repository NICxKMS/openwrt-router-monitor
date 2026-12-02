import type {Overview} from '@nicx/shared/v2/overview';

export type LiveObservation=NonNullable<Overview['live']>['summary'][string];
export type AppliedCadence=NonNullable<Overview['cadence']>['streams'][keyof NonNullable<Overview['cadence']>['streams']];
const quality=['Unknown','Valid','Partial','Unavailable','Unsupported','Skipped'] as const;

export function observationState(o:Overview,stream:string){
 const observation=o.live?.summary[stream];
 const applied=o.cadence?.streams[stream as keyof NonNullable<Overview['cadence']>['streams']];
 const policy=o.cadence===null?'unknown':applied?'enabled':'disabled';
 const prior=!!observation&&observation.producer_key!==o.live?.active_producer_key;
 const age=observation?Date.parse(o.observed_at)-Date.parse(observation.effective_at):NaN;
 const ageMs=Number.isFinite(age)&&age>=0?age:null;
 const freshness=!observation?'never observed':prior?'prior producer observation':ageMs===null||observation.clock_quality===0?'observation clock uncertain':!applied?'freshness threshold unknown':ageMs>2*applied.publish_ms?'stale':'within reported publication window';
 return {observation,applied,policy,prior,ageMs,freshness,quality:observation?quality[observation.status]??'Unknown':'Never observed'};
}
export function ageLabel(age:number|null){
 if(age===null)return 'Age unknown';
 const s=Math.floor(age/1000);
 return s<60?s+' s ago':s<3600?Math.floor(s/60)+' min ago':Math.floor(s/3600)+' h ago';
}
export function cadenceLabel(policy:AppliedCadence){
 if(!policy)return 'Applied cadence unknown';
 return policy.points>0
  ? policy.points+' points / '+policy.publish_ms/1000+' s · nominal spacing '+Number((policy.publish_ms/1000/policy.points).toFixed(2))+' s'
  : 'Sample every '+policy.sample_ms/1000+' s · publish every '+policy.publish_ms/1000+' s';
}
export function coreValues(o:Overview,stream:string){
 const c=o.live?.summary[stream];
 return c&&(c.status===1||c.status===2)?c.values:null;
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
