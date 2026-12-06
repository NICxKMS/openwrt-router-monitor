import {describe,it,expect} from 'vitest';
import {historyScalar} from './V2History';

// Pressure C source may retain per-CPU queue gauges in detail while PSI is
// unmeasured. Raw observations must not fabricate a numeric chart point.
describe('pressure raw history and independent PSI rollup coverage',()=>{
 it('does not misinterpret valid queue gauge detail as a raw PSI value',()=>{
  const raw={seq:1,producer_key:'8',source_ms:20000,status:2,values:null};
  expect(historyScalar(raw,'pressure','primary')).toBeNull();
  expect(historyScalar(raw,'pressure','secondary')).toBeNull();
  expect(historyScalar(raw,'pressure','weighted')).toBeNull();
 });
 it('preserves a partial observation with unavailable PSI as absent in all aggregates',()=>{
  for(const bucket of ['2026-12-06T16:00:00Z','2026-12-06T00:00:00Z','2026-11-30T00:00:00Z','2026-12-01T00:00:00Z','2026-01-01T00:00:00Z']){
   const rollup={bucket,sample_count:1,valid_status_count:0,count:0,secondary_count:0,mean:null,secondary_mean:null};
   expect(historyScalar(rollup,'pressure','primary')).toBeNull();
   expect(historyScalar(rollup,'pressure','secondary')).toBeNull();
  }
 });
 it('retains positive PSI averages from other partial observations while distinguishing an actual measured zero',()=>{
  const withPsi={bucket:'2026-12-06T16:00:00Z',sample_count:1,valid_status_count:0,count:1,secondary_count:1,mean:2.2,secondary_mean:0.12};
  expect(historyScalar(withPsi,'pressure','primary')).toBe(2.2);
  expect(historyScalar(withPsi,'pressure','secondary')).toBe(0.12);
  const measuredZero={...withPsi,mean:0,secondary_mean:0};
  expect(historyScalar(measuredZero,'pressure','primary')).toBe(0);
  expect(historyScalar(measuredZero,'pressure','secondary')).toBe(0);
 });
});
