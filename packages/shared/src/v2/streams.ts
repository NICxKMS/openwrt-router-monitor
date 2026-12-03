/** V2 registry: one logical stream per coherent source family.
 * Defaults are proposed, pending matched hardware benchmarks.
 * Seconds at policy boundary; integer monotonic milliseconds in scheduler.
 */
type PeriodicDefinition = {
  sampleS: number; publishS: number; minSampleS: number; maxSampleS: number;
  maxPoints: number; maxItemBytes: number;
  priority: 'accounting'|'core'|'normal'|'optional';
  source: string; retentionDays: number;
};
export const streams = {
  cpu: {sampleS:10,publishS:60,minSampleS:5,maxSampleS:300,maxPoints:12,maxItemBytes:4096,priority:'core',source:'proc_stat',retentionDays:3},
  memory: {sampleS:10,publishS:60,minSampleS:5,maxSampleS:300,maxPoints:12,maxItemBytes:1024,priority:'core',source:'meminfo',retentionDays:3},
  traffic: {sampleS:10,publishS:60,minSampleS:5,maxSampleS:300,maxPoints:12,maxItemBytes:4096,priority:'accounting',source:'network',retentionDays:3},
  pressure: {sampleS:30,publishS:60,minSampleS:15,maxSampleS:900,maxPoints:12,maxItemBytes:8192,priority:'core',source:'pressure_vmstat_softnet',retentionDays:3},
  temperature: {sampleS:30,publishS:60,minSampleS:10,maxSampleS:900,maxPoints:12,maxItemBytes:2048,priority:'normal',source:'thermal',retentionDays:3},
  connectivity: {sampleS:30,publishS:60,minSampleS:15,maxSampleS:900,maxPoints:12,maxItemBytes:4096,priority:'core',source:'probes',retentionDays:3},
  wifi: {sampleS:30,publishS:120,minSampleS:30,maxSampleS:900,maxPoints:8,maxItemBytes:12288,priority:'normal',source:'wireless',retentionDays:3},
  sqm: {sampleS:15,publishS:60,minSampleS:15,maxSampleS:900,maxPoints:12,maxItemBytes:4096,priority:'normal',source:'qdisc',retentionDays:3},
  cake_tins: {sampleS:60,publishS:120,minSampleS:60,maxSampleS:900,maxPoints:8,maxItemBytes:8192,priority:'normal',source:'qdisc',retentionDays:3},
  process_cpu: {sampleS:30,publishS:60,minSampleS:30,maxSampleS:1800,maxPoints:8,maxItemBytes:4096,priority:'normal',source:'proc_pid_stat',retentionDays:3},
  process_memory: {sampleS:120,publishS:120,minSampleS:60,maxSampleS:1800,maxPoints:4,maxItemBytes:16384,priority:'optional',source:'proc_pid_memory',retentionDays:3},
  conntrack: {sampleS:30,publishS:60,minSampleS:15,maxSampleS:900,maxPoints:12,maxItemBytes:2048,priority:'normal',source:'conntrack',retentionDays:3},
  routing: {sampleS:60,publishS:120,minSampleS:60,maxSampleS:900,maxPoints:8,maxItemBytes:4096,priority:'normal',source:'routing',retentionDays:3},
  services: {sampleS:60,publishS:120,minSampleS:60,maxSampleS:1800,maxPoints:8,maxItemBytes:4096,priority:'normal',source:'services',retentionDays:3},
  hardware: {sampleS:300,publishS:300,minSampleS:120,maxSampleS:3600,maxPoints:4,maxItemBytes:12288,priority:'optional',source:'hardware',retentionDays:3},
  filesystem: {sampleS:300,publishS:300,minSampleS:60,maxSampleS:3600,maxPoints:4,maxItemBytes:2048,priority:'optional',source:'filesystem',retentionDays:3},
  agent_health: {sampleS:60,publishS:120,minSampleS:30,maxSampleS:900,maxPoints:8,maxItemBytes:4096,priority:'core',source:'agent',retentionDays:3},
} as const satisfies Record<string,PeriodicDefinition>;
export type StreamId = keyof typeof streams;
export type SchedulePolicy = {
  enabled:boolean; publishS:number;
} & ({mode:'interval';sampleS:number}|{mode:'count';points:number});

export const balanced = Object.fromEntries(Object.entries(streams).map(([id,d])=>[
  id,{enabled:true,mode:'interval',sampleS:d.sampleS,publishS:d.publishS}
])) as Record<StreamId,SchedulePolicy>;

export const eventStreams = {
  structural: {heartbeatS:1800,priority:'normal',maxPoints:8,maxItemBytes:16384},
  logs: {publishS:60,priority:'normal',maxPoints:100,maxItemBytes:2048},
  critical: {publishS:15,priority:'critical',maxPoints:16,maxItemBytes:2048},
  diagnostics: {priority:'optional',maxPoints:2,maxItemBytes:16384},
} as const;

