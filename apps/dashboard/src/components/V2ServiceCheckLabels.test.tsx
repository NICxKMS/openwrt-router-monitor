// @vitest-environment jsdom
import {afterEach,expect,it} from 'vitest';
import {cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import {V2CollectorDetail} from './V2CollectorDetail';
afterEach(cleanup);

it.each([
 ['nft_unavailable','procd_status_unavailable','Firewall table check unavailable','Service status unavailable',null,null],
 ['nft_table_present','procd_status_success','Firewall table present','Service reported success',true,true],
 ['nft_query_unknown','procd_status_stopped','Firewall table status unknown','Service reported stopped',null,false],
 ['nft_table_absent','procd_status_failed','Firewall table not found','Service reported failure',false,false],
 ['nft_table_present','procd_status_transition','Firewall table present','Service state transitioning',true,null]
] as const)('explains %s and %s without inferring installation or health',(firewall,adblock,firewallLabel,adblockLabel,firewallActive,adblockActive)=>{
 const detail={services:{firewall:firewallActive,'adblock-fast':adblockActive},service_checks:{firewall,'adblock-fast':adblock},source_uptime_s:1};
 const {rerender}=render(<V2CollectorDetail stream="services" detail={detail}/>);
 for(const productMode of [false,true]){
  rerender(<V2CollectorDetail stream="services" detail={detail} productMode={productMode}/>);
  expect(screen.getByText('Firewall: '+firewallLabel+'. Adblock: '+adblockLabel+'.')).toBeTruthy();
  expect(screen.queryByText(new RegExp(firewall+'|'+adblock))).toBeNull();
  expect(screen.queryByText(/not installed|firewall healthy/i)).toBeNull();
  const table=within(screen.getByRole('table',{name:'Service checks'}));
  expect(within(table.getByRole('row',{name:/^firewall /})).getByText(firewallActive===null?'Not reported':firewallActive?'Yes':'No')).toBeTruthy();
  expect(within(table.getByRole('row',{name:/^adblock-fast /})).getByText(adblockActive===null?'Not reported':adblockActive?'Yes':'No')).toBeTruthy();
 }
 const raw=screen.getByText('Raw retained detail',{exact:true}).closest('details')!;
 raw.open=true;fireEvent(raw,new Event('toggle'));
 expect(screen.getByRole('region',{name:'Raw retained detail scroll area'}).textContent).toContain(JSON.stringify(firewall));
 expect(screen.getByRole('region',{name:'Raw retained detail scroll area'}).textContent).toContain(JSON.stringify(adblock));
});
