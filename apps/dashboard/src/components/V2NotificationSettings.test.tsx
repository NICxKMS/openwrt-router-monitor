// @vitest-environment jsdom
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,act} from '@testing-library/react';
import V2NotificationSettings from './V2NotificationSettings';
import {ActionProvider} from './Actions';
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
afterEach(()=>{cleanup();vi.useRealTimers();vi.resetAllMocks();});
describe('V2 explicit owner notification settings',()=>{
  it('shows unavailable delivery separately from queue preference and preserves exact count',async()=>{
    api.mockResolvedValue(state({enabled:true,suppressed_count:'9007199254740993',retained:3,pending:1,provider_accepted:1,failed_or_unconfirmed:1}));
    render(<ActionProvider><V2NotificationSettings id={id}/></ActionProvider>);
    await screen.findByText('Notification queue enabled');
    expect(screen.getByText(/Delivery unavailable:/)).toBeTruthy();
    expect(screen.getByText('9007199254740993')).toBeTruthy();
    expect(screen.getByText(/An unconfirmed attempt may have reached/)).toBeTruthy();
    expect(screen.getByText(/Status as of.*05:30:00.*GMT\+5:30/)).toBeTruthy();
    expect(api).toHaveBeenCalledTimes(1);
    expect(api.mock.calls[0].slice(0,3)).toEqual([path,undefined,'GET']);
  });
  it('enables only after a confirmed explicit mutation and a fresh read',async()=>{
    api.mockResolvedValueOnce(state()).mockResolvedValueOnce(state({enabled:true})).mockResolvedValueOnce(state({enabled:true}));
    render(<ActionProvider><V2NotificationSettings id={id}/></ActionProvider>);
    await screen.findByText('Notification queue disabled');
    fireEvent.click(button('Enable notification queue'));
    await screen.findByText('Queue opt-in confirmed.');
    expect(screen.queryByText('Notification preference confirmed.')).toBeNull();
    await screen.findByText('Notification queue enabled');
    expect(api.mock.calls[1]).toEqual([path,{enabled:true},'PUT',expect.any(AbortSignal)]);
    expect(api.mock.calls[2].slice(0,3)).toEqual([path,undefined,'GET']);
  });
  it('requires explicit opt-out confirmation and cancellation does not mutate',async()=>{
    api.mockResolvedValueOnce(state({enabled:true})).mockResolvedValueOnce(state()).mockResolvedValueOnce(state());
    render(<ActionProvider><V2NotificationSettings id={id}/></ActionProvider>);
    await screen.findByText('Notification queue enabled');
    fireEvent.click(button('Disable notification queue'));
    expect(screen.getByText(/cannot recall a message/)).toBeTruthy();
    fireEvent.click(button('Cancel'));expect(api).toHaveBeenCalledTimes(1);
    fireEvent.click(button('Disable notification queue'));
    fireEvent.click(button('Confirm disable delivery queue'));
    await screen.findByText('Queue opt-out confirmed.');
    await screen.findByText('Notification queue disabled');
    expect(api.mock.calls[1]).toEqual([path,{enabled:false},'PUT',expect.any(AbortSignal)]);
  });
  it('reconciles a lost mutation response without claiming confirmed success',async()=>{
    api.mockResolvedValueOnce(state()).mockRejectedValueOnce(new Error('connection interrupted')).mockResolvedValueOnce(state({enabled:true}));
    render(<ActionProvider><V2NotificationSettings id={id}/></ActionProvider>);
    await screen.findByText('Notification queue disabled');
    fireEvent.click(button('Enable notification queue'));
    await screen.findByText(/Change was not confirmed/);
    await screen.findByText('Notification queue enabled');
    expect(screen.queryByText('Queue opt-in confirmed.')).toBeNull();
    expect(api).toHaveBeenCalledTimes(3);
  });
  it('locks duplicate preference writes and aborts a timed-out mutation before refreshing',async()=>{
    let signal:AbortSignal|undefined,finish:(value:unknown)=>void=()=>{};
    api.mockResolvedValueOnce(state()).mockImplementationOnce((_p,_b,_m,s)=>{signal=s;return new Promise(resolve=>{finish=resolve;});}).mockResolvedValue(state({enabled:true}));
    render(<ActionProvider><V2NotificationSettings id={id}/></ActionProvider>);
    await screen.findByText('Notification queue disabled');
    vi.useFakeTimers();
    const enable=button('Enable notification queue');
    await act(async()=>{fireEvent.click(enable);fireEvent.click(enable);});
    expect(api).toHaveBeenCalledTimes(2);
    await act(async()=>{await vi.advanceTimersByTimeAsync(20001);});
    expect(signal?.aborted).toBe(true);
    expect(screen.getByText(/Change was not confirmed/)).toBeTruthy();
    expect(api).toHaveBeenCalledTimes(3);
    await act(async()=>{finish(state({enabled:true}));});
    expect(screen.queryByText('Queue opt-in confirmed.')).toBeNull();
  });
  it('prevents enabling a revoked device and fails closed on a different-device status',async()=>{
    api.mockResolvedValueOnce(state({revoked:true})).mockResolvedValueOnce(state({device_id:'other'}));
    render(<ActionProvider><V2NotificationSettings id={id}/></ActionProvider>);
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
    const view=render(<ActionProvider><V2NotificationSettings id={id}/></ActionProvider>);
    await Promise.resolve();expect(api).not.toHaveBeenCalled();
    Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});
    document.dispatchEvent(new Event('visibilitychange'));
    await waitFor(()=>expect(api).toHaveBeenCalledTimes(1));
    view.unmount();expect(signal?.aborted).toBe(true);
  });
});

