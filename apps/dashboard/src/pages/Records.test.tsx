// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import React from 'react';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import {afterEach,beforeEach,describe,expect,it,vi} from 'vitest';
import type {TimeRange} from '../lib/model';
const fixture=vi.hoisted(()=>({monitor:{} as Record<string,unknown>,queries:vi.fn(),response:null as Promise<{data:unknown[]|null;error:{message:string}|null}>|null}));
vi.mock('../lib/client',()=>({ownerApi:vi.fn(),db:{from:(table:string)=>{
 const data=Array.from({length:table==='system_logs'?51:21},(_,index)=>({id:'row-'+index,device_id:'device-a',boot_id:'boot-a',received_at:'2026-11-25T01:00:00Z',created_at:'2026-11-25T01:00:00Z',severity:5,service:'fixture',message:'Synthetic test observation',count:1,payload:{fixture:true,packages:'base-files - 1'},object_path:null}));
 let selection='',id:string|undefined,ids:string[]|undefined;
 const builder:Record<string,unknown>={
  then:(resolve:(value:unknown)=>unknown,reject:(error:unknown)=>unknown)=>(fixture.response||Promise.resolve({data,error:null})).then(response=>{
    if(table!=='diagnostics'||!response.data)return response;
    let records=response.data as Record<string,unknown>[];
    if(id)records=records.filter(r=>r.id===id);
    if(ids)records=records.filter(r=>ids!.includes(String(r.id)));
    if(selection.includes('kind:payload')){
      records=records.map(({payload,...row})=>({...row,kind:(payload as Record<string,unknown>)?.kind,request_id:(payload as Record<string,unknown>)?.request_id}));
    }
    return {...response,data:records};
  }).then(resolve,reject)
 };
 for(const method of ['select','eq','in','gte','lte','order','limit','or','ilike','range','abortSignal'])builder[method]=(...args:unknown[])=>{
  fixture.queries(table,method,...args);
  if(method==='select')selection=String(args[0]);
  if(method==='eq'&&args[0]==='id')id=String(args[1]);
  if(method==='in'&&args[0]==='id')ids=args[1] as string[];
  return builder;
 };
 return builder;
}}}));
vi.mock('../lib/data',async importOriginal=>({...await importOriginal<typeof import('../lib/data')>(),useMonitor:()=>fixture.monitor}));
import {Diagnostics,Logs} from './Records';
const initialRange:TimeRange={from:'2026-11-24T20:00:00Z',to:'2026-11-25T02:00:00Z',live:true,hours:6};
beforeEach(()=>{vi.clearAllMocks();fixture.response=null;fixture.monitor={device:{id:'device-a'},range:initialRange,zone:'Asia/Kolkata',refreshAt:Date.parse(initialRange.to)};});
afterEach(()=>cleanup());
function advanceLiveRange(){fixture.monitor={...fixture.monitor,refreshAt:Date.parse('2026-11-25T02:00:30Z'),range:{...initialRange,from:'2026-11-24T20:00:30Z',to:'2026-11-25T02:00:30Z'}};}
describe('stable bounded pagination',()=>{
 it('keeps the log cursor and freezes its bounds while a live clock advances',async()=>{const view=render(<Logs/>);await waitFor(()=>expect(screen.getByRole('button',{name:'Next 50'})).not.toBeDisabled());fireEvent.click(screen.getByRole('button',{name:'Next 50'}));await waitFor(()=>expect(screen.getByText(/Page 2/)).toBeTruthy());advanceLiveRange();view.rerender(<Logs/>);await waitFor(()=>expect(screen.getByText(/Page 2/)).toBeTruthy());expect(screen.getByText(/window fixed while paging/)).toBeTruthy();expect(fixture.queries).not.toHaveBeenCalledWith('system_logs','gte','received_at','2026-11-24T20:00:30Z');fixture.monitor={...fixture.monitor,range:{...initialRange,hours:24}};view.rerender(<Logs/>);await waitFor(()=>expect(screen.getByText(/Page 1/)).toBeTruthy());});
 it('keeps the diagnostic page during live refresh and releases bounds on return',async()=>{const view=render(<Diagnostics/>);await waitFor(()=>expect(screen.getByRole('button',{name:'Next'})).not.toBeDisabled());fireEvent.click(screen.getByRole('button',{name:'Next'}));await waitFor(()=>expect(screen.getByText(/Page 2/)).toBeTruthy());advanceLiveRange();view.rerender(<Diagnostics/>);await waitFor(()=>expect(screen.getByText(/Page 2/)).toBeTruthy());expect(fixture.queries).not.toHaveBeenCalledWith('diagnostics','gte','created_at','2026-11-24T20:00:30Z');fireEvent.click(screen.getByRole('button',{name:'Previous'}));await waitFor(()=>expect(screen.getByText(/Page 1/)).toBeTruthy());expect(fixture.queries).toHaveBeenCalledWith('diagnostics','gte','created_at','2026-11-24T20:00:30Z');});
});

