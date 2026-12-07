import {useState} from 'react';
// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {Credentials,type LeaveState,type RegisterLeaveCheck} from './V2Management';

const {ownerApi}=vi.hoisted(()=>({ownerApi:vi.fn()}));
vi.mock('../lib/client',()=>({ownerApi,db:null}));
vi.mock('./EnvironmentGuidance',()=>({
 EnvironmentGuidance:()=>null,
 useEnvironmentVerification:()=>({credentialsBlocked:false}),
}));
vi.mock('./V2ClientNames',()=>({default:()=>null,V2RouterName:({device}:{device:string})=>{
 const [draft,setDraft]=useState('');
 return <label>Router rename draft fixture ({device})<input aria-label="Selected router draft" value={draft} onChange={event=>setDraft(event.target.value)}/></label>;
}}));

const id='10000000-0000-4000-8000-000000000001';
const enrollmentToken='nxe_'+'a'.repeat(64);
const enrollmentExpiry=new Date(Date.now()+600000).toISOString();
function mount(device=id){
 let check:(()=>LeaveState|null)|undefined;
 const registrations:(LeaveState|null)[]=[];
 const registerLeaveCheck:RegisterLeaveCheck=fn=>{check=fn;registrations.push(fn());return()=>{if(check===fn)check=undefined;};};
 const onLock=vi.fn(),onRefresh=vi.fn();
 render(<Credentials id={device} deviceName="Fixture router" section="connection" registerLeaveCheck={registerLeaveCheck} onLock={onLock} onRefresh={onRefresh} onRemoved={vi.fn()} onRenamed={vi.fn()}/>);
 return {check:()=>check?.(),registrations,onLock,onRefresh};
}
afterEach(()=>{cleanup();vi.resetAllMocks();vi.unstubAllGlobals();});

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
 ownerApi.mockResolvedValueOnce({revision:'9007199254740993',revoked:false})
  .mockRejectedValueOnce(new Error('Could not confirm completion. The connection was interrupted; refresh to check the result before trying again.'))
  .mockResolvedValueOnce({ok:true,revision:'9007199254740994'});
 const {check,onLock,onRefresh}=mount();
 fireEvent.click(screen.getByRole('button',{name:'Revoke device access'}));
 fireEvent.click(screen.getByRole('button',{name:'Confirm revoke'}));
 const retry=await screen.findByRole('button',{name:'Retry credential change'});
 await waitFor(()=>expect((retry as HTMLButtonElement).disabled).toBe(false));
 const retryPanel=screen.getByRole('region',{name:'Credential change status'});
 expect(within(retryPanel).getByRole('alert').textContent).toContain('The connection was interrupted. Check your connection before retrying here.');
 expect(within(retryPanel).getByRole('alert').textContent).not.toMatch(/refresh/i);
 expect(retryPanel.textContent).toContain('unconfirmed revocation attempt');
 expect(retryPanel.textContent).not.toContain('in-memory replacement');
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

it.each([
 ['missing revoked boolean',{revision:'1'}],
 ['nonboolean revoked',{revision:'1',revoked:'false'}],
 ['extra unexpected field',{revision:'1',revoked:false,private_metadata:'unexpected'}],
 ['bad overlong revision',{revision:'9'.repeat(20),revoked:false}],
 ['revision exceeds PostgreSQL bigint',{revision:'9223372036854775808',revoked:false}],
 ['null status',null],
] as const)('rejects unconfirmed credential status HTTP200 %s before revoke mutation',async(_label,reply)=>{
 ownerApi.mockResolvedValueOnce(reply).mockResolvedValueOnce({ok:true,revision:'2'});
 const {onRefresh}=mount();
 fireEvent.click(screen.getByRole('button',{name:'Revoke device access'}));
 const panel=screen.getByRole('region',{name:'Confirm revoke device credential'});
 fireEvent.click(within(panel).getByRole('button',{name:'Confirm revoke'}));
 expect((await within(panel).findByRole('alert')).textContent).toContain('Credential status was not verified');
 expect(ownerApi).toHaveBeenCalledTimes(1);
 expect(ownerApi).toHaveBeenCalledWith('/api/v2/devices/'+id+'/credential-status',undefined,'GET');
 expect(onRefresh).not.toHaveBeenCalled();
 expect(screen.queryByRole('button',{name:'Retry credential change'})).toBeNull();
});

