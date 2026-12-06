import {expect,it} from 'vitest';
import {overviewSchema} from '@nicx/shared/v2/overview';
import {appendSessionTrend,emptyTrend,pruneSessionTrend} from './v2-session-trend';
const at='2026-12-04T00:00:00Z';
function fixture(){return overviewSchema.parse({device_id:'10000000-0000-4000-8000-000000000001',observed_at:at,heartbeat_ms:60000,live:{structure_revision:'1',active_producer_key:'1',registered_at:at,last_active_receipt_at:at,summary:{cpu:{revision:'1',producer_key:'1',source_ms:1000,effective_at:at,status:1,clock_quality:2,policy_revision:1,values:{cpu_pct:0}},traffic:{revision:'1',producer_key:'1',source_ms:1000,interval_start_ms:0,effective_at:at,status:1,clock_quality:2,policy_revision:1,values:{rx_bytes_delta:'1000000',tx_bytes_delta:'0'}}}},cadence:{revision:1,streams:{cpu:{sample_ms:10000,publish_ms:60000,points:0},traffic:{sample_ms:10000,publish_ms:60000,points:0}}},maintenance:{status:'current',last_run_at:at,gap_started_at:null,gap_detected_at:null}});}
it('uses exact interval rates, retains real zero and deduplicates accepted observations',()=>{
 const o=fixture(),a=appendSessionTrend(emptyTrend,o,true);
 expect(a.series.cpu?.map(p=>p.value)).toEqual([0]);
 expect(a.series.download?.map(p=>p.value)).toEqual([8]);
 expect(a.series.upload?.map(p=>p.value)).toEqual([0]);
 expect(appendSessionTrend(a,o,true)).toEqual(a);
 o.observed_at='2026-12-04T00:01:00Z';Object.assign(o.live!.summary.cpu,{revision:'2',effective_at:o.observed_at,values:{cpu_pct:35}});
 const b=appendSessionTrend(a,o,true);expect(b.series.cpu?.map(p=>p.value)).toEqual([0,35]);expect(b.series.download).toHaveLength(1);
});
it('rejects stale, partial, prior-policy, uncertain and paused reads',()=>{
 for(const patch of [{status:2},{clock_quality:1},{policy_revision:2},{producer_key:'2'},{effective_at:'2026-12-03T23:55:00Z'}]){
  const o=fixture();Object.assign(o.live!.summary.cpu,patch);
  expect(appendSessionTrend(emptyTrend,o,true).series.cpu).toEqual([]);
 }
 expect(appendSessionTrend(emptyTrend,fixture(),false).series).toEqual({});
});
it('drops old history when producer, policy or device changes, and expires aged samples',()=>{
 const o=fixture(),a=appendSessionTrend(emptyTrend,o,true);
 o.observed_at='2026-12-04T01:00:00Z';expect(appendSessionTrend(a,o,true).series.cpu).toEqual([]);
 o.live!.active_producer_key='2';expect(appendSessionTrend(a,o,false).series).toEqual({});
});

it('expires old observations on a paused manual read without appending',()=>{
 const o=fixture(),a=appendSessionTrend(emptyTrend,o,true);
 o.observed_at='2026-12-04T01:00:00Z';Object.assign(o.live!.summary.cpu,{revision:'2',effective_at:o.observed_at});
 expect(appendSessionTrend(a,o,false).series.cpu).toEqual([]);
 expect(a.series.cpu).toHaveLength(1);
});

it('ages a retained snapshot without new observations and does not mutate existing points',()=>{
 const a=appendSessionTrend(emptyTrend,fixture(),true);
 expect(pruneSessionTrend(a,Date.parse(at)+1000)).toBe(a);
 expect(pruneSessionTrend(a,Date.parse(at)+1800001).series.cpu).toEqual([]);
 expect(a.series.cpu).toHaveLength(1);
});

it('does not round a positive measured interval rate to zero before plotting',()=>{
 const o=fixture();Object.assign(o.live!.summary.traffic,{source_ms:60000,values:{rx_bytes_delta:'1',tx_bytes_delta:'0'}});
 const trend=appendSessionTrend(emptyTrend,o,true);
 expect(trend.series.download?.[0].value).toBeGreaterThan(0);
 expect(trend.series.download?.[0].display).toBe('≈0.13 bps');
 expect(trend.series.upload?.[0].value).toBe(0);
});
