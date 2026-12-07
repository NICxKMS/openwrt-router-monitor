// @vitest-environment jsdom
import {afterEach,expect,it} from 'vitest';
import {cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import {V2CollectorDetail} from './V2CollectorDetail';
import sourceCases from '../test-fixtures/source-native-field-r71.json';

// Original sealed native C test receipt/source cases, reduced to collector detail
// with SHA provenance. Never label any value as an installed router reading.
const cases=sourceCases.collector as Record<string,{label:string;source_sha256:string;replay_equal:boolean;item:{stream:string;status:string;detail:unknown}}>;
function source(path:string,index:number){
 const c=cases[path+'#'+index];expect(c).toBeDefined();expect(c.replay_equal).toBe(true);
 expect(c.source_sha256).toMatch(/^[a-f0-9]{64}$/);return c.item;
}
afterEach(cleanup);
it('native services true/false/unreported are distinct and the API query-log state remains independent',()=>{
 const path='ui03/services-connectivity-positive/witness.json';
 const {rerender}=render(<V2CollectorDetail stream="services" detail={source(path,1).detail}/>);
 expect(screen.getByText(/Service running-state flags were not reported/)).toBeTruthy();
 expect(screen.getByText(/Firewall: Firewall table status unknown/)).toBeTruthy();
 const table=()=>within(screen.getByRole('table',{name:'Service checks'}));
 expect(within(table().getByRole('row',{name:/dnsmasq/})).getByText('Not reported')).toBeTruthy();
 rerender(<V2CollectorDetail stream="services" detail={source(path,0).detail}/>);
 expect(within(table().getByRole('row',{name:/dnsmasq/})).getByText('Yes')).toBeTruthy();
 expect(within(table().getByRole('row',{name:/odhcpd/})).getByText('No')).toBeTruthy();
 expect(within(table().getByRole('row',{name:/sysntpd/})).getByText('Not reported')).toBeTruthy();
 expect(screen.getByRole('region',{name:'CAKE autorate optional logs'})).toBeTruthy();
});
it('native WireGuard unavailable handshake is not zero peers, but observed no peers is a known measured zero',()=>{
 const path='ui03/native-latest/witness.json';
 const {rerender}=render(<V2CollectorDetail stream="routing" detail={source(path,4).detail}/>);
 const row=()=>within(screen.getByRole('table',{name:'Uplink and tunnel state'})).getByRole('row',{name:/vpn/});
 expect(within(row()).getByText('unavailable')).toBeTruthy();
 expect(within(row()).getAllByText('Not reported').length).toBeGreaterThan(1);
 rerender(<V2CollectorDetail stream="routing" detail={source(path,6).detail}/>);
 expect(within(row()).getByText('2')).toBeTruthy();
 expect(within(row()).getAllByText('1').length).toBeGreaterThan(1);
 rerender(<V2CollectorDetail stream="routing" detail={source(path,7).detail}/>);
 expect(within(row()).getAllByText('0').length).toBeGreaterThanOrEqual(3);
 expect(screen.queryByText(/WireGuard: no interface reported/)).toBeNull();
});
it('native process PSS actual 20, unavailable scan, and large scanned set with PSS unknown remain non-interchangeable',()=>{
 const path='ui03/process-memory/process-memory-witness.json';
 const {rerender}=render(<V2CollectorDetail stream="process_memory" detail={source(path,0).detail}/>);
 expect(screen.getByText(/Measured task PSS: 20 KiB/)).toBeTruthy();
 expect(screen.getByText(/PSS measured for 1/)).toBeTruthy();
 rerender(<V2CollectorDetail stream="process_memory" detail={source(path,3).detail}/>);
 expect(screen.queryByText(/Measured task PSS: 20 KiB/)).toBeNull();
 expect(screen.getByText(/Process memory scan unavailable.*scan timed out or could not be completed/)).toBeTruthy();
 rerender(<V2CollectorDetail stream="process_memory" detail={source(path,4).detail}/>);
 expect(screen.getByText(/Measured task PSS: Not reported/)).toBeTruthy();
 expect(screen.getByText(/PSS measured for 0/)).toBeTruthy();
 expect(screen.getByText(/omitted PSS Not reported/)).toBeTruthy();
});
it('native SQM reports exact huge counters with unknown ECN, distinct from absent queue source',()=>{
 const path='ui03/qdisc-positive-cake/witness.json';
 const {rerender}=render(<V2CollectorDetail stream="sqm" detail={source(path,2).detail}/>);
 expect(screen.getByText(/Queue measurements unavailable/)).toBeTruthy();
 rerender(<V2CollectorDetail stream="sqm" detail={source(path,0).detail}/>);
 const table=screen.getByRole('table',{name:'Kernel queue disciplines'});
 expect(within(table).getAllByText('9007199254740993').length).toBeGreaterThan(0);
 expect(within(table).getByText('30,000,000')).toBeTruthy();
 expect(within(table).getAllByText('Not reported').length).toBeGreaterThan(0);
 rerender(<V2CollectorDetail stream="sqm" detail={source(path,0).detail} productMode={true}/>);
 expect(screen.getByText(/reported queue rate is not a throughput measurement/i)).toBeTruthy();
 const summary=within(screen.getByRole('table',{name:'Reported queue snapshot'}));
 expect(summary.getAllByText('30').length).toBeGreaterThan(0);
});
it('native CAKE no queues is not the same as unavailable source or reported nonempty tin bytes',()=>{
 const path='ui03/qdisc-positive-cake/witness.json';
 const {rerender}=render(<V2CollectorDetail stream="cake_tins" detail={source(path,4).detail}/>);
 expect(screen.getByText('No CAKE queues reported at capture.')).toBeTruthy();
 rerender(<V2CollectorDetail stream="cake_tins" detail={source(path,1).detail}/>);
 expect(screen.queryByText('No CAKE queues reported at capture.')).toBeNull();
 expect(screen.getByText(/1 of 1 queues reported/)).toBeTruthy();
 expect(screen.getByText('9007199254740993')).toBeTruthy();
});
it('native hardware unknown IRQ delta versus interval 5/10 is not inferred as zeros',()=>{
 const path='ui06-event-chain.nt6VHgyO/hardware-positive/witness.json';
 const {rerender}=render(<V2CollectorDetail stream="hardware" detail={source(path,0).detail}/>);
 expect(screen.getByText(/No comparable interrupt interval counts reported/)).toBeTruthy();
 fireEvent.click(screen.getByText('Exact interrupt interval rows'));
 const irq=()=>within(screen.getByRole('table',{name:'Network interrupt interval counts'}));
 expect(within(irq().getByRole('row',{name:/97 ce1/})).getAllByText('Not reported').length).toBeGreaterThanOrEqual(2);
 rerender(<V2CollectorDetail stream="hardware" detail={source(path,1).detail}/>);
 expect(screen.queryByText(/No comparable interrupt interval counts reported/)).toBeNull();
 expect(within(irq().getByRole('row',{name:/97 ce1/})).getByText('5')).toBeTruthy();
 expect(within(irq().getByRole('row',{name:/97 ce1/})).getByText('10')).toBeTruthy();
});