it('accepts an exact revoked:true credential-status response for an explicit CAS revoke',async()=>{
 ownerApi.mockResolvedValueOnce({revision:'1',revoked:true}).mockResolvedValueOnce({ok:true,revision:'2'});
 const {onRefresh}=mount();
 fireEvent.click(screen.getByRole('button',{name:'Revoke device access'}));
 fireEvent.click(screen.getByRole('button',{name:'Confirm revoke'}));
 await waitFor(()=>expect(onRefresh).toHaveBeenCalledTimes(1));
 expect(ownerApi).toHaveBeenCalledTimes(2);
 expect(ownerApi.mock.calls[0]).toEqual(['/api/v2/devices/'+id+'/credential-status',undefined,'GET']);
 expect(ownerApi.mock.calls[1]).toEqual(['/api/v2/devices/'+id+'/revoke',{expected_revision:'1'}]);
 expect(screen.queryByLabelText('Replacement device token')).toBeNull();
});

it('does not begin successor mutation from incomplete credential status readback',async()=>{
 ownerApi.mockResolvedValueOnce({daily_used:1,daily_limit:64,lifetime_used:32768,lifetime_limit:32768,storage_status:'available',revoked:false,next_day_at:new Date(Date.now()+86400000).toISOString()})
  .mockResolvedValueOnce({revision:'1'});
 const {onRefresh}=mount();
 fireEvent.click(screen.getByRole('button',{name:'Check registration capacity'}));
 fireEvent.click(await screen.findByRole('button',{name:'Retire exhausted device and create successor'}));
 fireEvent.click(screen.getByRole('button',{name:'Confirm permanent retirement'}));
 expect((await screen.findByRole('alert')).textContent).toContain('Credential status was not verified');
 expect(screen.queryByText(/Successor created/)).toBeNull();
 expect(ownerApi).toHaveBeenCalledTimes(2);
 expect(ownerApi.mock.calls[1]).toEqual(['/api/v2/devices/'+id+'/credential-status',undefined,'GET']);
 expect(onRefresh).not.toHaveBeenCalled();
});

it('uses enrollment as primary only for an unbound first router and holds its in-memory code until hidden',async()=>{
 ownerApi.mockResolvedValueOnce({token:enrollmentToken,expires_at:enrollmentExpiry});
 const {check,onLock}=mount('');
 expect(screen.queryByRole('region',{name:'Existing device access'})).toBeNull();
 const name=screen.getByLabelText('New router name');
 const create=screen.getByRole('button',{name:'Create V2 enrollment code'});
 expect(create.classList.contains('primary')).toBe(true);
 fireEvent.change(name,{target:{value:'New fixture router'}});
 fireEvent.click(create);
 const secret=await screen.findByLabelText('Enrollment code');
 expect((secret as HTMLTextAreaElement).value).toBe(enrollmentToken);
 expect(document.activeElement).toBe(secret);
 expect(check()).toMatchObject({inFlight:false});
 expect(onLock).toHaveBeenLastCalledWith(true);
 fireEvent.click(screen.getByRole('button',{name:'Clear displayed credential'}));
 expect(screen.queryByLabelText('Enrollment code')).toBeNull();
 expect(document.activeElement).toBe(name);
 expect(check()).toBeNull();
});

