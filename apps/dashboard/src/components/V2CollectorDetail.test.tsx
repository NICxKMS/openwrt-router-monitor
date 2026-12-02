// @vitest-environment jsdom
import {afterEach,it,expect} from 'vitest';
import {cleanup,render,screen,within} from '@testing-library/react';
import {V2CollectorDetail,V2StructuralDetail} from './V2CollectorDetail';
afterEach(cleanup);
it('distinguishes unavailable Wi-Fi and omitted clients from zero stations',()=>{
 const {rerender}=render(<V2CollectorDetail stream="wifi" detail={{wifi:{available:false,radios:[]},wifi_uptime_s:10}}/>);
 expect(screen.getByText('Wi-Fi source unavailable.')).toBeTruthy();
 rerender(<V2CollectorDetail stream="wifi" detail={{wifi:{available:true,radios:[{name:'wlan0',stations_available:true,stations:2,clients:[],survey:{}}]},wifi_uptime_s:10}}/>);
 expect(screen.getByText('No client detail reported.')).toBeTruthy();
 expect(screen.getByRole('table',{name:'Wireless interfaces'})).toBeTruthy();
});
it('separates unreachable probes, absent sources and measured zero latency',()=>{
 render(<V2CollectorDetail stream="connectivity" detail={{connectivity:{ipv4:{available:true,reachable:false,packets_sent:2,packets_received:0,loss_pct:100,observation_uptime_s:10},dns:{available:true,reachable:true,latency_ms:0,observation_uptime_s:10}},connectivity_uptime_s:10}}/>);
 const probes=within(screen.getByRole('table',{name:'Connectivity probes (not proof of internet availability)'}));
 expect(within(probes.getByRole('row',{name:/ipv4/})).getByText('Unreachable')).toBeTruthy();
 expect(within(probes.getByRole('row',{name:/dns/})).getByText('0')).toBeTruthy();
 expect(within(probes.getByRole('row',{name:/ipv6/})).getAllByText('Not reported')).toHaveLength(4);
});
it('renders task and storage tables with explicit missing data',()=>{
 const {rerender}=render(<V2CollectorDetail stream="process_cpu" detail={{processes_cpu:[{name:'dnsmasq',pid:100,cpu_pct:0.5}],processes_uptime_s:10}}/>);
 expect(screen.getByRole('row',{name:/dnsmasq/})).toBeTruthy();
 rerender(<V2CollectorDetail stream="filesystem" detail={{storage:{tmp:{total_kb:100,used_kb:10,available_kb:90}},source_uptime_s:10}}/>);
 expect(within(screen.getByRole('row',{name:/overlay/})).getAllByText('Not reported')).toHaveLength(3);
});
it('shows a failed attempt without fabricating numeric values',()=>{
 render(<V2CollectorDetail stream="agent_health" detail={{collection_failure:true}}/>);
 expect(screen.getByText(/Collection failed/)).toBeTruthy();
 expect(screen.queryByRole('table')).toBeNull();
});

it('distinguishes absent queue measurements from no supported shapers',()=>{
 const {rerender}=render(<V2CollectorDetail stream="sqm" detail={{qdiscs:null,qdisc_status:'oversize',qdisc_uptime_s:10}}/>);
 expect(screen.getByText(/Queue measurements unavailable/)).toBeTruthy();
 rerender(<V2CollectorDetail stream="sqm" detail={{qdiscs:[],qdisc_status:'observed',qdisc_uptime_s:10}}/>);
 expect(screen.getByText('No supported shapers reported.')).toBeTruthy();
});
it('displays service and process-memory completeness without guessing missing PSS',()=>{
 const {rerender}=render(<V2CollectorDetail stream="services" detail={{services:{dnsmasq:true,firewall:null},service_checks:{firewall:'nft_query_unknown','adblock-fast':'procd_status_unavailable'},source_uptime_s:10}}/>);
 expect(within(screen.getByRole('row',{name:/firewall/})).getByText('Not reported')).toBeTruthy();
 rerender(<V2CollectorDetail stream="process_memory" detail={{process_accounting:{observed:1,scanned:1,pss_measured:0,omitted:0,rss_kb:100,measured_pss_kb:null},process_groups:[{name:'dnsmasq',kind:'service',package:'dnsmasq',count:1,pss_count:0,rss_kb:100,pss_kb:null,members:[]}],processes:[],processes_uptime_s:10}}/>);
 expect(screen.getByText(/PSS measured for 0/)).toBeTruthy();
 expect(within(screen.getByRole('row',{name:/dnsmasq/})).getByText('Not reported')).toBeTruthy();
 expect(screen.getByRole('region',{name:/Reported process and service groups/})).toHaveProperty('tabIndex',0);
});

it('reports missing pressure baselines and per-CPU IRQ identity without inventing zeroes',()=>{
 const {rerender}=render(<V2CollectorDetail stream="pressure" detail={{memory_activity:{uptime_s:10,window_s:null,reason:'unavailable_or_timeout'},softnet:{uptime_s:10,window_s:null,reason:'unavailable_or_timeout',cores:[]},source_uptime_s:10}}/>);
 expect(screen.getByText('Memory activity source unavailable.')).toBeTruthy();
 expect(screen.getByText('Network CPU source unavailable.')).toBeTruthy();
 rerender(<V2CollectorDetail stream="hardware" detail={{hardware:{irq_rows:[{irq:100,action:'DP_EXT_IRQ',counts:['100','0'],delta:[null,null]}],irq_omitted:0,irq_invalid:0,irq_cpu_count:2,irq_window_s:null,irq_cpu_ids:[0,3]},conntrack_events:null,hardware_uptime_s:10}}/>);
 const irq=within(screen.getByRole('table',{name:'Network interrupt interval counts'}));
 expect(irq.getByRole('columnheader',{name:'CPU 3'})).toBeTruthy();
 expect(within(irq.getByRole('row',{name:/100 DP_EXT_IRQ/})).getAllByText('Not reported')).toHaveLength(2);
 rerender(<V2CollectorDetail stream="hardware" detail={{collection_failure:true,reason:'byte_budget'}}/>);
 expect(screen.getByText(/exceeded its payload budget/)).toBeTruthy();
});

