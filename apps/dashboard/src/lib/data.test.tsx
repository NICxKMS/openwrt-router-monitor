// @vitest-environment jsdom
import React from 'react';
import {act,cleanup,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import type {Session} from '@supabase/supabase-js';
const mock=vi.hoisted(()=>({from:vi.fn(),rpc:vi.fn(),channel:vi.fn(),removeChannel:vi.fn(),on:vi.fn(),subscribe:vi.fn(),queries:vi.fn()}));
vi.mock('./client',()=>({db:{from:mock.from,rpc:mock.rpc,channel:mock.channel,removeChannel:mock.removeChannel}}));
import {MonitorProvider,useMonitor,useQuery} from './data';
import {db} from './client';
import {writePreference} from './model';
const device={id:'device-a',name:'Home',config:{},created_at:'2026-11-25T00:00:00Z'};
function Probe(){const s=useMonitor();return <div><p>{s.device?.name||'none'}</p><p>{s.history.length} samples</p><p>CPU {s.latest?.cpu_pct}</p><p>Live CPU {s.liveLatest?.cpu_pct}</p><button onClick={()=>s.setRange({from:'2026-11-24T00:00:00Z',to:'2026-11-24T02:00:00Z',live:false,hours:0})}>Historical window</button><button onClick={()=>s.setPaused(!s.paused)}>Toggle pause</button><button onClick={()=>s.setTheme(s.theme==='dark'?'light':'dark')}>Toggle theme</button></div>;}
const session={user:{id:'owner-a'}} as Session;
beforeEach(()=>{vi.clearAllMocks();localStorage.clear();Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});mock.from.mockImplementation((name:string)=>{const builder:Record<string,unknown>={maybeSingle:()=>Promise.resolve({data:name==='metric_samples'?{cpu_pct:9,effective_at:'2026-11-24T01:00:00Z',seq:9}:{cpu_pct:3},error:null}),then:(resolve:(v:unknown)=>unknown,reject:(e:unknown)=>unknown)=>Promise.resolve({data:name==='devices'?[device]:[],error:null}).then(resolve,reject)};for(const method of ['select','eq','is','gte','lt','order','limit'])builder[method]=(...args:unknown[])=>{mock.queries(name,method,...args);return builder;};return builder;});mock.rpc.mockImplementation((name:string)=>Promise.resolve({data:name==='historical_snapshot'?{cpu_pct:9,effective_at:'2026-11-24T01:00:00Z',seq:9}:[{cpu_pct:3}],error:null}));mock.on.mockReturnValue({subscribe:mock.subscribe});mock.subscribe.mockReturnValue({id:'channel'});mock.channel.mockReturnValue({on:mock.on});});
afterEach(()=>{cleanup();vi.useRealTimers();vi.unstubAllEnvs();});
describe('latest-only live subscription',()=>{
 it('aligns historical snapshots to effective chart time with a deterministic sequence tie-break',async()=>{render(<MonitorProvider session={session}><Probe/></MonitorProvider>);await waitFor(()=>expect(screen.getByText('CPU 3')).toBeTruthy());act(()=>screen.getByText('Historical window').click());await waitFor(()=>expect(screen.getByText('CPU 9')).toBeTruthy());expect(screen.getByText('Live CPU 3')).toBeTruthy();expect(mock.rpc).toHaveBeenCalledWith('historical_snapshot',{p_device_id:'device-a',p_from:'2026-11-24T00:00:00Z',p_to:'2026-11-24T02:00:00Z'});});
 it('subscribes to the selected router latest row and fetches owner history',async()=>{render(<MonitorProvider session={session}><Probe/></MonitorProvider>);await waitFor(()=>expect(screen.getByText('Home')).toBeTruthy());await waitFor(()=>expect(screen.getByText('1 samples')).toBeTruthy());expect(mock.on).toHaveBeenCalledWith('postgres_changes',{event:'*',schema:'public',table:'device_latest',filter:'device_id=eq.device-a'},expect.any(Function));expect(mock.rpc).toHaveBeenCalledWith('history',expect.objectContaining({p_device_id:'device-a'}));});
 it('removes subscriptions while hidden and reconnects on visibility',async()=>{render(<MonitorProvider session={session}><Probe/></MonitorProvider>);await waitFor(()=>expect(mock.channel).toHaveBeenCalled());Object.defineProperty(document,'visibilityState',{configurable:true,value:'hidden'});act(()=>document.dispatchEvent(new Event('visibilitychange')));expect(mock.removeChannel).toHaveBeenCalled();const calls=mock.channel.mock.calls.length;Object.defineProperty(document,'visibilityState',{configurable:true,value:'visible'});act(()=>document.dispatchEvent(new Event('visibilitychange')));await waitFor(()=>expect(mock.channel.mock.calls.length).toBeGreaterThan(calls));});
 it('does not poll while the refresh control is paused',async()=>{vi.useFakeTimers();render(<MonitorProvider session={session}><Probe/></MonitorProvider>);await act(async()=>{await vi.advanceTimersByTimeAsync(0);});expect(screen.getByText('1 samples')).toBeTruthy();act(()=>screen.getByText('Toggle pause').click());const calls=mock.rpc.mock.calls.length;const deviceReads=mock.from.mock.calls.filter(([table])=>table==='devices').length;await act(async()=>{await vi.advanceTimersByTimeAsync(120000);});act(()=>screen.getByText('Toggle theme').click());await act(async()=>{await vi.advanceTimersByTimeAsync(0);});expect(mock.rpc.mock.calls.length).toBe(calls);expect(mock.from.mock.calls.filter(([table])=>table==='devices')).toHaveLength(deviceReads);expect(mock.removeChannel).toHaveBeenCalled();});
});