it.each([
 ['null response',null],
 ['empty receipt',{}],
 ['array receipt',[]],
 ['unverified token',{token:'untrusted',expires_at:enrollmentExpiry}],
 ['wrong token prefix',{token:'nxd_'+'a'.repeat(64),expires_at:enrollmentExpiry}],
 ['wrong token length',{token:'nxe_'+'a'.repeat(63),expires_at:enrollmentExpiry}],
 ['uppercase token',{token:'nxe_'+'A'.repeat(64),expires_at:enrollmentExpiry}],
 ['missing expiry',{token:enrollmentToken}],
 ['unparseable expiry',{token:enrollmentToken,expires_at:'not-an-instant'}],
 ['invalid calendar day',{token:enrollmentToken,expires_at:'2026-02-30T18:00:00Z'}],
 ['invalid timezone offset',{token:enrollmentToken,expires_at:'2026-12-06T18:00:00+24:00'}],
 ['timezone missing',{token:enrollmentToken,expires_at:'2026-12-06T18:00:00'}],
 ['wrong expiry type',{token:enrollmentToken,expires_at:123}],
 ['unexpected private field',{token:enrollmentToken,expires_at:enrollmentExpiry,private_secret:'unexpected'}],
 ['already expired but well shaped',{token:enrollmentToken,expires_at:new Date(Date.now()-60000).toISOString()}],
] as const)('rejects malformed enrollment HTTP200 %s without revealing a credential or refreshing router state',async(_scenario,receipt)=>{
 ownerApi.mockResolvedValueOnce(receipt);
 const {onRefresh,check}=mount('');
 const form=screen.getByRole('region',{name:'New device enrollment'});
 fireEvent.change(within(form).getByLabelText('New router name'),{target:{value:'Fixture router'}});
 fireEvent.click(within(form).getByRole('button',{name:'Create V2 enrollment code'}));
 expect((await within(form).findByRole('alert')).textContent).toContain('was not verified against this browser clock');
 expect(screen.queryByLabelText('Enrollment code')).toBeNull();
 expect(screen.queryByRole('button',{name:'Copy'})).toBeNull();
 expect(onRefresh).not.toHaveBeenCalled();
 expect(check()).toBeNull();
 expect(ownerApi).toHaveBeenCalledTimes(1);
 expect(ownerApi).toHaveBeenCalledWith('/api/v2/enrollment',{name:'Fixture router'});
});
it('does not copy an expired one-use enrollment code or retain an earlier Copy success',async()=>{
 const started=Date.now(),expires_at=new Date(started+600000).toISOString();
 ownerApi.mockResolvedValueOnce({token:enrollmentToken,expires_at});
 const {onRefresh}=mount('');
 fireEvent.change(screen.getByLabelText('New router name'),{target:{value:'Fixture new router'}});
 fireEvent.click(screen.getByRole('button',{name:'Create V2 enrollment code'}));
 const field=await screen.findByLabelText('Enrollment code');
 const reveal=field.closest('.ui04-secret') as HTMLElement;
 const saved=Object.getOwnPropertyDescriptor(navigator,'clipboard');
 const writeText=vi.fn().mockResolvedValue(undefined);
 Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText}});
 const clock=vi.spyOn(Date,'now').mockReturnValue(started+10000);
 try{
  fireEvent.click(within(reveal).getByRole('button',{name:'Copy'}));
  await within(reveal).findByText('Credential copied.');
  expect(writeText).toHaveBeenCalledTimes(1);
  clock.mockReturnValue(started+660000);
  fireEvent.click(within(reveal).getByRole('button',{name:'Copy'}));
  expect((await within(reveal).findByRole('alert')).textContent).toMatch(/expiry has passed according to this browser clock/);
  expect(within(reveal).queryByText('Credential copied.')).toBeNull();
  expect(writeText).toHaveBeenCalledTimes(1);
  expect((field as HTMLTextAreaElement).value).toBe(enrollmentToken);
  expect(onRefresh).toHaveBeenCalledTimes(1);
  expect(ownerApi).toHaveBeenCalledTimes(1);
 }finally{
  clock.mockRestore();
  if(saved)Object.defineProperty(navigator,'clipboard',saved);else Reflect.deleteProperty(navigator,'clipboard');
 }
});

