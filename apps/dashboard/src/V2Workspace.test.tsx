// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {act,cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,it,expect,vi} from 'vitest';
import {RuleEditor} from './components/V2Alerts';
import {ownerApi} from './lib/client';
vi.mock('./lib/client',()=>({db:null,configured:false,ownerApi:vi.fn()}));
afterEach(()=>{cleanup();vi.useRealTimers();vi.resetAllMocks();});
const existing={rule_id:'11111111-1111-4111-8111-111111111111',default_rule:true,metric:'cpu' as const,enabled:true,operator:'gt' as const,threshold:90,hysteresis:5,duration_s:60,max_gap_s:120,cooldown_s:0};
it('locks duplicate rule saves and never confirms an unsuccessful response',async()=>{
 let finish!:(value:any)=>void;
 vi.mocked(ownerApi).mockReturnValue(new Promise(resolve=>{finish=resolve;}));
 const saved=vi.fn(),close=vi.fn();
 render(<RuleEditor id="router-a" existing={existing} onSaved={saved} close={close}/>);
 const save=screen.getByRole('button',{name:'Save rule'});
 fireEvent.click(save);fireEvent.click(save);
 await waitFor(()=>expect(ownerApi).toHaveBeenCalledTimes(1));
 expect(screen.getByLabelText('Threshold (%)')).toBeDisabled();
 await act(async()=>finish({ok:false}));
 expect(close).not.toHaveBeenCalled();
 expect(screen.getByRole('alert')).toHaveTextContent('Rule save not confirmed');
});
it('closes only after a confirmed rule identity',async()=>{
 vi.mocked(ownerApi).mockResolvedValue({ok:true,rule_id:existing.rule_id});
 const saved=vi.fn(),close=vi.fn();
 render(<RuleEditor id="router-b" existing={existing} onSaved={saved} close={close}/>);
 fireEvent.click(screen.getByRole('button',{name:'Save rule'}));
 await waitFor(()=>expect(close).toHaveBeenCalledTimes(1));
 expect(saved).toHaveBeenCalledTimes(1);
 expect(ownerApi).toHaveBeenCalledWith('/api/v2/devices/router-b/alert-rule',expect.objectContaining({rule_id:existing.rule_id,metric:'cpu'}),'PUT',expect.any(AbortSignal));
});

it('aborts the expired rule save and retains its exact unconfirmed draft',async()=>{
 vi.useFakeTimers();
 let signal:AbortSignal|undefined;
 vi.mocked(ownerApi).mockImplementation((_path,_body,_method,s)=>{signal=s;return new Promise(()=>{});});
 const saved=vi.fn(),close=vi.fn(),unconfirmed=vi.fn();
 render(<RuleEditor id="router-timeout" existing={existing} onSaved={saved} close={close} onUnconfirmed={unconfirmed}/>);
 fireEvent.click(screen.getByRole('button',{name:'Save rule'}));
 await act(async()=>{await vi.advanceTimersByTimeAsync(20001);});
 expect(signal?.aborted).toBe(true);expect(close).not.toHaveBeenCalled();
 const {default_rule:_,...draft}=existing;
 expect(unconfirmed).toHaveBeenCalledWith(draft);
 expect(vi.mocked(ownerApi).mock.calls[0][1]).toEqual(draft);
 expect(screen.getByText(/Save not confirmed/)).toBeVisible();
});