function deferred<T>(){let resolve!:(value:T)=>void;const promise=new Promise<T>(yes=>{resolve=yes;});return {promise,resolve};}
function RefreshProbe(){const state=useMonitor();const [message,setMessage]=React.useState('idle');useQuery(()=>db!.from('page_records').select('*').limit(1),[state.device?.id]);return <><Probe/><button onClick={async()=>{setMessage('pending');try{await state.manualRefresh();setMessage('completed');}catch{setMessage('unconfirmed');}}}>Refresh current page</button><span>Refresh {message}</span></>;}
it('manual refresh awaits both core metrics and current-page reads',async()=>{render(<MonitorProvider session={session}><RefreshProbe/></MonitorProvider>);await waitFor(()=>expect(screen.getByText('CPU 3')).toBeTruthy());const history=deferred<{data:{cpu_pct:number}[];error:null}>(),page=deferred<{data:never[];error:null}>();const original=mock.from.getMockImplementation()!;mock.from.mockImplementation((name:string)=>{if(name!=='page_records')return original(name);const builder={select:()=>builder,limit:()=>builder,then:(resolve:(value:unknown)=>unknown,reject:(error:unknown)=>unknown)=>page.promise.then(resolve,reject)};return builder;});mock.rpc.mockReturnValue(history.promise);act(()=>screen.getByText('Refresh current page').click());expect(screen.getByText('Refresh pending')).toBeTruthy();await act(async()=>history.resolve({data:[{cpu_pct:3}],error:null}));expect(screen.getByText('Refresh pending')).toBeTruthy();await act(async()=>page.resolve({data:[],error:null}));await waitFor(()=>expect(screen.getByText('Refresh completed')).toBeTruthy());});

function AlertsProbe(){const s=useMonitor();return <div><span>Alerts {s.openAlerts.length}</span><span>Availability {s.alertsAvailable?'ready':'unknown'}</span><span>Error {s.error||'none'}</span></div>;}

it('filters unresolved alerts before limit and retains existing alerts when an alerts read fails',async()=>{let alertsResponse:{data:unknown[]|null;error:{message:string}|null}={data:[{id:'a-1',device_id:'device-a',rule_key:'cpu_pct',severity:'warning',message:'High CPU',opened_at:'2026-11-25T00:00:00Z',resolved_at:null,acknowledged_at:null}],error:null};const original=mock.from.getMockImplementation()!;mock.from.mockImplementation((name:string)=>{if(name!=='alerts')return original(name);const builder:Record<string,unknown>={then:(resolve:(v:unknown)=>unknown,reject:(e:unknown)=>unknown)=>Promise.resolve(alertsResponse).then(resolve,reject)};for(const method of ['select','eq','is','gte','lt','order','limit'])builder[method]=(...args:unknown[])=>{mock.queries(name,method,...args);return builder;};return builder;});const view=render(<MonitorProvider session={session}><Probe/><AlertsProbe/></MonitorProvider>);await waitFor(()=>expect(screen.getByText('Alerts 1')).toBeTruthy());expect(mock.queries).toHaveBeenCalledWith('alerts','is','resolved_at',null);expect(mock.queries).toHaveBeenCalledWith('alerts','limit',25);alertsResponse={data:null,error:{message:'Alerts table unavailable'}};act(()=>screen.getByText('Historical window').click());await waitFor(()=>expect(screen.getByText('Error Alerts table unavailable')).toBeTruthy());expect(screen.getByText('Alerts 1')).toBeTruthy();expect(screen.getByText('Availability unknown')).toBeTruthy();view.unmount();});

