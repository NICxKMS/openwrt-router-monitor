import { describe, expect, it, vi } from 'vitest';
vi.mock('../lib/client',()=>({db:null}));
vi.mock('../lib/data',()=>({useMonitor:vi.fn(),useQuery:vi.fn()}));
import { queueKey, shaperObservations, shaperSeries } from './SqmHistory';
const t=Date.parse('2026-11-30T04:00:00Z');
const q={interface:'ifb4wan',handle:'1:',kind:'cake',bandwidth_bps:25000000,rate_mode:'limited'};
const row=(offset:number,uptime:number,collector:number,queues:unknown,boot='a',status='observed')=>({effective_at:new Date(t+offset*1000).toISOString(),boot_id:boot,uptime_s:uptime,qdisc_uptime_s:collector,qdiscs:queues,qdisc_status:status});
describe('raw shaper history',()=>{
  it('deduplicates by boot and collector time, corrects sample delay and excludes invalid times',()=>{
    const raw=[row(40,40,30,[q]),row(35,35,30,[q]),row(20,20,20,[q]),row(10,10,50,[q]),row(0,0,0,[q]),row(100,100,100,[q])];
    const result=shaperObservations(raw,t+1000,t+60000);
    expect(result.map(o=>o.time)).toEqual([t+20000,t+30000]);
  });
  it('preserves missing, failed, unlimited and cross-boot gaps rather than zeros',()=>{
    const raw=[row(10,10,10,[q]),row(25,25,25,[{...q,rate_mode:'unlimited',bandwidth_bps:null}]),row(40,40,40,null,'a','query_failed'),row(55,5,5,[{...q,bandwidth_bps:50000000}],'b')];
    const data=shaperSeries(shaperObservations(raw,t,t+60000),queueKey(q));
    expect(data.map(d=>d.shaper_rate_mbps)).toEqual([25,null,null,null,50]);
  });
});
