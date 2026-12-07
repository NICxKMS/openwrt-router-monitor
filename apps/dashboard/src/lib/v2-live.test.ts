import {describe,expect,it} from 'vitest';
import {overviewSchema,receiptFreshness,type Overview} from '@nicx/shared/v2/overview';
import {ageLabel,cadenceLabel,coreValues,exactBytes,intervalMbps,memoryUsed,observationState,currentStructuralZone,measuredInterval,currentMeasuredInterval,currentSelective,reportedQueue,observationTimeLabel} from './v2-live';

const at='2026-12-02T06:30:00Z';
function fixture():Overview{
 return overviewSchema.parse({device_id:'10000000-0000-4000-8000-000000000001',observed_at:at,heartbeat_ms:60000,
 live:{structure_revision:'1',active_producer_key:'2',last_active_receipt_at:at,registered_at:at,summary:{}},
 cadence:{revision:7,streams:{cpu:{sample_ms:10000,publish_ms:60000,points:6},memory:{sample_ms:10000,publish_ms:60000,points:0},wifi:{sample_ms:60000,publish_ms:300000,points:0}}},
 maintenance:{last_run_at:at,gap_started_at:null,gap_detected_at:null,status:'current'}});
}
const obs=(status=1,age=0,producer='2',clock_quality=2)=>({revision:'1',producer_key:producer,source_ms:1000,effective_at:new Date(Date.parse(at)-age).toISOString(),status,clock_quality,policy_revision:7,values:{cpu_pct:0}});
describe('live snapshot semantics',()=>{
 it('distinguishes absent, disabled, unsupported, unavailable, skipped and partial',()=>{
  const o=fixture();
  expect(observationState(o,'cpu')).toMatchObject({policy:'enabled',quality:'Never observed',freshness:'never observed'});
  expect(observationState(o,'hardware').policy).toBe('disabled');
  for(const [status,label] of [[1,'Valid'],[2,'Partial'],[3,'Unavailable'],[4,'Unsupported'],[5,'Skipped']] as const){
   o.live!.summary.cpu=obs(status);
   expect(observationState(o,'cpu').quality).toBe(label);
   expect(coreValues(o,'cpu')).toEqual(status<=2?{cpu_pct:0}:null);
  }
  o.cadence=null;
  expect(observationState(o,'cpu').policy).toBe('unknown');
 });
 it('does not present prior producer CPU, memory or traffic as current after an accepted replacement',()=>{
  const o=fixture();
  o.live!.summary.cpu=obs(1,0,'1');
  o.live!.summary.memory={...obs(1,0,'1'),values:{mem_total_kb:512000,mem_available_kb:194000}};
  o.live!.summary.traffic={...obs(1,0,'1'),source_ms:60000,interval_start_ms:10000,
   values:{rx_bytes_delta:'125000',tx_bytes_delta:'0'}};
  for(const stream of ['cpu','memory','traffic']){
   expect(observationState(o,stream).prior).toBe(true);
   expect(coreValues(o,stream)).toBeNull();
  }
  expect(measuredInterval(o.live!.summary.traffic)).toBe(50); // retained source interval valid for history
  expect(currentMeasuredInterval(o,'traffic')).toBeNull(); // never use it for current vital
  o.live!.summary.cpu.producer_key='2';
  o.live!.summary.memory.producer_key='2';
  o.live!.summary.traffic.producer_key='2';
  expect(coreValues(o,'cpu')).toEqual({cpu_pct:0});
  expect(coreValues(o,'memory')).toEqual({mem_total_kb:512000,mem_available_kb:194000});
  expect(coreValues(o,'traffic')).toEqual({rx_bytes_delta:'125000',tx_bytes_delta:'0'});
  expect(currentMeasuredInterval(o,'traffic')).toBe(50);
 });
 it('uses each publication policy, independent receipt freshness and exact stale boundary',()=>{
  const o=fixture();
  o.live!.summary.cpu=obs(1,120000);
  expect(observationState(o,'cpu').freshness).toBe('within reported publication window');
  o.live!.summary.cpu=obs(1,120001);
  o.live!.summary.wifi=obs(1,120001);
  expect(observationState(o,'cpu').freshness).toBe('stale');
  expect(observationState(o,'wifi').freshness).toBe('within reported publication window');
  expect(receiptFreshness(o)).toBe('Recently connected');
  o.live!.last_active_receipt_at='2026-12-02T06:25:00Z';
  o.maintenance.status='delayed';
  expect(receiptFreshness(o)).toBe('No recent active receipt');
  expect(observationState(o,'wifi').freshness).toBe('within reported publication window');
 });
 it('never mistakes a prior producer or future/unknown timestamp for fresh data',()=>{
  const o=fixture();
  o.live!.summary.cpu=obs(1,0,'1');
  expect(observationState(o,'cpu')).toMatchObject({prior:true,freshness:'prior producer observation'});
  o.live!.summary.cpu=obs(1,-1);
  expect(observationState(o,'cpu')).toMatchObject({ageMs:null,freshness:'observation clock uncertain'});
  o.live!.summary.cpu=obs(1,1,'2',0);
  expect(observationState(o,'cpu').freshness).toBe('observation clock uncertain');
  expect(ageLabel(null)).toBe('Age unknown');
 });
 it('distinguishes configured count-mode averages from interval-mode spacing',()=>{
  const o=fixture();
  expect(cadenceLabel(observationState(o,'cpu').applied)).toBe('6 points / 60 s · nominal spacing 10 s');
  expect(cadenceLabel(observationState(o,'memory').applied)).toBe('Sample every 10 s · publish every 60 s');
 });
 it('preserves valid zero and exact uint64, rejects contradictions and missing intervals',()=>{
  expect(memoryUsed({mem_total_kb:100,mem_available_kb:100})).toBe(0);
  expect(memoryUsed({mem_total_kb:100,mem_available_kb:0})).toBe(100);
  expect(memoryUsed({mem_total_kb:100,mem_available_kb:101})).toBeNull();
  expect(memoryUsed({mem_total_kb:100,mem_available_kb:-1})).toBeNull();
  expect(exactBytes('18446744073709551615')).toBe('18446744073709551615');
  for(const x of [null,0,'01','18446744073709551616','-1','1.5'])expect(exactBytes(x)).toBeNull();
  expect(intervalMbps('125000',1)).toBe('1.000');
  expect(intervalMbps('0',1)).toBe('0.000');
  expect(intervalMbps('18446744073709551615',1)).toBe('147573952589676.413');
  expect(intervalMbps('100',null)).toBeNull();
  expect(intervalMbps('100',0)).toBeNull();
  expect(intervalMbps('100',0.0001)).toBeNull();
 });
});

