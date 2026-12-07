// @vitest-environment jsdom
import {afterEach,it,expect,vi} from 'vitest';
import {act,render,screen,fireEvent,waitFor,cleanup} from '@testing-library/react';
import {V2Diagnostics} from './V2Diagnostics';
import {ownerApi} from '../lib/client';
import {downloadV2Export} from '../lib/v2-export';
vi.mock('../lib/v2-export',()=>({downloadV2Export:vi.fn()}));
vi.mock('../lib/client',()=>({db:null,configured:false,ownerApi:vi.fn()}));
const device='00000000-0000-4000-8000-000000000001',id='00000000-0000-4000-8000-000000000099';
const path='/api/v2/devices/'+device+'/diagnostic-requests';
const job={id,kind:'system',expires_at:'2026-11-30T18:40:00Z'};
const completed={...job,created_at:'2026-11-30T18:30:00Z',status:'completed',completed_at:'2026-11-30T18:31:00Z',producer_key:'2',result_seq:4};
afterEach(()=>{cleanup();vi.resetAllMocks();});
it('loads only request metadata initially and fetches result on demand',async()=>{
 vi.mocked(ownerApi).mockImplementation(async url=>url===path?{requests:[completed]}:{result:{kind:'system',request_id:id,snapshot:{hardware:{irq_rows:[]},conntrack_events:null,hardware_uptime_s:42}}});
 render(<V2Diagnostics deviceId={device} refreshBucket={0}/>);
 const view=await screen.findByRole('button',{name:'Inspect retained result'});
 expect(screen.getByText(/Server receipt/)).toBeTruthy();
 expect(document.body.textContent).not.toContain('Finished 30');
 expect(vi.mocked(ownerApi).mock.calls.every(c=>c[0]===path)).toBe(true);
 fireEvent.click(view);
 await screen.findByText(/Selected retained result:/);
 expect(document.body.textContent).toContain('Server receipt');
 expect(document.body.textContent).not.toContain('Capture finished');
 const summary=await screen.findByText('Raw retained detail',{exact:true});
 expect(screen.queryByText(/"hardware_uptime_s": 42/)).toBeNull();
 expect(vi.mocked(ownerApi).mock.calls.some(c=>c[0]===path+'/'+id)).toBe(true);
 const beforeDisclosure=vi.mocked(ownerApi).mock.calls.length;
 fireEvent.click(summary);
 await screen.findByText(/"hardware_uptime_s": 42/);
 expect(vi.mocked(ownerApi).mock.calls).toHaveLength(beforeDisclosure);
});
it('labels failed native diagnostic timestamp as server receipt, not actual capture end',async()=>{
 const failed={...completed,status:'failed',failure_reason:'capture_unavailable'};
 vi.mocked(ownerApi).mockImplementation(async url=>url===path?{requests:[failed]}:{result:{kind:'system',request_id:id,snapshot:{status:'unavailable_or_oversize'}}});
 render(<V2Diagnostics deviceId={device} refreshBucket={0}/>);
 const inspect=await screen.findByRole('button',{name:'Inspect retained result'});
 expect(document.body.textContent).toContain('Server receipt');
 expect(document.body.textContent).toContain('Capture failed');
 fireEvent.click(inspect);
 await screen.findByText('Snapshot unavailable or exceeded the safe capture limit.');
 expect(document.body.textContent).toContain('Server receipt');
 expect(document.body.textContent).not.toContain('Capture finished');
 expect(document.body.textContent).not.toContain('Finished 30');
 expect(screen.queryByRole('table',{name:'Cumulative interrupt counts'})).toBeNull();
});
it('exports system diagnostic gauges and counters as mixed measurement evidence, never counter-only',async()=>{
 const snapshot={hardware:{irq_rows:[]},conntrack_events:null,hardware_uptime_s:42};
 vi.mocked(ownerApi).mockImplementation(async url=>url===path?{requests:[completed]}:{result:{kind:'system',request_id:id,snapshot}});
 render(<V2Diagnostics deviceId={device} refreshBucket={0}/>);
 fireEvent.click(await screen.findByRole('button',{name:'Inspect retained result'}));
 await screen.findByRole('button',{name:'Export selected snapshot JSON'});
 fireEvent.click(screen.getByRole('button',{name:'Export selected snapshot JSON'}));
 fireEvent.click(screen.getByRole('button',{name:'Export selected snapshot CSV'}));
 expect(downloadV2Export).toHaveBeenCalledTimes(2);
 for(const [scope,rows,format] of vi.mocked(downloadV2Export).mock.calls){
  expect(scope).toMatchObject({device,kind:'diagnostic-system',metadata:{request_id:id,completed_at:completed.completed_at,measurement_semantics:expect.stringContaining('point-in-time gauges')}});
  expect(scope.metadata).not.toHaveProperty('counter_semantics');
  expect(rows).toEqual([{kind:'system',request_id:id,snapshot}]);
  expect(['json','csv']).toContain(format);
 }
 expect(vi.mocked(ownerApi).mock.calls.filter(c=>c[0]===path+'/'+id)).toHaveLength(1);
});
it('keeps retained pending diagnostic request visible but does not cancel it after invalid owner HTTP200',async()=>{
 const waiting={...completed,status:'pending',completed_at:null,producer_key:null,result_seq:null,failure_reason:null};
 const calls:string[]=[];
 let read=0;
 vi.mocked(ownerApi).mockImplementation(async(url)=>{
  calls.push(url);
  if(url===path)return {requests:++read===1?[waiting]:read===2?[{...waiting,kind:'invalid-source-kind'}]:[waiting]};
  if(url===path+'/'+id+'/cancel')return {ok:true};
  throw Error('Unexpected request');
 });
 const {rerender}=render(<V2Diagnostics deviceId={device} refreshBucket={0}/>);
 const cancel=await screen.findByRole('button',{name:'Cancel request'});
 expect((cancel as HTMLButtonElement).disabled).toBe(false);
 rerender(<V2Diagnostics deviceId={device} refreshBucket={1}/>);
 await screen.findByText(/Invalid option|Invalid input|invalid-source-kind/);
 expect(screen.getByText('Showing the last successful results.')).toBeTruthy();
 expect(cancel).toBeTruthy();
 expect((cancel as HTMLButtonElement).disabled).toBe(true);
 fireEvent.click(cancel);
 expect(calls.filter(x=>x.endsWith('/cancel'))).toHaveLength(0);
 rerender(<V2Diagnostics deviceId={device} refreshBucket={2}/>);
 await waitFor(()=>expect((cancel as HTMLButtonElement).disabled).toBe(false));
 expect(screen.queryByText('Showing the last successful results.')).toBeNull();
 fireEvent.click(cancel);
 await waitFor(()=>expect(calls.filter(x=>x.endsWith('/cancel'))).toHaveLength(1));
});
it('disables cancelling a retained pending diagnostic job during unverified in-flight refresh',async()=>{
 const waiting={...completed,status:'pending',completed_at:null,producer_key:null,result_seq:null,failure_reason:null};
 let finish:(result:{requests:unknown[]})=>void=()=>{};
 let read=0;const calls:string[]=[];
 vi.mocked(ownerApi).mockImplementation((url)=>{
  calls.push(url);
  if(url===path)return ++read===1?Promise.resolve({requests:[waiting]}):new Promise(resolve=>{finish=resolve;});
  if(url===path+'/'+id+'/cancel')return Promise.resolve({ok:true});
  throw Error('Unexpected request');
 });
 const {rerender}=render(<V2Diagnostics deviceId={device} refreshBucket={0}/>);
 const cancel=await screen.findByRole('button',{name:'Cancel request'});
 expect((cancel as HTMLButtonElement).disabled).toBe(false);
 rerender(<V2Diagnostics deviceId={device} refreshBucket={1}/>);
 await screen.findByText(/Reading request status/);
 expect((cancel as HTMLButtonElement).disabled).toBe(true);
 fireEvent.click(cancel);
 expect(calls.filter(x=>x.endsWith('/cancel'))).toHaveLength(0);
 await act(async()=>finish({requests:[waiting]}));
 await waitFor(()=>expect((cancel as HTMLButtonElement).disabled).toBe(false));
 expect(calls.filter(x=>x.endsWith('/cancel'))).toHaveLength(0);
});
it.each([
 ['unexpected unprojected backend metadata',{ok:true,request_id:id,secret_auth:'not SQL projected'}],
 ['array result rather than object',[{ok:true}]],
])('refuses diagnostic cancellation receipt HTTP200 %s before treating the action as confirmed',async(_label,reply)=>{
 const waiting={...completed,status:'pending',completed_at:null,producer_key:null,result_seq:null,failure_reason:null};
 let cancels=0;
 vi.mocked(ownerApi).mockImplementation(async (url)=>{
  if(url===path)return {requests:[waiting]};
  if(url===path+'/'+id+'/cancel'){cancels++;return reply;}
  throw Error('unexpected endpoint');
 });
 render(<V2Diagnostics deviceId={device} refreshBucket={0}/>);
 const cancel=await screen.findByRole('button',{name:'Cancel request'});
 fireEvent.click(cancel);
 await screen.findByText('Cancellation was not confirmed. Refresh the request status before retrying.');
 expect(cancels).toBe(1);
 expect(screen.getByText(/Cancellation was not confirmed/)).toBeTruthy();
});
it('never treats an unconfirmed diagnostic cancellation as success, then retries only the same job',async()=>{
 const waiting={...completed,status:'pending',completed_at:null,producer_key:null,result_seq:null,failure_reason:null};
 const cancelPath=path+'/'+id+'/cancel';
 const cancelled:string[]=[];
 vi.mocked(ownerApi).mockImplementation(async (url,_body,method)=>{
  if(url===cancelPath){
   cancelled.push(url);
   if(cancelled.length===1)return {ok:false};
   if(cancelled.length===2)throw new Error('Cancellation response lost');
   return {ok:true};
  }
  expect(url).toBe(path);
  expect(method).toBe('GET');
  return {requests:[waiting]};
 });
 render(<V2Diagnostics deviceId={device} refreshBucket={0}/>);
 const cancel=await screen.findByRole('button',{name:'Cancel request'});
 fireEvent.click(cancel);
 await screen.findByText('Cancellation was not confirmed. Refresh the request status before retrying.');
 expect(cancelled).toEqual([cancelPath]);
 expect(document.body.textContent).toContain('Waiting for router');
 fireEvent.click(await screen.findByRole('button',{name:'Cancel request'}));
 await screen.findByText('Cancellation response lost');
 expect(cancelled).toEqual([cancelPath,cancelPath]);
 fireEvent.click(await screen.findByRole('button',{name:'Cancel request'}));
 await waitFor(()=>expect(cancelled).toHaveLength(3));
 expect(cancelled).toEqual([cancelPath,cancelPath,cancelPath]);
 await waitFor(()=>expect(screen.queryByText('Cancellation response lost')).toBeNull());
 expect(vi.mocked(ownerApi).mock.calls.filter(c=>c[2]==='POST')).toHaveLength(0);
});
it('retries the same request identity after an ambiguous failure',async()=>{
 const sent:unknown[]=[];
 vi.mocked(ownerApi).mockImplementation(async(url,body,method)=>{
  if(method==='POST'){
   sent.push(body);
   if(sent.length===1)throw new Error('network failure');
   return {...job,...body as object};
  }
  return {requests:[]};
 });
 render(<V2Diagnostics deviceId={device} refreshBucket={0}/>);
 const submit=await screen.findByRole('button',{name:'Request snapshot'});
 await waitFor(()=>expect((submit as HTMLButtonElement).disabled).toBe(false));
 fireEvent.click(submit);
 fireEvent.click(await screen.findByRole('button',{name:'Retry same request'}));
 await waitFor(()=>expect(sent.length).toBe(2));
 expect(sent[1]).toEqual(sent[0]);
});