it('shows core memory gauges and exact interface strings without conflating gauges',()=>{
 const {rerender}=render(<V2CollectorDetail stream="memory" detail={{mem_total_kb:1000,mem_available_kb:300,slab_kb:100}}/>);
 expect(screen.getByRole('table',{name:'Reported memory gauges (KiB)'})).toBeTruthy();
 expect(screen.getByText(/gauges overlap/)).toBeTruthy();
 rerender(<V2CollectorDetail stream="traffic" detail={{interfaces:[{name:'eth0',role:'wan',rx_bytes:'18446744073709551615',tx_bytes:'0',rx_delta:null,tx_delta:null,elapsed_s:null,reset:true}]}}/>);
 expect(screen.getByText('18446744073709551615')).toBeTruthy();
 expect(within(screen.getByRole('row',{name:/eth0/})).getAllByText('Not reported')).toHaveLength(3);
});

it('explains core detail omission without implying missing scalar measurements',()=>{
 const {rerender}=render(<V2CollectorDetail stream="cpu" detail={{detail_omitted:'byte_budget'}}/>);
 expect(screen.getByText(/Detailed measurements omitted by the payload budget/)).toBeTruthy();
 rerender(<V2CollectorDetail stream="memory" detail={{detail_omitted:'byte_budget'}}/>);
 expect(screen.getByText(/Core values are retained when available/)).toBeTruthy();
});

it('shows bounded structural package dependency coverage and unavailable graph distinctly',()=>{
 const {rerender}=render(<V2CollectorDetail stream="structural" detail={{kind:'package_dependencies',payload:{package_dependencies:[{package:'dnsmasq-1.0',running_dependencies:['libubox-1.0'],resolved_package_count:2,unresolved_references:1,limited:true}],package_dependency_omitted:7}}}/>);
 expect(screen.getByText('1 reported running packages · 7 omitted.')).toBeTruthy();
 expect(screen.getByRole('row',{name:/dnsmasq/})).toBeTruthy();
 rerender(<V2CollectorDetail stream="structural" detail={{kind:'package_dependencies',payload:{package_dependencies:[],package_dependency_omitted:null}}}/>);
 expect(screen.getByText(/source unavailable; completeness unknown/)).toBeTruthy();
});
it('distinguishes comparable zero task CPU deltas from baseline absence',()=>{
 const detail={processes_cpu:[],processes_uptime_s:10,process_cpu_coverage:{status:'observed',scanned:3,matched:2,active:0,reported:0,limited:false}};
 const {rerender}=render(<V2CollectorDetail stream="process_cpu" detail={detail}/>);
 expect(screen.getByText(/No positive CPU deltas among comparable tasks/)).toBeTruthy();
 rerender(<V2CollectorDetail stream="process_cpu" detail={{...detail,process_cpu_coverage:{...detail.process_cpu_coverage,status:'baseline_unavailable',matched:0}}}/>);
 expect(screen.getByText(/Task CPU baseline unavailable/)).toBeTruthy();
});

it('shows measured zero and missing values in compact charts without fabricating them',()=>{
 render(<V2CollectorDetail stream="wifi" detail={{wifi:{available:true,radios:[{name:'wlan0',stations_available:true,stations:0,clients:[],survey:{window_s:30,interval_busy_pct:0}},{name:'wlan1',stations_available:false,clients:[],survey:{}}]},wifi_uptime_s:10}}/>);
 const section=screen.getByRole('region',{name:'Reported channel utilization'});
 expect(within(section).getByText('wlan0: 0 %')).toBeTruthy();
 expect(within(section).getByText('wlan1: Not reported')).toBeTruthy();
 expect(within(screen.getByRole('row',{name:/wlan0/})).getByText('30')).toBeTruthy();
});
it('exposes cumulative IRQ counters without converting exact uint64 strings',()=>{
 render(<V2CollectorDetail stream="hardware" detail={{hardware:{irq_rows:[{irq:100,action:'DP_EXT_IRQ',counts:['18446744073709551615','0'],delta:[null,null]}],irq_omitted:0,irq_invalid:0,irq_cpu_count:2,irq_window_s:null,irq_cpu_ids:[0,3]},conntrack_events:null,hardware_uptime_s:10}}/>);
 expect(within(screen.getByRole('table',{name:'Network interrupt interval counts'})).getAllByText('Not reported')).toHaveLength(2);
 screen.getByText('Cumulative interrupt counters (exact)').click();
 expect(within(screen.getByRole('table',{name:'Cumulative interrupt counts'})).getByText('18446744073709551615')).toBeTruthy();
});

it('shows count-mode nominal spacing instead of inactive interval fallback',()=>{
 render(<V2StructuralDetail kind="cadence" payload={{revision:2,streams:{cpu:{sample_ms:10000,publish_ms:60000,points:5},memory:{sample_ms:10000,publish_ms:60000,points:0}}}}/>);
 const cpu=within(screen.getByRole('row',{name:/cpu Count/}));
 expect(cpu.getByText('12')).toBeTruthy();
 expect(cpu.queryByText('10')).toBeNull();
 expect(within(screen.getByRole('row',{name:/memory Interval/})).getByText('10')).toBeTruthy();
 expect(screen.getByText(/not observed collection frequency/)).toBeTruthy();
});