it.each([
 ['civil date rollover','2026-02-30T18:00:00Z'],
 ['missing explicit offset','2026-12-06T18:00:00'],
 ['unbounded timezone offset','2026-12-06T18:00:00+24:00'],
 ['implausibly far-future observation','3026-12-06T18:00:00Z'],
 ['invalid offset February day','2026-02-30T18:00:00+05:30'],
] as const)('refuses invalid notification owner observed_at HTTP200 %s before rendering controls',async(_kind,observed_at)=>{
 api.mockResolvedValueOnce(state({enabled:true,observed_at}));
 render(<ActionProvider><V2NotificationSettings id={id}/></ActionProvider>);
 await screen.findByText('Notification status was not confirmed.');
 expect(screen.queryByText('Notification queue enabled')).toBeNull();
 expect(screen.queryByText('Notification queue disabled')).toBeNull();
 expect(screen.queryByRole('button',{name:'Disable notification queue'})).toBeNull();
 expect(screen.queryByRole('button',{name:'Enable notification queue'})).toBeNull();
 expect(api).toHaveBeenCalledTimes(1);
 expect(api.mock.calls[0].slice(0,3)).toEqual([path,undefined,'GET']);
});

it('does not claim successful notification mutation from an invalid backend observed_at',async()=>{
 api.mockResolvedValueOnce(state()).mockResolvedValueOnce(state({enabled:true,observed_at:'2026-02-30T18:00:00Z'})).mockResolvedValueOnce(state());
 render(<ActionProvider><V2NotificationSettings id={id}/></ActionProvider>);
 await screen.findByText('Notification queue disabled');
 fireEvent.click(button('Enable notification queue'));
 await screen.findByText(/Change was not confirmed/);
 expect(screen.queryByText('Queue opt-in confirmed.')).toBeNull();
 expect(api.mock.calls.filter(c=>c[2]==='PUT')).toHaveLength(1);
 await screen.findByText('Notification queue disabled');
 expect(api).toHaveBeenCalledTimes(3);
});

