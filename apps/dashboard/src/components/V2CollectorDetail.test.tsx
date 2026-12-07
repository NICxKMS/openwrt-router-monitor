// @vitest-environment jsdom
import {afterEach,it,expect} from 'vitest';
import {cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import {V2CollectorDetail,V2StructuralDetail} from './V2CollectorDetail';
import {validateCollectorDetail} from '@nicx/shared/v2/collector-detail';
// Import the source module directly so this regression tests its current
// contract even when a test harness links a separate installed workspace.
import {validateCollectorDetail as validateLocalCollectorDetail} from '../../../../packages/shared/src/v2/collector-detail';
afterEach(cleanup);
it('distinguishes unavailable Wi-Fi and omitted clients from zero stations',()=>{
 const {rerender}=render(<V2CollectorDetail stream="wifi" detail={{wifi:{available:false,radios:[]},wifi_uptime_s:10}}/>);
 expect(screen.getByText('Wi-Fi source unavailable.')).toBeTruthy();
 rerender(<V2CollectorDetail stream="wifi" detail={{wifi:{available:true,radios:[{name:'wlan0',stations_available:true,stations:2,clients:[],survey:{}}]},wifi_uptime_s:10}}/>);
 expect(screen.getByText(/No individual client rows reported\./)).toBeTruthy();
 expect(screen.getByRole('table',{name:'Wireless interfaces'})).toBeTruthy();
});
it('separates unreachable probes, absent sources and measured zero latency',()=>{
 render(<V2CollectorDetail stream="connectivity" detail={{connectivity:{ipv4:{available:true,reachable:false,packets_sent:2,packets_received:0,loss_pct:100,observation_uptime_s:10},dns:{available:true,reachable:true,latency_ms:0,observation_uptime_s:10}},connectivity_uptime_s:10}}/>);
 const probes=within(screen.getByRole('table',{name:'Connectivity probes (not proof of internet availability)'}));
 expect(within(probes.getByRole('row',{name:/ipv4/})).getByText('Unreachable')).toBeTruthy();
 expect(within(probes.getByRole('row',{name:/dns/})).getByText('0')).toBeTruthy();
 expect(within(probes.getByRole('row',{name:/dns/})).getAllByText('Not applicable')).toHaveLength(2);
 expect(within(within(screen.getByRole('table',{name:'Probe sample quality'})).getByRole('row',{name:/dns/})).getAllByText('Not applicable')).toHaveLength(2);
 expect(within(probes.getByRole('row',{name:/ipv6/})).getAllByText('Not reported')).toHaveLength(4);
});
it('renders task and storage tables with explicit missing data',()=>{
 const {rerender}=render(<V2CollectorDetail stream="process_cpu" detail={{processes_cpu:[{name:'dnsmasq',pid:100,cpu_pct:0.5}],processes_uptime_s:10}}/>);
 expect(screen.getByRole('row',{name:/dnsmasq/})).toBeTruthy();
 rerender(<V2CollectorDetail stream="filesystem" detail={{storage:{tmp:{total_kb:100,used_kb:10,available_kb:90}},source_uptime_s:10}}/>);
 expect(within(screen.getByRole('row',{name:/overlay/})).getAllByText('Not reported')).toHaveLength(3);
 expect(screen.getByText('overlay: volume measurements not reported; reason unknown.')).toBeTruthy();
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
 expect(screen.getByText('Memory activity source unavailable or timed out; the capture cannot distinguish which. No memory measurements were reported.')).toBeTruthy();
 expect(screen.queryByRole('table',{name:'Memory pressure and swap (KiB)'})).toBeNull();
 expect(screen.queryByRole('table',{name:'Virtual memory activity'})).toBeNull();
 expect(screen.queryByRole('table',{name:'Pressure stall information (%)'})).toBeNull();
 expect(screen.getByText('Network CPU source unavailable.')).toBeTruthy();
 rerender(<V2CollectorDetail stream="hardware" detail={{hardware:{irq_rows:[{irq:100,action:'DP_EXT_IRQ',counts:['100','0'],delta:[null,null]}],irq_omitted:0,irq_invalid:0,irq_cpu_count:2,irq_window_s:null,irq_cpu_ids:[0,3]},conntrack_events:null,hardware_uptime_s:10}}/>);
 screen.getByText('Exact interrupt interval rows').closest('details')!.open=true;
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
 rerender(<V2CollectorDetail stream="memory" detail={{mem_total_kb:null,mem_available_kb:null,cached_kb:0}}/>);
 expect(screen.getByText(/Primary memory gauges incomplete or unavailable/)).toBeTruthy();
 expect(within(screen.getByRole('row',{name:'Cached 0'})).getByText('0')).toBeTruthy();
 expect(screen.queryByRole('region',{name:'Memory usage estimate'})).toBeNull();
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
 expect(screen.getByText(/These counts do not establish how many tasks were active/)).toBeTruthy();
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
 expect(screen.getByText(/IRQ window: Not reported;/)).toBeTruthy();
 screen.getByText('Exact interrupt interval rows').closest('details')!.open=true;
 expect(within(screen.getByRole('table',{name:'Network interrupt interval counts'})).getAllByText('Not reported')).toHaveLength(2);
 screen.getByText('Cumulative interrupt counters (exact)').click();
 expect(within(screen.getByRole('table',{name:'Cumulative interrupt counts'})).getByText('18446744073709551615')).toBeTruthy();
});

it('shows count-mode nominal spacing instead of inactive interval fallback',()=>{
 render(<V2StructuralDetail kind="cadence" payload={{revision:2,streams:{cpu:{sample_ms:10000,publish_ms:60000,points:5},memory:{sample_ms:10000,publish_ms:60000,points:0}}}}/>);
 expect(screen.getByRole('region',{name:'Reported sampling and publication policy table scroll area'}).classList.contains('collector-wide-matrix')).toBe(true);
 const cpu=within(screen.getByRole('row',{name:/cpu Count/}));
 expect(cpu.getByText('12')).toBeTruthy();
 expect(cpu.queryByText('10')).toBeNull();
 expect(within(screen.getByRole('row',{name:/memory Interval/})).getByText('10')).toBeTruthy();
 expect(screen.getByText(/not observed collection frequency/)).toBeTruthy();
});

it('keeps scanned-set RSS, incomplete PSS and charged cgroup subset distinct',()=>{
 const resource={name:'nicx-telemetry',usage_usec:100,user_usec:50,system_usec:50,memory_bytes:8192,peak_bytes:16384,swap_bytes:null,anon_bytes:4096,file_bytes:null,kernel_bytes:null,slab_bytes:null,oom:0,oom_kill:0,memory_state:'partial',verified_instances:2,memory_instances:1,window_s:null,core_equivalent_pct:null,cpu_pct:null};
 const detail={process_accounting:{observed:2,scanned:2,pss_measured:1,omitted:0,rss_kb:100,measured_pss_kb:40},process_groups:[],processes:[],processes_uptime_s:10,service_resources:{scope:'procd_parent',online_cores:4,discovered_services:3,reported_services:1,omitted_or_unverified:2,mapping_limit_reached:true,agent_membership_verified:true,rows:[resource]},service_resources_uptime_s:10};
 const {rerender}=render(<V2CollectorDetail stream="process_memory" detail={detail}/>);
 expect(screen.getByText(/PSS coverage is incomplete/)).toBeTruthy();
 expect(screen.getByText(/Agent cgroup membership: Verified/)).toBeTruthy();
 const table=screen.getByRole('table',{name:'Service cgroup resources'});
 expect(within(table).getByText('Partial · measured subset')).toBeTruthy();
 expect(within(table).getByText('1 / 2')).toBeTruthy();
 const counters=within(screen.getByRole('table',{name:'Detailed service resource counters'}));
 expect(counters.getByRole('columnheader',{name:'CPU window (s)'})).toBeTruthy();
 expect(counters.getByRole('columnheader',{name:'Peak memory (B)'})).toBeTruthy();
 expect(counters.getByText('16,384')).toBeTruthy();
 expect(counters.getAllByText('Not reported').length).toBeGreaterThan(0);
 expect(screen.getByText(/not additive with process PSS/)).toBeTruthy();
 rerender(<V2CollectorDetail stream="process_memory" detail={{...detail,process_accounting:{observed:0,scanned:0,pss_measured:0,omitted:0,rss_kb:0,measured_pss_kb:null},service_resources:{...detail.service_resources,discovered_services:0,reported_services:0,omitted_or_unverified:0,agent_membership_verified:false,rows:[]}}}/>);
 expect(screen.getByText(/zero scanned-set RSS is not zero/)).toBeTruthy();
 expect(screen.getByText('No verified service cgroup rows reported.')).toBeTruthy();
 expect(screen.getByText(/Agent cgroup membership: Not verified/)).toBeTruthy();
});
it('retains measured zero socket total but marks missing protocol counters unknown',()=>{
 const detail={hardware:{irq_rows:[]},conntrack_events:null,hardware_uptime_s:10,memory:{
  accounting_kb:{},kernel_kb:{},zones:[],free_blocks:[],swap:{},zram:[],sockets:{used:0}
 }};
 render(<V2CollectorDetail stream="hardware" detail={detail}/>);
 fireEvent.click(screen.getByText('Detailed kernel memory and allocation'));
 const table=screen.getByRole('table',{name:'Socket accounting (kernel counters; memory in pages where reported)'});
 expect(within(table).getByRole('row',{name:/used/}).textContent).toContain('0');
 expect(screen.getByText(/Only listed kernel socket counters were reported/)).toBeTruthy();
 expect(screen.getByText(/Missing protocol counters are unknown, not zero/)).toBeTruthy();
 expect(screen.queryByText(/Socket accounting counters not reported; reason unknown/)).toBeNull();
});

it('does not treat physical router IPv4 sockstat protocol counters as total IPv4+IPv6 usage',()=>{
 // Sanitized physical JIDU source projection at 2026-12-07T03:05:57Z:
 // /proc/net/sockstat used140/TCP10/UDP6; /proc/net/sockstat6 TCP6 17.
 // Private read-only source SHA is retained in the UI04 evidence directory,
 // not loaded in product or portable CI tests.
 const v4={sockets:{used:140},TCP:{inuse:10},UDP:{inuse:6}};
 const v6={TCP6:{inuse:17}};
 expect(v4.TCP.inuse).toBe(10);
 expect(v6.TCP6.inuse).toBe(17);
 expect(v4.sockets.used).toBe(140);
 const detail={hardware:{irq_rows:[]},conntrack_events:null,hardware_uptime_s:10,memory:{
  accounting_kb:{},kernel_kb:{},zones:[],free_blocks:[],swap:{},zram:[],sockets:{used:v4.sockets.used,TCP:{inuse:v4.TCP.inuse},UDP:{inuse:v4.UDP.inuse}}
 }};
 render(<V2CollectorDetail stream='hardware' detail={detail}/>);
 fireEvent.click(screen.getByText('Detailed kernel memory and allocation'));
 const t=within(screen.getByRole('table',{name:'Socket accounting (kernel counters; memory in pages where reported)'}));
 expect(t.getByRole('row',{name:/sockets used 140/}).textContent).toContain('140');
 expect(t.getByRole('row',{name:/TCP inuse/}).textContent).toContain('10');
 expect(t.getByRole('row',{name:/UDP inuse/}).textContent).toContain('6');
 expect(screen.getByText(/IPv6 \/proc\/net\/sockstat6 counters are separate and not collected here/)).toBeTruthy();
 expect(screen.getByText(/The overall sockets.used value is a separate aggregate/)).toBeTruthy();
 expect(t.queryByText('17')).toBeNull();
});
it('preserves signed kernel accounting residual and refuses absent categories',()=>{
 const base={hardware:{irq_rows:[]},conntrack_events:null,hardware_uptime_s:10,memory:{accounting_kb:{total:444272,available:144192,measured_categories:450000,counter_difference:-5728},kernel_kb:{},zones:[],free_blocks:[],swap:{},zram:[],sockets:{}}};
 const {rerender}=render(<V2CollectorDetail stream="hardware" detail={base}/>);
 expect(screen.getByRole('row',{name:/counter_difference/})).toBeTruthy();
 expect(screen.getByText(/accounting residual, not a measured owner or a leak/)).toBeTruthy();
 rerender(<V2CollectorDetail stream="hardware" detail={{...base,memory:{...base.memory,accounting_kb:{}}}}/>);
 expect(screen.getByText(/Memory accounting categories not reported/)).toBeTruthy();
 expect(screen.getByText(/Accounting residual unavailable/)).toBeTruthy();
 expect(screen.queryByRole('table',{name:'Memory accounting categories (KiB)'})).toBeNull();
});

it('renders immutable uplink membership with partial, empty and legacy intervals separately',()=>{
 const a='uplink:'+'1'.repeat(32),b='uplink:'+'2'.repeat(32);
 const detail={uplink_scope_ids:[a,b],uplinks:{[a]:{ifindex:4,rx_bytes_delta:'18446744073709551615',tx_bytes_delta:'0'}},uplink_elapsed_s:10,clock_proof:null};
 const {rerender}=render(<V2CollectorDetail stream="traffic" detail={detail}/>);
 expect(screen.getByText(/1 of 2 reported uplink identities/)).toBeTruthy();
 const table=screen.getByRole('table',{name:'Independent uplink interval bytes'});
 expect(screen.getByRole('region',{name:'Independent uplink interval bytes table scroll area'}).classList.contains('collector-wide-matrix')).toBe(true);
 expect(screen.getByText(/Scroll the uplink table sideways to view complete exact counters and rates/)).toBeTruthy();
 expect(within(table).getByRole('columnheader',{name:'Immutable identity'})).toBeTruthy();
 expect(within(table).getByText('18446744073709551615')).toBeTruthy();
 expect(within(table).getByText('0')).toBeTruthy();
 expect(within(table).getByRole('row',{name:new RegExp(b)}).textContent?.match(/Not reported/g)).toHaveLength(5);
 rerender(<V2CollectorDetail stream="traffic" detail={{uplink_scope_ids:[],uplinks:{},clock_proof:null}}/>);
 expect(screen.getByText(/Explicit empty uplink membership/)).toBeTruthy();
 expect(screen.queryByRole('table',{name:'Independent uplink interval bytes'})).toBeNull();
 rerender(<V2CollectorDetail stream="traffic" detail={{uplinks:{wan:{ifindex:2,rx_bytes_delta:'10',tx_bytes_delta:'0'}},uplink_elapsed_s:10}}/>);
 expect(screen.getByText(/Explicit uplink membership not reported/)).toBeTruthy();
 expect(screen.getByRole('columnheader',{name:'Role'})).toBeTruthy();
 expect(screen.getByRole('region',{name:'Independent uplink interval bytes table scroll area'}).classList.contains('collector-wide-matrix')).toBe(true);
});

it('filters reported running packages locally by package or dependency',()=>{
 render(<V2StructuralDetail kind="package_dependencies" payload={{package_dependencies:[{package:'dnsmasq-1.0',running_dependencies:['libubox-1.0'],resolved_package_count:2,unresolved_references:1,limited:true},{package:'hostapd-1.0',running_dependencies:[],resolved_package_count:0,unresolved_references:0,limited:false}],package_dependency_omitted:7}}/>);
 const search=screen.getByLabelText('Search running packages');
 fireEvent.change(search,{target:{value:'libubox'}});
 expect(screen.getByRole('row',{name:/dnsmasq/})).toBeTruthy();
 expect(screen.queryByRole('row',{name:/hostapd/})).toBeNull();
 expect(screen.getByText('2 reported running packages · 7 omitted.')).toBeTruthy();
 fireEvent.change(search,{target:{value:'not-matching'}});
 expect(screen.getByText('No matching reported running packages.')).toBeTruthy();
});
it('ranks reported Wi-Fi clients across radios with unknown signals last and filters by band/name',()=>{
 const weak='a'.repeat(32),strong='b'.repeat(32),unknown='c'.repeat(32);
 render(<V2CollectorDetail stream="wifi" clientNames={{[weak]:'Weak phone',[strong]:'Strong phone'}} detail={{wifi:{available:true,radios:[{name:'wlan0',frequency:2412,stations_available:true,stations:2,clients:[{client_id:weak,signal_dbm:-80},{client_id:unknown}],survey:{}},{name:'wlan1',frequency:5180,stations_available:true,stations:1,clients:[{client_id:strong,signal_dbm:-40}],survey:{}}]},wifi_uptime_s:10}}/>);
 const data=()=>within(screen.getByRole('table',{name:'Pseudonymous clients (reported subset)'})).getAllByRole('row').slice(1).map(r=>r.textContent);
 expect(data()[0]).toContain('Weak phone');expect(data()[2]).toContain(unknown.slice(0,12));
 fireEvent.change(screen.getByLabelText('Sort Wi-Fi clients'),{target:{value:'strong'}});
 expect(data()[0]).toContain('Strong phone');expect(data()[2]).toContain(unknown.slice(0,12));
 fireEvent.change(screen.getByLabelText('Client band'),{target:{value:'2.4 GHz'}});
 expect(data()).toHaveLength(2);
 fireEvent.change(screen.getByLabelText('Search Wi-Fi clients'),{target:{value:'weak phone'}});
 expect(data()).toHaveLength(1);expect(data()[0]).toContain('Weak phone');
});
it('uses RSS ranking for incomplete PSS, supports local group/package search and keeps omission evidence',()=>{
 const group=(name:string,rss:number,pss:number|null)=>({name,kind:'service',package:name,count:1,pss_count:pss===null?0:1,rss_kb:rss,pss_kb:pss,members:[]});
 render(<V2CollectorDetail stream="process_memory" detail={{process_accounting:{observed:2,scanned:2,pss_measured:1,omitted:0,rss_kb:300,measured_pss_kb:40},process_groups:[group('dnsmasq',100,40),group('hostapd',200,null)],processes:[],processes_uptime_s:10}}/>);
 const data=()=>within(screen.getByRole('table',{name:'Reported process and service groups (KiB)'})).getAllByRole('row').slice(1);
 expect(data()[0].textContent).toContain('hostapd');
 expect(screen.queryByRole('option',{name:'PSS (largest first)'})).toBeNull();
 expect(screen.getByRole('region',{name:'Reported group RSS (displayed subset)'})).toBeTruthy();
 fireEvent.change(screen.getByLabelText('Search process groups'),{target:{value:'dnsmasq'}});
 expect(data()).toHaveLength(1);expect(data()[0].textContent).toContain('dnsmasq');
 expect(screen.getByText(/PSS coverage is incomplete/)).toBeTruthy();
});

it('offers PSS ranking when group coverage is comparable and mounts member tables only on expansion',async()=>{
 const group=(name:string,rss:number,pss:number,pid:number)=>({name,kind:'service',package:name,count:1,pss_count:1,rss_kb:rss,pss_kb:pss,members:[{name:name+'-task',pid,ppid:1,rss_kb:rss,pss_kb:pss,uss_kb:pss}]});
 render(<V2CollectorDetail stream="process_memory" detail={{process_accounting:{observed:2,scanned:2,pss_measured:2,omitted:0,rss_kb:300,measured_pss_kb:120},process_groups:[group('dnsmasq',200,40,10),group('hostapd',100,80,11)],processes:[],processes_uptime_s:10}}/>);
 const rows=()=>within(screen.getByRole('table',{name:'Reported process and service groups (KiB)'})).getAllByRole('row').slice(1);
 expect(rows()[0].textContent).toContain('hostapd');
 expect(screen.queryByRole('table',{name:'hostapd member memory (KiB)',hidden:true})).toBeNull();
 const details=screen.getByText('hostapd reported members (1/1)').closest('details')!;
 details.open=true;fireEvent(details,new Event('toggle'));
 expect(screen.getByRole('table',{name:'hostapd member memory (KiB)'})).toBeTruthy();
 fireEvent.change(screen.getByLabelText('Sort process groups'),{target:{value:'rss'}});
 expect(rows()[0].textContent).toContain('dnsmasq');
 expect(screen.getByRole('region',{name:'Reported group RSS (displayed subset)'})).toBeTruthy();
 expect(screen.getByRole('table',{name:'hostapd member memory (KiB)'})).toBeTruthy();
 fireEvent.change(screen.getByLabelText('Search process groups'),{target:{value:'dnsmasq'}});
 expect(screen.queryByRole('table',{name:'hostapd member memory (KiB)'})).toBeNull();
 fireEvent.change(screen.getByLabelText('Search process groups'),{target:{value:''}});
 expect(screen.getByRole('table',{name:'hostapd member memory (KiB)'})).toBeTruthy();
 const restored=screen.getByText('hostapd reported members (1/1)').closest('details')!;
 restored.open=false;fireEvent(restored,new Event('toggle'));
 expect(screen.queryByRole('table',{name:'hostapd member memory (KiB)',hidden:true})).toBeNull();
});

it('filters wireless radios by reported band and ranks only known station counts',()=>{
 render(<V2CollectorDetail stream="wifi" detail={{wifi:{available:true,radios:[{name:'wlan0',frequency:2412,stations_available:true,stations:0,clients:[],survey:{}},{name:'wlan1',frequency:5180,stations_available:true,stations:3,clients:[],survey:{}},{name:'unknown',stations_available:false,clients:[],survey:{}}]},wifi_uptime_s:10}}/>);
 const rows=()=>within(screen.getByRole('table',{name:'Wireless interfaces'})).getAllByRole('row').slice(1);
 fireEvent.change(screen.getByLabelText('Sort wireless interfaces'),{target:{value:'stations'}});
 expect(rows().map(x=>x.textContent?.split('Not reported')[0])).toEqual(expect.arrayContaining([expect.stringContaining('wlan1'),expect.stringContaining('wlan0'),expect.stringContaining('unknown')]));
 expect(rows()[0].textContent).toContain('wlan1');
 expect(rows()[2].textContent).toContain('unknown');
 fireEvent.change(screen.getByLabelText('Radio band'),{target:{value:'2.4 GHz'}});
 expect(rows()).toHaveLength(1);expect(rows()[0].textContent).toContain('wlan0');
});
it('distinguishes a source-known unavailable gateway test from an absent probe without fabricating latency or loss',()=>{
 render(<V2CollectorDetail stream="connectivity" productMode={false} detail={{connectivity:{
  ipv4:{available:true,reachable:true,latency_ms:3,observation_uptime_s:10},
  gateway:{available:false,reason:'probe_failed_or_incomplete',observation_uptime_s:10}
 },connectivity_uptime_s:10}}/>);
 const t=within(screen.getByRole('table',{name:'Connectivity probes (not proof of internet availability)'}));
 const gw=within(t.getByRole('row',{name:/gateway/}));
 expect(gw.getByText('Test unavailable')).toBeTruthy();
 expect(gw.getAllByText('Not reported')).toHaveLength(3);
 const v6=within(t.getByRole('row',{name:/ipv6/}));
 expect(v6.getAllByText('Not reported')).toHaveLength(4);
 expect(within(t.getByRole('row',{name:/ipv4/})).getByText('Reachable')).toBeTruthy();
});

it('filters and ranks the bounded CPU task subset without changing coverage',()=>{
 render(<V2CollectorDetail stream="process_cpu" detail={{processes_cpu:[{name:'dnsmasq',pid:100,cpu_pct:0.5},{name:'hostapd',pid:200,cpu_pct:12}],processes_uptime_s:10,process_cpu_coverage:{status:'observed',scanned:4,matched:3,active:2,reported:2,limited:false}}}/>);
 const rows=()=>within(screen.getByRole('table',{name:'Top reported tasks · share of total CPU capacity'})).getAllByRole('row').slice(1);
 expect(rows()[0].textContent).toContain('hostapd');
 fireEvent.change(screen.getByLabelText('Search CPU tasks'),{target:{value:'100'}});
 expect(rows()).toHaveLength(1);expect(rows()[0].textContent).toContain('dnsmasq');
 expect(screen.getByText(/3 of 4 scanned tasks comparable/)).toBeTruthy();
});

it('retains filter reset when a compact Wi-Fi table shrinks',()=>{
 const radio=(name:string)=>({name,stations_available:true,stations:0,clients:[],survey:{}});
 const detail=(names:string[])=>({wifi:{available:true,radios:names.map(radio)},wifi_uptime_s:10});
 const {rerender}=render(<V2CollectorDetail stream="wifi" detail={detail(['wlan0','wlan1'])} productMode/>);
 fireEvent.change(screen.getByLabelText('Search wireless interfaces'),{target:{value:'wlan1'}});
 rerender(<V2CollectorDetail stream="wifi" detail={detail(['wlan0'])} productMode/>);
 expect(screen.getByText('No matching reported wireless interfaces.')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Reset wireless interfaces filters'}));
 expect(within(screen.getByRole('table',{name:'Wireless interfaces'})).getByRole('row',{name:/wlan0/})).toBeTruthy();
});

it('shows captured probe outcomes without treating unavailable tests as unreachable',()=>{
 render(<V2CollectorDetail productMode stream="connectivity" detail={{connectivity:{ipv4:{available:true,reachable:false,packets_sent:2,packets_received:0,loss_pct:100,observation_uptime_s:10},gateway:{available:false,reason:'probe_failed_or_incomplete',observation_uptime_s:10},dns:{available:true,reachable:true,latency_ms:0,observation_uptime_s:10}},connectivity_uptime_s:10}}/>);
 const outcomes=screen.getByLabelText('Reported probe outcomes');
 for(const text of ['Target not reached','Test unavailable','Reached target','Not reported'])expect(within(outcomes).getAllByText(text).length).toBeGreaterThan(0);
});

it('keeps observed inactive CAKE autorate explicit even when literal settings and log statuses exist',()=>{
 const rate={min_kbps:10000,base_kbps:25000,max_kbps:95000};
 const detail={services:{'cake-autorate':false},service_checks:{firewall:'nft_query_unknown','adblock-fast':'procd_status_unavailable'},source_uptime_s:10,
  cake_autorate_config:{status:'observed',download:rate,upload:rate},cake_autorate_summary:{status:'no_recent_record'},cake_autorate_changes:{status:'stale'}};
 const {rerender}=render(<V2CollectorDetail productMode stream="services" detail={detail}/>);
 expect(screen.getByText('CAKE autorate: Service reported inactive; installation not established.')).toBeTruthy();
 expect(screen.getByRole('table',{name:'Configured autorate rate limits (kbit/s)'})).toBeTruthy();
 expect(screen.getByText(/not the effective running settings/)).toBeTruthy();
 expect(screen.getByText(/No recent controller summary/)).toBeTruthy();
 expect(screen.queryByText(/CAKE autorate: Service reported active/)).toBeNull();
 rerender(<V2CollectorDetail productMode stream="services" detail={{...detail,services:{'cake-autorate':null}}}/>);
 expect(screen.getByText('CAKE autorate: Service state not reported; controller data do not establish it.')).toBeTruthy();
 rerender(<V2CollectorDetail productMode stream="services" detail={{...detail,services:{'cake-autorate':true}}}/>);
 expect(screen.getByText('CAKE autorate: Service reported active; controller data are separate and do not establish applied kernel rates.')).toBeTruthy();
});

it('shows AdGuard service state independently of available, disabled and budget-omitted DNS aggregates',()=>{
 const base={services:{adguardhome:false},service_checks:{firewall:'nft_query_unknown','adblock-fast':'procd_status_unavailable'},source_uptime_s:10};
 const observed={status:'observed',queries:0,blocked_filtering:0,requested_window_s:3600,query_log_enabled:false};
 const {rerender}=render(<V2CollectorDetail productMode stream="services" detail={{...base,adguard_stats_uptime_s:10,adguard_stats:observed}}/>);
 expect(screen.getByText('AdGuard Home: Service reported inactive; installation not established.')).toBeTruthy();
 expect(screen.getByRole('table',{name:'Aggregate DNS statistics (requested one-hour window)'})).toBeTruthy();
 rerender(<V2CollectorDetail productMode stream="services" detail={{...base,adguard_stats_omitted:'combined_byte_budget'}}/>);
 expect(screen.getByText('AdGuard Home: Service reported inactive; installation not established.')).toBeTruthy();
 expect(screen.getByText('DNS statistics omitted by payload budget.')).toBeTruthy();
 rerender(<V2CollectorDetail productMode stream="services" detail={{...base,services:{adguardhome:true},adguard_stats_uptime_s:10,adguard_stats:{status:'disabled'}}}/>);
 expect(screen.getByText('AdGuard Home: Service reported active; aggregate statistics are separate evidence.')).toBeTruthy();
 expect(screen.getByText('AdGuard Home statistics: Aggregate export disabled')).toBeTruthy();
 rerender(<V2CollectorDetail productMode stream="services" detail={{...base,services:{adguardhome:null},adguard_stats_uptime_s:10,adguard_stats:{status:'disabled'}}}/>);
 expect(screen.getByText('AdGuard Home: Service state not reported; aggregate statistics do not establish it.')).toBeTruthy();
});

it('rejects contradictory DNS budget omission combined with reported AdGuard aggregate or its source uptime',()=>{
 const base={services:{adguardhome:false},service_checks:{firewall:'nft_query_unknown','adblock-fast':'procd_status_unavailable'},source_uptime_s:10};
 const omitted={...base,adguard_stats_omitted:'combined_byte_budget'};
 const reported={...base,adguard_stats_uptime_s:10,adguard_stats:{status:'disabled'}};
 const statsOnly={...base,adguard_stats:{status:'disabled'}};
 const uptimeOnly={...base,adguard_stats_uptime_s:10};
 expect(validateLocalCollectorDetail('services','partial',omitted)).toBe(true);
 expect(validateLocalCollectorDetail('services','partial',reported)).toBe(true);
 expect(validateLocalCollectorDetail('services','partial',statsOnly)).toBe(false);
 expect(validateLocalCollectorDetail('services','partial',uptimeOnly)).toBe(false);
 // Native core-wire emits omitted only in an else-if branch from serialized
 // adguard_stats and its source uptime. No real source can report both.
 expect(validateLocalCollectorDetail('services','partial',{...omitted,adguard_stats:{status:'disabled'}})).toBe(false);
 expect(validateLocalCollectorDetail('services','partial',{...omitted,adguard_stats_uptime_s:10})).toBe(false);
});

it('shows autorate file limits separately from running service and absent DNS aggregates',()=>{
 const rate={min_kbps:10000,base_kbps:25000,max_kbps:95000};
 render(<V2CollectorDetail productMode stream="services" detail={{services:{adguardhome:true,'cake-autorate':true},service_checks:{firewall:'nft_query_unknown','adblock-fast':'procd_status_unavailable'},source_uptime_s:10,cake_autorate_config:{status:'observed',download:rate,upload:rate},adguard_stats_uptime_s:10,adguard_stats:{status:'authentication_required'}}}/>);
 expect(screen.getByRole('table',{name:'Configured autorate rate limits (kbit/s)'})).toBeTruthy();
 expect(screen.getByText(/not the effective running settings/)).toBeTruthy();
 expect(screen.getByText(/Local API authentication required/)).toBeTruthy();
});

it('renders opt-in controller and DNS log aggregates with evidence boundaries',()=>{
 const direction={achieved_kbps:0,controller_rate_kbps:25000,delay_count:0,average_owd_delta_us:-100};
 const sample={status:'observed',records:1,responses:{noerror:1,nxdomain:0,servfail:0,refused:0,other:0,unknown:0},cache_known:0,cache_hits:0,latency_known:1,average_processing_ms:0};
 const {rerender}=render(<V2CollectorDetail productMode stream="services" detail={{services:{adguardhome:true,'cake-autorate':true},service_checks:{firewall:'nft_query_unknown','adblock-fast':'procd_status_unavailable'},source_uptime_s:10,cake_autorate_summary:{status:'observed',record_age_s:2,download:direction,upload:direction},cake_autorate_changes:{status:'observed',record_age_s:1,tail_attempts:2,last_requested_kbps:25000},adguard_stats_uptime_s:10,adguard_stats:{status:'observed',queries:1,blocked_filtering:0,requested_window_s:3600,blocked_pct:0,query_log_enabled:true,query_log_sample:sample}}}/>);
 expect(screen.getByRole('table',{name:'Latest controller summary (kbit/s and ms)'})).toBeTruthy();
 expect(screen.getByRole('table',{name:'Recent logged shaping attempts'})).toBeTruthy();
 expect(screen.getByRole('table',{name:'Aggregate recent query-log sample'})).toBeTruthy();
 expect(screen.getByText(/attempts are not confirmed changes/)).toBeTruthy();
 expect(screen.getByText(/Samples may overlap; do not sum/)).toBeTruthy();
 expect(within(screen.getByRole('row',{name:/Cache hits \(known records\)/})).getByText('Not reported')).toBeTruthy();
 rerender(<V2CollectorDetail productMode stream="services" detail={{services:{'cake-autorate':true},service_checks:{firewall:'nft_query_unknown','adblock-fast':'procd_status_unavailable'},source_uptime_s:10,cake_autorate_summary:{status:'stale'},cake_autorate_changes:{status:'no_recent_record'}}}/>);
 expect(screen.getByText(/Controller summary is stale/)).toBeTruthy();
 expect(screen.getByText(/No recent shaping attempt record/)).toBeTruthy();
});

it('keeps a compact radio summary and complete survey evidence separate',()=>{
 const first='a'.repeat(31)+'1',second='a'.repeat(31)+'2';
 render(<V2CollectorDetail productMode stream="wifi" detail={{wifi:{available:true,radios:[
  {name:'wlan0',frequency:5180,stations_available:true,stations:2,clients:[{client_id:first},{client_id:second}],survey:{window_s:30,interval_busy_pct:0,frequency:5180,active_ms:'9007199254740999',busy_ms:'0'}},
  {name:'wlan1',stations_available:false,clients:[],survey:{}}
 ]},wifi_uptime_s:10}}/>);
 const summary=within(screen.getByRole('table',{name:'Wireless interfaces'}));
 expect(summary.queryByRole('columnheader',{name:'Survey window (s)'})).toBeNull();
 expect(summary.getByRole('row',{name:/wlan0/}).textContent).toContain('5 GHz');
 expect(summary.getByRole('row',{name:/wlan1/}).textContent).toContain('Not reported');
 const details=screen.getByText('Exact radio measurements and survey details',{exact:true}).closest('details')!;
 expect(details.open).toBe(false);
 details.open=true;fireEvent(details,new Event('toggle'));
 expect(within(screen.getByRole('table',{name:'Exact wireless interface measurements'})).getByRole('columnheader',{name:'Survey window (s)'})).toBeTruthy();
 const exact=within(screen.getByRole('table',{name:'Exact wireless interface measurements'}));
 expect(exact.getByText('9007199254740999')).toBeTruthy();
 expect(exact.getByRole('columnheader',{name:'Busy time (ms, cumulative)'})).toBeTruthy();
 expect(screen.getByText(/Missing intervals or client traffic rates are not zero/)).toBeTruthy();
 const clients=within(screen.getByRole('table',{name:'Pseudonymous clients (reported subset)'}));
 expect(clients.getByRole('rowheader',{name:first})).toBeTruthy();
 expect(clients.getByRole('rowheader',{name:second})).toBeTruthy();
});

it('keeps unavailable band intent explicit and restores it visibly when reported again',()=>{
 const a='a'.repeat(32),b='b'.repeat(32);
 const radio=(name:string,frequency:number,client_id:string)=>({name,frequency,stations_available:true,stations:1,clients:[{client_id}],survey:{}});
 const r0=radio('wlan0',2412,a),r1=radio('wlan1',5180,b);
 const detail=(radios:typeof r0[])=>({wifi:{available:true,radios},wifi_uptime_s:10});
 const {rerender}=render(<V2CollectorDetail stream="wifi" productMode detail={detail([r0,r1])}/>);
 fireEvent.change(screen.getByLabelText('Client band'),{target:{value:'5 GHz'}});
 rerender(<V2CollectorDetail stream="wifi" productMode detail={detail([r0])}/>);
 expect(screen.getByText(/Requested band 5 GHz unavailable; showing all bands/)).toBeTruthy();
 expect((screen.getByLabelText('Client band') as HTMLSelectElement).value).toBe('5 GHz');
 rerender(<V2CollectorDetail stream="wifi" productMode detail={detail([r0,r1])}/>);
 expect(screen.getByText(/Applied band: 5 GHz/)).toBeTruthy();
 expect(within(screen.getByRole('table',{name:'Pseudonymous clients (reported subset)'})).getAllByRole('row')).toHaveLength(2);
});
it('counts radio associations separately and preserves full IDs in exact details',()=>{
 const id='d'.repeat(32),other='e'.repeat(32);
 const radio=(name:string,ids:string[])=>({name,stations_available:true,stations:ids.length,clients:ids.map(client_id=>({client_id})),survey:{}});
 render(<V2CollectorDetail stream="wifi" productMode clientNames={{[id]:'Phone'}} detail={{wifi:{available:true,radios:[radio('wlan0',[id,other]),radio('wlan1',[id])]},wifi_uptime_s:10}}/>);
 expect(screen.getByText(/3 individually reported association rows · 2 distinct pseudonymous IDs/)).toBeTruthy();
 const detail=screen.getByText('Exact client counters and PHY details').closest('details')!;
 expect(detail.open).toBe(false); detail.open=true;
 const table=within(screen.getByRole('table',{name:'Exact reported client details'}));
 expect(table.getAllByRole('rowheader',{name:id})).toHaveLength(2);
 expect(table.getByRole('rowheader',{name:other})).toBeTruthy();
 expect(table.getAllByText('Phone',{exact:true})).toHaveLength(2);
});
it('places unrecognized retained payload behind deliberate raw inspection',()=>{
 render(<V2CollectorDetail stream="wifi" productMode detail={{unexpected_fixture:true}}/>);
 expect(screen.getByText(/Structured summary unavailable/)).toBeTruthy();
 const details=screen.getByText('Raw retained detail').closest('details')!;
 expect(details.open).toBe(false);
 expect(within(details).queryByRole('region',{name:'Raw retained detail scroll area',hidden:true})).toBeNull();
 details.open=true;fireEvent(details,new Event('toggle'));
 expect(within(details).getByText(/Decoded retained payload/)).toBeTruthy();
 expect(within(details).getByRole('region',{name:'Raw retained detail scroll area'}).textContent).toContain('unexpected_fixture');
});

it('preserves positive sub-Mbps link intervals, sorts without display rounding, and distinguishes missing from zero',()=>{
 const small='a'.repeat(32),large='b'.repeat(32),zero='c'.repeat(32),unknown='d'.repeat(32);
 const clients=[{client_id:small,rx_bytes:'1',rx_bytes_delta:'1',interval_s:60},{client_id:large,rx_bytes:'2',rx_bytes_delta:'2',interval_s:60},{client_id:zero,rx_bytes:'0',rx_bytes_delta:'0',interval_s:60},{client_id:unknown}];
 render(<V2CollectorDetail stream="wifi" productMode detail={{wifi:{available:true,radios:[{name:'wlan0',stations_available:true,stations:4,clients,survey:{}}]},wifi_uptime_s:10}}/>);
 fireEvent.change(screen.getByLabelText('Sort Wi-Fi clients'),{target:{value:'rx'}});
 const rows=within(screen.getByRole('table',{name:'Pseudonymous clients (reported subset)'})).getAllByRole('row').slice(1);
 expect(rows.map(r=>within(r).getByRole('rowheader').textContent)).toEqual([large.slice(0,12),small.slice(0,12),zero.slice(0,12),unknown.slice(0,12)]);
 expect(rows[0].textContent).toContain('0.27 bps');
 expect(rows[1].textContent).toContain('0.13 bps');
 expect(rows[2].textContent).toContain('0 Mbps');
 expect(rows[3].textContent).toContain('Not reported');
});

it('sorts reported Wi-Fi client rates by exact 64-bit counters instead of IEEE754 rounding ties',()=>{
 const low='a'.repeat(32),high='b'.repeat(32),zero='c'.repeat(32);
 const clients=[
  {client_id:low,rx_bytes:'9007199254740992',rx_bytes_delta:'9007199254740992',interval_s:60},
  {client_id:high,rx_bytes:'9007199254740993',rx_bytes_delta:'9007199254740993',interval_s:60},
  {client_id:zero,rx_bytes:'0',rx_bytes_delta:'0',interval_s:60}
 ];
 render(<V2CollectorDetail stream="wifi" productMode detail={{wifi:{available:true,radios:[{name:'wlan0',stations_available:true,stations:3,clients,survey:{}}]},wifi_uptime_s:60}}/>);
 fireEvent.change(screen.getByLabelText('Sort Wi-Fi clients'),{target:{value:'rx'}});
 const table=within(screen.getByRole('table',{name:'Pseudonymous clients (reported subset)'}));
 const ids=table.getAllByRole('row').slice(1).map(row=>within(row).getByRole('rowheader').textContent);
 expect(ids).toEqual([high.slice(0,12),low.slice(0,12),zero.slice(0,12)]);
});

it('sorts exact per-client rates using the reported interval denominator and keeps unknown last',()=>{
 const slow='a'.repeat(32),fast='b'.repeat(32),unknown='c'.repeat(32);
 const clients=[
  {client_id:slow,rx_bytes:'9007199254740993',rx_bytes_delta:'9007199254740993',interval_s:120},
  {client_id:fast,rx_bytes:'9007199254740992',rx_bytes_delta:'9007199254740992',interval_s:60},
  {client_id:unknown}
 ];
 render(<V2CollectorDetail stream="wifi" productMode detail={{wifi:{available:true,radios:[{name:'wlan0',stations_available:true,stations:3,clients,survey:{}}]},wifi_uptime_s:120}}/>);
 fireEvent.change(screen.getByLabelText('Sort Wi-Fi clients'),{target:{value:'rx'}});
 const ids=within(screen.getByRole('table',{name:'Pseudonymous clients (reported subset)'})).getAllByRole('row').slice(1).map(row=>within(row).getByRole('rowheader').textContent);
 expect(ids).toEqual([fast.slice(0,12),slow.slice(0,12),unknown.slice(0,12)]);
});

it('summarizes unavailable IRQ intervals while retaining exact rows and independent frequency evidence',()=>{
 const {rerender}=render(<V2CollectorDetail stream="hardware" productMode detail={{hardware:{irq_rows:[{irq:100,action:'DP_EXT_IRQ',counts:['18446744073709551615','0'],delta:[null,null]}],irq_omitted:0,irq_invalid:0,irq_cpu_count:2,irq_window_s:null,irq_cpu_ids:[0,3]},conntrack_events:null,hardware_uptime_s:10}}/>);
 expect(screen.getByText(/No comparable interrupt interval counts reported/)).toBeTruthy();
 expect(screen.getByText('CPU frequency policy measurements not reported.')).toBeTruthy();
 const exact=screen.getByText('Exact interrupt interval rows').closest('details')!;
 expect(exact.open).toBe(false);exact.open=true;
 expect(within(exact).getAllByText('Not reported')).toHaveLength(2);
 rerender(<V2CollectorDetail stream="hardware" productMode detail={{hardware:{irq_rows:[]},conntrack_events:null,hardware_uptime_s:10,cpu_frequency:[{policy:'policy0',scaling_cur_freq:1800000,scaling_min_freq:600000,scaling_max_freq:2200000}]}}/>);
 expect(screen.getByRole('table',{name:'Reported CPU frequency policies'})).toBeTruthy();
 const frequency=screen.getByText('Exact CPU frequency policies (kHz)').closest('details')!;
 frequency.open=true;
 expect(within(frequency).getByRole('table').textContent).toContain((1800000).toLocaleString());
});

it('disambiguates member disclosures for duplicate reported group names and occurrences',()=>{
 const group=(pkg:string,pid:number)=>({name:'worker',kind:'service',package:pkg,count:1,pss_count:1,rss_kb:20,pss_kb:10,members:[{name:'task-'+pid,pid,ppid:1,rss_kb:20,pss_kb:10,uss_kb:10}]});
 render(<V2CollectorDetail stream="process_memory" detail={{process_accounting:{observed:3,scanned:3,pss_measured:3,omitted:0,rss_kb:60,measured_pss_kb:30},process_groups:[group('package-a',10),group('package-b',11),group('package-a',12)],processes:[],processes_uptime_s:10}}/>);
 const first=screen.getByText('worker · service · package-a · occurrence 1 reported members (1/1)').closest('details')!;
 const second=screen.getByText('worker · service · package-b · occurrence 1 reported members (1/1)').closest('details')!;
 const third=screen.getByText('worker · service · package-a · occurrence 2 reported members (1/1)').closest('details')!;
 expect(first).not.toBe(second);expect(first).not.toBe(third);
 third.open=true;fireEvent(third,new Event('toggle'));
 expect(within(screen.getByRole('table',{name:'worker · service · package-a · occurrence 2 member memory (KiB)'})).getByText('task-12')).toBeTruthy();
 expect(screen.queryByRole('table',{name:'worker · service · package-a · occurrence 1 member memory (KiB)',hidden:true})).toBeNull();
});

it('uses compact absent-path rows without conflating absent, unavailable and measured zero',()=>{
 render(<V2CollectorDetail productMode stream="connectivity" detail={{connectivity:{ipv4:{available:true,reachable:true,latency_ms:0,observation_uptime_s:10},gateway:{available:false,reason:'probe_failed_or_incomplete',observation_uptime_s:10}},connectivity_uptime_s:10}}/>);
 const outcomes=within(screen.getByRole('region',{name:'Reported probe outcomes'}));
 const table=within(outcomes.getByRole('table'));
 expect(table.getAllByRole('row')).toHaveLength(3);
 expect(table.getByRole('rowheader',{name:'ipv4'})).toBeTruthy();
 expect(table.getByText('0',{exact:true})).toBeTruthy();
 expect(table.getByText('Test unavailable')).toBeTruthy();
 expect(outcomes.getByText('Probe failed or incomplete: GATEWAY.')).toBeTruthy();
 expect(outcomes.getByText('ipv6')).toBeTruthy();
 expect(outcomes.getByText('dns')).toBeTruthy();
 expect(table.queryByRole('rowheader',{name:'dns'})).toBeNull();
 expect(outcomes.getAllByText('Not reported').length).toBeGreaterThan(1);
});

it('keeps reported IRQ intervals in an explicit native locally scrollable matrix',()=>{
 render(<V2CollectorDetail stream="hardware" detail={{hardware:{irq_rows:[{irq:100,action:'DP_EXT_IRQ',counts:['100','0'],delta:[1,0]}],irq_omitted:0,irq_invalid:0,irq_cpu_count:2,irq_window_s:10,irq_cpu_ids:[0,3]},conntrack_events:null,hardware_uptime_s:10}}/>);
 const region=screen.getByRole('region',{name:'Network interrupt interval counts table scroll area'});
 expect(region.classList.contains('collector-wide-matrix')).toBe(true);
 expect(region.tabIndex).toBe(0);
 expect(within(region).getByRole('columnheader',{name:'CPU 3'})).toBeTruthy();
 expect(within(region).getByText('0',{exact:true})).toBeTruthy();
});
it('places reported association evidence and client controls before radio filtering in the operational view',()=>{
 render(<V2CollectorDetail productMode stream="wifi" detail={{wifi:{available:true,radios:[{name:'wlan0',stations_available:true,stations:1,clients:[{client_id:'a'.repeat(32)}],survey:{}},{name:'wlan1',stations_available:true,stations:0,clients:[],survey:{}}]},wifi_uptime_s:10}}/>);
 const evidence=screen.getByText(/1 individually reported association rows/),clients=screen.getByRole('table',{name:'Pseudonymous clients (reported subset)'}),radio=screen.getByLabelText('Search wireless interfaces');
 expect(evidence.compareDocumentPosition(clients)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 expect(clients.compareDocumentPosition(radio)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
});

it('retains signed slab changes, exact PSI times and reported extended zram counters with absent fields distinct from zero',()=>{
 const detail={source_uptime_s:20,memory_activity:{uptime_s:20,window_s:10,vm:[],slab:{total_kb:512,reclaimable_kb:200,unreclaimable_kb:312,reclaimable_delta_kb:-32,unreclaimable_delta_kb:0},swap:{total_kb:1024,free_kb:512},psi:[{resource:'memory',scope:'some',avg10:0,avg60:1.25,avg300:null,total_usec:123456,delta_usec:0,interval_pct:0},{resource:'memory',scope:'full',avg10:null,avg60:null,avg300:null,total_usec:789,delta_usec:null,interval_pct:null}],zram:[{name:'zram0',original_bytes:8192,compressed_bytes:4096,allocated_bytes:6144,limit_bytes:0,peak_bytes:8192,same_pages:5,pages_compacted:0,huge_pages:1,huge_pages_since:2,compression_ratio:2,effective_ratio:1.333,failed_reads:0,failed_writes:null,notify_free:7}]},softnet:{uptime_s:20,window_s:null,reason:'unavailable_or_timeout',cores:[]}};
 render(<V2CollectorDetail stream="pressure" detail={detail}/>);
 const slab=within(screen.getByRole('row',{name:/Reclaimable slab change/}));
 expect(slab.getByText('-32',{exact:true})).toBeTruthy();
 screen.getByText('Exact pressure stall counters').closest('details')!.open=true;
 const psi=within(screen.getByRole('table',{name:'Pressure stall counters (microseconds)'}));
 const rows=psi.getAllByRole('row');
 expect(within(rows[1]).getAllByRole('cell').map(c=>c.textContent)).toEqual(['some','123,456','0']);
 expect(within(rows[2]).getAllByRole('cell').map(c=>c.textContent)).toEqual(['full','789','Not reported']);
 screen.getByText('Exact compressed swap measurements').closest('details')!.open=true;
 const allocation=within(screen.getByRole('table',{name:'Compressed swap allocation and ratios'}));
 expect(within(allocation.getByRole('row',{name:/zram0/})).getAllByRole('cell').map(c=>c.textContent)).toEqual(['8,192','4,096','6,144','0','8,192','2','1.333']);
 const io=within(screen.getByRole('table',{name:'Compressed swap page and I/O counters'}));
 expect(within(io.getByRole('row',{name:/zram0/})).getAllByRole('cell').map(c=>c.textContent)).toEqual(['5','0','1','2','0','Not reported','Not reported','7']);
});

it('does not infer optional service package absence from false, missing or true service flags',()=>{
 const base={source_uptime_s:10,services:{adguardhome:false,'cake-autorate':false,'https-dns-proxy':false},service_checks:{firewall:'nft_query_unknown','adblock-fast':'procd_status_unavailable'}};
 const {rerender}=render(<V2CollectorDetail stream="services" detail={base} productMode/>);
 for(const name of ['AdGuard Home','CAKE autorate','HTTPS DNS proxy'])expect(screen.getByText(name+': Service reported inactive; installation not established.')).toBeTruthy();
 expect(screen.queryByText(/not installed/i)).toBeNull();
 rerender(<V2CollectorDetail stream="services" detail={{...base,services:{adguardhome:true,'cake-autorate':true}}} productMode/>);
 expect(screen.getByText('AdGuard Home: Service reported active; aggregate statistics not reported.')).toBeTruthy();
 expect(screen.getByText('CAKE autorate: Service reported active; controller data not reported.')).toBeTruthy();
 expect(screen.getByText('HTTPS DNS proxy: Service state not established.')).toBeTruthy();
 rerender(<V2CollectorDetail stream="services" detail={{...base,services:{},adguard_stats_uptime_s:10,adguard_stats:{status:'disabled'}}} productMode/>);
 expect(screen.getByText('AdGuard Home statistics: Aggregate export disabled')).toBeTruthy();
 expect(screen.queryByText(/not installed/i)).toBeNull();
});
it('explains an empty Wi-Fi list only to the degree supported by reported completeness',()=>{
 const data={wifi:{available:true,radios:[],interfaces_complete:true},wifi_uptime_s:10};
 const {rerender}=render(<V2CollectorDetail stream="wifi" detail={data} productMode/>);
 expect(screen.getByText('No active wireless interfaces reported at capture.')).toBeTruthy();
 expect(screen.queryByRole('table',{name:'Wireless interfaces'})).toBeNull();
 rerender(<V2CollectorDetail stream="wifi" detail={{...data,wifi:{available:true,radios:[]}}} productMode/>);
 expect(screen.getByText('No wireless interfaces reported; enumeration completeness unknown.')).toBeTruthy();
 rerender(<V2CollectorDetail stream="wifi" detail={{...data,wifi:{available:false,radios:[]}}} productMode/>);
 expect(screen.getByText('Wi-Fi source unavailable.')).toBeTruthy();
});
it('distinguishes empty complete routing scope from unknown WireGuard interface state',()=>{
 const data={routing_status:{status:'observed',total_interfaces:0,rows:[]},routing_status_uptime_s:10};
 const {rerender}=render(<V2CollectorDetail stream="routing" detail={data}/>);
 expect(screen.getByText('WireGuard: no interface reported in this snapshot.')).toBeTruthy();
 rerender(<V2CollectorDetail stream="routing" detail={{...data,routing_status:{...data.routing_status,total_interfaces:2}}}/>);
 expect(screen.getByText('WireGuard: interface state not established.')).toBeTruthy();
 expect(screen.queryByText(/not installed/i)).toBeNull();
});

it('replaces empty CPU measurement tables with explicit unknown reasons and retains zero cumulative values',()=>{
 render(<V2CollectorDetail stream="cpu" detail={{cpu:{cpu_pct:null,cores:{cpu0:null},modes:{},core_modes:{},scheduler:{ctxt:'0'},observed_cores:1,core_limit:16,window_s:null}}}/>);
 expect(screen.getByText(/Sampling window: Not reported/)).toBeTruthy();
 expect(screen.getByText(/Comparable interval not established/)).toBeTruthy();
 expect(screen.getByText(/0 cores with measured utilization/)).toBeTruthy();
 expect(screen.getByText(/Unreported CPU time modes: user, nice, system/)).toBeTruthy();
 expect(screen.getByText(/Per-core time modes not reported for cpu0/)).toBeTruthy();
 expect(screen.getByText(/Unreported scheduler counters: intr, softirq/)).toBeTruthy();
 expect(screen.getByText('Aggregate CPU time distribution (%): no rows reported.')).toBeTruthy();
 expect(screen.getByText('Per-core CPU time modes (%): no rows reported.')).toBeTruthy();
 expect(within(screen.getByRole('table',{name:'CPU scheduler counters (cumulative)'})).getByText('0')).toBeTruthy();
});
it('does not imply absence when the observed qdisc enumeration is incomplete and retains explicit unknown pressure families',()=>{
 const {rerender}=render(<V2CollectorDetail stream="sqm" detail={{qdiscs:[],qdisc_status:'observed',qdisc_incomplete:true,qdisc_uptime_s:1}}/>);
 expect(screen.getByText('No supported shaper rows retained; queue enumeration incomplete.')).toBeTruthy();
 rerender(<V2CollectorDetail stream="pressure" detail={{source_uptime_s:10,memory_activity:{uptime_s:10,window_s:null,vm:[],psi:[],zram:[],slab:{total_kb:null,reclaimable_kb:null,unreclaimable_kb:null,reclaimable_delta_kb:null,unreclaimable_delta_kb:null},swap:{total_kb:null,free_kb:null}},softnet:{uptime_s:10,window_s:null,cores:[],softirq:[],invalid_rows:0,omitted_rows:0}}}/>);
 for(const reason of ['Pressure stall measurements not reported.','Virtual memory activity counters not reported.','Compressed swap measurements not reported.','Network softirq interval counts not reported.'])expect(screen.getByText(reason)).toBeTruthy();
 expect(screen.getByText(/Comparable network CPU interval not established/)).toBeTruthy();
});

it('keeps exact large numeric and string counters as unbroken table tokens',()=>{
 const detail={cpu:{cpu_pct:50,cores:{cpu0:50},modes:{},core_modes:{},scheduler:{ctxt:'18446744073709551615'},observed_cores:1,core_limit:16,window_s:10}};
 render(<V2CollectorDetail stream="cpu" detail={detail}/>);
 const token=screen.getByText('18446744073709551615',{exact:true});
 expect(token.className).toContain('ops-exact-table-counter');
 expect(token.getAttribute('tabindex')).toBeNull();
});

it('distinguishes omitted controller evidence, no recent record, and inapplicable DNS metrics',()=>{
 const base={source_uptime_s:10,services:{'cake-autorate':true,adguardhome:true},service_checks:{firewall:'nft_query_unknown','adblock-fast':'procd_status_unavailable'}};
 const {rerender}=render(<V2CollectorDetail productMode stream="services" detail={{...base,cake_autorate_changes:{status:'no_recent_record'},adguard_stats_uptime_s:10,adguard_stats:{status:'observed',queries:0,blocked_filtering:0,requested_window_s:3600,query_log_enabled:false}}}/>);
 expect(screen.getByText('Controller configuration not reported; reason unknown.')).toBeTruthy();
 expect(screen.getByText('Controller summary not reported; reason unknown.')).toBeTruthy();
 expect(screen.getByText('No recent shaping attempt record.')).toBeTruthy();
 expect(screen.getByText('Additional protection counts not reported; reason unknown.')).toBeTruthy();
 expect(screen.getByText('Query-log sample unavailable because query logging is disabled.')).toBeTruthy();
 const stats=within(screen.getByRole('table',{name:'Aggregate DNS statistics (requested one-hour window)'}));
 expect(within(stats.getByRole('row',{name:'Queries 0'})).getByText('0')).toBeTruthy();
 expect(stats.getAllByText('Not applicable (no queries)')).toHaveLength(2);
 rerender(<V2CollectorDetail productMode stream="services" detail={{...base,cake_autorate_summary:{status:'no_recent_record'},adguard_stats_uptime_s:10,adguard_stats:{status:'observed',queries:3,blocked_filtering:0,requested_window_s:3600,protection:{safe_browsing:0}}}}/>);
 expect(screen.getByText('No recent controller summary.')).toBeTruthy();
 expect(screen.getByText('Shaping attempt records not reported; reason unknown.')).toBeTruthy();
 const protection=within(screen.getByRole('table',{name:'Additional protection counts (requested one-hour window)'}));
 expect(within(protection.getByRole('row',{name:'Safe browsing replacements 0'})).getByText('0')).toBeTruthy();
 expect(protection.getAllByText('Not reported')).toHaveLength(2);
});

it('retains explicit hardware steering failure and distinguishes absent softirq counters from zero',()=>{
 const base={hardware:{irq_rows:[]},conntrack_events:null,hardware_uptime_s:10,steering:{irqs:[],queues:[],reason:'unavailable_or_oversize'}};
 const {rerender}=render(<V2CollectorDetail stream="hardware" detail={{...base,cpu_softirq:{}}}/>);
 expect(screen.getByText('Steering source unavailable or exceeded the capture limit.')).toBeTruthy();
 expect(screen.getByText('Cumulative software interrupt counters not reported; reason unknown.')).toBeTruthy();
 expect(screen.queryByRole('table',{name:'Cumulative software interrupt counters'})).toBeNull();
 rerender(<V2CollectorDetail stream="hardware" detail={{...base,cpu_softirq:{NET_RX:'0'}}}/>);
 expect(within(screen.getByRole('table',{name:'Cumulative software interrupt counters'})).getByText('0')).toBeTruthy();
});

it('retains distinct reservation identities and unknown flags without inventing false',()=>{
 const memory={accounting_kb:{},kernel_kb:{},zones:[],free_blocks:[],swap:{},zram:[],sockets:{},reservations:[
 {id:'reservation-eec06d8d8fecf8f4',name:'wifi',bytes:16777216,reusable:true},
 {id:'reservation-763845f08fc200c3',name:'wifi',bytes:16777216,no_map:true}
 ]};
 render(<V2CollectorDetail stream="hardware" detail={{hardware:{irq_rows:[]},conntrack_events:null,hardware_uptime_s:10,memory}}/>);
 const rows=within(screen.getByRole('table',{name:'Device-tree reservations (bytes)'})).getAllByRole('row');
 expect(rows).toHaveLength(3);
 expect(rows[1].textContent).toContain('reservation-eec06d8d8fecf8f4');
 expect(rows[1].textContent).toContain('Unknown');
 expect(rows[1].textContent).not.toContain('No');
 expect(rows[2].textContent).toContain('reservation-763845f08fc200c3');
 expect(rows[2].textContent).toContain('Yes');
});
it('preserves source-query-failed link error status independently of WireGuard peers',()=>{
 render(<V2CollectorDetail stream="routing" detail={{routing_status:{status:'observed',total_interfaces:1,rows:[{interface:'vpn',protocol:'wireguard',up:true,device:'wg0',handshake_status:'observed',peers:3,peers_ever_handshaken:2,peers_never_handshaken:1,peers_recent_handshake:2,youngest_handshake_age_s:1}]},routing_status_uptime_s:1,link_errors:{status:'query_failed'},link_errors_uptime_s:1}}/>);
 expect(screen.getByText('Link error query failed; counters unavailable.')).toBeTruthy();
 const row=screen.getByRole('table',{name:'Uplink and tunnel state'}).querySelector('tbody tr')!;
 expect(row.textContent).toContain('vpn');expect(row.textContent).toContain('3');expect(row.textContent).toContain('1');
});

it('explains empty kernel measurement families without treating missing rows as zero',()=>{
 const reduced={page_kb:4,dt_ram_bytes:536870912,accounting_kb:{},kernel_kb:{},zones:[],free_blocks:[],swap:{},zram:[],sockets:{}};
 const hardware={hardware:{irq_rows:[]},conntrack_events:null,hardware_uptime_s:2};
 const {rerender}=render(<V2CollectorDetail stream="hardware" detail={{...hardware,memory:reduced}}/>);
 for(const message of ['Kernel memory gauges not reported; reason unknown.','Memory zone rows not reported; reason unknown.','Free-block distribution not reported; reason unknown.','Swap gauges not reported; swap presence and size unknown.','Compressed-swap device rows not reported; installation status unknown.','Socket accounting counters not reported; reason unknown.'])expect(screen.getByText(message)).toBeTruthy();
 for(const caption of ['Kernel memory gauges (KiB)','Memory zones (pages)','Free block distribution','Swap gauges (KiB)','Compressed swap (bytes)','Socket accounting (kernel counters; memory in pages where reported)'])expect(screen.queryByRole('table',{name:caption})).toBeNull();
 rerender(<V2CollectorDetail stream="hardware" detail={{...hardware,memory:{...reduced,swap:{total_kb:0,free_kb:0},sockets:{used:0}}}}/>);
 expect(screen.getByRole('table',{name:'Swap gauges (KiB)'}).textContent).toContain('0');
 expect(screen.getByRole('table',{name:'Socket accounting (kernel counters; memory in pages where reported)'}).textContent).toContain('0');
 expect(screen.queryByText('Swap gauges not reported; swap presence and size unknown.')).toBeNull();
});

it('attributes omitted softirq and CPU frequency only when their source fields are actually removed by the hardware budget',()=>{
 const base={hardware:{irq_rows:[]},conntrack_events:null,hardware_uptime_s:2,kernel_detail_omitted:'combined_byte_budget' as const,steering_omitted:'combined_byte_budget' as const};
 const {rerender}=render(<V2CollectorDetail stream="hardware" detail={base}/>);
 expect(screen.getByText('Cumulative software interrupt counters omitted by payload budget.')).toBeTruthy();
 expect(screen.getByText('CPU frequency policies omitted by payload budget.')).toBeTruthy();
 expect(screen.queryByText('Cumulative software interrupt counters not reported; reason unknown.')).toBeNull();
 rerender(<V2CollectorDetail stream="hardware" detail={{...base,cpu_softirq:{},cpu_frequency:[]}}/>);
 expect(screen.getByText('Cumulative software interrupt counters not reported; reason unknown.')).toBeTruthy();
 expect(screen.getByText('CPU frequency policy measurements not reported.')).toBeTruthy();
 rerender(<V2CollectorDetail stream="hardware" detail={{...base,cpu_softirq:{NET_RX:'9007199254740994'},cpu_frequency:[{policy:'policy0',scaling_cur_freq:1800000}]}}/>);
 const softirq=screen.getByRole('table',{name:'Cumulative software interrupt counters'});
 expect(softirq.textContent).toContain('9007199254740994');
 expect(screen.getByRole('table',{name:'CPU frequency policies (kHz)'}).textContent).toContain('1,800,000');
 expect(screen.queryByText('Cumulative software interrupt counters omitted by payload budget.')).toBeNull();
 expect(screen.queryByText('CPU frequency policies omitted by payload budget.')).toBeNull();
});

it('retains positive independent firewall/adblock checks inside an unavailable overall service envelope',()=>{
 // Source-shaped fixture: native C observed direct nft/procd check results
 // while service process flags were unavailable. Status is a separate envelope.
 const detail={services:{},service_checks:{firewall:'nft_table_present', 'adblock-fast':'procd_status_success'},source_uptime_s:1};
 expect(validateCollectorDetail('services','unavailable',detail)).toBe(true);
 const {rerender}=render(<V2CollectorDetail stream="services" detail={detail} productMode/>);
 expect(screen.getByText(/Service running-state flags were not reported/)).toBeTruthy();
 expect(screen.getByText(/Independent firewall and adblock checks remain available below/)).toBeTruthy();
 expect(screen.getByText(/Firewall: Firewall table present/)).toBeTruthy();
 expect(screen.getByText(/Adblock: Service reported success/)).toBeTruthy();
 expect(screen.queryByRole('table',{name:'Service checks'})).toBeNull();
 expect(screen.queryByText(/not installed/i)).toBeNull();
 // Explicit null flags remain unknown independently of a positive direct check.
 const nullFlags={...detail,services:{firewall:null,'adblock-fast':null}};
 expect(validateCollectorDetail('services','unavailable',nullFlags)).toBe(true);
 rerender(<V2CollectorDetail stream="services" detail={nullFlags} productMode/>);
 expect(screen.getByText(/Service running-state flags were not reported/)).toBeTruthy();
 expect(within(screen.getByRole('row',{name:/firewall/})).getByText('Not reported')).toBeTruthy();
 expect(within(screen.getByRole('row',{name:/adblock-fast/})).getByText('Not reported')).toBeTruthy();
 expect(screen.getByText(/Firewall: Firewall table present/)).toBeTruthy();
 expect(screen.getByText(/Adblock: Service reported success/)).toBeTruthy();
 // An independent known service flag no longer justifies "all flags missing".
 rerender(<V2CollectorDetail stream="services" detail={{...detail,services:{dnsmasq:true}}} productMode/>);
 expect(screen.queryByText(/Service running-state flags were not reported/)).toBeNull();
 expect(screen.getByRole('rowheader',{name:'dnsmasq'})).toBeTruthy();
});

it('does not turn invalid softnet source rows into zero network activity under unavailable envelope',()=>{
 const base={source_uptime_s:1,memory_activity:{uptime_s:1,window_s:null,reason:'unavailable_or_timeout' as const},softnet:{uptime_s:1,window_s:null,invalid_rows:3,omitted_rows:0,cores:[],softirq:[]}};
 expect(validateCollectorDetail('pressure','unavailable',base)).toBe(true);
 const {rerender}=render(<V2CollectorDetail stream="pressure" detail={base} productMode/>);
 expect(screen.getByText('Memory activity source unavailable or timed out; the capture cannot distinguish which. No memory measurements were reported.')).toBeTruthy();
 expect(screen.queryByRole('table',{name:'Memory pressure and swap (KiB)'})).toBeNull();
 expect(screen.queryByRole('table',{name:'Virtual memory activity'})).toBeNull();
 expect(screen.queryByRole('table',{name:'Pressure stall information (%)'})).toBeNull();
 expect(screen.getByText(/No valid per-CPU network rows retained; 3 invalid source rows rejected/)).toBeTruthy();
 expect(screen.getByText(/Missing per-CPU measurements do not establish zero network activity/)).toBeTruthy();
 expect(screen.queryByRole('table',{name:'Per-CPU network processing'})).toBeNull();
 expect(screen.getByText('Network softirq interval counts not reported.')).toBeTruthy();
 rerender(<V2CollectorDetail stream="pressure" detail={{...base,softnet:{...base.softnet,invalid_rows:0,omitted_rows:4}}} productMode/>);
 expect(screen.getByText(/No per-CPU network rows retained; some were omitted from this capture/)).toBeTruthy();
 rerender(<V2CollectorDetail stream="pressure" detail={{...base,softnet:{...base.softnet,invalid_rows:0,omitted_rows:0}}} productMode/>);
 expect(screen.getByText(/No per-CPU network rows reported; reason unknown/)).toBeTruthy();
 const valid={...base,softnet:{uptime_s:1,window_s:10,invalid_rows:3,omitted_rows:1,cores:[{cpu:0,processed_delta:0,dropped_delta:0,time_squeeze_delta:null,received_rps_delta:null,flow_limit_delta:null,backlog:0,input_queue:0,process_queue:0}],softirq:[]}};
 expect(validateCollectorDetail('pressure','partial',valid)).toBe(true);
 rerender(<V2CollectorDetail stream="pressure" detail={valid} productMode/>);
 const area=screen.getByRole('region',{name:'Per-CPU network processing table scroll area'});
 expect(area.classList.contains('collector-wide-matrix')).toBe(true);
 expect(area.tabIndex).toBe(0);
 expect(screen.getByText('Scroll the per-CPU table sideways for the complete queue gauges and interval counters.')).toBeTruthy();
 expect(screen.getByText(/Reported queue gauges \(first 1 of 1 CPUs\): CPU 0 · backlog 0 · input 0 · process 0/)).toBeTruthy();
 const table=screen.getByRole('table',{name:'Per-CPU network processing'});
 expect(within(table).getAllByRole('columnheader').map(x=>x.textContent).slice(0,4)).toEqual(['CPU','Backlog','Input queue','Process queue']);
 expect(table.textContent).toContain('0');
 expect(screen.queryByText(/No valid per-CPU network rows retained/)).toBeNull();
 expect(screen.getByText(/3 invalid and 1 omitted rows/)).toBeTruthy();
});

it('preserves invalid source counts and distinguishes no measured memory gauges from zero under unavailable pressure envelope',()=>{
 // From native core-wire compiled fixture: readable /proc/net/softnet_stat
 // with malformed-only rows (1 invalid, 0 measured), and memory gauges null.
 const detail={source_uptime_s:20,memory_activity:{uptime_s:20,window_s:null,vm:[],psi:[],zram:[],slab:{total_kb:null,reclaimable_kb:null,unreclaimable_kb:null,reclaimable_delta_kb:null,unreclaimable_delta_kb:null},swap:{total_kb:null,free_kb:null}},softnet:{uptime_s:20,window_s:null,cores:[],invalid_rows:1,omitted_rows:0,softirq:[]}};
 expect(validateCollectorDetail('pressure','unavailable',detail)).toBe(true);
 const {rerender}=render(<V2CollectorDetail stream="pressure" detail={detail} productMode/>);
 expect(screen.getByText(/No valid per-CPU network rows retained; 1 invalid source row rejected/)).toBeTruthy();
 expect(screen.getByText(/Memory pressure and swap gauges not reported; reason unknown/)).toBeTruthy();
 expect(screen.queryByRole('table',{name:'Per-CPU network processing'})).toBeNull();
 expect(screen.queryByRole('table',{name:'Memory pressure and swap (KiB)'})).toBeNull();
 const knownZero={...detail,memory_activity:{...detail.memory_activity,slab:{...detail.memory_activity.slab,total_kb:0},swap:{...detail.memory_activity.swap,total_kb:0}}};
 expect(validateCollectorDetail('pressure','partial',knownZero)).toBe(true);
 rerender(<V2CollectorDetail stream="pressure" detail={knownZero} productMode/>);
 const table=screen.getByRole('table',{name:'Memory pressure and swap (KiB)'});
 expect(table.textContent).toContain('0');
 expect(screen.queryByText(/Memory pressure and swap gauges not reported/)).toBeNull();
});
