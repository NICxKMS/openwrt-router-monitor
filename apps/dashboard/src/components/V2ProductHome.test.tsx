// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,within,waitFor} from '@testing-library/react';
import {overviewSchema} from '@nicx/shared/v2/overview';
import V2ProductHome,{EvidenceStatus,VitalSummary} from './V2ProductHome';
const mock=vi.hoisted(()=>({read:vi.fn()}));
vi.mock('../lib/client',()=>{
 const chain={select:()=>chain,eq:()=>chain,order:()=>chain,limit:()=>chain,abortSignal:()=>mock.read()};
 return {db:{schema:()=>({from:()=>chain})},configured:false,ownerApi:vi.fn().mockRejectedValue(Error('Synthetic billing unavailable'))};
});
afterEach(cleanup);
const at='2026-12-04T00:00:00Z';
function fixture(){return overviewSchema.parse({device_id:'10000000-0000-4000-8000-000000000001',observed_at:at,heartbeat_ms:60000,live:{structure_revision:'1',active_producer_key:'1',registered_at:at,last_active_receipt_at:at,summary:{connectivity:{revision:'1',producer_key:'1',source_ms:1000,effective_at:at,status:1,clock_quality:2,policy_revision:1,selective:{ipv4_reachable:true,ipv4_latency_ms:0},values:null}}},cadence:{revision:1,streams:{connectivity:{sample_ms:30000,publish_ms:60000,points:0}}},maintenance:{status:'delayed',last_run_at:at,gap_started_at:null,gap_detected_at:null}});}
it('preserves independent compact health states, direct destinations, and detailed evidence',()=>{
 const go=vi.fn(),o=fixture();
 const {rerender}=render(<EvidenceStatus overview={o} current go={go} compact/>);
 const region=within(screen.getByRole('region',{name:'Connection and reporting health'}));
 fireEvent.click(region.getByRole('button',{name:/Internet probe.*IPv4 probe reached target.*Inspect probes/}));
 expect(go).toHaveBeenLastCalledWith({page:'Network',section:'internet'});
 fireEvent.click(region.getByRole('button',{name:/Router reporting.*Check reporting/}));
 expect(go).toHaveBeenLastCalledWith({page:'Reporting'});
 expect(region.getByText('Maintenance delayed')).toBeTruthy();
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


it('describes a missing live snapshot without asserting that the router is unregistered',()=>{
 const o={...fixture(),live:null};
 render(<V2ProductHome id={o.device_id} overview={o} current={false} manual={0} go={vi.fn()} incidentsLoaded={false} onLoadIncidents={vi.fn()} onInspectIncident={vi.fn()}/>);
 expect(screen.getByText('No accepted live snapshot')).toBeTruthy();
 expect(screen.queryByText(/first registration/)).toBeNull();
});
it('keeps incident load deliberate, restores a stable focus target, and opens the exact reported row',async()=>{
 mock.read.mockReset();
 const incident='11111111-1111-4111-8111-111111111111';
 mock.read.mockResolvedValue({data:[{device_id:'10000000-0000-4000-8000-000000000001',id:incident,metric:'billing_quota',opened_at:at,resolved_at:null}],error:null});
 const o=fixture(),onLoadIncidents=vi.fn(),onInspectIncident=vi.fn();
 const props={id:o.device_id,overview:o,current:true,manual:0,go:vi.fn(),onLoadIncidents,onInspectIncident};
 const {rerender}=render(<V2ProductHome {...props} incidentsLoaded={false}/>);
 expect(mock.read).not.toHaveBeenCalled();
 fireEvent.click(screen.getByRole('button',{name:'Load recent incidents'}));
 expect(onLoadIncidents).toHaveBeenCalledTimes(1);
 expect(document.activeElement).toBe(screen.getByRole('region',{name:'Recent activity'}));
 rerender(<V2ProductHome {...props} incidentsLoaded/>);
 await waitFor(()=>expect(screen.getByText('Billing quota reached')).toBeTruthy());
 expect(mock.read).toHaveBeenCalledTimes(1);
 expect(screen.getByText(/Incident billing period and policy not supplied/)).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Inspect incident'}));
 expect(onInspectIncident).toHaveBeenCalledWith(incident);
});

it('exposes complete exact measured byte tokens and duration in bounded named regions',()=>{
 const o=fixture();
 o.live!.summary.traffic={revision:'1',producer_key:'1',source_ms:61000,interval_start_ms:1000,effective_at:at,status:1,clock_quality:2,values:{rx_bytes_delta:'18446744073709551615',tx_bytes_delta:'0'}};
 render(<VitalSummary overview={o} area="network" current go={vi.fn()}/>);
 const rx=screen.getByRole('region',{name:'Download exact interval bytes'});
 const tx=screen.getByRole('region',{name:'Upload exact interval bytes'});
 expect(rx.tabIndex).toBe(0);
 expect(rx.textContent).toBe('18446744073709551615 B');
 expect(tx.textContent).toBe('0 B');
 expect(rx.querySelector('.ops-exact-byte-token')?.textContent).toBe('18446744073709551615 B');
 expect(screen.getAllByText('Over 60 s (exact interval)')).toHaveLength(2);
});

it('does not round unequal small managed-memory values to the same apparent amount',()=>{
 const o=fixture();
 function memory(available:number,total:number){
  o.live!.summary.memory={revision:'1',producer_key:'1',source_ms:61000,effective_at:at,status:1,clock_quality:2,values:{mem_available_kb:available,mem_total_kb:total}};
  return <VitalSummary overview={o} area="system" current go={vi.fn()}/>;
 }
 const {rerender}=render(memory(99,100));
 expect(screen.getByText('99 KiB')).toBeTruthy();
 expect(screen.getByText('of 100 KiB Linux-managed')).toBeTruthy();
 expect((screen.getByRole('progressbar',{name:'Available share of managed RAM'}) as HTMLProgressElement).value).toBe(99);
 rerender(memory(100,100));expect(screen.getByText('100 KiB',{exact:true})).toBeTruthy();
 rerender(memory(1023,1024));expect(screen.getByText('1,023 KiB')).toBeTruthy();expect(screen.getByText('of 1,024 KiB Linux-managed')).toBeTruthy();
 rerender(memory(0,100));expect(screen.getByText('0 KiB')).toBeTruthy();
 rerender(memory(144192,444272));expect(screen.getByText('140.81 MiB')).toBeTruthy();
 rerender(memory(101,100));expect(screen.getByText('Managed memory unavailable')).toBeTruthy();
});

it('makes a known disabled internet probe explicit without suggesting the router stopped reporting',()=>{
 const o=fixture();
 o.cadence={revision:2,streams:{cpu:{sample_ms:10000,publish_ms:60000,points:6}}};
 // An exact current-revision native cadence can prove this stream disabled.
 o.live!.summary.connectivity.policy_revision=2;
 const valid=overviewSchema.parse(o);
 const {rerender}=render(<EvidenceStatus overview={valid} current go={vi.fn()} compact/>);
 const health=within(screen.getByRole('region',{name:'Connection and reporting health'}));
 const probe=health.getByRole('button',{name:/Internet probe/});
 expect(probe.textContent).toMatch(/disabled/i);
 expect(probe.querySelector('strong')?.getAttribute('data-tone')).toBe('neutral');
 expect(health.getByText('Recent upload received')).toBeTruthy();
 const details=health.getByText('Health evidence').closest('details')!;
 details.open=true;fireEvent(details,new Event('toggle'));
 expect(details.textContent).toMatch(/IPv4 probe reached target/);
 expect(details.textContent).toMatch(/0 ms/);
 expect(details.textContent).toMatch(/Current reachability unconfirmed/);
 // A newer or older observed policy revision contradicts this cadence:
 // neither current disablement nor current probe success is established.
 o.live!.summary.connectivity.policy_revision=1;
 rerender(<EvidenceStatus overview={o} current go={vi.fn()} compact/>);
 expect(probe.textContent).not.toMatch(/disabled/i);
 expect(probe.querySelector('strong')?.getAttribute('data-tone')).toBe('neutral');
 expect(details.textContent).toMatch(/different policy revision/);
 o.live!.summary.connectivity.policy_revision=null;
 rerender(<EvidenceStatus overview={o} current go={vi.fn()} compact/>);
 expect(probe.textContent).not.toMatch(/disabled/i);
 expect(details.textContent).toMatch(/policy revision not reported/);
 expect(details.textContent).toMatch(/freshness threshold unknown/);
 o.live!.summary.connectivity.policy_revision=2;
 rerender(<EvidenceStatus overview={o} current={false} go={vi.fn()} compact/>);
 expect(probe.textContent).toMatch(/Last reported policy.*disabled/i);
 rerender(<EvidenceStatus overview={o} current go={vi.fn()}/>);
 expect(screen.getByText('Probe disabled by reported policy',{exact:true})).toBeTruthy();
 const unknown=overviewSchema.parse({...o,cadence:null});
 rerender(<EvidenceStatus overview={unknown} current go={vi.fn()} compact/>);
 expect(screen.getByRole('button',{name:/Internet probe/}).textContent).not.toMatch(/disabled/i);
 delete o.live!.summary.connectivity;
 rerender(<EvidenceStatus overview={overviewSchema.parse(o)} current go={vi.fn()} compact/>);
 expect(screen.getByRole('button',{name:/Internet probe/}).textContent).toMatch(/disabled/i);
});


it('does not badge an estimated source clock as a confirmed current CPU observation',()=>{
 const o=fixture(),go=vi.fn();
 o.cadence!.streams.cpu={sample_ms:10000,publish_ms:60000,points:0};
 o.live!.summary.cpu={revision:'2',producer_key:'1',source_ms:60000,policy_revision:1,
  effective_at:at,clock_quality:1,status:1,values:{cpu_pct:32.5}};
 const {rerender}=render(<VitalSummary overview={o} current go={go}/>);
 const row=screen.getByRole('button',{name:'View CPU history'}).closest('.product-vital')!;
 const badge=row.querySelector('.product-vital-provenance')!;
 expect(row.textContent).toContain('32.5'); // value was reported, timing was not certain
 expect(badge.getAttribute('data-current')).toBeNull();
 expect(badge.textContent).toMatch(/estimated observation time/i);
 o.live!.summary.cpu.clock_quality=2;
 rerender(<VitalSummary overview={o} current go={go}/>);
 expect(badge.getAttribute('data-current')).not.toBeNull();
 expect(badge.textContent).toMatch(/Reported 0s before snapshot/);
 o.live!.summary.cpu.clock_quality=0;
 rerender(<VitalSummary overview={o} current go={go}/>);
 expect(badge.getAttribute('data-current')).toBeNull();
 expect(badge.textContent).toMatch(/clock uncertain/i);
});
