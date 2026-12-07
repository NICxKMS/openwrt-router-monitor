// @vitest-environment jsdom
import {afterEach,expect,it} from 'vitest';
import {cleanup,render,screen} from '@testing-library/react';
import {V2CollectorDetail} from './V2CollectorDetail';

afterEach(cleanup);
const checks=(firewall:string,adblock:string)=>({services:{},service_checks:{firewall,'adblock-fast':adblock},source_uptime_s:1});

it('humanizes observed firewall and service status failures without inventing a missing package',()=>{
 render(<V2CollectorDetail stream="services" detail={checks('nft_unavailable','procd_status_unavailable')} productMode/>);
 expect(screen.getByText('Firewall: Firewall table check unavailable. Adblock: Service status unavailable.')).toBeTruthy();
 expect(screen.getByText('AdGuard Home: Service and aggregate statistics not established.')).toBeTruthy();
 expect(screen.getByText('HTTPS DNS proxy: Service state not established.')).toBeTruthy();
 expect(screen.queryByText(/not installed/i)).toBeNull();
 expect(screen.queryByText(/nft_unavailable|procd_status_unavailable/)).toBeNull();
});

it('separates present, unknown and absent firewall checks from transitioning and failed services',()=>{
 const {rerender}=render(<V2CollectorDetail stream="services" detail={checks('nft_table_present','procd_status_transition')} productMode/>);
 expect(screen.getByText('Firewall: Firewall table present. Adblock: Service state transitioning.')).toBeTruthy();
 rerender(<V2CollectorDetail stream="services" detail={checks('nft_query_unknown','procd_status_failed')} productMode/>);
 expect(screen.getByText('Firewall: Firewall table status unknown. Adblock: Service reported failure.')).toBeTruthy();
 rerender(<V2CollectorDetail stream="services" detail={checks('nft_table_absent','procd_status_stopped')} productMode/>);
 expect(screen.getByText('Firewall: Firewall table not found. Adblock: Service reported stopped.')).toBeTruthy();
 expect(screen.queryByText(/not installed/i)).toBeNull();
});

it('preserves independent positive service checks even when the parent observation is unavailable',()=>{
 // Exact native shape: source ui05/services-known-firewall-unknown-procd.jsonl.
 // Overall unavailable is deliberately *not* passed to this detail renderer;
 // the parent status card owns it, while independently observed child checks
 // must remain visible rather than being inferred absent or zero.
 render(<V2CollectorDetail stream="services" productMode detail={{
  services:{},service_checks:{firewall:'nft_table_present','adblock-fast':'procd_status_success'},source_uptime_s:1,
 }}/>)
 expect(screen.getByText('Firewall: Firewall table present. Adblock: Service reported success.')).toBeTruthy();
 expect(screen.getByText('AdGuard Home: Service and aggregate statistics not established.')).toBeTruthy();
 expect(screen.getByText('HTTPS DNS proxy: Service state not established.')).toBeTruthy();
 expect(screen.queryByText(/not installed|nft_table_present|procd_status_success/i)).toBeNull();
});

it('preserves running service flags when optional AdGuard statistics are omitted by byte budget',()=>{
 render(<V2CollectorDetail stream="services" productMode detail={{
  services:{adguardhome:true,'adblock-fast':true,firewall:false},
  service_checks:{firewall:'nft_table_present','adblock-fast':'procd_status_success'},
  source_uptime_s:3,adguard_stats_omitted:'combined_byte_budget',
 }}/>)
 const table=screen.getByRole('table',{name:'Service checks'});
 expect(table.textContent).toContain('adguardhome');
 expect(table.textContent).toContain('adblock-fast');
 expect(screen.getByText('DNS statistics omitted by payload budget.')).toBeTruthy();
 expect(screen.queryByRole('table',{name:'Aggregate DNS statistics (requested one-hour window)'})).toBeNull();
 expect(screen.queryByText(/not installed/i)).toBeNull();
});

it('treats zero observed DNS queries as a known count but not a measured blocked ratio or latency',()=>{
 render(<V2CollectorDetail stream="services" productMode detail={{
  ...checks('nft_unavailable','procd_status_unavailable'),
  adguard_stats_uptime_s:10,adguard_stats:{status:'observed',queries:0,blocked_filtering:0,requested_window_s:3600},
 }}/>)
 const table=screen.getByRole('table',{name:'Aggregate DNS statistics (requested one-hour window)'});
 const rows=Array.from(table.querySelectorAll('tbody tr')).map(tr=>Array.from(tr.querySelectorAll('th,td')).map(c=>c.textContent?.trim()));
 expect(rows.slice(0,2)).toEqual([['Queries','0'],['Blocked','0']]);
 for(const row of rows.slice(2)){
  expect(row[1]).toMatch(/^(Not reported|Not applicable \(no queries\))$/);
  expect(row[1]).not.toBe('0');
 }
});
