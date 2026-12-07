// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor} from '@testing-library/react';
import V2FirmwareCompare from './V2FirmwareCompare';
const {from}=vi.hoisted(()=>({from:vi.fn()}));
vi.mock('../lib/client',()=>({db:{schema:()=>({from})}}));
afterEach(()=>{cleanup();vi.resetAllMocks();});
const owner='10000000-0000-4000-8000-000000000001',alien='20000000-0000-4000-8000-000000000001';
const bootA='30000000-0000-4000-8000-000000000001',bootB='30000000-0000-4000-8000-000000000002';
const inventory=(device_id:string)=>[
 {device_id,boot_id:bootA,version:'v1',revision:'A',kernel:'6.18',agent_version:'alpha',source_commit:'abc'},
 {device_id,boot_id:bootB,version:'v2',revision:'B',kernel:'6.18',agent_version:'alpha',source_commit:'def'}];
function rowQuery(rows:unknown[],singular=false){
 const q:any={select:()=>q,eq:()=>q,order:()=>q,limit:()=>q,
  abortSignal:()=>singular?q:Promise.resolve({data:rows,error:null}),
  single:()=>Promise.resolve({data:rows[0],error:null})};
 return q;
}
it('rejects foreign-device inventory rows instead of showing them as this device boots',async()=>{
 from.mockImplementation((table:string)=>{expect(table).toBe('structural_versions');return rowQuery(inventory(alien));});
 render(<V2FirmwareCompare id={owner}/>);
 expect((await screen.findByRole('alert')).textContent).toContain('Invalid retained inventory identity');
 expect(screen.queryByRole('combobox',{name:'Baseline boot'})).toBeNull();
});
it('accepts two retained boot inventories when explicit returned device identity matches',async()=>{
 from.mockImplementation((table:string)=>{expect(table).toBe('structural_versions');return rowQuery(inventory(owner));});
 render(<V2FirmwareCompare id={owner}/>);
 expect(await screen.findByRole('combobox',{name:'Baseline boot'})).toBeTruthy();
 expect(screen.getAllByRole('option',{name:/v2/})).toHaveLength(2);
});
it('rejects foreign device_live revision instead of basing a comparison on a different router receipt',async()=>{
 from.mockImplementation((table:string)=>{
  if(table==='structural_versions')return rowQuery(inventory(owner));
  if(table==='device_live')return rowQuery([{device_id:alien,commit_revision:'15',retention_epoch:'2'}],true);
  throw Error('Comparison should stop after mismatched snapshot');
 });
 render(<V2FirmwareCompare id={owner}/>);
 const baseline=await screen.findByRole('combobox',{name:'Baseline boot'});
 fireEvent.change(baseline,{target:{value:bootA}});
 fireEvent.change(screen.getByRole('combobox',{name:'Comparison boot'}),{target:{value:bootB}});
 fireEvent.click(screen.getByRole('button',{name:'Compare boots'}));
 expect((await screen.findByRole('alert')).textContent).toContain('Invalid comparison snapshot');
});
it('rejects producer identity returned for foreign device, before requesting any observation rows',async()=>{
 from.mockImplementation((table:string)=>{
  if(table==='structural_versions')return rowQuery(inventory(owner));
  if(table==='device_live')return rowQuery([{device_id:owner,commit_revision:'15',retention_epoch:'2'}],true);
  if(table==='producers')return rowQuery([{id:'10',device_id:alien,boot_id:bootA}]);
  throw Error('Must refuse unowned producer before observation fetch');
 });
 render(<V2FirmwareCompare id={owner}/>);
 fireEvent.change(await screen.findByRole('combobox',{name:'Baseline boot'}),{target:{value:bootA}});
 fireEvent.change(screen.getByRole('combobox',{name:'Comparison boot'}),{target:{value:bootB}});
 fireEvent.click(screen.getByRole('button',{name:'Compare boots'}));
 expect((await screen.findByRole('alert')).textContent).toContain('Invalid retained producer identity');
});


