// @vitest-environment jsdom
import {afterEach,it,expect} from 'vitest';
import {cleanup,render,screen,within} from '@testing-library/react';
import {V2CollectorDetail} from './V2CollectorDetail';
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
 expect(within(screen.getByRole('row',{name:/ipv4/})).getByText('Unreachable')).toBeTruthy();
 expect(within(screen.getByRole('row',{name:/dns/})).getByText('0')).toBeTruthy();
 expect(within(screen.getByRole('row',{name:/ipv6/})).getAllByText('Not reported')).toHaveLength(4);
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
