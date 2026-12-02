// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,it,expect,vi} from 'vitest';
import {RuleEditor} from './V2Workspace';
import {ActionProvider} from './components/Actions';
import {ownerApi} from './lib/client';
vi.mock('./lib/client',()=>({db:null,configured:false,ownerApi:vi.fn()}));
afterEach(()=>{cleanup();vi.resetAllMocks();vi.useRealTimers();});
it('locks duplicate alert-rule saves and aborts an expired request without confirming success',async()=>{
 vi.useFakeTimers();
 let finish!:(value:unknown)=>void;
 const response=new Promise(resolve=>{finish=resolve;});
 vi.mocked(ownerApi).mockReturnValue(response);
 const saved=vi.fn();
 render(<ActionProvider><RuleEditor id="router-a" metric="cpu" onSaved={saved}/></ActionProvider>);
 const save=screen.getByRole('button',{name:'Save CPU rule'});
 fireEvent.click(save);fireEvent.click(save);
 await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
 expect(ownerApi).toHaveBeenCalledTimes(1);
 expect(screen.getByLabelText('Threshold')).toBeDisabled();
 const signal=vi.mocked(ownerApi).mock.calls[0][3]!;
 expect(signal.aborted).toBe(false);
 await act(async()=>{await vi.advanceTimersByTimeAsync(20001);});
 expect(signal.aborted).toBe(true);
 expect(screen.getByRole('alert').textContent).toContain('Could not confirm completion');
 await act(async()=>finish({ok:true}));
 expect(saved).not.toHaveBeenCalled();
});
it('refreshes only after confirmed alert-rule save',async()=>{
 vi.mocked(ownerApi).mockResolvedValue({ok:true});
 const saved=vi.fn();
 render(<ActionProvider><RuleEditor id="router-b" metric="cpu" onSaved={saved}/></ActionProvider>);
 fireEvent.click(screen.getByRole('button',{name:'Save CPU rule'}));
 await waitFor(()=>expect(saved).toHaveBeenCalledTimes(1));
 expect(ownerApi).toHaveBeenCalledWith('/api/v2/devices/router-b/alert-rule',expect.objectContaining({metric:'cpu'}),'PUT',expect.any(AbortSignal));
});
