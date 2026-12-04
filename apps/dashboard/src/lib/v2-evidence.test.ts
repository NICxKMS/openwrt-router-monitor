import {describe,expect,it} from 'vitest';
import {overviewSchema} from '@nicx/shared/v2/overview';
import {availableMemory,evidenceCurrent,healthEvidence} from './v2-evidence';
const at='2026-12-04T00:00:00Z';
function fixture(){return overviewSchema.parse({device_id:'10000000-0000-4000-8000-000000000001',observed_at:at,heartbeat_ms:60000,live:{structure_revision:'1',active_producer_key:'1',registered_at:at,last_active_receipt_at:at,summary:{connectivity:{revision:'1',producer_key:'1',source_ms:1000,effective_at:at,status:1,clock_quality:2,selective:{ipv4_reachable:true,ipv4_latency_ms:0},values:null},memory:{revision:'1',producer_key:'1',source_ms:1000,effective_at:at,status:1,clock_quality:2,values:{mem_total_kb:100,mem_available_kb:0}}}},cadence:{revision:1,streams:{connectivity:{sample_ms:30000,publish_ms:60000,points:0}}},maintenance:{status:'delayed',last_run_at:at,gap_started_at:null,gap_detected_at:null}});}
describe('product evidence states',()=>{
 it('keeps reachability, reporting and cloud independent',()=>{
  const o=fixture(),e=healthEvidence(o,true);
  expect(e.internet).toMatchObject({tone:'good',latency:0,fresh:true});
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
 it('does not confuse valid zero RAM with unavailable or future reads',()=>{
  const o=fixture();expect(availableMemory(o)).toEqual({availableKiB:0,totalKiB:100});
  o.live!.summary.memory.values!.mem_available_kb=101;expect(availableMemory(o)).toBeNull();
  expect(evidenceCurrent(at,false,false,Date.parse(at))).toBe(true);
  expect(evidenceCurrent(at,true,false,Date.parse(at))).toBe(false);
  expect(evidenceCurrent(at,false,true,Date.parse(at))).toBe(false);
  expect(evidenceCurrent(at,false,false,Date.parse(at)+120001)).toBe(false);
  expect(evidenceCurrent(at,false,false,Date.parse(at)-1)).toBe(false);
 });
});
