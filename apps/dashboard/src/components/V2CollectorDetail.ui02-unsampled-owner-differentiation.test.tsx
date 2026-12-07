// @vitest-environment jsdom
import {afterEach,expect,it} from 'vitest';
import {cleanup,render,screen} from '@testing-library/react';
import {V2CollectorDetail,V2StructuralDetail} from './V2CollectorDetail';
import {V2Coverage} from './V2Coverage';
import r70 from '../test-fixtures/source-native-field-r70.json';
import r71 from '../test-fixtures/source-native-field-r71.json';

// Typed, privacy-reduced ORIGINAL NATIVE C TEST receipt replays, not the
// physically installed JIDU or a hosted owner response. No false proof of
// hardware capability or absence, package installation or live uptime.
type Item={label:string;replay_equal:boolean;source_sha256:string;item:{detail:unknown}};
type Health={label:string;replay_equal:boolean;source_sha256:string;detail:unknown};
const cases70=r70.collector as Record<string,Item>;
const cases71=r71.collector as Record<string,Item>;
const witness=(cases:Record<string,Item>,key:string)=>{const x=cases[key];expect(x.replay_equal).toBe(true);expect(x.source_sha256).toMatch(/^[0-9a-f]{64}$/);return x.item.detail;};
afterEach(cleanup);

it('connectivity: source-typed optional probes disabled is not probe failure, and a failed gateway probe is not a failed ISP',()=>{
 const {rerender}=render(<V2CollectorDetail stream="connectivity" detail={{connectivity:{reason:'optional probes disabled'},connectivity_uptime_s:1}}/>);
 expect(screen.getByText('Optional probes disabled.')).toBeTruthy();
 expect(screen.queryByText(/ISP outage/)).toBeNull();
 rerender(<V2CollectorDetail stream="connectivity" detail={witness(cases70,'ui03/services-connectivity-positive/witness.json#5')}/>);
 expect(screen.getByText(/Probe failed or incomplete: GATEWAY/)).toBeTruthy();
 expect(screen.getByText(/A failed test does not establish an ISP outage/)).toBeTruthy();
});

it('wifi: missing source, unknown stations and incomplete reported client rows are not zero clients',()=>{
 const {rerender}=render(<V2CollectorDetail stream="wifi" detail={{wifi:{available:false,radios:[]},wifi_uptime_s:1}}/>);
 expect(screen.getByText('Wi-Fi source unavailable.')).toBeTruthy();
 expect(screen.queryByText(/No stations reported/)).toBeNull();
 rerender(<V2CollectorDetail stream="wifi" detail={witness(cases70,'ui03/wifi/wifi-witness.json#10')}/>);
 expect(screen.getByText(/No individual client rows reported/)).toBeTruthy();
 expect(screen.queryByText(/No stations reported/)).toBeNull();
});

it('SQM: no source, observed empty shapers and reported kernel rate are distinct',()=>{
 const {rerender}=render(<V2CollectorDetail stream="sqm" detail={witness(cases71,'ui03/qdisc-positive-cake/witness.json#2')}/>);
 expect(screen.getByText(/Queue measurements unavailable \(oversize\)/)).toBeTruthy();
 rerender(<V2CollectorDetail stream="sqm" detail={{qdiscs:[],qdisc_status:'observed',qdisc_uptime_s:1}}/>);
 expect(screen.getByText('No supported shapers reported.')).toBeTruthy();
 rerender(<V2CollectorDetail stream="sqm" detail={witness(cases71,'ui03/qdisc-positive-cake/witness.json#0')} productMode/>);
 expect(screen.getByText(/Reported queue rate is not a throughput measurement/)).toBeTruthy();
});

it('CAKE: unavailable tin source is not measured zero queues',()=>{
 const {rerender}=render(<V2CollectorDetail stream="cake_tins" detail={{cake_tins:null,cake_tins_uptime_s:1}}/>);
 expect(screen.getByText('CAKE tin detail unavailable.')).toBeTruthy();
 rerender(<V2CollectorDetail stream="cake_tins" detail={witness(cases71,'ui03/qdisc-positive-cake/witness.json#4')}/>);
 expect(screen.getByText('No CAKE queues reported at capture.')).toBeTruthy();
});

it('task CPU: missing baseline with active0 is not measured zero positive CPU deltas',()=>{
 const {rerender}=render(<V2CollectorDetail stream="process_cpu" detail={witness(cases70,'ui03/process-cpu/process-cpu-witness.json#0')}/>);
 expect(screen.getByText(/Task CPU baseline unavailable/)).toBeTruthy();
 rerender(<V2CollectorDetail stream="process_cpu" detail={witness(cases70,'ui03/process-cpu/process-cpu-witness.json#2')}/>);
 expect(screen.getByText(/No positive CPU deltas among comparable tasks/)).toBeTruthy();
 expect(screen.queryByText(/baseline unavailable/)).toBeNull();
});