describe('structural timezone provenance',()=>{
 it('does not use an older producer zone after same-boot registration',()=>{
  const row={producer_key:'9007199254740993',payload:{zone:'UTC'}};
  expect(currentStructuralZone(row,'9007199254740993')).toBe('UTC');
  expect(currentStructuralZone(row,'9007199254740994')).toBeNull();
  expect(currentStructuralZone({payload:row.payload},'9007199254740993')).toBeNull();
  expect(currentStructuralZone(null,'1')).toBeNull();
  expect(currentStructuralZone({producer_key:'1',payload:null},'1')).toBeNull();
 });
});

describe('additive overview contract',()=>{
 it('does not judge a previous policy against the new policy threshold',()=>{
  const o=fixture();o.live!.summary.cpu={...obs(1,120001),policy_revision:6};
  expect(observationState(o,'cpu')).toMatchObject({priorPolicy:true,policy:'unknown',freshness:'different policy revision · freshness threshold unknown'});
 });
 it('does not claim disabled or enabled when an active producer reports a different policy revision',()=>{
  const o=fixture();
  // The latest SQL owner overview can contain a preceding cadence snapshot
  // while a newer collector observation is already committed for this producer.
  o.live!.summary.connectivity={...obs(2,1),policy_revision:8};
  expect(observationState(o,'connectivity')).toMatchObject({
   quality:'Partial',policy:'unknown',priorPolicy:true,
   freshness:'different policy revision · freshness threshold unknown'
  });
  o.live!.summary.cpu={...obs(1,1),policy_revision:8};
  expect(observationState(o,'cpu').policy).toBe('unknown');
  // Matching same-producer policy revision confirms the known enabled stream
  // and allows known absence to retain the existing native disabled meaning.
  o.live!.summary.cpu.policy_revision=7;
  o.live!.summary.connectivity.policy_revision=7;
  expect(observationState(o,'cpu').policy).toBe('enabled');
  expect(observationState(o,'connectivity').policy).toBe('disabled');
  // A different producer still cannot establish current measurement freshness.
  o.live!.summary.cpu.producer_key='1';
  expect(observationState(o,'cpu')).toMatchObject({prior:true,freshness:'prior producer observation'});
 });
 it('does not infer disabled, enabled, or current freshness for retained observations with null or missing policy revisions',()=>{
  const o=fixture();
  o.live!.summary.connectivity={...obs(2),policy_revision:null};
  expect(observationState(o,'connectivity')).toMatchObject({
   policy:'unknown',priorPolicy:true,
   freshness:'observation policy revision not reported · freshness threshold unknown'
  });
  const {policy_revision: _unknown,...withoutRevision}=obs(1);
  o.live!.summary.cpu=withoutRevision;
  expect(observationState(o,'cpu')).toMatchObject({
   policy:'unknown',priorPolicy:true,
   freshness:'observation policy revision not reported · freshness threshold unknown'
  });
  // A missing current observation is not a conflicting observation:
  // the native full-map cadence can still establish an unlisted stream.
  delete o.live!.summary.connectivity;
  expect(observationState(o,'connectivity')).toMatchObject({policy:'disabled',priorPolicy:false,quality:'Never observed'});
  o.cadence=null;
  expect(observationState(o,'cpu').policy).toBe('unknown');
 });
 it('uses measured monotonic interval and refuses absent or invalid durations',()=>{
  expect(measuredInterval({...obs(),source_ms:11000,interval_start_ms:1000})).toBe(10);
  expect(measuredInterval({...obs(),interval_start_ms:null})).toBeNull();
  expect(measuredInterval({...obs(),interval_start_ms:1000})).toBeNull();
  expect(measuredInterval({...obs(4),interval_start_ms:0})).toBeNull();
 });
 it('retains zero, distinguishes unknown and filters prior producers',()=>{
  const o=fixture();o.live!.summary.agent_health={...obs(),selective:{queue_record_count:0,queue_allocated_kb:16,adaptive_active:false,queue_oldest_age_ms:null}};
  expect(reportedQueue(o)).toEqual({count:0,oldestMs:null,allocatedKiB:16,adaptive:false});
  o.live!.summary.agent_health.selective={queue_record_count:3,queue_oldest_age_ms:123000,queue_allocated_kb:64,adaptive_active:true};
  expect(reportedQueue(o)).toEqual({count:3,oldestMs:123000,allocatedKiB:64,adaptive:true});
  o.live!.summary.agent_health.producer_key='1';
  expect(reportedQueue(o)).toEqual({count:null,oldestMs:null,allocatedKiB:null,adaptive:null});
  expect(currentSelective(o,'agent_health')).toBeNull();
 });
 it('rejects contradictory queue, interval and timezone provenance at shared schema boundary',()=>{
  const o=fixture();
  o.live!.summary.agent_health={...obs(),selective:{queue_record_count:0,queue_oldest_age_ms:1}};
  expect(overviewSchema.safeParse(o).success).toBe(false);
  o.live!.summary.agent_health={...obs(),interval_start_ms:1000};
  expect(overviewSchema.safeParse(o).success).toBe(false);
  o.live!.summary.agent_health=obs();
  o.router_timezone={producer_key:'1',zone:'UTC',source_ms:1000,effective_at:at};
  expect(overviewSchema.safeParse(o).success).toBe(false);
 });
});

it('labels observation age relative to the snapshot, not the wall clock',()=>{
 expect(ageLabel(0)).toBe('0 s before snapshot');
 expect(ageLabel(59999)).toBe('59 s before snapshot');
 expect(ageLabel(60000)).toBe('1 min before snapshot');
 expect(ageLabel(3600000)).toBe('1 h before snapshot');
 expect(ageLabel(null)).toBe('Age unknown');
});

it('qualifies the effective observation timestamp by clock quality without implying source capture',()=>{
 expect(observationTimeLabel(2)).toBe('Observation time (reported clock)');
 expect(observationTimeLabel(1)).toBe('Estimated observation time');
 expect(observationTimeLabel(0)).toBe('Observation effective time (clock uncertain)');
});
