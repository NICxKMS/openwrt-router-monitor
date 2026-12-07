// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {overviewSchema} from '@nicx/shared/v2/overview';
import V2ProductHome from './V2ProductHome';
const mock=vi.hoisted(()=>({read:vi.fn(),select:vi.fn()}));
vi.mock('../lib/client',()=>{
 const chain={select:(s:string)=>{mock.select(s);return chain;},eq:()=>chain,order:()=>chain,limit:()=>chain,abortSignal:()=>mock.read()};
 return {db:{schema:()=>({from:()=>chain})},configured:false,ownerApi:vi.fn().mockRejectedValue(Error('Synthetic billing unavailable'))};
});
afterEach(()=>{cleanup();vi.clearAllMocks();});
const at='2026-12-04T00:00:00Z';
function fixture(){return overviewSchema.parse({device_id:'10000000-0000-4000-8000-000000000001',observed_at:at,heartbeat_ms:60000,live:{structure_revision:'1',active_producer_key:'1',registered_at:at,last_active_receipt_at:at,summary:{connectivity:{revision:'1',producer_key:'1',source_ms:1000,effective_at:at,status:1,clock_quality:2,policy_revision:1,selective:{ipv4_reachable:true,ipv4_latency_ms:0},values:null}}},cadence:{revision:1,streams:{connectivity:{sample_ms:30000,publish_ms:60000,points:0}}},maintenance:{status:'delayed',last_run_at:at,gap_started_at:null,gap_detected_at:null}});}
const device='10000000-0000-4000-8000-000000000001';
const id='11111111-1111-4111-8111-111111111111';
const valid={device_id:device,id,metric:'oom',opened_at:'2024-02-29T05:30:00.123456+05:30',resolved_at:'2024-03-01T00:00:00.123456+00:00'};
const checks=[
 ['impossible opened day',{...valid,opened_at:'2026-02-30T12:00:00Z'}],
 ['timezone missing',{...valid,opened_at:'2026-12-04T12:00:00'}],
 ['nonexistent resolved day',{...valid,resolved_at:'2026-04-31T00:00:00Z'}],
 ['non-string resolved',{...valid,resolved_at:true}],
 ['reversed chronology',{...valid,opened_at:'2026-12-04T00:00:00Z',resolved_at:'2026-12-03T00:00:00Z'}],
 ['bad incident UUID',{...valid,id:'untrusted-id'}],
 ['unknown metric enum',{...valid,metric:'invented_event_type'}],
 ['wrong device ownership',{...valid,device_id:'20000000-0000-4000-8000-000000000001'}],
] as const;
for(const [label,row] of checks){
 it('refuses malformed Home incident preview '+label,async()=>{
  mock.read.mockResolvedValue({data:[row],error:null});
  const inspect=vi.fn();
  render(<V2ProductHome id={device} overview={fixture()} current manual={0} go={vi.fn()} incidentsLoaded onLoadIncidents={vi.fn()} onInspectIncident={inspect}/>);
  await screen.findByText(/Incident preview readback was not verified/);
  expect(screen.queryByRole('button',{name:'Inspect incident'})).toBeNull();
  expect(inspect).not.toHaveBeenCalled();
 });
}
it('refuses duplicated owner incident identifiers instead of rendering two clickable copies',async()=>{
 mock.read.mockResolvedValue({data:[valid,{...valid}],error:null});
 const inspect=vi.fn();
 render(<V2ProductHome id={device} overview={fixture()} current manual={0} go={vi.fn()} incidentsLoaded onLoadIncidents={vi.fn()} onInspectIncident={inspect}/>);
 await screen.findByText(/Incident preview readback was not verified/);
 expect(screen.queryByRole('button',{name:'Inspect incident'})).toBeNull();
 expect(inspect).not.toHaveBeenCalled();
});
it('accepts owner-verified valid leap-day offset with microseconds and preserves exact incident UUID',async()=>{
 mock.read.mockResolvedValue({data:[valid],error:null});
 const inspect=vi.fn();
 render(<V2ProductHome id={device} overview={fixture()} current manual={0} go={vi.fn()} incidentsLoaded onLoadIncidents={vi.fn()} onInspectIncident={inspect}/>);
 await screen.findByText('Kernel OOM report');
 expect(screen.getByText(/Closed · Opened/)).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Inspect incident'}));
 expect(inspect).toHaveBeenCalledWith(id);
 expect(mock.select).toHaveBeenCalledWith('device_id,id,metric,opened_at,resolved_at');
});

it('prevents stale Home Inspect navigation while the accepted owner incident read refreshes or fails, then restores it on verified recovery',async()=>{
 let release:(v:{data:typeof valid[]|null,error:{message:string}|null})=>void=()=>{};
 const pending=new Promise<{data:typeof valid[]|null,error:{message:string}|null}>(resolve=>{release=resolve;});
 mock.read.mockResolvedValueOnce({data:[valid],error:null}).mockReturnValueOnce(pending).mockResolvedValueOnce({data:[valid],error:null});
 const inspect=vi.fn(),o=fixture(),props={id:device,overview:o,current:true,go:vi.fn(),incidentsLoaded:true,onLoadIncidents:vi.fn(),onInspectIncident:inspect};
 const {rerender}=render(<V2ProductHome {...props} manual={0}/>);
 const inspectButton=await screen.findByRole('button',{name:'Inspect incident'});
 expect((inspectButton as HTMLButtonElement).disabled).toBe(false);
 rerender(<V2ProductHome {...props} manual={1}/>);
 await screen.findByText(/Refreshing recent incidents/);
 expect((inspectButton as HTMLButtonElement).disabled).toBe(true);
 fireEvent.click(inspectButton);expect(inspect).not.toHaveBeenCalled();
 release({data:null,error:{message:'Owner incident readback failed'}});
 await screen.findByText(/Could not refresh recent incidents/);
 expect((inspectButton as HTMLButtonElement).disabled).toBe(true);
 fireEvent.click(inspectButton);expect(inspect).not.toHaveBeenCalled();
 rerender(<V2ProductHome {...props} manual={2}/>);
 await waitFor(()=>expect((inspectButton as HTMLButtonElement).disabled).toBe(false));
 fireEvent.click(inspectButton);expect(inspect).toHaveBeenCalledTimes(1);expect(inspect).toHaveBeenCalledWith(id);
});