it('process memory: scan unavailable and present-but-unmeasured PSS are separate',()=>{
 const {rerender}=render(<V2CollectorDetail stream="process_memory" detail={witness(cases71,'ui03/process-memory/process-memory-witness.json#3')}/>);
 expect(screen.getByText(/Process memory scan unavailable/)).toBeTruthy();
 rerender(<V2CollectorDetail stream="process_memory" detail={witness(cases71,'ui03/process-memory/process-memory-witness.json#4')}/>);
 expect(screen.getByText(/Measured task PSS: Not reported/)).toBeTruthy();
});

it('routing: a successful empty non-loopback link inventory is not query failure or absent detail',()=>{
 const route={routing_status:{status:'observed',total_interfaces:0,rows:[]},routing_status_uptime_s:1};
 const {rerender}=render(<V2CollectorDetail stream="routing" detail={{...route,link_errors:{status:'observed',total_interfaces:0,rows:[]},link_errors_uptime_s:1}}/>);
 expect(screen.getByText('No non-loopback link interfaces reported at capture.')).toBeTruthy();
 rerender(<V2CollectorDetail stream="routing" detail={{...route,link_errors:{status:'query_failed'},link_errors_uptime_s:1}}/>);
 expect(screen.getByText('Link error query failed; counters unavailable.')).toBeTruthy();
});

it('services: no procd service-state readback does not prove AdGuard or CAKE autorate package absent',()=>{
 const {rerender}=render(<V2CollectorDetail stream="services" detail={witness(cases71,'ui03/services-connectivity-positive/witness.json#1')}/>);
 expect(screen.getByText(/Service running-state flags were not reported/)).toBeTruthy();
 expect(screen.getByText(/AdGuard Home: Service and aggregate statistics not established/)).toBeTruthy();
 expect(screen.getByText(/CAKE autorate: Service and controller data not established/)).toBeTruthy();
 const negative=witness(cases71,'ui03/services-connectivity-positive/witness.json#2') as {services:Record<string,boolean|null>};
 rerender(<V2CollectorDetail stream="services" detail={negative}/>);
 expect(screen.getByText(/AdGuard Home: Service and aggregate statistics not established/)).toBeTruthy();
 // Explicit status false means observed inactive service, NOT package absent.
 rerender(<V2CollectorDetail stream="services" detail={{...negative,services:{...negative.services,adguardhome:false}}}/>);
 expect(screen.getByText(/AdGuard Home: Service reported inactive; installation not established/)).toBeTruthy();
});

it('filesystem: missing overlay and tmpfs gauges are individually unknown, not 0 KiB',()=>{
 const {rerender}=render(<V2CollectorDetail stream="filesystem" detail={{storage:{},source_uptime_s:1}}/>);
 expect(screen.getByText(/overlay: volume measurements not reported; reason unknown/)).toBeTruthy();
 expect(screen.getByText(/tmp: volume measurements not reported; reason unknown/)).toBeTruthy();
 rerender(<V2CollectorDetail stream="filesystem" detail={{storage:{tmp:{total_kb:1024,used_kb:0,available_kb:1024}},source_uptime_s:1}}/>);
 expect(screen.getByText(/overlay: volume measurements not reported; reason unknown/)).toBeTruthy();
 expect(screen.queryByText(/tmp: volume measurements not reported/)).toBeNull();
});

it('agent health: native-source counters and queue unknown cannot be inferred from old Alpha2 RAM snapshot',()=>{
 const native=(r70.agent_health as Health[])[0];
 expect(native.replay_equal).toBe(true);
 const data=native.detail as Record<string,unknown>;
 const {rerender}=render(<V2Coverage detail={{...data,queue_record_count:null,queue_oldest_age_ms:null}}/>);
 expect(screen.getByText(/Pending record count unknown/)).toBeTruthy();
 expect(screen.getByText(/Current backlog and delivery state cannot be inferred/)).toBeTruthy();
 rerender(<V2Coverage detail={data}/>);
 expect(screen.getByText(/0 queued records/)).toBeTruthy();
});

it('structural: a missing schedule stream is not disabled, and missing SQM config is not absent package',()=>{
 const {rerender}=render(<V2StructuralDetail kind="cadence" payload={{revision:1,streams:{cpu:{sample_ms:10000,publish_ms:60000,points:0}}}}/>);
 expect(screen.getByText(/Missing streams are not assumed active or disabled/)).toBeTruthy();
 rerender(<V2StructuralDetail kind="sqm_config" payload={{sqm_config:null,sqm_config_status:'unavailable'}}/>);
 expect(screen.getByText('SQM configuration unavailable (unavailable).')).toBeTruthy();
});