it('locates an enrollment failure next to the enrollment form',async()=>{
 ownerApi.mockRejectedValueOnce(new Error('Fixture enrollment unavailable'));
 mount();
 const region=screen.getByRole('region',{name:'New device enrollment'});
 fireEvent.change(within(region).getByLabelText('New router name'),{target:{value:'Fixture new router'}});
 fireEvent.click(within(region).getByRole('button',{name:'Create V2 enrollment code'}));
 expect((await within(region).findByRole('alert')).textContent).toContain('Fixture enrollment unavailable');
 expect(screen.queryByLabelText('Enrollment code')).toBeNull();
});

it('reports clipboard failure beside the revealed enrollment code without claiming success',async()=>{
 ownerApi.mockResolvedValueOnce({token:enrollmentToken,expires_at:enrollmentExpiry});
 const original=Object.getOwnPropertyDescriptor(navigator,'clipboard');
 const writeText=vi.fn().mockRejectedValueOnce(new Error('Clipboard write failed')).mockResolvedValueOnce(undefined);
 Object.defineProperty(navigator,'clipboard',{configurable:true,value:{writeText}});
 try{
  mount('');
  fireEvent.change(screen.getByLabelText('New router name'),{target:{value:'Fixture'}});
  fireEvent.click(screen.getByRole('button',{name:'Create V2 enrollment code'}));
  const field=await screen.findByLabelText('Enrollment code');
  const reveal=field.closest('.ui04-secret') as HTMLElement;
  fireEvent.click(within(reveal).getByRole('button',{name:'Copy'}));
  expect((await within(reveal).findByRole('alert')).textContent).toContain('Copy was blocked');
  expect(within(reveal).queryByText('Credential copied.')).toBeNull();
  fireEvent.click(within(reveal).getByRole('button',{name:'Copy'}));
  await within(reveal).findByText('Credential copied.');
  expect(within(reveal).queryByRole('alert')).toBeNull();
  expect(writeText).toHaveBeenCalledWith(enrollmentToken);
 }finally{
  if(original)Object.defineProperty(navigator,'clipboard',original);
  else Reflect.deleteProperty(navigator,'clipboard');
 }
});

it('notifies the workspace when an enrollment request settles without a pending credential',async()=>{
 let reject!:(error:Error)=>void;
 ownerApi.mockReturnValueOnce(new Promise((_,fail)=>{reject=fail;}));
 const {check,registrations}=mount('');
 fireEvent.change(screen.getByLabelText('New router name'),{target:{value:'Fixture'}});
 fireEvent.click(screen.getByRole('button',{name:'Create V2 enrollment code'}));
 expect(check()).toMatchObject({inFlight:true});
 expect(registrations.at(-1)).toMatchObject({inFlight:true});
 await act(async()=>reject(new Error('Fixture enrollment unavailable')));
 expect(check()).toBeNull();
 expect(registrations.at(-1)).toBeNull();
});

it.each([
 ['null result',null],
 ['bare retirement flag',{permanently_retired:true}],
 ['wrong scalar daily counter',{daily_used:'0'}],
 ['inconsistent daily limit',{daily_limit:65}],
 ['wrong storage state',{storage_status:'unknown'}],
 ['array-coerced storage state',{storage_status:['available']}],
 ['object-coerced storage state',{storage_status:{value:'available'}}],
 ['missing time',{next_day_at:undefined}],
 ['bad civil date',{next_day_at:'2026-02-30T18:00:00Z'}],
 ['wrong revoked type',{revoked:'true'}],
 ['fake successor UUID',{successor_id:'not-a-uuid'}],
 ['fake predecessor UUID',{predecessor_id:'not-a-uuid'}],
 ['invalid retired flag',{permanently_retired:false}],
 ['unexpected field',{secret:'not expected'}],
] as const)('rejects unverified registration capacity HTTP200 %s without locking the router',async(_label,override)=>{
 const status={daily_used:1,daily_limit:64,lifetime_used:3,lifetime_limit:32768,next_day_at:new Date(Date.now()+86400000).toISOString(),storage_status:'available',revoked:false};
 ownerApi.mockResolvedValueOnce(override===null?null:_label==='bare retirement flag'?override:{...status,...override});
 mount();
 fireEvent.click(screen.getByRole('button',{name:'Check registration capacity'}));
 expect((await screen.findByRole('alert')).textContent).toContain('Registration capacity response was not verified');
 expect(screen.queryByText('New registration capacity (snapshot)')).toBeNull();
 expect(screen.getByRole('button',{name:'Rotate device token'}).hasAttribute('disabled')).toBe(false);
 expect(ownerApi).toHaveBeenCalledTimes(1);
 expect(ownerApi).toHaveBeenLastCalledWith('/api/v2/devices/'+id+'/registration-status',undefined,'GET');
});

