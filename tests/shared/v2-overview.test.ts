import {describe,it,expect} from 'vitest';
import {overviewSchema,receiptFreshness,collectorFreshness} from '../../packages/shared/src/v2/overview';
const now='2026-12-02T00:00:00Z';
const ago=(ms:number)=>new Date(Date.parse(now)-ms).toISOString();
const fixture=()=>overviewSchema.parse({
 device_id:'10000000-0000-4000-8000-000000000001',observed_at:now,heartbeat_ms:60000,
 live:{structure_revision:'1',active_producer_key:'9007199254740993',last_active_receipt_at:ago(60000),registered_at:ago(900000),summary:{
 cpu:{revision:'1',producer_key:'9007199254740993',source_ms:1000,policy_revision:1,effective_at:ago(300000),status:1,clock_quality:2,values:{cpu_pct:10}}}},
 cadence:{revision:1,streams:{cpu:{publish_ms:240000,sample_ms:10000,points:24}}},
 maintenance:{status:'delayed',last_run_at:ago(360000),gap_started_at:null,gap_detected_at:null}
});
describe('owner overview',()=>{
 it('does not confuse cloud delay, independent heartbeat and slow cadence',()=>{
  const o=fixture();expect(receiptFreshness(o)).toBe('Recently connected');
  expect(collectorFreshness(o,'cpu',ago(300000))).toBe('5 min ago');
  expect(collectorFreshness(o,'cpu',ago(481000))).toContain('older than two reported');
  expect(collectorFreshness(o,'wifi')).toBe('Disabled by reported policy');
  o.live!.last_active_receipt_at=ago(181000);expect(receiptFreshness(o)).toBe('No recent active receipt');
  o.live!.last_active_receipt_at=ago(180000);expect(receiptFreshness(o)).toBe('Recently connected');
 });
 it('does not interpret newer or prior-producer observations through an older applied cadence map',()=>{
  const o=fixture(),active=o.live!.active_producer_key;
  // Native emits all enabled streams at a revision, but SQL may publish a
  // new collector observation before the corresponding structural update.
  o.live!.summary.wifi={revision:'2',producer_key:active,policy_revision:2,source_ms:2000,
   effective_at:ago(90000),status:2,clock_quality:2,values:null};
  expect(collectorFreshness(o,'wifi',ago(90000))).toBe('1 min ago · different policy revision · applied cadence unknown');
  expect(collectorFreshness(o,'wifi')).toBe('Not received · applied cadence unknown');
  o.live!.summary.cpu.policy_revision=2;
  expect(collectorFreshness(o,'cpu',ago(481000))).toBe('8 min ago · different policy revision · applied cadence unknown');
  o.live!.summary.wifi.producer_key='9007199254740994';
  expect(collectorFreshness(o,'wifi',ago(90000))).toBe('1 min ago · prior producer observation');
  o.live!.summary.wifi.producer_key=active;o.live!.summary.wifi.policy_revision=1;
  expect(collectorFreshness(o,'wifi',ago(90000))).toBe('Disabled by reported policy · prior observation retained');
  delete o.live!.summary.wifi;
  expect(collectorFreshness(o,'wifi')).toBe('Disabled by reported policy');
 });
 it('does not infer disabled, enabled or freshness from a missing observation policy revision',()=>{
  const o=fixture(),active=o.live!.active_producer_key;
  o.live!.summary.cpu.policy_revision=null;
  expect(collectorFreshness(o,'cpu',ago(481000))).toBe('8 min ago · observation policy revision unavailable · applied cadence unknown');
  expect(collectorFreshness(o,'cpu')).toBe('Not received · applied cadence unknown');
  o.live!.summary.cpu.policy_revision=undefined;
  expect(collectorFreshness(o,'cpu',ago(481000))).not.toContain('older than two');
  o.live!.summary.wifi={revision:'2',producer_key:active,policy_revision:null,source_ms:2000,
   effective_at:ago(90000),status:2,clock_quality:2,values:null};
  expect(collectorFreshness(o,'wifi',ago(90000))).toBe('1 min ago · observation policy revision unavailable · applied cadence unknown');
  expect(collectorFreshness(o,'wifi')).toBe('Not received · applied cadence unknown');
  o.live!.summary.wifi.producer_key='9007199254740994';
  expect(collectorFreshness(o,'wifi',ago(90000))).toBe('1 min ago · prior producer observation');
  delete o.live!.summary.wifi;
  expect(collectorFreshness(o,'wifi')).toBe('Disabled by reported policy');
 });
 it('preserves first receipt grace, unknown policy, prior producer and clock uncertainty',()=>{
  const o=fixture();o.live!.last_active_receipt_at=null;o.live!.registered_at=ago(120000);
  expect(receiptFreshness(o)).toBe('Awaiting first active upload');
  o.live!.registered_at=ago(181000);expect(receiptFreshness(o)).toBe('No recent active receipt');
  o.live!.active_producer_key='9007199254740994';
  expect(collectorFreshness(o,'cpu',ago(1000))).toContain('prior producer');
  o.cadence=null;expect(collectorFreshness(o,'wifi')).toContain('unknown');
  expect(collectorFreshness(o,'cpu',ago(-1000))).toBe('Observation clock uncertain');
  o.live=null;expect(receiptFreshness(o)).toBe('Not registered');
 });
});


it('binds reported router timezone and selected scalar values to the current producer',()=>{
 const o=fixture(),pk=o.live!.active_producer_key;
 const zone={zone:'Asia/Kolkata',producer_key:pk,source_ms:1000,effective_at:ago(1000)};
 o.router_timezone=zone;
 o.live!.summary.agent_health={revision:'2',producer_key:pk,source_ms:2000,effective_at:ago(1000),
  status:2,clock_quality:2,values:null,interval_start_ms:null,policy_revision:7,
  selective:{queue_record_count:2,queue_oldest_age_ms:1000,queue_allocated_kb:16,adaptive_active:false}};
 expect(overviewSchema.safeParse(o).success).toBe(true);
 expect(overviewSchema.safeParse({...o,router_timezone:{...zone,producer_key:'3'}}).success).toBe(false);
 const h=o.live!.summary.agent_health;
 h.selective!.queue_record_count=0;
 expect(overviewSchema.safeParse(o).success).toBe(false);
 h.selective!.queue_oldest_age_ms=null;
 expect(overviewSchema.safeParse(o).success).toBe(true);
 h.producer_key='3';
 expect(overviewSchema.safeParse(o).success).toBe(false);
 h.selective=null;expect(overviewSchema.safeParse(o).success).toBe(true);
 h.interval_start_ms=2000;expect(overviewSchema.safeParse(o).success).toBe(false);
});