it('accepts a real calendar day with explicit positive UTC offset and fractional seconds',async()=>{
 api.mockResolvedValueOnce(state({observed_at:'2026-12-01T05:30:00.123456+05:30'}));
 render(<ActionProvider><V2NotificationSettings id={id}/></ActionProvider>);
 await screen.findByText('Notification queue disabled');
 expect(button('Enable notification queue').disabled).toBe(false);
 expect(screen.queryByText(/Notification status was not confirmed/)).toBeNull();
 expect(api).toHaveBeenCalledTimes(1);
});

it('rejects extra owner notification fields rather than accepting unverified shape',async()=>{
 api.mockResolvedValueOnce(state({delivery_token:'unexpected'}));
 render(<ActionProvider><V2NotificationSettings id={id}/></ActionProvider>);
 await screen.findByText('Notification status was not confirmed.');
 expect(screen.queryByRole('button',{name:'Enable notification queue'})).toBeNull();
 expect(api).toHaveBeenCalledTimes(1);
});

it('rejects impossible revoked owner with a positive delivery transport claim',async()=>{
 api.mockResolvedValueOnce(state({enabled:true,revoked:true,delivery_available:true}));
 render(<ActionProvider><V2NotificationSettings id={id}/></ActionProvider>);
 await screen.findByText('Notification status was not confirmed.');
 expect(screen.queryByText('Delivery transport available for this owner.')).toBeNull();
 expect(screen.queryByText('Notification queue enabled')).toBeNull();
 expect(screen.queryByRole('button',{name:'Disable notification queue'})).toBeNull();
 expect(api).toHaveBeenCalledTimes(1);
});

it('does not confirm a queue mutation from an impossible revoked transport PUT reply',async()=>{
 api.mockResolvedValueOnce(state())
  .mockResolvedValueOnce(state({enabled:true,revoked:true,delivery_available:true}))
  .mockResolvedValueOnce(state({enabled:true,revoked:true,delivery_available:false}));
 render(<ActionProvider><V2NotificationSettings id={id}/></ActionProvider>);
 await screen.findByText('Notification queue disabled');
 fireEvent.click(button('Enable notification queue'));
 await screen.findByText(/Change was not confirmed/);
 expect(screen.queryByText('Queue opt-in confirmed.')).toBeNull();
 await screen.findByText('Notification queue enabled');
 expect(screen.getByText(/Router credential is revoked/)).toBeTruthy();
 expect(screen.getByText(/Delivery unavailable:/)).toBeTruthy();
 expect(screen.queryByText('Delivery transport available for this owner.')).toBeNull();
 expect(api.mock.calls.filter(c=>c[2]==='PUT')).toHaveLength(1);
 expect(api).toHaveBeenCalledTimes(3);
});

it('allows reported revoked owner only with delivery explicitly unavailable',async()=>{
 api.mockResolvedValueOnce(state({enabled:true,revoked:true,delivery_available:false}));
 render(<ActionProvider><V2NotificationSettings id={id}/></ActionProvider>);
 await screen.findByText('Notification queue enabled');
 expect(screen.getByText(/Router credential is revoked/)).toBeTruthy();
 expect(screen.getByText(/Delivery unavailable:/)).toBeTruthy();
 expect(screen.queryByText('Delivery transport available for this owner.')).toBeNull();
 expect(api).toHaveBeenCalledTimes(1);
});

it('keeps the last preference receipt distinct from a failed status read',async()=>{
 api.mockResolvedValueOnce(state()).mockResolvedValueOnce(state({enabled:true})).mockRejectedValueOnce(new Error('fixture read failed'));
 render(<ActionProvider><V2NotificationSettings id={id}/></ActionProvider>);
 await screen.findByText('Notification queue disabled');
 fireEvent.click(button('Enable notification queue'));
 await screen.findByText('Queue opt-in confirmed.');
 await screen.findByText('fixture read failed');
 expect(screen.queryByText('Notification queue enabled')).toBeNull();
 expect(screen.queryByRole('button',{name:'Disable notification queue'})).toBeNull();
 expect(api).toHaveBeenCalledTimes(3);
});
