import { describe, expect, it, vi } from 'vitest';
vi.mock('../lib/client',()=>({db:null}));
vi.mock('../lib/data',()=>({useMonitor:vi.fn(),useQuery:vi.fn()}));
import { serviceSeries, serviceContinuityMs } from './ServiceHistory';
import { sparseObservations } from '../lib/sparse-history';
const t=Date.parse('2026-11-30T04:00:00Z');
const row=(offset:number,uptime:number,collector:number,services:unknown,boot='a')=>({
  effective_at:new Date(t+offset*1000).toISOString(),boot_id:boot,uptime_s:uptime,
  service_resources_uptime_s:collector,service_resources:{rows:services}
});
describe('service history',()=>{
  it('uses real timestamps and separates complete charged RAM from partial and missing reports',()=>{
    const service={name:'nicx-telemetry',cpu_pct:2,memory_bytes:2097152,memory_state:'active'};
    const raw=[row(12,12,10,[service]),row(15,15,10,[service]),row(40,40,40,[{...service,cpu_pct:0,memory_state:'partial'}]),row(70,70,70,[]),row(100,10,10,[service],'b'),row(120,20,21,[service],'b')];
    const data=serviceSeries(sparseObservations(raw,'service_resources_uptime_s',t,t+180000),'nicx-telemetry');
    expect(data.map(d=>d.service_memory_mib)).toEqual([2,null,null,null,2]);
    expect(data.map(d=>d.service_cpu_pct)).toEqual([2,0,null,null,2]);
    expect(data[0].bucket).toBe(new Date(t+10000).toISOString());
  });
  it('selects the earliest enclosing sample before clipping, regardless of arrival order',()=>{
    const early=row(12,12,10,[{name:'service'}]);
    const corrected=row(112,20,10,[{name:'service'}]);
    for(const raw of [[early,corrected],[corrected,early]]){
      expect(sparseObservations(raw,'service_resources_uptime_s',t,t+180000).map(o=>o.time)).toEqual([t+10000]);
      expect(sparseObservations(raw,'service_resources_uptime_s',t+50000,t+180000)).toEqual([]);
    }
  });
  it('inserts a gap even when two sparse observations determine the median',()=>{
    const service={name:'service',cpu_pct:2,memory_bytes:1048576,memory_state:'active'};
    const raw=[row(10,10,10,[service]),row(2710,2710,2710,[service])];
    const obs=sparseObservations(raw,'service_resources_uptime_s',t,t+3000000);
    expect(serviceSeries(obs,'service',serviceContinuityMs(1800)).map(s=>s.service_cpu_pct)).toEqual([2,null,2]);
    expect(serviceSeries(sparseObservations([row(10,10,10,[service]),row(130,130,130,[service])],'service_resources_uptime_s',t,t+180000),'service',serviceContinuityMs(60)).map(s=>s.service_cpu_pct)).toEqual([2,2]);
  });
});
