// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,within} from '@testing-library/react';
import {overviewSchema} from '@nicx/shared/v2/overview';
import {EvidenceStatus} from './V2ProductHome';
vi.mock('../lib/client',()=>({db:null,configured:false,ownerApi:vi.fn()}));
afterEach(cleanup);
const at='2026-12-04T00:00:00Z';
function fixture(){return overviewSchema.parse({device_id:'10000000-0000-4000-8000-000000000001',observed_at:at,heartbeat_ms:60000,live:{structure_revision:'1',active_producer_key:'1',registered_at:at,last_active_receipt_at:at,summary:{connectivity:{revision:'1',producer_key:'1',source_ms:1000,effective_at:at,status:1,clock_quality:2,selective:{ipv4_reachable:true,ipv4_latency_ms:0},values:null}}},cadence:{revision:1,streams:{connectivity:{sample_ms:30000,publish_ms:60000,points:0}}},maintenance:{status:'delayed',last_run_at:at,gap_started_at:null,gap_detected_at:null}});}
it('preserves independent compact health states, direct destinations, and detailed evidence',()=>{
 const go=vi.fn(),o=fixture();
 const {rerender}=render(<EvidenceStatus overview={o} current go={go} compact/>);
 const region=within(screen.getByRole('region',{name:'Connection and reporting health'}));
 fireEvent.click(region.getByRole('button',{name:"Internet probe — Inspect probes"}));
 expect(go).toHaveBeenLastCalledWith({page:'Network',section:'internet'});
 fireEvent.click(region.getByRole('button',{name:"Router reporting — Check reporting"}));
 expect(go).toHaveBeenLastCalledWith({page:'Reporting'});
 expect(region.getByText('Maintenance delayed')).toBeTruthy();
 const probe=region.getByRole('button',{name:'Internet probe — Inspect probes'});
 expect(document.getElementById(probe.getAttribute('aria-describedby')!)?.textContent).toBe('IPv4 probe reached target');
 const details=region.getByText('Health evidence').closest('details')!;
 expect(details.open).toBe(false);
 details.open=true;fireEvent(details,new Event('toggle'));
 expect(region.getByText(/0 ms · Valid/)).toBeTruthy();
 expect(region.getAllByText(/Last upload:/).length).toBeGreaterThan(0);
 expect(region.getAllByText(/Last completion:/).length).toBeGreaterThan(0);
 rerender(<EvidenceStatus overview={o} current={false} go={go} compact/>);
 expect(details.open).toBe(true);
 expect(region.getByText('Last report: Maintenance delayed')).toBeTruthy();
 expect(region.getByText('Last report: IPv4 probe reached target')).toBeTruthy();
});
