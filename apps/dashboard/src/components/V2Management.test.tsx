// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {Credentials,type LeaveState,type RegisterLeaveCheck} from './V2Management';

const {ownerApi}=vi.hoisted(()=>({ownerApi:vi.fn()}));
vi.mock('../lib/client',()=>({ownerApi,db:null}));
vi.mock('./EnvironmentGuidance',()=>({
 EnvironmentGuidance:()=>null,
 useEnvironmentVerification:()=>({credentialsBlocked:false}),
}));
vi.mock('./V2ClientNames',()=>({default:()=>null,V2RouterName:()=>null}));

const id='10000000-0000-4000-8000-000000000001';
function mount(device=id){
 let check:(()=>LeaveState|null)|undefined;
 const registerLeaveCheck:RegisterLeaveCheck=fn=>{check=fn;return()=>{if(check===fn)check=undefined;};};
 const onLock=vi.fn(),onRefresh=vi.fn();
 render(<Credentials id={device} deviceName="Fixture router" section="connection" registerLeaveCheck={registerLeaveCheck} onLock={onLock} onRefresh={onRefresh} onRemoved={vi.fn()} onRenamed={vi.fn()}/>);
 return {check:()=>check?.(),onLock,onRefresh};
}
afterEach(()=>{cleanup();vi.resetAllMocks();});

it('separates recovery from new enrollment and restores focus without mutating credentials on cancel',()=>{
 const {onLock}=mount();
 const existing=screen.getByRole('region',{name:'Existing device access'});
 const enrollment=screen.getByRole('region',{name:'New device enrollment'});
 const trigger=within(existing).getByRole('button',{name:'Revoke device access'});
 expect(within(enrollment).getByRole('button',{name:'Create V2 enrollment code'}).classList.contains('primary')).toBe(false);
 fireEvent.click(trigger);
 const confirm=within(existing).getByRole('region',{name:'Confirm revoke device credential'});
 expect(document.activeElement).toBe(confirm);
 expect(onLock).toHaveBeenLastCalledWith(true);
 fireEvent.click(within(confirm).getByRole('button',{name:'Cancel'}));
 expect(document.activeElement).toBe(trigger);
 expect(onLock).toHaveBeenLastCalledWith(false);
 expect(ownerApi).not.toHaveBeenCalled();
});

it('retains exact unconfirmed revoke revision and leave protection until a retry confirms',async()=>{
 ownerApi.mockResolvedValueOnce({revision:'9007199254740993'})
  .mockRejectedValueOnce(new Error('Fixture connection interrupted'))
  .mockResolvedValueOnce({ok:true,revision:'9007199254740994'});
 const {check,onLock,onRefresh}=mount();
 fireEvent.click(screen.getByRole('button',{name:'Revoke device access'}));
 fireEvent.click(screen.getByRole('button',{name:'Confirm revoke'}));
 const retry=await screen.findByRole('button',{name:'Retry credential change'});
 await waitFor(()=>expect((retry as HTMLButtonElement).disabled).toBe(false));
 expect(check()).toMatchObject({inFlight:false});
 expect(onLock).toHaveBeenLastCalledWith(true);
 expect(ownerApi.mock.calls[1]).toEqual(['/api/v2/devices/'+id+'/revoke',{expected_revision:'9007199254740993'}]);
 fireEvent.click(retry);
 await waitFor(()=>expect(onRefresh).toHaveBeenCalledTimes(1));
 expect(ownerApi.mock.calls[2]).toEqual(ownerApi.mock.calls[1]);
 expect(ownerApi).toHaveBeenCalledTimes(3);
 expect(check()).toBeNull();
 expect(onLock).toHaveBeenLastCalledWith(false);
});

it('uses enrollment as primary only for an unbound first router and holds its in-memory code until hidden',async()=>{
 ownerApi.mockResolvedValueOnce({token:'fixture-only-code',expires_at:'2026-12-05T14:00:00Z'});
 const {check,onLock}=mount('');
 expect(screen.queryByRole('region',{name:'Existing device access'})).toBeNull();
 const name=screen.getByLabelText('New router name');
 const create=screen.getByRole('button',{name:'Create V2 enrollment code'});
 expect(create.classList.contains('primary')).toBe(true);
 fireEvent.change(name,{target:{value:'New fixture router'}});
 fireEvent.click(create);
 const secret=await screen.findByLabelText('Enrollment code');
 expect((secret as HTMLTextAreaElement).value).toBe('fixture-only-code');
 expect(document.activeElement).toBe(secret);
 expect(check()).toMatchObject({inFlight:false});
 expect(onLock).toHaveBeenLastCalledWith(true);
 fireEvent.click(screen.getByRole('button',{name:'Hide credential'}));
 expect(screen.queryByLabelText('Enrollment code')).toBeNull();
 expect(document.activeElement).toBe(name);
 expect(check()).toBeNull();
});