it('keeps existing query data mounted during background refreshes without flashing loading',async()=>{
  let generation=0;
  function StaleWhileRevalidateProbe({tick}:{tick:number}){
    const q=useQuery(()=>Promise.resolve({data:[{v:++generation}],error:null}),['scope-a'],[tick]);
    return <div><span>{q.loading?'LOADING':`VALUE:${q.data?.[0]?.v}`}</span><span>{q.refreshing?'REFRESHING':'IDLE'}</span></div>;
  }
  const view=render(<StaleWhileRevalidateProbe tick={0}/>);
  await waitFor(()=>expect(screen.getByText('VALUE:1')).toBeTruthy());
  view.rerender(<StaleWhileRevalidateProbe tick={1}/>);
  expect(screen.queryByText('LOADING')).toBeNull();
  expect(screen.getByText('VALUE:1')).toBeTruthy();
  await waitFor(()=>expect(screen.getByText('VALUE:2')).toBeTruthy());
});

it('does not repeat a failed manual refresh of an already loaded historical window', async () => {
  vi.useFakeTimers();
  render(<MonitorProvider session={session}><RefreshProbe /></MonitorProvider>);
  await act(() => vi.advanceTimersByTimeAsync(0));
  act(() => screen.getByText('Historical window').click());
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByText('CPU 9')).toBeTruthy();
  mock.rpc.mockResolvedValueOnce({data: null, error: {message: 'temporary history error'}});
  act(() => screen.getByText('Refresh current page').click());
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.getByText('Refresh unconfirmed')).toBeTruthy();
  const historyReads = mock.rpc.mock.calls.length;
  const deviceReads = mock.from.mock.calls.filter(([table]) => table === 'devices').length;
  await act(() => vi.advanceTimersByTimeAsync(60000));
  expect(mock.rpc).toHaveBeenCalledTimes(historyReads);
  expect(mock.from.mock.calls.filter(([table]) => table === 'devices')).toHaveLength(deviceReads);
});

function TickProbe() {
  const { refresh, tick } = useMonitor();
  return <button onClick={() => refresh()}>Publish refresh tick {tick}</button>;
}

it('applies a manual historical refresh when a refresh tick actually changes', async () => {
  render(<MonitorProvider session={session}><RefreshProbe /><TickProbe /></MonitorProvider>);
  await waitFor(() => expect(screen.getByText('CPU 3')).toBeTruthy());
  act(() => screen.getByText('Historical window').click());
  await waitFor(() => expect(screen.getByText('CPU 9')).toBeTruthy());
  const history = deferred<{data: {cpu_pct: number}[]; error: null}>();
  mock.rpc.mockReturnValueOnce(history.promise);
  act(() => screen.getByText('Refresh current page').click());
  const button = screen.getByRole('button', { name: /Publish refresh tick/ });
  const previousTick = button.textContent;
  act(() => button.click());
  expect(button.textContent).not.toBe(previousTick);
  expect(screen.getByText('Refresh pending')).toBeTruthy();
  await act(async () => history.resolve({data: [{cpu_pct: 8}, {cpu_pct: 9}], error: null}));
  expect(screen.getByText('2 samples')).toBeTruthy();
  expect(screen.getByText('Refresh completed')).toBeTruthy();
});

it('lets initial historical history finish across poll and realtime ticks', async () => {
  vi.useFakeTimers();
  writePreference('refresh-seconds', 5);
  render(<MonitorProvider session={session}><Probe /><TickProbe /></MonitorProvider>);
  await act(() => vi.advanceTimersByTimeAsync(0));
  const history = deferred<{data: {cpu_pct: number}[]; error: null}>();
  mock.rpc.mockReturnValueOnce(history.promise);
  act(() => screen.getByText('Historical window').click());
  const reads = mock.rpc.mock.calls.length;
  const button = screen.getByRole('button', { name: /Publish refresh tick/ });
  const previousTick = button.textContent;
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(button.textContent).not.toBe(previousTick);
  act(() => mock.on.mock.lastCall?.[2]());
  expect(mock.rpc).toHaveBeenCalledTimes(reads);
  await act(async () => history.resolve({data: [{cpu_pct: 8}, {cpu_pct: 9}], error: null}));
  expect(screen.getByText('2 samples')).toBeTruthy();
  expect(screen.getByText('CPU 9')).toBeTruthy();
});