it('accepts exact owner+boot producer source and keeps a genuine zero CPU sample in matched bins',async()=>{
 let obsReads=0,snapshotReads=0;
 from.mockImplementation((table:string)=>{
  let selectedBoot=bootA,selectedProducer='10';
  const q:any={select:()=>q,eq:(key:string,value:string)=>{if(key==='boot_id')selectedBoot=value;return q;},
   in:(_:string,keys:string[])=>{selectedProducer=keys[0];return q;},
   order:()=>q,limit:()=>q,lte:()=>q,gte:()=>q,lt:()=>q,
   abortSignal:()=>table==='device_live'?q:Promise.resolve({data:
    table==='structural_versions'?inventory(owner):
    table==='producers'?[{id:selectedBoot===bootA?'10':'20',device_id:owner,boot_id:selectedBoot}]:
    table==='observations'?(obsReads++,[{producer_key:selectedProducer,seq:1,source_ms:310000,interval_start_ms:300000,status:1,cpu_pct:selectedProducer==='10'?0:20}]):
    [],error:null}),
   single:()=>{snapshotReads++;return Promise.resolve({data:{device_id:owner,commit_revision:'15',retention_epoch:'2'},error:null});}};
  return q;
 });
 render(<V2FirmwareCompare id={owner}/>);
 fireEvent.change(await screen.findByRole('combobox',{name:'Baseline boot'}),{target:{value:bootA}});
 fireEvent.change(screen.getByRole('combobox',{name:'Comparison boot'}),{target:{value:bootB}});
 fireEvent.click(screen.getByRole('button',{name:'Compare boots'}));
 expect(await screen.findByRole('img',{name:'Matched uptime bin comparison chart'})).toBeTruthy();
 expect(screen.getByText(/1 of 55 one-minute uptime bins/)).toBeTruthy();
 expect(screen.getByRole('heading',{name:'0 %'})).toBeTruthy();
 expect(screen.getByRole('heading',{name:'20 %'})).toBeTruthy();
 expect(obsReads).toBe(2);
 expect(snapshotReads).toBe(2);
});
it('rejects an otherwise valid owner producer returned for the wrong boot without reading observations',async()=>{
 let reads=0;
 from.mockImplementation((table:string)=>{
  let selectedBoot=bootA;
  const q:any={select:()=>q,eq:(key:string,v:string)=>{if(key==='boot_id')selectedBoot=v;return q;},
   order:()=>q,limit:()=>q,
   abortSignal:()=>table==='device_live'?q:Promise.resolve({data:
    table==='structural_versions'?inventory(owner):
    table==='producers'?[{id:'10',device_id:owner,boot_id:selectedBoot===bootA?bootB:bootA}]:
    (reads++,[]),error:null}),
   single:()=>Promise.resolve({data:{device_id:owner,commit_revision:'15',retention_epoch:'2'},error:null})};
  return q;
 });
 render(<V2FirmwareCompare id={owner}/>);
 fireEvent.change(await screen.findByRole('combobox',{name:'Baseline boot'}),{target:{value:bootA}});
 fireEvent.change(screen.getByRole('combobox',{name:'Comparison boot'}),{target:{value:bootB}});
 fireEvent.click(screen.getByRole('button',{name:'Compare boots'}));
 expect((await screen.findByRole('alert')).textContent).toContain('Invalid retained producer identity');
 expect(reads).toBe(0);
});

it.each([
 ['true zero available memory',0,true],
 ['invalid available memory exceeding its reported total',120,false],
] as const)('uses exact owner memory source total for %s',async(_description,left,hasMatched)=>{
 let obsReads=0,snapshotReads=0,projectionReads=0;
 from.mockImplementation((table:string)=>{
  let selectedBoot=bootA,selectedProducer='10';
  const q:any={select:(columns:string)=>{
   if(table==='observations'){
    expect(columns).toContain('mem_available_kb,mem_total_kb');
    expect(columns).not.toContain('cpu_pct');
    projectionReads++;
   }
   return q;
  },eq:(column:string,value:unknown)=>{
   if(column==='boot_id')selectedBoot=String(value);
   if(table==='observations'&&column==='stream_id')expect(value).toBe(2);
   return q;
  },in:(_:string,keys:string[])=>{selectedProducer=keys[0];return q;},
   order:()=>q,limit:()=>q,lte:()=>q,gte:()=>q,lt:()=>q,
   abortSignal:()=>table==='device_live'?q:Promise.resolve({data:
    table==='structural_versions'?inventory(owner):
    table==='producers'?[{id:selectedBoot===bootA?'10':'20',device_id:owner,boot_id:selectedBoot}]:
    table==='observations'?(obsReads++,[{producer_key:selectedProducer,seq:1,source_ms:310000,interval_start_ms:null,status:1,
     mem_available_kb:selectedProducer==='10'?left:20,mem_total_kb:100}]):[],error:null}),
   single:()=>{snapshotReads++;return Promise.resolve({data:{device_id:owner,commit_revision:'15',retention_epoch:'2'},error:null})}};
  return q;
 });
 render(<V2FirmwareCompare id={owner}/>);
 fireEvent.change(await screen.findByRole('combobox',{name:'Baseline boot'}),{target:{value:bootA}});
 fireEvent.change(screen.getByRole('combobox',{name:'Comparison boot'}),{target:{value:bootB}});
 fireEvent.change(screen.getByRole('combobox',{name:'Comparison metric'}),{target:{value:'memory'}});
 fireEvent.click(screen.getByRole('button',{name:'Compare boots'}));
 if(hasMatched){
  expect(await screen.findByRole('img',{name:'Matched uptime bin comparison chart'})).toBeTruthy();
  expect(screen.getByRole('heading',{name:'0 KiB'})).toBeTruthy();
  expect(screen.getByRole('heading',{name:'20 KiB'})).toBeTruthy();
 }else{
  expect(await screen.findByText(/No overlapping numeric uptime bins/)).toBeTruthy();
  expect(screen.queryByRole('img',{name:'Matched uptime bin comparison chart'})).toBeNull();
 }
 expect(obsReads).toBe(2);
 expect(projectionReads).toBe(2);
 expect(snapshotReads).toBe(2);
});
