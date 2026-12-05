// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,within,waitFor} from '@testing-library/react';
import V2LogSearch from './V2LogSearch';
const {rpc,download}=vi.hoisted(()=>({rpc:vi.fn(),download:vi.fn()}));
vi.mock('../lib/client',()=>({db:{schema:()=>({rpc})}}));
vi.mock('../lib/v2-export',()=>({downloadV2Export:download}));
afterEach(()=>{cleanup();vi.resetAllMocks();});
it('keeps the scanned and exported filter scope separate from unsubmitted edits',async()=>{
 const row={producer_key:'9007199254740993',seq:1,effective_at:'2026-12-05T00:00:00Z',clock_quality:2,status:0,event:{message:'fixture needle',service:'kernel',severity:5,count:1000000}};
 rpc.mockReturnValue({abortSignal:()=>Promise.resolve({data:{reset_required:false,revision:'9007199254740995',retention_epoch:'7',has_more:false,rows:[row]},error:null})});
 render(<V2LogSearch id="fixture" stream="logs" range={{from:'2026-12-04T00:00:00Z',to:'2026-12-06T00:00:00Z'}}/>);
 const message=screen.getByLabelText('Message contains');
 const submit=screen.getByRole('button',{name:'Search range'});
 await waitFor(()=>expect((submit as HTMLButtonElement).disabled).toBe(false));
 fireEvent.change(message,{target:{value:'needle'}});
 fireEvent.click(submit);
 await screen.findByText('fixture needle');
 const applied=screen.getByLabelText('Applied search filters');
 expect(within(applied).getByText('needle')).toBeTruthy();
 fireEvent.change(message,{target:{value:'other draft'}});
 expect(screen.getByText(/Results and exports below use the applied filters/)).toBeTruthy();
 expect(within(applied).getByText('needle')).toBeTruthy();
 expect(rpc).toHaveBeenCalledTimes(1);
 fireEvent.click(screen.getByRole('button',{name:'Export matches JSON'}));
 expect(download).toHaveBeenCalledWith(expect.objectContaining({metadata:expect.objectContaining({filter:{text:'needle',service:'',severity:''},revision:'9007199254740995',scanned:1,total_scanned:1})}),[row],'json');
});