it('retries a failed initial historical request on the next poll', async () => {
  vi.useFakeTimers();
  writePreference('refresh-seconds', 5);
  render(<MonitorProvider session={session}><Probe /></MonitorProvider>);
  await act(() => vi.advanceTimersByTimeAsync(0));
  mock.rpc.mockResolvedValueOnce({ data: null, error: { message: 'temporary history error' } });
  act(() => screen.getByText('Historical window').click());
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(screen.queryByText('CPU 9')).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(screen.getByText('CPU 9')).toBeTruthy();
});

it('refreshes acknowledged alerts in a frozen history window', async () => {
  let acknowledged = false;
  const applyAck = deferred<void>();
  const original = mock.from.getMockImplementation()!;
  mock.from.mockImplementation((name: string) => {
    const builder = original(name);
    if (name !== 'alerts') return builder;
    return Object.assign(builder, {
      then: (resolve: (value: unknown) => unknown) => {
        const ackTime = acknowledged ? '2026-11-25T00:00:00Z' : null;
        return (ackTime ? applyAck.promise : Promise.resolve()).then(() => resolve({
          data: [{ id: 'active-alert', device_id: device.id, resolved_at: null, acknowledged_at: ackTime }],
          error: null,
        }));
      },
    });
  });
  function AlertMutation() {
    const { openAlerts, refreshAlerts } = useMonitor();
    return <>
      <span>{openAlerts[0]?.acknowledged_at ? 'Acknowledged alert' : 'Waiting for acknowledgement'}</span>
      <button onClick={() => { acknowledged = true; refreshAlerts(); }}>Acknowledge alert</button>
    </>;
  }
  render(<MonitorProvider session={session}><Probe /><AlertMutation /></MonitorProvider>);
  await waitFor(() => expect(screen.getByText('CPU 3')).toBeTruthy());
  act(() => screen.getByText('Historical window').click());
  await waitFor(() => expect(screen.getByText('CPU 9')).toBeTruthy());
  const historyReads=mock.rpc.mock.calls.length;
  act(() => screen.getByText('Acknowledge alert').click());
  act(() => mock.on.mock.lastCall?.[2]());
  await act(async () => applyAck.resolve());
  await waitFor(() => expect(screen.getByText('Acknowledged alert')).toBeTruthy());
  expect(mock.rpc).toHaveBeenCalledTimes(historyReads);
});

it('resumes periodic polling after a manual request spans the next poll', async () => {
  vi.useFakeTimers();
  writePreference('refresh-seconds', 10);
  render(<MonitorProvider session={session}><RefreshProbe /></MonitorProvider>);
  await act(() => vi.advanceTimersByTimeAsync(0));
  const history = deferred<{data: {cpu_pct: number}[]; error: null}>();
  mock.rpc.mockReturnValueOnce(history.promise);
  act(() => screen.getByText('Refresh current page').click());
  const reads = mock.rpc.mock.calls.length;
  await act(() => vi.advanceTimersByTimeAsync(10000));
  expect(mock.rpc).toHaveBeenCalledTimes(reads);
  await act(async () => history.resolve({data: [{cpu_pct: 5}], error: null}));
  expect(screen.getByText('Refresh completed')).toBeTruthy();
  await act(() => vi.advanceTimersByTimeAsync(10000));
  expect(mock.rpc).toHaveBeenCalledTimes(reads + 1);
});

it('coalesces a burst of latest-row events and nearby fallback polling into one automatic refresh',async()=>{
 vi.useFakeTimers();writePreference('refresh-seconds',30);
 render(<MonitorProvider session={session}><Probe/></MonitorProvider>);
 await act(()=>vi.advanceTimersByTimeAsync(0));
 const initial=mock.rpc.mock.calls.length;
 const emit=()=>mock.on.mock.lastCall?.[2]();
 await act(async()=>{emit();await vi.advanceTimersByTimeAsync(100);});
 await act(async()=>{emit();await vi.advanceTimersByTimeAsync(100);emit();await vi.advanceTimersByTimeAsync(100);});
 expect(mock.rpc).toHaveBeenCalledTimes(initial+1);
 await act(()=>vi.advanceTimersByTimeAsync(30000));
 expect(mock.rpc).toHaveBeenCalledTimes(initial+2);
});