it('rejects impossible simultaneous live successor and erased successor retirement markers',async()=>{
 // SQL registration_status returns successor_id from device_successors but
 // retired_without_successor is only set when the link was deleted.
 ownerApi.mockResolvedValueOnce({daily_used:2,daily_limit:64,lifetime_used:7,lifetime_limit:32768,next_day_at:new Date(Date.now()+86400000).toISOString(),storage_status:'available',revoked:true,successor_id:'10000000-0000-4000-8000-000000000002',permanently_retired:true});
 mount();
 fireEvent.click(screen.getByRole('button',{name:'Check registration capacity'}));
 expect((await screen.findByRole('alert')).textContent).toContain('Registration capacity response was not verified');
 expect(screen.queryByText(/This device is permanently retired/)).toBeNull();
 expect(screen.queryByText('New registration capacity (snapshot)')).toBeNull();
 expect(ownerApi).toHaveBeenCalledTimes(1);
});

it('accepts a verified permanently retired marker with no linked successor',async()=>{
 ownerApi.mockResolvedValueOnce({daily_used:0,daily_limit:64,lifetime_used:7,lifetime_limit:32768,next_day_at:new Date(Date.now()+86400000).toISOString(),storage_status:'unavailable',revoked:true,successor_id:null,permanently_retired:true});
 mount();
 fireEvent.click(screen.getByRole('button',{name:'Check registration capacity'}));
 await screen.findByText('New registration capacity (snapshot)');
 expect(screen.getByText(/Its former successor was erased/)).toBeTruthy();
 expect(screen.queryByText(/Linked successor/)).toBeNull();
 expect(screen.getByRole('button',{name:'Rotate device token'}).hasAttribute('disabled')).toBe(true);
 expect(ownerApi).toHaveBeenCalledTimes(1);
});

it.each([
 ['linked successor without revoked credential',{successor_id:'10000000-0000-4000-8000-000000000002',revoked:false}],
 ['erased successor marker without revoked credential',{successor_id:null,permanently_retired:true,revoked:false}],
] as const)('rejects contradictory SQL retirement credential state %s without locking legitimate actions',async(_reason,flags)=>{
 ownerApi.mockResolvedValueOnce({daily_used:3,daily_limit:64,lifetime_used:55,lifetime_limit:32768,next_day_at:new Date(Date.now()+86400000).toISOString(),storage_status:'available',...flags});
 mount();
 fireEvent.click(screen.getByRole('button',{name:'Check registration capacity'}));
 expect((await screen.findByRole('alert')).textContent).toContain('Registration capacity response was not verified');
 expect(screen.queryByText('New registration capacity (snapshot)')).toBeNull();
 expect(screen.getByRole('button',{name:'Rotate device token'}).hasAttribute('disabled')).toBe(false);
 expect(screen.getByRole('button',{name:'Revoke device access'}).hasAttribute('disabled')).toBe(false);
 expect(ownerApi).toHaveBeenCalledTimes(1);
});

