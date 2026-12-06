// @vitest-environment jsdom
import {afterEach,describe,it,expect,vi} from 'vitest';
import {render,screen,fireEvent,waitFor,cleanup} from '@testing-library/react';
import V2DeviceErase from './V2DeviceErase';
import {ownerApi} from '../lib/client';
const lookup=vi.hoisted(()=>vi.fn());
vi.mock('../lib/client',()=>({ownerApi:vi.fn(),db:{schema:()=>({from:()=>({select:()=>({eq:()=>({maybeSingle:lookup})})})})}}));
const id='10000000-0000-4000-8000-000000000001',challenge='10000000-0000-4000-8000-000000000003';
const intent=()=>({device_id:id,challenge,revision:'9007199254740993',expires_at:new Date(Date.now()+300000).toISOString()});
const btn=(name:string)=>screen.getByRole('button',{name}) as HTMLButtonElement;
function setup(){const onRemoved=vi.fn(),onLock=vi.fn();render(<V2DeviceErase id={id} name="Fixture router" disabled={false} onRemoved={onRemoved} onLock={onLock}/>);return {onRemoved,onLock};}
async function review(){fireEvent.click(btn('Review router deletion'));await screen.findByRole('region',{name:'Confirm router deletion'});}
function typeId(value=id){fireEvent.change(screen.getByLabelText('Type the full device ID to confirm'),{target:{value}});}
afterEach(()=>{cleanup();vi.resetAllMocks();});
describe('V2 owner erase controls',()=>{
 it('requires typing exact identity and a separately verified commit',async()=>{
  vi.mocked(ownerApi).mockResolvedValueOnce(intent()).mockResolvedValueOnce({ok:true,device_id:id});
  const {onRemoved}=setup();await review();
  expect(btn('Permanently delete selected router').disabled).toBe(true);
  typeId('wrong');expect(btn('Permanently delete selected router').disabled).toBe(true);
  typeId();fireEvent.click(btn('Permanently delete selected router'));
  await waitFor(()=>expect(onRemoved).toHaveBeenCalledWith(expect.stringContaining('were deleted')));
  expect(ownerApi).toHaveBeenNthCalledWith(2,'/api/v2/devices/'+id+'/erase',{challenge,expected_revision:'9007199254740993',confirmation:id});
 });
 it('never reports a lost response as confirmed; reconciles owner inventory',async()=>{
  vi.mocked(ownerApi).mockResolvedValueOnce(intent()).mockRejectedValueOnce(new Error('Connection interrupted'));
  lookup.mockResolvedValueOnce({data:null,error:null});
  const {onRemoved}=setup();await review();typeId();fireEvent.click(btn('Permanently delete selected router'));
  await screen.findByText(/Deletion is not confirmed/);
  expect(onRemoved).not.toHaveBeenCalled();
  expect(btn('Permanently delete selected router').disabled).toBe(true);
  fireEvent.click(btn('Check current router inventory'));
  await waitFor(()=>expect(onRemoved).toHaveBeenCalledWith(expect.stringContaining('previous erase response was not confirmed')));
 });
 it.each([null, false, 'ok', [], {ok:true}, {ok:true,device_id:challenge}])('keeps an unverified erase response uncertain: %j',async(value)=>{
  vi.mocked(ownerApi).mockResolvedValueOnce(intent()).mockResolvedValueOnce(value);
  const {onRemoved,onLock}=setup();await review();typeId();fireEvent.click(btn('Permanently delete selected router'));
  await screen.findByText('The selected device erase was not confirmed.');
  expect(onRemoved).not.toHaveBeenCalled();expect(onLock).toHaveBeenLastCalledWith(true);
  expect(btn('Permanently delete selected router').disabled).toBe(true);
  expect(btn('Check current router inventory').disabled).toBe(false);
 });
 it('retries only the same prepared request after a still-present inventory read',async()=>{
  vi.mocked(ownerApi).mockResolvedValueOnce(intent()).mockRejectedValueOnce(new Error('Connection interrupted')).mockResolvedValueOnce({ok:true,device_id:id});
  lookup.mockResolvedValueOnce({data:{id},error:null});
  const {onRemoved}=setup();await review();typeId();fireEvent.click(btn('Permanently delete selected router'));
  await screen.findByText(/Deletion is not confirmed/);
  fireEvent.click(btn('Check current router inventory'));
  await screen.findByText(/still in your inventory/);
  fireEvent.click(btn('Permanently delete selected router'));
  await waitFor(()=>expect(onRemoved).toHaveBeenCalledTimes(1));
  expect(vi.mocked(ownerApi).mock.calls[1]).toEqual(vi.mocked(ownerApi).mock.calls[2]);
 });
 it.each([
  ['invalid Gregorian day',{expires_at:'2099-02-30T07:00:00Z'}],
  ['timestamp without UTC offset',{expires_at:'2099-03-02T07:00:00'}],
  ['unverified extra private property',{unverified_erase_metadata:'unexpected'}],
  ['invalid owner challenge UUID variant',{challenge:'10000000-0000-0000-0000-000000000003'}],
 ])('will not allow destructive erase from malformed HTTP200 preparation %s',async(_label,change)=>{
  vi.mocked(ownerApi).mockResolvedValueOnce({...intent(),...change}).mockResolvedValueOnce({ok:true,device_id:id});
  const {onRemoved,onLock}=setup();
  fireEvent.click(btn('Review router deletion'));
  await screen.findByText(/Erase confirmation was not received/);
  expect(screen.queryByRole('region',{name:'Confirm router deletion'})).toBeNull();
  expect(ownerApi).toHaveBeenCalledTimes(1);
  expect(onRemoved).not.toHaveBeenCalled();
  expect(onLock).toHaveBeenLastCalledWith(false);
 });

 it('does not treat extra unverified device erase fields as confirmed deletion',async()=>{
  vi.mocked(ownerApi).mockResolvedValueOnce(intent()).mockResolvedValueOnce({ok:true,device_id:id,private_owner_metadata:'unexpected'});
  const {onRemoved}=setup();await review();typeId();fireEvent.click(btn('Permanently delete selected router'));
  await screen.findByText('The selected device erase was not confirmed.');
  expect(onRemoved).not.toHaveBeenCalled();
  expect(btn('Check current router inventory').disabled).toBe(false);
 });

 it('cancels without mutation and rejects a mismatched preparation',async()=>{
  vi.mocked(ownerApi).mockResolvedValueOnce(intent()).mockResolvedValueOnce({...intent(),device_id:challenge});
  const {onRemoved,onLock}=setup();await review();fireEvent.click(btn('Cancel deletion'));
  expect(ownerApi).toHaveBeenCalledTimes(1);expect(onLock).toHaveBeenLastCalledWith(false);
  fireEvent.click(btn('Review router deletion'));
  await screen.findByText(/not received for this device/);
  expect(onRemoved).not.toHaveBeenCalled();
 });
});
