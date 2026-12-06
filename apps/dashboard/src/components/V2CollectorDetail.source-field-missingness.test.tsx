// @vitest-environment jsdom
import {afterEach,expect,it} from 'vitest';
import {cleanup,render,screen,within} from '@testing-library/react';
import sourceCases from '../test-fixtures/source-native-field-r70.json';
import {V2CollectorDetail} from './V2CollectorDetail';

// Deterministic privacy-reduced projections of original test-native C→SQL wire witness rows.
// SHA256s and source labels are embedded per case; no personal router or live client payload is used.
const fixtures=sourceCases.collector as unknown as Record<string,{label:string;source_sha256:string;replay_equal:boolean;item:{stream:string;status:string;detail:unknown}}>;
function original(rel:string,index:number){const c=fixtures[rel+'#'+index];expect(c).toBeDefined();expect(c.replay_equal).toBe(true);expect(c.source_sha256).toMatch(/^[a-f0-9]{64}$/);return {...c,sha:c.source_sha256};}
afterEach(cleanup);

it('connectivity: retains native-source measured DNS 3ms, IPv6 loss 100%, and received 0 (not missing)',()=>{
 const {item,sha}=original('ui03/services-connectivity-positive/witness.json',5);
 expect(sha).toMatch(/^[a-f0-9]{64}$/);
 render(<V2CollectorDetail stream={item.stream} detail={item.detail}/>);
 const p=within(screen.getByRole('table',{name:'Connectivity probes (not proof of internet availability)'}));
 const dns=within(p.getByRole('row',{name:/dns/}));
 expect(dns.getByText('3')).toBeTruthy();
 const v6=within(p.getByRole('row',{name:/ipv6/}));
 expect(v6.getByText('100')).toBeTruthy();
 const samples=within(screen.getByRole('table',{name:'Probe sample quality'}));
 expect(within(samples.getByRole('row',{name:/ipv6/})).getByText('0')).toBeTruthy();
 // The original native C gateway probe has available:false, not an absent
 // probe. The historical detail UI currently conflates these states; the
 // separate fail-closed regression for that production bug remains RED until
 // the detail component fix is integrated. Do not encode the false label
 // "Not reported" as a passing golden expectation.
 expect((item.detail as {connectivity:{gateway:{available:boolean}}}).connectivity.gateway.available).toBe(false);
});
it('connectivity: another native source correctly shows IPv6 received 1 and loss 50%, DNS 5ms',()=>{
 const {item}=original('ui03/services-connectivity-positive/witness.json',7);
 render(<V2CollectorDetail stream={item.stream} detail={item.detail}/>);
 const p=within(screen.getByRole('table',{name:'Connectivity probes (not proof of internet availability)'}));
 expect(within(p.getByRole('row',{name:/ipv6/})).getByText('50')).toBeTruthy();
 expect(within(p.getByRole('row',{name:/dns/})).getByText('5')).toBeTruthy();
 const samples=within(screen.getByRole('table',{name:'Probe sample quality'}));
 expect(within(samples.getByRole('row',{name:/ipv6/})).getByText('1')).toBeTruthy();
});
it('Wi-Fi: source with 24 sampled signals and 24 stations stays distinct from measured zero samples with one station',()=>{
 const source='ui03/wifi/wifi-witness.json';
 const first=original(source,8),second=original(source,10);
 const {rerender}=render(<V2CollectorDetail stream="wifi" detail={first.item.detail}/>);
 const radio=()=>within(screen.getByRole('table',{name:'Wireless interfaces'})).getByRole('row',{name:/phy0-ap0/});
 expect(within(radio()).getAllByText('24').length).toBeGreaterThanOrEqual(2);
 rerender(<V2CollectorDetail stream="wifi" detail={second.item.detail}/>);
 expect(within(radio()).getByText('0')).toBeTruthy();
 expect(within(radio()).getByText('1')).toBeTruthy();
 expect(screen.getByText(/Client list incomplete/)).toBeTruthy();
 expect(screen.queryByText(/No stations reported/)).toBeNull();
});
it('task CPU: unavailable baseline active 0 is not claimed as measured inactivity; observed active 9 and true observed inactive 0 distinguish',()=>{
 const file='ui03/process-cpu/process-cpu-witness.json';
 const {rerender}=render(<V2CollectorDetail stream="process_cpu" detail={original(file,0).item.detail}/>);
 expect(screen.getByText(/Task CPU baseline unavailable/)).toBeTruthy();
 expect(screen.getByText(/These counts do not establish how many tasks were active/)).toBeTruthy();
 rerender(<V2CollectorDetail stream="process_cpu" detail={original(file,1).item.detail}/>);
 expect(screen.getByText(/9 with positive measured CPU deltas; 8 ranked/)).toBeTruthy();
 rerender(<V2CollectorDetail stream="process_cpu" detail={original(file,2).item.detail}/>);
 expect(screen.getByText(/No positive CPU deltas among comparable tasks/)).toBeTruthy();
 expect(screen.queryByText(/Task CPU baseline unavailable/)).toBeNull();
});
it('CPU: retained C source renders nonzero I/O wait 10 and guest 8 with units, not as absent',()=>{
 const {item}=original('ui03/positive-optional/positive-optional-witness.json',0);
 render(<V2CollectorDetail stream={item.stream} detail={item.detail}/>);
 const t=within(screen.getByRole('table',{name:'Aggregate CPU time distribution (%)'}));
 expect(within(t.getByRole('row',{name:/iowait/})).getByText('10')).toBeTruthy();
 expect(within(t.getByRole('row',{name:'guest 8'})).getByText('8')).toBeTruthy();
 const scheduler=within(screen.getByRole('table',{name:'CPU scheduler counters (cumulative)'}));
 expect(within(scheduler.getByRole('row',{name:/softirq/})).getByText('0')).toBeTruthy();
});
it('memory: native free 0 is retained while unreported cached differs from reported cached 6',()=>{
 const positive=original('ui03/positive-optional/positive-optional-witness.json',1).item;
 const other=original('ui03/memory-partial/witness.json',0).item;
 const {rerender}=render(<V2CollectorDetail stream="memory" detail={other.detail}/>);
 const metrics=()=>within(screen.getByRole('table',{name:'Reported memory gauges (KiB)'}));
 expect(within(metrics().getByRole('row',{name:/Free/})).getByText('0')).toBeTruthy();
 expect(within(metrics().getByRole('row',{name:/Cached/})).getByText('Not reported')).toBeTruthy();
 rerender(<V2CollectorDetail stream="memory" detail={positive.detail}/>);
 expect(within(metrics().getByRole('row',{name:/Free/})).getByText('0')).toBeTruthy();
 expect(within(metrics().getByRole('row',{name:/Cached/})).getByText('6')).toBeTruthy();
});
it('traffic: native reported four immutable uplink counters are not the same as missing four sources',()=>{
 const file='ui03/uplink/uplink-witness.json';
 const unavailable=original(file,0).item,positive=original(file,1).item;
 const {rerender}=render(<V2CollectorDetail stream="traffic" detail={unavailable.detail}/>);
 expect(screen.getByText(/No measured interval available for uplink rates/)).toBeTruthy();
 const t=()=>within(screen.getByRole('table',{name:'Independent uplink interval bytes'}));
 expect(within(t().getByRole('row',{name:/uplink:111111/})).getAllByText('Not reported').length).toBeGreaterThanOrEqual(3);
 rerender(<V2CollectorDetail stream="traffic" detail={positive.detail}/>);
 expect(screen.getByText((_,node)=>node?.tagName==='P'&&node.textContent?.startsWith('Measured uplink interval: 10 seconds.')===true)).toBeTruthy();
 const row=within(t().getByRole('row',{name:/uplink:111111/}));
 expect(row.getByText('10')).toBeTruthy();
 expect(row.getByText('20')).toBeTruthy();
 expect(row.getByText('8 bps')).toBeTruthy();
 expect(row.getByText('16 bps')).toBeTruthy();
});