it('keeps opened diagnostic accordions expanded when live polling refreshes rows', async () => {
  const view = render(<Diagnostics />);
  await waitFor(() => expect(screen.getAllByText(/Received in cloud/).length).toBeGreaterThan(0));
  const firstDetails = document.querySelector('details.record') as HTMLDetailsElement;
  fireEvent.click(firstDetails.querySelector('summary')!);
  expect(firstDetails.open).toBe(true);
  await waitFor(()=>expect(screen.getAllByText(/Installed packages/)).toHaveLength(1));
  fireEvent.click(screen.getByText(/Installed packages/));
  await screen.findByText('base-files - 1');
  let resolve!: (value: { data: unknown[]; error: null }) => void;
  fixture.response = new Promise((done) => { resolve = done; });
  fixture.monitor = { ...fixture.monitor, tick: 1, refreshAt:Date.parse('2026-11-25T02:02:00Z'), range: { ...initialRange, from: '2026-11-24T20:02:00Z', to: '2026-11-25T02:02:00Z' } };
  view.rerender(<Diagnostics />);
  resolve({ data: [{ id: 'row-0', device_id: 'device-a', boot_id: 'boot-a', created_at: '2026-11-25T01:00:00Z', object_path: null, payload: { packages: 'refreshed-package - 2' } }], error: null });
  await waitFor(()=>expect(screen.getAllByText(/Received in cloud/)).toHaveLength(1));
  expect(screen.getByText('base-files - 1')).toBeInTheDocument();
  expect(fixture.queries.mock.calls.filter(([table,method,projection])=>table==='diagnostics'&&method==='select'&&projection==='id,payload')).toHaveLength(1);
  expect((document.querySelector('details.record') as HTMLDetailsElement).open).toBe(true);
  expect((screen.getByText(/Installed packages/).closest('details') as HTMLDetailsElement).open).toBe(true);
});

for(const [name,Page] of [['logs',Logs],['diagnostics',Diagnostics]] as const){
 it(`blocks stale ${name} exports from the first commit of a window change`,async()=>{
  const commits:boolean[][]=[];
  const exportButtons=()=>['CSV','JSON'].map(format=>screen.getByRole<HTMLButtonElement>('button',{name:new RegExp("^Export "+format+":")}));
  const page=()=> <React.Profiler id={name} onRender={()=>commits.push(exportButtons().map(button=>button.disabled))}><Page/></React.Profiler>;
  const view=render(page());
  await waitFor(()=>expect(exportButtons()[0]).not.toBeDisabled());
  fireEvent.click(screen.getByRole('button',{name:name==='logs'?'Next 50':'Next'}));
  await waitFor(()=>{expect(screen.getByText(/Page 2/)).toBeTruthy();expect(exportButtons()[0]).not.toBeDisabled();});
  let resolve!:(value:{data:null;error:{message:string}})=>void;
  fixture.response=new Promise(yes=>{resolve=yes;});
  fixture.monitor={...fixture.monitor,range:{...initialRange,live:false,from:'2026-11-23T00:00:00Z',to:'2026-11-24T00:00:00Z'}};
  commits.length=0;
  view.rerender(page());
  expect(commits[0]).toEqual([true,true]);
  await waitFor(()=>expect(screen.getByText('Loading observations…')).toBeTruthy());
  expect(exportButtons().every(button=>button.disabled)).toBe(true);
  resolve({data:null,error:{message:'Current window could not be loaded'}});
  await waitFor(()=>expect(screen.getByRole('alert')).toHaveTextContent('Current window could not be loaded'));
  expect(exportButtons().every(button=>button.disabled)).toBe(true);
  fixture.response=null;
  fixture.monitor={...fixture.monitor,device:{id:'device-b'}};
  commits.length=0;
  view.rerender(page());
  expect(commits[0]).toEqual([true,true]);
  await waitFor(()=>expect(exportButtons().every(button=>!button.disabled)).toBe(true));
 });
}