it('opens installed inventory only on explicit result read and exports the whole validated reported snapshot',async()=>{
 const snapshot={status:'observed_partial',started_uptime_s:10,finished_uptime_s:11,rows:[{name:'apk-tools',version:'3.0.1-r1'},{name:'busybox',version:'1:1.37.0-r2'}],total_rows:3};
 vi.mocked(ownerApi).mockImplementation(async url=>url===path?{requests:[{...completed,kind:'packages'}]}:{result:{kind:'packages',request_id:id,snapshot}});
 render(<V2Diagnostics deviceId={device} refreshBucket={0}/>);
 const view=await screen.findByRole('button',{name:'Inspect retained result'});
 expect(vi.mocked(ownerApi).mock.calls.every(c=>c[0]===path)).toBe(true);
 fireEvent.click(view);
 await screen.findByText('2 reported of 3 installed packages.');
 const reads=vi.mocked(ownerApi).mock.calls.length;
 fireEvent.change(screen.getByLabelText('Search reported names or versions'),{target:{value:'busybox'}});
 expect(screen.queryByText('apk-tools')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Export selected snapshot JSON'}));
 expect(vi.mocked(ownerApi).mock.calls).toHaveLength(reads);
 expect(downloadV2Export).toHaveBeenCalledWith(expect.objectContaining({device,kind:'diagnostic-packages',metadata:expect.objectContaining({request_id:id,inventory_semantics:expect.any(String)})}),[{kind:'packages',request_id:id,snapshot}],'json');
});
it('rejects a malformed package snapshot rather than treating it as a complete inventory',async()=>{
 vi.mocked(ownerApi).mockImplementation(async url=>url===path?{requests:[{...completed,kind:'packages'}]}:{result:{kind:'packages',request_id:id,snapshot:{status:'observed',started_uptime_s:10,finished_uptime_s:11,rows:[{name:'apk-tools',version:'3.0.1-r1'}],total_rows:2}}});
 render(<V2Diagnostics deviceId={device} refreshBucket={0}/>);
 fireEvent.click(await screen.findByRole('button',{name:'Inspect retained result'}));
 await screen.findByText(/Invalid diagnostic snapshot/);
 expect(screen.queryByRole('region',{name:'Installed-package inventory'})).toBeNull();
 expect(screen.queryByRole('button',{name:'Export selected snapshot JSON'})).toBeNull();
});
it('requests the fixed package diagnostic explicitly and retries the identical job after a lost reply',async()=>{
 const sent:unknown[]=[];
 vi.mocked(ownerApi).mockImplementation(async(url,body,method)=>{
  if(method==='POST'){
   sent.push(body);if(sent.length===1)throw new Error('network failure');
   return {...job,...body as object};
  }
  return {requests:[]};
 });
 render(<V2Diagnostics deviceId={device} refreshBucket={0}/>);
 const submit=await screen.findByRole('button',{name:'Request snapshot'});
 await waitFor(()=>expect((submit as HTMLButtonElement).disabled).toBe(false));
 fireEvent.change(screen.getByLabelText('Snapshot type'),{target:{value:'packages'}});
 expect(screen.getByText(/existing local and V2 remote diagnostics consent/)).toBeTruthy();
 expect(sent).toHaveLength(0);
 fireEvent.click(submit);
 fireEvent.click(await screen.findByRole('button',{name:'Retry same request'}));
 await waitFor(()=>expect(sent).toHaveLength(2));
 expect(sent[0]).toMatchObject({kind:'packages'});
 expect(sent[1]).toEqual(sent[0]);
});

it('does not treat a different returned job identity as confirmation',async()=>{
 vi.mocked(ownerApi).mockImplementation(async(_url,body,method)=>method==='POST'?{...job,kind:(body as {kind:string}).kind}:{requests:[]});
 render(<V2Diagnostics deviceId={device} refreshBucket={0}/>);
 const submit=await screen.findByRole('button',{name:'Request snapshot'});
 await waitFor(()=>expect((submit as HTMLButtonElement).disabled).toBe(false));
 fireEvent.click(submit);
 await screen.findByText(/Request identity was not confirmed/);
 expect(screen.getByRole('button',{name:'Retry same request'})).toBeTruthy();
});

it('distinguishes PPE queue/buffer state gauges from cumulative hardware counters in display and export',async()=>{
 const sourceUnknown={status:'unavailable',rows:[]};
 const sources:Record<string,unknown>=Object.fromEntries(['bm','parse','port_rx','vlan_rx','l2_forward','cpu_code','vlan_tx','port_tx','qm'].map(k=>[k,sourceUnknown]));
 sources.bm={status:'observed_sparse',total_rows:1,rows:[{scope:'buffer',index:0,counters:{used:'5',react:'1'}}]};
 sources.qm={status:'observed_sparse',total_rows:1,rows:[{scope:'queue',index:0,counters:{tx:'0',pending:'7',drops:'2'}}]};
 const snapshot={started_uptime_s:10,finished_uptime_s:11,sources};
 vi.mocked(ownerApi).mockImplementation(async url=>url===path?{requests:[{...completed,kind:'ppe'}]}:{result:{kind:'ppe',request_id:id,snapshot}});
 render(<V2Diagnostics deviceId={device} refreshBucket={0}/>);
 fireEvent.click(await screen.findByRole('button',{name:'Inspect retained result'}));
 await screen.findByText(/Mixed hardware counters and bounded queue/);
 expect(screen.getByRole('table',{name:'qm reported counters'}).textContent).toContain('pending7');
 expect(screen.getByRole('table',{name:'bm reported counters'}).textContent).toContain('used5');
 fireEvent.click(screen.getByRole('button',{name:'Export selected snapshot JSON'}));
 expect(downloadV2Export).toHaveBeenCalledWith(expect.objectContaining({kind:'diagnostic-ppe',metadata:expect.objectContaining({measurement_semantics:expect.stringContaining('queue/buffer state gauges')})}),[{kind:'ppe',request_id:id,snapshot}],'json');
 expect((vi.mocked(downloadV2Export).mock.calls[0][0].metadata)).not.toHaveProperty('counter_semantics');
});
it('groups exact counter rows by the validated source tuple without merging their values',async()=>{
 const snapshot={started_uptime_s:10,finished_uptime_s:11,sources:{
  rx_ring_stats:{status:'observed_partial',total_rows:2,rows:[{scope:'rxfill',index:0,counters:{alloc_failed:'18446744073709551615',page_alloc_failed:'0'}},{scope:'rxfill',index:1,counters:{alloc_failed:'2'}}]},
  tx_ring_stats:{status:'unavailable',rows:[]},err_stats:{status:'unavailable',rows:[]}
 }};
 vi.mocked(ownerApi).mockImplementation(async url=>url===path?{requests:[{...completed,kind:'edma'}]}:{result:{kind:'edma',request_id:id,snapshot}});
 const {container}=render(<V2Diagnostics deviceId={device} refreshBucket={0}/>);
 fireEvent.click(await screen.findByRole('button',{name:'Inspect retained result'}));
 const table=await screen.findByRole('table',{name:'rx_ring_stats reported counters'});
 expect(table.querySelectorAll('tbody')).toHaveLength(2);
 expect(table.querySelectorAll('tbody tr')).toHaveLength(3);
 expect(table.textContent).toContain('18446744073709551615');
 expect(table.querySelector('tbody')?.textContent).toContain('0');
 expect(container.querySelectorAll('.ui04-counter-group')).toHaveLength(2);
 expect(screen.getAllByText('Source measurements unavailable; reason unknown.')).toHaveLength(2);
 expect(screen.getByText('Scroll sideways when needed to see all counter columns.')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Export selected snapshot JSON'}));
 expect(downloadV2Export).toHaveBeenLastCalledWith(expect.objectContaining({kind:'diagnostic-edma',metadata:expect.objectContaining({counter_semantics:expect.stringContaining('cumulative hardware counters')})}),expect.any(Array),'json');
 expect(screen.getByRole('region',{name:'rx_ring_stats counters scroll area'}).classList.contains('ui04-diagnostic-counter-scroll')).toBe(true);
 expect(screen.getByRole('region',{name:'rx_ring_stats counters scroll area'}).getAttribute('tabindex')).toBe('0');

});
