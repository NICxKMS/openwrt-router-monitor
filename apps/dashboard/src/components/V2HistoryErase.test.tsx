// @vitest-environment jsdom
import {afterEach,describe,it,expect,vi} from 'vitest';
import {render,screen,fireEvent,waitFor,cleanup,act,within} from '@testing-library/react';
import V2HistoryErase from './V2HistoryErase';
import {ActionProvider} from './Actions';
import {ownerApi} from '../lib/client';
vi.mock('../lib/client',()=>({ownerApi:vi.fn()}));
const id='10000000-0000-4000-8000-000000000001',challenge='10000000-0000-4000-8000-000000000003';
const intent=()=>({device_id:id,scope:'history',challenge,revision:'9007199254740993',expires_at:new Date(Date.now()+300000).toISOString()});
const reply={ok:true,device_id:id,scope:'history',retention_epoch:'9007199254740994'};
const btn=(name:string)=>screen.getByRole('button',{name}) as HTMLButtonElement;
function setup(){const onRefresh=vi.fn(),onLock=vi.fn();render(<ActionProvider><V2HistoryErase id={id} name="Fixture router" disabled={false} onRefresh={onRefresh} onLock={onLock}/></ActionProvider>);return {onRefresh,onLock};}
async function review(){fireEvent.click(btn('Review history deletion'));await screen.findByRole('region',{name:'Confirm history deletion'});}
function typeId(value=id){fireEvent.change(screen.getByLabelText('Type the full device ID to confirm history deletion'),{target:{value}});}
afterEach(()=>{cleanup();vi.useRealTimers();vi.resetAllMocks();});
describe('V2 history-only erase',()=>{
 it('requires exact device and scope; reports retained billing and refreshes after success',async()=>{
  vi.mocked(ownerApi).mockResolvedValueOnce(intent()).mockResolvedValueOnce(reply);
  const {onRefresh,onLock}=setup();await review();
  expect(screen.queryByText('History deletion confirmation prepared.')).toBeNull();
  expect(btn('Permanently delete telemetry history').disabled).toBe(true);
  typeId('wrong');expect(btn('Permanently delete telemetry history').disabled).toBe(true);
  typeId();fireEvent.click(btn('Permanently delete telemetry history'));
  await screen.findByText(/Exact billing, device access and alert records were retained/);
  expect(screen.queryByText('History deletion confirmed.')).toBeNull();
  expect(onRefresh).toHaveBeenCalledTimes(1);expect(onLock).toHaveBeenLastCalledWith(false);
  expect(ownerApi).toHaveBeenNthCalledWith(2,'/api/v2/devices/'+id+'/erase-history',{scope:'history',challenge,expected_revision:'9007199254740993',confirmation:id},'POST',expect.any(AbortSignal));
 });
 it('formats the expiry in the configured workspace timezone',async()=>{
  vi.mocked(ownerApi).mockResolvedValueOnce({...intent(),expires_at:'2027-01-01T00:00:00Z'});
  setup();await review();expect(screen.getByText(/Confirmation expires/).textContent).toMatch(/Confirmation expires.*05:30:00.*GMT\+5:30/);
 });
 it('does not report success on lost response; retries identical request',async()=>{
  vi.mocked(ownerApi).mockResolvedValueOnce(intent()).mockRejectedValueOnce(new Error('Lost response')).mockResolvedValueOnce(reply);
  const {onRefresh}=setup();await review();typeId();fireEvent.click(btn('Permanently delete telemetry history'));
  await screen.findByText(/Deletion is not confirmed/);expect(onRefresh).not.toHaveBeenCalled();
  fireEvent.click(btn('Retry history deletion confirmation'));
  await waitFor(()=>expect(onRefresh).toHaveBeenCalledTimes(1));
  expect(vi.mocked(ownerApi).mock.calls[1].slice(0,3)).toEqual(vi.mocked(ownerApi).mock.calls[2].slice(0,3));
  expect(vi.mocked(ownerApi).mock.calls[2][3]).toBeInstanceOf(AbortSignal);
 });
 it('locks duplicate preparation and aborts the deadline without accepting a late response',async()=>{
  vi.useFakeTimers();
  let signal:AbortSignal|undefined,finish:(value:unknown)=>void=()=>{};
  vi.mocked(ownerApi).mockImplementation((_p,_body,_method,s)=>{signal=s;return new Promise(resolve=>{finish=resolve;});});
  const {onLock}=setup();
  const reviewButton=btn('Review history deletion');
  await act(async()=>{fireEvent.click(reviewButton);fireEvent.click(reviewButton);});
  expect(ownerApi).toHaveBeenCalledTimes(1);expect(signal?.aborted).toBe(false);
  await act(async()=>{await vi.advanceTimersByTimeAsync(20001);});
  expect(signal?.aborted).toBe(true);expect(onLock).toHaveBeenLastCalledWith(false);
  expect(screen.queryByRole('region',{name:'Confirm history deletion'})).toBeNull();
  await act(async()=>{finish(intent());});
  expect(screen.queryByRole('region',{name:'Confirm history deletion'})).toBeNull();
 });
 it.each([
  ['invalid Gregorian day',{expires_at:'2099-02-30T07:00:00Z'}],
  ['timestamp without UTC offset',{expires_at:'2099-03-02T07:00:00'}],
  ['unverified extra private property',{extra_private_erase_data:'unexpected'}],
  ['invalid owner challenge UUID variant',{challenge:'10000000-0000-0000-0000-000000000003'}],
 ])('does not stage history erasure on malformed prepare HTTP200 %s',async(_label,change)=>{
  vi.mocked(ownerApi).mockResolvedValueOnce({...intent(),...change}).mockResolvedValueOnce(reply);
  const {onRefresh,onLock}=setup();
  fireEvent.click(btn('Review history deletion'));
  const warning=await within(screen.getByRole('region',{name:'Delete telemetry history only'})).findByRole('alert');
  expect(warning.textContent).toContain('History deletion preparation failed.');
  expect(screen.queryByRole('region',{name:'Confirm history deletion'})).toBeNull();
  expect(ownerApi).toHaveBeenCalledTimes(1);
  expect(onRefresh).not.toHaveBeenCalled();
  expect(onLock).toHaveBeenLastCalledWith(false);
 });

 it('does not claim history deletion success from unverified extra confirmation properties',async()=>{
  vi.mocked(ownerApi).mockResolvedValueOnce(intent()).mockResolvedValueOnce({...reply,unexpected_backend_property:'unexpected'});
  const {onRefresh}=setup();await review();typeId();fireEvent.click(btn('Permanently delete telemetry history'));
  const warning=await within(screen.getByRole('region',{name:'Delete telemetry history only'})).findByRole('alert');
  expect(warning.textContent).toContain('History deletion was not confirmed.');
  expect(onRefresh).not.toHaveBeenCalled();
  expect(btn('Retry history deletion confirmation')).toBeTruthy();
 });

 it('cancel never mutates and mismatched scope is refused',async()=>{
  vi.mocked(ownerApi).mockResolvedValueOnce(intent()).mockResolvedValueOnce({...intent(),scope:'device'});
  const {onRefresh,onLock}=setup();await review();fireEvent.click(btn('Cancel history deletion'));
  expect(ownerApi).toHaveBeenCalledTimes(1);expect(onLock).toHaveBeenLastCalledWith(false);
  fireEvent.click(btn('Review history deletion'));await within(screen.getByRole('region',{name:'Delete telemetry history only'})).findByText(/not received for this device/);
  expect(onRefresh).not.toHaveBeenCalled();
 });
});