it('keeps device and alert reads slower than live telemetry and refreshes explicitly',async()=>{
 vi.useFakeTimers();vi.setSystemTime(new Date('2026-11-29T12:00:00Z'));writePreference('refresh-seconds',30);
 render(<MonitorProvider session={session}><RefreshProbe/></MonitorProvider>);
 await act(()=>vi.advanceTimersByTimeAsync(0));
 const count=(table:string)=>mock.from.mock.calls.filter(([name])=>name===table).length;
 const devices=count('devices'),alerts=count('alerts'),history=mock.rpc.mock.calls.length;
 await act(()=>vi.advanceTimersByTimeAsync(30000));
 expect(mock.rpc.mock.calls.length).toBe(history+1);
 expect(count('devices')).toBe(devices);expect(count('alerts')).toBe(alerts);
 await act(()=>vi.advanceTimersByTimeAsync(30000));
 expect(count('devices')).toBe(devices+1);expect(count('alerts')).toBe(alerts+1);
 act(()=>screen.getByText('Refresh current page').click());
 await act(()=>vi.advanceTimersByTimeAsync(0));
 expect(count('devices')).toBe(devices+2);expect(count('alerts')).toBe(alerts+2);
 expect(screen.getByText('Refresh completed')).toBeTruthy();
});

it('loads every history page instead of silently truncating at the Data API row cap',async()=>{
  const pages:number[][]=[];
  mock.rpc.mockImplementation(()=>({range:(lo:number,hi:number)=>{
    pages.push([lo,hi]);
    return Promise.resolve({data:Array.from({length:Math.max(0,Math.min(hi+1,1500)-lo)},(_,i)=>({cpu_pct:3,bucket:new Date(1700000000000+(lo+i)*60000).toISOString()})),error:null});
  }}));
  render(<MonitorProvider session={session}><Probe/></MonitorProvider>);
  await waitFor(()=>expect(screen.getByText('1500 samples')).toBeTruthy());
  expect(pages).toEqual([[0,999],[1000,1999]]);
});

it('never exposes the previous router alerts when the newly selected router alert request fails',async()=>{
 const second={...device,id:'device-b',name:'Other'};
 const original=mock.from.getMockImplementation()!;
 mock.from.mockImplementation((name:string)=>{
  if(name!=='devices'&&name!=='alerts')return original(name);
  let selected='';
  const builder:Record<string,unknown>={then:(resolve:(v:unknown)=>unknown,reject:(e:unknown)=>unknown)=>Promise.resolve(name==='devices'?{data:[device,second],error:null}:selected===second.id?{data:null,error:{message:'B alerts unavailable'}}:{data:[{id:'a-1',device_id:device.id,rule_key:'cpu_pct',severity:'critical',message:'A only',opened_at:'2026-11-25T00:00:00Z',resolved_at:null}],error:null}).then(resolve,reject)};
  for(const method of ['select','eq','is','order','limit'])builder[method]=(...args:unknown[])=>{if(method==='eq'&&args[0]==='device_id')selected=String(args[1]);return builder;};
  return builder;
 });
 function Switch(){const s=useMonitor();return <button onClick={()=>s.selectDevice(second.id)}>Select B</button>;}
 render(<MonitorProvider session={session}><Probe/><AlertsProbe/><Switch/></MonitorProvider>);
 await waitFor(()=>expect(screen.getByText('Alerts 1')).toBeTruthy());
 act(()=>screen.getByText('Select B').click());
 await waitFor(()=>expect(screen.getByText('Error B alerts unavailable')).toBeTruthy());
 expect(screen.getByText('Other')).toBeTruthy();
 expect(screen.getByText('Alerts 0')).toBeTruthy();
 expect(screen.getByText('Availability unknown')).toBeTruthy();
 expect(screen.getByText('CPU 3')).toBeTruthy();
});

