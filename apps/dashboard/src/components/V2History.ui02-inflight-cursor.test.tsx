// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import V2History from './V2History';
const rpc=vi.hoisted(()=>vi.fn());
vi.mock('../lib/client',()=>({db:{schema:()=>({rpc})}}));
afterEach(()=>{cleanup();vi.resetAllMocks();});
const at='2026-12-01T09:15:00Z';
const page={
 revision:'10',retention_epoch:'2',reset_required:false,has_more:true,
 cursor:{at,producer:'1',seq:1},
 rows:[{producer_key:'1',seq:1,effective_at:at,status:1,values:{cpu_pct:0}}]
};
const view={page:'History' as const,stream:'cpu',tier:'raw' as const,range:{from:'2026-12-01T09:00:00Z',to:'2026-12-01T11:00:00Z'}};

it('disables retained Next records while another owner read is pending, and only re-enables on verified success',async()=>{
 rpc.mockImplementation(()=>({abortSignal:()=>Promise.resolve({data:page,error:null})}));
 render(<V2History id="fixture-device" initial={view}/>);
 const next=await screen.findByRole('button',{name:'Next records'});
 expect(next).toHaveProperty('disabled',false);
 expect(screen.getByText('0 %')).toBeTruthy(); // zero measured, not missing
 let finish!:(v:{data:typeof page|null;error:{message:string}|null})=>void;
 rpc.mockImplementation(()=>({abortSignal:()=>new Promise<{data:typeof page|null;error:{message:string}|null}>(resolve=>{finish=resolve;})}));
 fireEvent.click(screen.getByRole('button',{name:'Refresh this range'}));
 await waitFor(()=>expect(rpc).toHaveBeenCalledTimes(2));
 expect(screen.getByRole('button',{name:'Next records'})).toHaveProperty('disabled',true);
 fireEvent.click(screen.getByRole('button',{name:'Next records'}));
 expect(rpc).toHaveBeenCalledTimes(2);
 finish({data:page,error:null});
 await waitFor(()=>expect(screen.getByRole('button',{name:'Next records'})).toHaveProperty('disabled',false));
});

it('hides Next and all retained page actions after a malformed owner refresh response',async()=>{
 rpc.mockImplementation(()=>({abortSignal:()=>Promise.resolve({data:page,error:null})}));
 render(<V2History id="fixture-device" initial={view}/>);
 await screen.findByRole('button',{name:'Next records'});
 let finish!:(v:{data:null;error:{message:string}})=>void;
 rpc.mockImplementation(()=>({abortSignal:()=>new Promise(resolve=>{finish=resolve;})}));
 fireEvent.click(screen.getByRole('button',{name:'Refresh this range'}));
 await waitFor(()=>expect(rpc).toHaveBeenCalledTimes(2));
 finish({data:null,error:{message:'Source integrity mismatch'}});
 await screen.findByText('Source integrity mismatch');
 expect(screen.queryByRole('button',{name:'Next records'})).toBeNull();
 expect(screen.queryByRole('group',{name:'Export selected history page'})).toBeNull();
});