it('accepts an active successor device with a reported predecessor without false retirement',async()=>{
 ownerApi.mockResolvedValueOnce({daily_used:3,daily_limit:64,lifetime_used:55,lifetime_limit:32768,next_day_at:new Date(Date.now()+86400000).toISOString(),storage_status:'available',revoked:false,predecessor_id:'10000000-0000-4000-8000-000000000003'});
 mount();
 fireEvent.click(screen.getByRole('button',{name:'Check registration capacity'}));
 await screen.findByText('New registration capacity (snapshot)');
 expect(screen.getByText(/Previous device/)).toBeTruthy();
 expect(screen.getByRole('button',{name:'Rotate device token'}).hasAttribute('disabled')).toBe(false);
 expect(ownerApi).toHaveBeenCalledTimes(1);
});

it('retirement lock engages only after a fully validated owner registration response',async()=>{
 ownerApi.mockResolvedValueOnce({daily_used:2,daily_limit:64,lifetime_used:7,lifetime_limit:32768,next_day_at:new Date(Date.now()+86400000).toISOString(),storage_status:'available',revoked:true,successor_id:'10000000-0000-4000-8000-000000000002'});
 mount();
 fireEvent.click(screen.getByRole('button',{name:'Check registration capacity'}));
 await screen.findByText('New registration capacity (snapshot)');
 expect(screen.getByText(/This device is permanently retired. Linked successor/)).toBeTruthy();
 expect(screen.getByRole('button',{name:'Rotate device token'}).hasAttribute('disabled')).toBe(true);
 expect(ownerApi).toHaveBeenCalledTimes(1);
});

it('notifies the workspace when successor creation settles before a revision is obtained',async()=>{
 let reject!:(error:Error)=>void;
 ownerApi.mockResolvedValueOnce({daily_used:1,daily_limit:64,lifetime_used:32768,lifetime_limit:32768,storage_status:'available',revoked:false,next_day_at:'2026-12-06T00:00:00Z'})
  .mockReturnValueOnce(new Promise((_,fail)=>{reject=fail;}));
 const {check,registrations}=mount();
 fireEvent.click(screen.getByRole('button',{name:'Check registration capacity'}));
 fireEvent.click(await screen.findByRole('button',{name:'Retire exhausted device and create successor'}));
 fireEvent.click(screen.getByRole('button',{name:'Confirm permanent retirement'}));
 expect(check()).toMatchObject({inFlight:true});
 expect(registrations.at(-1)).toMatchObject({inFlight:true});
 await act(async()=>reject(new Error('Fixture revision unavailable')));
 expect(check()).toMatchObject({inFlight:false});
 expect(registrations.at(-1)).toMatchObject({inFlight:false});
 fireEvent.click(screen.getByRole('button',{name:'Cancel'}));
 expect(check()).toBeNull();
});

it('discards an unsaved router rename draft when the selected device changes, preserving its own identity',()=>{
 const other='10000000-0000-4000-8000-000000000002';
 const props={deviceName:'Fixture router A',section:'connection' as const,
  registerLeaveCheck:((fn:()=>LeaveState|null)=>()=>{void fn;}) as RegisterLeaveCheck,
  onLock:vi.fn(),onRefresh:vi.fn(),onRemoved:vi.fn(),onRenamed:vi.fn()};
 const view=render(<Credentials id={id} {...props}/>);
 const field=screen.getByRole('textbox',{name:'Selected router draft'}) as HTMLInputElement;
 fireEvent.change(field,{target:{value:'Unsaved A draft'}});
 expect(field.value).toBe('Unsaved A draft');
 expect(screen.getByText('Router rename draft fixture ('+id+')')).toBeTruthy();
 view.rerender(<Credentials id={other} {...props} deviceName="Fixture router B"/>);
 const switched=screen.getByRole('textbox',{name:'Selected router draft'}) as HTMLInputElement;
 expect(switched.value).toBe('');
 expect(screen.getByText('Router rename draft fixture ('+other+')')).toBeTruthy();
 expect(ownerApi).not.toHaveBeenCalled();
 view.rerender(<Credentials id={id} {...props}/>);
 expect((screen.getByRole('textbox',{name:'Selected router draft'}) as HTMLInputElement).value).toBe('');
});
