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