function staleHistoryFixture(){
 vi.useFakeTimers();
 const start=Date.parse('2026-11-29T12:00:00Z');
 vi.setSystemTime(start);writePreference('refresh-seconds',30);
 let latest={device_id:device.id,boot_id:'boot-a',seq:10,received_at:new Date(start-600000).toISOString(),cpu_pct:3};
 let latestError:{message:string}|null=null;
 const iso=(ms:number)=>new Date(ms).toISOString();
 const edge={bucket:iso(start-6*3600000+60000),cpu_pct:1};
 const recent={bucket:iso(start-600000),cpu_pct:3};
 let rows=[edge,recent];
 const original=mock.from.getMockImplementation()!;
 mock.from.mockImplementation((name:string)=>{
  const builder=original(name);
  if(name==='device_latest')builder.maybeSingle=()=>Promise.resolve({data:latestError?null:latest,error:latestError});
  return builder;
 });
 mock.rpc.mockImplementation((name:string,args:{p_from:string;p_to:string;p_tail_from?:string})=>{
  if(name==='historical_snapshot')return Promise.resolve({data:null,error:null});
  const from=Date.parse(args.p_tail_from??args.p_from),to=Date.parse(args.p_to);
  return Promise.resolve({data:rows.filter(r=>Date.parse(r.bucket)>=from&&Date.parse(r.bucket)<to),error:null});
 });
 return {start,iso,reads:()=>mock.rpc.mock.calls.filter(([name])=>name==='history'||name==='history_tail'),
  advance:(ms=30000)=>act(()=>vi.advanceTimersByTimeAsync(ms)),
  setLatest:(patch:Partial<typeof latest>)=>{latest={...latest,...patch}},
  setRows:(next:typeof rows)=>{rows=next},
  error:(message:string|null)=>{latestError=message?{message}:null},
  recent,edge};
}

it('reuses verified stale rollups, prunes expired buckets and reconciles late history within five minutes',async()=>{
 const f=staleHistoryFixture();
 render(<MonitorProvider session={session}><Probe/><TickProbe/></MonitorProvider>);
 await f.advance(0);
 expect(screen.getByText('2 samples')).toBeTruthy();
 expect(f.reads()).toHaveLength(1);
 await f.advance(); // establish the latest-before-history check
 expect(f.reads()).toHaveLength(2);
 for(let i=0;i<3;i++)await f.advance();
 expect(f.reads()).toHaveLength(2);
 expect(screen.getByText('1 samples')).toBeTruthy();
 f.setRows([f.recent,{bucket:f.iso(f.start-120000),cpu_pct:99}]);
 for(let i=0;i<6;i++)await f.advance(); // 5 min since initial full read
 expect(f.reads()).toHaveLength(3);
 expect(f.reads().at(-1)?.[0]).toBe('history');
 expect(screen.getByText('2 samples')).toBeTruthy();
});

it('rechecks history immediately when stale router resumes and preserves last actual tail cursor',async()=>{
 const f=staleHistoryFixture();
 render(<MonitorProvider session={session}><Probe/></MonitorProvider>);
 await f.advance(0);await f.advance();
 for(let i=0;i<4;i++)await f.advance();
 expect(f.reads()).toHaveLength(2);
 const prior=f.reads()[1][1];
 const now=Date.now();
 f.setLatest({seq:11,cpu_pct:8,received_at:f.iso(now)});
 f.setRows([f.recent,{bucket:f.iso(f.start+60000),cpu_pct:8}]);
 await f.advance();
 expect(f.reads()).toHaveLength(3);
 expect(f.reads().at(-1)?.[0]).toBe('history_tail');
 expect(f.reads().at(-1)?.[1].p_tail_from).toBe(prior.p_tail_from);
 expect(screen.getByText('CPU 8')).toBeTruthy();
 expect(screen.getByText('2 samples')).toBeTruthy();
});

it('manual refresh bypasses stale reuse and failed latest checks do not start history reads',async()=>{
 const f=staleHistoryFixture();
 render(<MonitorProvider session={session}><RefreshProbe/><AlertsProbe/></MonitorProvider>);
 await f.advance(0);await f.advance();await f.advance();
 expect(f.reads()).toHaveLength(2);
 f.error('Latest unavailable');await f.advance();
 expect(f.reads()).toHaveLength(2);
 expect(screen.getByText('Error Latest unavailable')).toBeTruthy();
 f.error(null);
 act(()=>screen.getByText('Refresh current page').click());
 await f.advance(0);
 expect(f.reads()).toHaveLength(3);
 expect(f.reads().at(-1)?.[0]).toBe('history');
 expect(screen.getByText('Refresh completed')).toBeTruthy();
});

