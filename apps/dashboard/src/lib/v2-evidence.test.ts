import {describe,expect,it} from 'vitest';
import {overviewSchema} from '@nicx/shared/v2/overview';
import {availableMemory,evidenceCurrent,healthEvidence} from './v2-evidence';
const at='2026-12-04T00:00:00Z';
function fixture(){return overviewSchema.parse({device_id:'10000000-0000-4000-8000-000000000001',observed_at:at,heartbeat_ms:60000,live:{structure_revision:'1',active_producer_key:'1',registered_at:at,last_active_receipt_at:at,summary:{connectivity:{revision:'1',producer_key:'1',source_ms:1000,policy_revision:1,effective_at:at,status:1,clock_quality:2,selective:{ipv4_reachable:true,ipv4_latency_ms:0},values:null},memory:{revision:'1',producer_key:'1',source_ms:1000,effective_at:at,status:1,clock_quality:2,values:{mem_total_kb:100,mem_available_kb:0}}}},cadence:{revision:1,streams:{connectivity:{sample_ms:30000,publish_ms:60000,points:0}}},maintenance:{status:'delayed',last_run_at:at,gap_started_at:null,gap_detected_at:null}});}
describe('product evidence states',()=>{
 it('keeps reachability, reporting and cloud independent',()=>{
  const o=fixture(),e=healthEvidence(o,true);
  expect(e.internet).toMatchObject({tone:'good',latency:0,fresh:true});
  // Native positive cadence policy revision, not merely a successful probe,
  // is necessary to call this current; missing provenance remains unknown.
  o.live!.summary.connectivity.policy_revision=null;
  expect(healthEvidence(o,true).internet).toMatchObject({tone:'neutral',fresh:false,policy:'unknown'});
  o.live!.summary.connectivity.policy_revision=1;
  expect(healthEvidence(o,true).internet).toMatchObject({tone:'good',fresh:true,policy:'enabled'});
  expect(e.reporting.tone).toBe('good');
  expect(e.maintenance.tone).toBe('attention');
  expect(healthEvidence(o,false).internet.tone).toBe('neutral');
  expect(healthEvidence(o,false).reporting.tone).toBe('neutral');
  expect(healthEvidence(o,false).maintenance.tone).toBe('neutral');
 });
 it('does not color partial, prior, disabled or stale probes as current',()=>{
  const o=fixture(),probe=o.live!.summary.connectivity;
  probe.status=2;expect(healthEvidence(o,true).internet.tone).toBe('neutral');
  probe.status=1;probe.effective_at='2026-12-03T23:55:00Z';expect(healthEvidence(o,true).internet.fresh).toBe(false);
  probe.effective_at=at;o.cadence=null;expect(healthEvidence(o,true).internet.fresh).toBe(false);
  probe.producer_key='2';expect(healthEvidence(o,true).internet.text).toBe('Reachability not established');
 });
 it('keeps an estimated reachability clock as measured-but-unconfirmed rather than verified green',()=>{
  const o=fixture(),probe=o.live!.summary.connectivity;
  expect(healthEvidence(o,true).internet).toMatchObject({tone:'good',fresh:true,latency:0});
  probe.clock_quality=1;
  expect(healthEvidence(o,true).internet).toMatchObject({tone:'neutral',fresh:false,latency:0,text:'IPv4 probe reached target'});
  expect(healthEvidence(o,true).internet.reason).toMatch(/estimated observation time.*current timing unconfirmed/i);
  probe.effective_at='2026-12-03T23:55:00Z';
  const stale=healthEvidence(o,true).internet;
  expect(stale).toMatchObject({tone:'neutral',fresh:false});
  expect(stale.reason).toContain('stale');
  expect(stale.reason).not.toContain('estimated observation time');
  probe.effective_at=at;
  probe.clock_quality=0;
  expect(healthEvidence(o,true).internet).toMatchObject({tone:'neutral',fresh:false});
  probe.clock_quality=2;
  expect(healthEvidence(o,true).internet).toMatchObject({tone:'good',fresh:true});
 });
 it('does not confuse valid zero RAM with unavailable or future reads',()=>{
  const o=fixture();expect(availableMemory(o)).toEqual({availableKiB:0,totalKiB:100});
  o.live!.summary.memory.producer_key='2';
  expect(availableMemory(o)).toBeNull(); // prior producer RAM is history, not current
  o.live!.summary.memory.producer_key='1';
  o.live!.summary.memory.values!.mem_available_kb=101;expect(availableMemory(o)).toBeNull();
  expect(evidenceCurrent(at,false,false,Date.parse(at))).toBe(true);
  expect(evidenceCurrent(at,true,false,Date.parse(at))).toBe(false);
  expect(evidenceCurrent(at,false,true,Date.parse(at))).toBe(false);
  expect(evidenceCurrent(at,false,false,Date.parse(at)+120001)).toBe(false);
  expect(evidenceCurrent(at,false,false,Date.parse(at)-1)).toBe(false);
 });
});

it('keeps independent billing coverage and uncertainty, including zero elapsed time',async()=>{
 const {billingEvidence}=await import('./v2-evidence');
 const value={rx_bytes_exact:'0',tx_bytes_exact:null,rx_possible_additional:'1',tx_possible_additional:null,unallocated_all_retained:{rx_bytes:null,tx_bytes:null},wall_coverage:{elapsed_ms:'30000',rx_observed_wall_ms:'29999',tx_observed_wall_ms:'0',rx_unconfirmed_ms:'1',tx_unconfirmed_ms:'30000',rx_fragment_limit:false,tx_fragment_limit:true,retention_limited:false}};
 expect(billingEvidence(value)).toEqual({rx:99.99,rxLabel:'99.99%',tx:0,txLabel:'0.00%',limited:true,boundary:true,unallocated:false});
 expect(billingEvidence({...value,wall_coverage:undefined})).toMatchObject({rx:null,tx:null});
 expect(billingEvidence({...value,wall_coverage:{...value.wall_coverage,elapsed_ms:'0',rx_observed_wall_ms:'0'}})).toMatchObject({rx:null,tx:null});
});

it('does not confuse measured zero boundary or unallocated bytes with positive uncertainty',async()=>{
 const {billingEvidence}=await import('./v2-evidence');
 const zero={rx_bytes_exact:'0',tx_bytes_exact:'0',rx_possible_additional:'0',tx_possible_additional:'0',unallocated_all_retained:{rx_bytes:'0',tx_bytes:'0'}};
 expect(billingEvidence(zero)).toMatchObject({boundary:false,unallocated:false});
 expect(billingEvidence({...zero,rx_possible_additional:'1',unallocated_all_retained:{rx_bytes:'0',tx_bytes:'18446744073709551615'}})).toMatchObject({boundary:true,unallocated:true});
});