it('renders hardware counter domains, missing sources and reporting bounds',async()=>{
 fixture.response=Promise.resolve({data:[{id:'hardware',boot_id:'boot-a',created_at:'2026-11-25T01:00:00Z',payload:{kind:'ppe',snapshot:{started_uptime_s:10,finished_uptime_s:12,sources:{
  qm:{status:'observed_sparse',total_rows:300,rows:[{scope:'queue',index:299,counters:{tx:'100',pending:'2',drops:'1'}}]},
  bm:{status:'unavailable',rows:[]}
 }}}}],error:null});
 render(<Diagnostics/>);
 await screen.findByText(/Qualcomm PPE/);
 fireEvent.click(document.querySelector('details.record summary')!);
 await screen.findByText(/299 rows not included/);
 expect(screen.getByText(/299 rows not included/)).toBeInTheDocument();
 expect(screen.getByText(/Interface unavailable/)).toBeInTheDocument();
 expect(screen.getByText('299',{exact:true})).toBeInTheDocument();
});

it('limits automatic diagnostic reads to two-minute buckets and freezes actual loaded bounds',async()=>{
 const view=render(<Diagnostics/>);
 await waitFor(()=>expect(screen.getByRole('button',{name:'Next'})).not.toBeDisabled());
 const reads=()=>fixture.queries.mock.calls.filter(([table,method])=>table==='diagnostics'&&method==='select').length;
 expect(reads()).toBe(1);
 expect(fixture.queries).toHaveBeenCalledWith('diagnostics','select','id,device_id,boot_id,created_at,object_path,kind:payload->>kind,request_id:payload->>request_id');
 expect(document.querySelectorAll('.record .pkg-list')).toHaveLength(0);
 expect(screen.queryByText(/Installed packages/)).toBeNull();
 expect(screen.getByRole('button',{name:'Export JSON: diagnostics'})).not.toBeDisabled();
 for(const seconds of [30,60,90]){
  const offset=seconds*1000;
  fixture.monitor={...fixture.monitor,refreshAt:Date.parse(initialRange.to)+offset,range:{...initialRange,from:new Date(Date.parse(initialRange.from)+offset).toISOString(),to:new Date(Date.parse(initialRange.to)+offset).toISOString()}};
  view.rerender(<Diagnostics/>);
  await waitFor(()=>expect(screen.getByRole('button',{name:'Next'})).not.toBeDisabled());
  expect(reads()).toBe(1);
 }
 fireEvent.click(screen.getByRole('button',{name:'Next'}));
 await waitFor(()=>expect(reads()).toBe(2));
 expect(fixture.queries.mock.calls.filter(([table,method])=>table==='diagnostics'&&method==='range').at(-1)).toEqual(['diagnostics','range',20,40]);
 expect(fixture.queries.mock.calls.filter(([table,method])=>table==='diagnostics'&&method==='gte').at(-1)).toEqual(['diagnostics','gte','created_at',initialRange.from]);
 expect(fixture.queries.mock.calls.filter(([table,method])=>table==='diagnostics'&&method==='lte').at(-1)).toEqual(['diagnostics','lte','created_at',initialRange.to]);
});

