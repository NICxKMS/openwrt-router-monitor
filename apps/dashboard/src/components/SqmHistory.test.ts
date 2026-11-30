import { describe, expect, it, vi } from 'vitest';
vi.mock('../lib/client',()=>({db:null}));
vi.mock('../lib/data',()=>({useMonitor:vi.fn(),useQuery:vi.fn()}));
import { queueKey, shaperObservations, shaperSeries, probeSeries } from './SqmHistory';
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
  it('subtracts exact large counters, rejects resets, missing observations and clock jumps',()=>{
    const at=(t:number,bytes:string,packets:string,extra:Record<string,unknown>={})=>row(t,t,t,[{...q,bytes,packets,...extra}]);
    const raw=[at(10,'9007199254740993','100'),at(25,'9007199256615993','200',{max_tin_avg_delay_ms:0.5,max_tin_peak_delay_ms:2}),at(40,'2','1'),at(55,'1875002','100'),row(70,70,70,[]),at(85,'3750002','200'),at(100,'5625002','300'),row(200,115,115,[{...q,bytes:'7500002',packets:'400'}]),at(300,'9375002','500')];
    const data=shaperSeries(shaperObservations(raw,t,t+360000),queueKey(q));
    expect(data.filter(d=>d.qdisc_throughput_mbps!=null).map(d=>d.qdisc_throughput_mbps)).toEqual([1,1,1]);
    expect(data.find(d=>d.bucket===new Date(t+25000).toISOString())?.qdisc_avg_delay_ms).toBe(0.5);
    expect(data.find(d=>d.bucket===new Date(t+40000).toISOString())?.qdisc_throughput_mbps).toBeNull();
  });

  it('keeps independently timed probe RTT and explicit gaps separate from queue measurements',()=>{
    const raw=[
      {...row(40,40,40,[q]),connectivity_uptime_s:39,connectivity:{ipv4:{available:true,reachable:true,latency_ms:25,observation_uptime_s:32},gateway:{available:true,reachable:true,latency_ms:2,observation_uptime_s:36}}},
      {...row(70,70,70,[q]),connectivity_uptime_s:69,connectivity:{ipv4:{available:false,observation_uptime_s:62}}},
      {...row(100,100,100,[q]),connectivity_uptime_s:99,connectivity:{ipv4:{available:true,reachable:true,latency_ms:33}}}
    ];
    const data=probeSeries(raw,t,t+180000);
    const v4=data.filter(d=>'ipv4_rtt_ms' in d);
    expect(v4.map(d=>d.ipv4_rtt_ms)).toEqual([25,null,null]);
    expect(v4[0].bucket).toBe(new Date(t+32000).toISOString());
    expect(data.find(d=>d.gateway_rtt_ms===2)?.bucket).toBe(new Date(t+36000).toISOString());
  });

});
