// @vitest-environment jsdom
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import V2NotificationSettings from './V2NotificationSettings';
import {ownerApi} from '../lib/client';
vi.mock('../lib/client',()=>({ownerApi:vi.fn()}));
const id='00000000-0000-4000-8000-000000000001',path='/api/v2/devices/'+id+'/notifications';
const state=(extra:Record<string,unknown>={})=>({
  device_id:id,enabled:false,revoked:false,delivery_available:false,
  suppressed_count:'0',observed_at:'2026-12-01T00:00:00Z',retained_limit:256,
  retained:0,pending:0,leased:0,provider_accepted:0,failed_or_unconfirmed:0,...extra,
});
const api=vi.mocked(ownerApi);
const button=(name:string)=>screen.getByRole('button',{name}) as HTMLButtonElement;
beforeEach(()=>Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'}));
afterEach(()=>{cleanup();vi.resetAllMocks();});
describe('V2 explicit owner notification settings',()=>{
  it('shows unavailable delivery separately from queue preference and preserves exact count',async()=>{
    api.mockResolvedValue(state({enabled:true,suppressed_count:'9007199254740993',retained:3,pending:1,provider_accepted:1,failed_or_unconfirmed:1}));
    render(<V2NotificationSettings id={id}/>);
    await screen.findByText('Notification queue enabled');
    expect(screen.getByText(/Delivery unavailable:/)).toBeTruthy();
    expect(screen.getByText('9007199254740993')).toBeTruthy();
    expect(screen.getByText(/An unconfirmed attempt may have reached/)).toBeTruthy();
    expect(screen.getByText(/Status as of.*0?5:30:00.*IST/)).toBeTruthy();
    expect(api).toHaveBeenCalledTimes(1);
    expect(api.mock.calls[0].slice(0,3)).toEqual([path,undefined,'GET']);
  });
  it('enables only after a confirmed explicit mutation and a fresh read',async()=>{
    api.mockResolvedValueOnce(state()).mockResolvedValueOnce(state({enabled:true})).mockResolvedValueOnce(state({enabled:true}));
    render(<V2NotificationSettings id={id}/>);
    await screen.findByText('Notification queue disabled');
    fireEvent.click(button('Enable notification queue'));
    await screen.findByText('Queue opt-in confirmed.');
    await screen.findByText('Notification queue enabled');
    expect(api.mock.calls[1]).toEqual([path,{enabled:true},'PUT']);
    expect(api.mock.calls[2].slice(0,3)).toEqual([path,undefined,'GET']);
  });
  it('requires explicit opt-out confirmation and cancellation does not mutate',async()=>{
    api.mockResolvedValueOnce(state({enabled:true})).mockResolvedValueOnce(state()).mockResolvedValueOnce(state());
    render(<V2NotificationSettings id={id}/>);
    await screen.findByText('Notification queue enabled');
    fireEvent.click(button('Disable notification queue'));
    expect(screen.getByText(/cannot recall a message/)).toBeTruthy();
    fireEvent.click(button('Cancel'));expect(api).toHaveBeenCalledTimes(1);
    fireEvent.click(button('Disable notification queue'));
    fireEvent.click(button('Confirm disable notifications'));
    await screen.findByText('Queue opt-out confirmed.');
    await screen.findByText('Notification queue disabled');
    expect(api.mock.calls[1]).toEqual([path,{enabled:false},'PUT']);
  });
  it('reconciles a lost mutation response without claiming confirmed success',async()=>{
    api.mockResolvedValueOnce(state()).mockRejectedValueOnce(new Error('connection interrupted')).mockResolvedValueOnce(state({enabled:true}));
    render(<V2NotificationSettings id={id}/>);
    await screen.findByText('Notification queue disabled');
    fireEvent.click(button('Enable notification queue'));
    await screen.findByText(/Change was not confirmed/);
    await screen.findByText('Notification queue enabled');
    expect(screen.queryByText('Queue opt-in confirmed.')).toBeNull();
    expect(api).toHaveBeenCalledTimes(3);
  });
  it('prevents enabling a revoked device and fails closed on a different-device status',async()=>{
    api.mockResolvedValueOnce(state({revoked:true})).mockResolvedValueOnce(state({device_id:'other'}));
    render(<V2NotificationSettings id={id}/>);
    await screen.findByText('Notification queue disabled');
    expect(button('Enable notification queue').disabled).toBe(true);
    fireEvent.click(button('Refresh notification status'));
    await screen.findByText(/Notification status was not confirmed/);
    expect(screen.queryByRole('button',{name:'Enable notification queue'})).toBeNull();
  });
  it('does not fetch hidden status and aborts an outstanding read on unmount',async()=>{
    Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});
    let signal:AbortSignal|undefined;
    api.mockImplementation((_path,_body,_method,s)=>{signal=s;return new Promise(()=>{});});
    const view=render(<V2NotificationSettings id={id}/>);
    await Promise.resolve();expect(api).not.toHaveBeenCalled();
    Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(()=>expect(api).toHaveBeenCalledTimes(1));
    view.unmount();expect(signal?.aborted).toBe(true);
  });
});