it('does a full read when the rolling window moves backward after stale reuse',async()=>{
 const f=staleHistoryFixture();
 render(<MonitorProvider session={session}><Probe/><TickProbe/></MonitorProvider>);
 await f.advance(0);await f.advance();
 for(let i=0;i<3;i++)await f.advance();
 expect(screen.getByText('1 samples')).toBeTruthy();
 expect(f.reads()).toHaveLength(2);
 vi.setSystemTime(f.start);
 act(()=>screen.getByRole('button',{name:/Publish refresh tick/}).click());
 await f.advance(0);
 expect(f.reads()).toHaveLength(3);
 expect(f.reads().at(-1)?.[0]).toBe('history');
 expect(screen.getByText('2 samples')).toBeTruthy();
});

it('keeps fresh latest and history reads parallel',async()=>{
 const f=staleHistoryFixture();
 f.setLatest({received_at:f.iso(f.start)});
 render(<MonitorProvider session={session}><Probe/></MonitorProvider>);
 await f.advance(0);
 const original=mock.from.getMockImplementation()!;
 const latest=deferred<{data:null;error:null}>();
 mock.from.mockImplementation((name:string)=>{
  const builder=original(name);
  if(name==='device_latest')builder.maybeSingle=()=>latest.promise;
  return builder;
 });
 await f.advance();
 expect(f.reads()).toHaveLength(2);
 await act(async()=>latest.resolve({data:null,error:null}));
});

it('retries a failed section locally without requiring a global refresh',async()=>{
 const query=vi.fn().mockResolvedValueOnce({data:null,error:{message:'Temporary failure'}}).mockResolvedValueOnce({data:[{v:7}],error:null});
 function LocalProbe(){
  const q=useQuery<{v:number}[]>(query,['local']);
  return <><span>{q.error||q.data?.[0]?.v||'Loading'}</span><button onClick={q.retry}>Retry local read</button></>;
 }
 render(<LocalProbe/>);
 await waitFor(()=>expect(screen.getByText('Temporary failure')).toBeTruthy());
 act(()=>screen.getByText('Retry local read').click());
 await waitFor(()=>expect(screen.getByText('7')).toBeTruthy());
 expect(query).toHaveBeenCalledTimes(2);
 expect(mock.rpc).not.toHaveBeenCalled();
});

it('anchors Beta presets to recorded contact and never polls or subscribes',async()=>{
 vi.stubEnv('VITE_MONITOR_CHANNEL','beta');
 vi.useFakeTimers();
 const initial=mock.from.getMockImplementation()!;
 const contact='2025-06-15T12:00:00.000Z';
 mock.from.mockImplementation((name:string)=>{
   if(name!=='devices')return initial(name);
   const builder={select:()=>builder,order:()=>builder,then:(resolve:(v:unknown)=>unknown)=>Promise.resolve({data:[{...device,last_seen_at:contact}],error:null}).then(resolve)};
   return builder;
 });
 function FrozenProbe(){const s=useMonitor();return <><span>{s.range.to}</span><span>{String(s.range.live)}</span><button onClick={()=>s.setRange({from:new Date().toISOString(),to:new Date().toISOString(),live:true,hours:1})}>One hour</button></>;}
 render(<MonitorProvider session={session}><FrozenProbe/></MonitorProvider>);
 await act(async()=>{await vi.advanceTimersByTimeAsync(0);});
 expect(screen.getByText('2025-06-15T12:00:00.001Z')).toBeTruthy();
 expect(screen.getByText('false')).toBeTruthy();
 expect(mock.rpc).toHaveBeenCalledWith('history_frozen',{p_device_id:'device-a',p_from:'2025-06-15T06:00:00.001Z',p_to:'2025-06-15T12:00:00.001Z'});
 const calls=mock.rpc.mock.calls.length;
 await act(async()=>{await vi.advanceTimersByTimeAsync(120000);});
 expect(mock.rpc.mock.calls.length).toBe(calls);
 expect(mock.channel).not.toHaveBeenCalled();
 await act(async()=>{screen.getByText('One hour').click();await vi.advanceTimersByTimeAsync(0);});
 expect(mock.rpc).toHaveBeenCalledWith('history_frozen',{p_device_id:'device-a',p_from:'2025-06-15T11:00:00.001Z',p_to:'2025-06-15T12:00:00.001Z'});
});
