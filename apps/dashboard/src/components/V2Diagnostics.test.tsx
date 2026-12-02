// @vitest-environment jsdom
import {afterEach,it,expect,vi} from 'vitest';
import {render,screen,fireEvent,waitFor,cleanup} from '@testing-library/react';
import {V2Diagnostics} from './V2Diagnostics';
import {ownerApi} from '../lib/client';
vi.mock('../lib/client',()=>({db:null,configured:false,ownerApi:vi.fn()}));
const device='00000000-0000-4000-8000-000000000001',id='00000000-0000-4000-8000-000000000099';
const path='/api/v2/devices/'+device+'/diagnostic-requests';
const job={id,kind:'system',expires_at:'2026-11-30T18:40:00Z'};
const completed={...job,created_at:'2026-11-30T18:30:00Z',status:'completed',completed_at:'2026-11-30T18:31:00Z',producer_key:'2',result_seq:4};
afterEach(()=>{cleanup();vi.resetAllMocks();});
it('loads only request metadata initially and fetches result on demand',async()=>{
 vi.mocked(ownerApi).mockImplementation(async url=>url===path?{requests:[completed]}:{result:{kind:'system',request_id:id,snapshot:{hardware:{irq_rows:[]},conntrack_events:null,hardware_uptime_s:42}}});
 render(<V2Diagnostics deviceId={device} refreshBucket={0}/>);
 const view=await screen.findByRole('button',{name:'View result'});
 expect(vi.mocked(ownerApi).mock.calls.every(c=>c[0]===path)).toBe(true);
 fireEvent.click(view);
 await screen.findByText(/"hardware_uptime_s": 42/);
 expect(vi.mocked(ownerApi).mock.calls.some(c=>c[0]===path+'/'+id)).toBe(true);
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
