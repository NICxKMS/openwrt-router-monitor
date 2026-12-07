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
const other='22222222-2222-4222-8222-222222222222';
const closed={...valid,id:other,metric:'cpu',opened_at:'2024-02-28T03:00:00.000000Z',resolved_at:'2024-03-01T00:00:00.000000Z'};
async function assertRejectsSortDrift(rows:unknown[]){
 mock.read.mockResolvedValue({data:rows,error:null});
 const inspect=vi.fn();
 render(<V2ProductHome id={device} overview={fixture()} current manual={0} go={vi.fn()} incidentsLoaded onLoadIncidents={vi.fn()} onInspectIncident={inspect}/>);
 await screen.findByText(/Incident preview readback was not verified/);
 expect(screen.queryByRole('button',{name:'Inspect incident'})).toBeNull();
 expect(inspect).not.toHaveBeenCalled();
}
it('rejects valid but reversed closed-before-open source despite Home open-first label',async()=>{
 await assertRejectsSortDrift([closed,valid]);
});
it('rejects valid but reversed opened_at source order among two open incidents',async()=>{
 await assertRejectsSortDrift([{...valid,opened_at:'2024-02-28T00:00:00Z',resolved_at:null},{...valid,id:other,opened_at:'2024-02-29T00:00:00Z',resolved_at:null}]);
});
it('rejects valid but reversed same-time UUID source order',async()=>{
 await assertRejectsSortDrift([{...valid,id:other,opened_at:'2024-02-29T00:00:00Z',resolved_at:null},{...valid,id,opened_at:'2024-02-29T00:00:00Z',resolved_at:null}]);
});
it('rejects resolved-before-opened microsecond instant even if Date.parse millisecond is equal',async()=>{
 await assertRejectsSortDrift([{...valid,opened_at:'2024-02-29T05:30:00.123456+05:30',resolved_at:'2024-02-29T00:00:00.123455Z'}]);
});
it('rejects forged sub-microsecond precision source not produced by PostgreSQL',async()=>{
 await assertRejectsSortDrift([{...valid,opened_at:'2024-02-29T00:00:00.123456789Z'}]);
});
it('rejects valid but reversed source microsecond time within one JavaScript millisecond',async()=>{
 await assertRejectsSortDrift([{...valid,opened_at:'2024-02-29T05:30:00.123451Z',resolved_at:null},{...valid,id:other,opened_at:'2024-02-29T05:30:00.123459Z',resolved_at:null}]);
});


it('accepts actual owner SQL ordering with open-first, closed-desc, opened-desc and microseconds preserved across offsets',async()=>{
 const rows=[
  {...valid,id:'11111111-1111-4111-8111-111111111111',opened_at:'2024-02-29T00:00:00.123459Z',resolved_at:null},
  {...valid,id:'22222222-2222-4222-8222-222222222222',opened_at:'2024-02-29T05:30:00.123458+05:30',resolved_at:null},
  {...valid,id:'33333333-3333-4333-8333-333333333333',opened_at:'2024-02-27T00:00:00Z',resolved_at:'2024-03-01T00:00:00.123459Z'},
  {...valid,id:'44444444-4444-4444-8444-444444444444',opened_at:'2024-02-28T00:00:00Z',resolved_at:'2024-03-01T00:00:00.123458Z'},
  {...valid,id:'55555555-5555-4555-8555-555555555555',opened_at:'2024-02-28T00:00:00Z',resolved_at:'2024-03-01T00:00:00.123458Z'},
 ];
 mock.read.mockResolvedValue({data:rows,error:null});
 const inspect=vi.fn();
 render(<V2ProductHome id={device} overview={fixture()} current manual={0} go={vi.fn()} incidentsLoaded onLoadIncidents={vi.fn()} onInspectIncident={inspect}/>);
 await screen.findAllByRole('button',{name:'Inspect incident'});
 const spans=screen.getAllByText(/Opened /);
 expect(spans).toHaveLength(5);
 expect(screen.queryByText(/Incident preview readback was not verified/)).toBeNull();
 fireEvent.click(screen.getAllByRole('button',{name:'Inspect incident'})[4]);
 expect(inspect).toHaveBeenCalledWith('55555555-5555-4555-8555-555555555555');
});