it('checks diagnostics once at the next two-minute boundary rather than every telemetry tick',async()=>{
 const view=render(<Diagnostics/>);
 await waitFor(()=>expect(screen.getByRole('button',{name:'Next'})).not.toBeDisabled());
 const reads=()=>fixture.queries.mock.calls.filter(([table,method])=>table==='diagnostics'&&method==='select').length;
 for(const seconds of [30,60,90,120]){
  const offset=seconds*1000;
  fixture.monitor={...fixture.monitor,refreshAt:Date.parse(initialRange.to)+offset,range:{...initialRange,from:new Date(Date.parse(initialRange.from)+offset).toISOString(),to:new Date(Date.parse(initialRange.to)+offset).toISOString()}};
  view.rerender(<Diagnostics/>);
  await waitFor(()=>expect(reads()).toBe(seconds===120?2:1));
 }
 expect(fixture.queries.mock.calls.filter(([table,method])=>table==='diagnostics'&&method==='lte').at(-1)).toEqual(['diagnostics','lte','created_at','2026-11-25T02:02:00.000Z']);
});

it('fetches complete diagnostic payloads only on expansion or export, and rejects expired exports',async()=>{
 render(<Diagnostics/>);
 await waitFor(()=>expect(screen.getByRole('button',{name:'Export JSON: diagnostics'})).not.toBeDisabled());
 const selected=()=>fixture.queries.mock.calls.filter(([table,method])=>table==='diagnostics'&&method==='select').map(call=>call[2]);
 expect(selected()).toEqual(['id,device_id,boot_id,created_at,object_path,kind:payload->>kind,request_id:payload->>request_id']);
 fireEvent.click(document.querySelector('details.record summary')!);
 await screen.findByText(/Installed packages/);
 expect(selected()).toEqual(['id,device_id,boot_id,created_at,object_path,kind:payload->>kind,request_id:payload->>request_id','id,payload']);
 fixture.response=Promise.resolve({data:[{id:'row-0',device_id:'device-a',payload:{fixture:true}}],error:null});
 fireEvent.click(screen.getByRole('button',{name:'Export JSON: diagnostics'}));
 await screen.findByText('A diagnostic snapshot expired. Refresh the page before exporting.');
 expect(fixture.queries).toHaveBeenCalledWith('diagnostics','in','id',Array.from({length:20},(_,i)=>'row-'+i));
 expect(selected().at(-1)).toBe('id,device_id,boot_id,created_at,object_path,payload');
});

it('quick log filters do not submit unrelated uncommitted search text',async()=>{
 render(<Logs/>);
 await waitFor(()=>expect(screen.getByRole('button',{name:'Next 50'})).not.toBeDisabled());
 fireEvent.change(screen.getByLabelText('Message contains'),{target:{value:'unsubmitted draft'}});
 expect(screen.getByText(/Filter edits are not applied yet/)).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Error+'}));
 await waitFor(()=>expect(fixture.queries).toHaveBeenCalledWith('system_logs','lte','severity',3));
 expect(fixture.queries).not.toHaveBeenCalledWith('system_logs','ilike','message','%unsubmitted draft%');
 expect(screen.getByLabelText('Message contains')).toHaveValue('unsubmitted draft');
});


it('does not mount diagnostic payloads before expansion and filters package contents locally',async()=>{
 render(<Diagnostics/>);
 await waitFor(()=>expect(document.querySelectorAll('details.record')).toHaveLength(20));
 expect(screen.queryByText(/Installed packages/)).toBeNull();
 fireEvent.click(document.querySelector('details.record summary')!);
 fireEvent.click(await screen.findByText(/Installed packages/));
 const search=await screen.findByLabelText('Filter installed packages');
 fireEvent.change(search,{target:{value:'nonexistent'}});
 expect(screen.getByText('No matching packages')).toBeTruthy();
 fireEvent.change(search,{target:{value:'base-files'}});
 expect(screen.getByText('base-files - 1')).toBeTruthy();
});