export const allStreams={...streams,...eventStreams};
export type ObservationStreamId=keyof typeof allStreams;
// Persisted database IDs, not object iteration order. Never renumber or
// reuse a code. The native/SQL registry parity test checks both directions.
export const streamCodes = {
  cpu:1,memory:2,traffic:3,pressure:4,temperature:5,connectivity:6,
  wifi:7,sqm:8,cake_tins:9,process_cpu:10,process_memory:11,conntrack:12,
  routing:13,services:14,hardware:15,filesystem:16,agent_health:17,
  structural:18,logs:19,critical:20,diagnostics:21,
} as const satisfies Record<ObservationStreamId,number>;

export function streamCode(id:string):number|null {
  return Object.hasOwn(streamCodes,id)?streamCodes[id as ObservationStreamId]:null;
}



function integer(n:number,min:number,max:number):boolean {
  return Number.isSafeInteger(n)&&n>=min&&n<=max;
}

/** maxPoints is per-batch admission, not a cap on retained observations.
 * An oversized window is valid but requires splitting; preview reports this.
 */
export function validatePolicy(id:StreamId,policy:SchedulePolicy):void {
  const d=streams[id];
  if(!d||typeof policy.enabled!=='boolean'||!integer(policy.publishS,15,3600))
    throw new RangeError('invalid stream publication policy');
  if(policy.mode==='interval'){
    if(!integer(policy.sampleS,d.minSampleS,d.maxSampleS))throw new RangeError('invalid collection interval');
  }else if(policy.mode==='count'){
    if(!integer(policy.points,1,720)||policy.publishS<policy.points*d.minSampleS||
       policy.publishS>policy.points*d.maxSampleS)throw new RangeError('unattainable point count');
  }else throw new RangeError('invalid collection mode');
}

/** Slots in one half-open window. Independent interval mode has a global
 * monotonic phase and may yield different counts in adjacent windows.
 * Count mode evenly divides each window, with deterministic integer rounding.
 * A slot is a planned attempt, never an invented measurement.
 */
export function windowSlots(id:StreamId,p:SchedulePolicy,window:number):number[]{
  validatePolicy(id,p);
  if(!integer(window,0,Math.floor(Number.MAX_SAFE_INTEGER/(p.publishS*1000))-1))
    throw new RangeError('invalid window index');
  if(!p.enabled)return [];
  const span=p.publishS*1000,start=window*span,end=start+span;
  if(p.mode==='count')return Array.from({length:p.points},(_,i)=>start+Math.floor(i*span/p.points));
  const step=p.sampleS*1000;
  const first=start+(step-start%step)%step;
  const slots:number[]=[];
  for(let t=first;t<end;t+=step)slots.push(t);
  return slots;
}

/** Advance over missed slots without spawning catch-up collector jobs. */
export function dueSlot(slots:readonly number[],cursor:number,nowMs:number){
  if(!integer(cursor,0,slots.length)||!integer(nowMs,0,Number.MAX_SAFE_INTEGER))
    throw new RangeError('invalid scheduler cursor');
  let next=cursor;
  while(next<slots.length&&slots[next]<=nowMs)next++;
  return {slot:next===cursor?null:slots[next-1],skipped:Math.max(0,next-cursor-1),cursor:next};
}

/** Count distinct aligned ordinary publish deadlines in a finite horizon.
 * Excludes retries, critical sends, splitting, and liveness heartbeats.
 */
export function publicationPreview(policies:Partial<Record<StreamId,SchedulePolicy>>,horizonS=86400){
  if(!integer(horizonS,1,86400))throw new RangeError('invalid preview horizon');
  const deadlines=new Set<number>();
  const perStream:Partial<Record<StreamId,{windows:number;points:number;splitWindows:number;maxWindowBytes:number}>>={};
  for(const [key,p] of Object.entries(policies)){
    const id=key as StreamId;
    validatePolicy(id,p);
    if(!p.enabled)continue;
    const windows=Math.floor(horizonS/p.publishS);
    let points=0,splitWindows=0,maxWindowBytes=0;
    for(let w=0;w<windows;w++){
      deadlines.add((w+1)*p.publishS);
      const n=windowSlots(id,p,w).length;
      points+=n;
      maxWindowBytes=Math.max(maxWindowBytes,n*streams[id].maxItemBytes);
      if(n>streams[id].maxPoints)splitWindows++;
    }
    perStream[id]={windows,points,splitWindows,maxWindowBytes};
  }
  return {ordinaryDeadlines:deadlines.size,perStream};
}
