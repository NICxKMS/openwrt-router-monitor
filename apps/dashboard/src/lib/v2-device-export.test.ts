import {describe,it,expect,vi} from 'vitest';
import {beginDeviceExport,exportSections,writeDeviceExportPart} from './v2-device-export';
const device='00000000-0000-4000-8000-000000000001',snapshot={active_producer:'9007199254740993',state_revision:'7',revision:'9007199254740994',retention_epoch:'2'};
const readPage=(args:Record<string,unknown>,extra:Record<string,unknown>={})=>({device_id:device,section:args.p_section,snapshot,reset_required:false,observed_at:'2026-12-01T00:00:00Z',rows:[{rx_bytes:'18446744073709551615',tx_bytes:'0',missing:null}],has_more:false,next:null,numeric_encoding:'top-level SQL numbers are decimal strings; nested wire JSON preserves its original encoding',consistency:'telemetry revision guarded; mutable control rows observed per page; not a database backup',...extra});
const resetPage=(args:Record<string,unknown>,extra:Record<string,unknown>={})=>({
 device_id:device,section:args.p_section,snapshot,reset_required:true,...extra
});
it('honors actual PostgreSQL short four-field reset response and refuses longer forged reset envelope',async()=>{
 const state=beginDeviceExport(device),written:string[]=[];
 const legitimate=async (args:Record<string,unknown>)=>resetPage(args);
 await expect(writeDeviceExportPart(state,legitimate,async value=>{written.push(value)},new AbortController().signal)).rejects.toThrow(/Telemetry changed during export/);
 expect(written.map(x=>JSON.parse(x).type)).toEqual(['manifest']);
 expect(state.section).toBe(0);
 for(const extra of [{unverified_private:'unexpected'},{rows:[]},{numeric_encoding:'unverified'}]){
  const output:string[]=[];
  await expect(writeDeviceExportPart(beginDeviceExport(device),async args=>resetPage(args,extra),async x=>{output.push(x)},new AbortController().signal)).rejects.toThrow(/Invalid export reset|Unexpected device export/);
  expect(output.map(x=>JSON.parse(x).type)).toEqual(['manifest']);
 }
});
describe('bounded retained device export',()=>{
 it('preserves section manifest, exact strings and complete footer only at the last section',async()=>{
  const load=vi.fn(async args=>readPage(args)),lines:string[]=[];
  const r=await writeDeviceExportPart(beginDeviceExport(device),load,async v=>{lines.push(v);},new AbortController().signal);
  expect(r.complete).toBe(true);expect(r.reads).toBe(exportSections.length);
  expect(load.mock.calls[0][0]).toMatchObject({p_snapshot:null,p_after:null,p_limit:100});
  expect(load.mock.calls[1][0]).toMatchObject({p_snapshot:snapshot,p_after:null});
  const entries=lines.map(x=>JSON.parse(x));
  expect(entries[0].type).toBe('manifest');expect(entries[1].rows[0]).toEqual({rx_bytes:'18446744073709551615',tx_bytes:'0',missing:null});
  expect(entries.at(-1)).toMatchObject({type:'footer',complete:true,continuation:null,snapshot});
 });
 it('resumes an exact cursor and never advances incomplete sections',async()=>{
  const load=vi.fn(async args=>readPage(args,args.p_after?{}:{has_more:true,next:['9007199254740993']}));
  const lines:string[]=[];
  const first=await writeDeviceExportPart(beginDeviceExport(device),load,async v=>{lines.push(v);},new AbortController().signal,{reads:1,bytes:8*1024*1024});
  expect(first.complete).toBe(false);expect(first.state.section).toBe(0);expect(first.state.cursor).toEqual(['9007199254740993']);
  const next=await writeDeviceExportPart(first.state,load,async v=>{lines.push(v);},new AbortController().signal,{reads:1,bytes:8*1024*1024});
  expect(load.mock.calls[1][0]).toMatchObject({p_snapshot:snapshot,p_after:['9007199254740993']});
  expect(next.state.section).toBe(1);expect(next.state.counts.device).toBe(2);expect(next.state.id).toBe(first.state.id);
 });
 it('refuses snapshot drift, nonprogressing cursor and wrong scope',async()=>{
  const initial=beginDeviceExport(device);
  await expect(writeDeviceExportPart(initial,async a=>readPage(a,{device_id:'wrong'}),async()=>{},new AbortController().signal)).rejects.toThrow(/Unexpected/);
  await expect(writeDeviceExportPart(initial,async a=>resetPage(a),async()=>{},new AbortController().signal)).rejects.toThrow(/changed/);
  await expect(writeDeviceExportPart(initial,async a=>readPage(a,{has_more:true,next:['1']}),async()=>{},new AbortController().signal)).rejects.toThrow(/continuation/);
  expect(initial.section).toBe(0);expect(initial.snapshot).toBeNull();
 });
 it('never writes completion after cancellation or writer failure',async()=>{
  const controller=new AbortController(),lines:string[]=[];
  await expect(writeDeviceExportPart(beginDeviceExport(device),async a=>{controller.abort();return readPage(a);},async v=>{lines.push(v);},controller.signal)).rejects.toThrow();
  expect(lines).toHaveLength(1);expect(lines[0]).not.toContain('"type":"footer"');
  const state=beginDeviceExport(device);
  await expect(writeDeviceExportPart(state,async a=>readPage(a),async v=>{if(v.includes('"type":"page"'))throw new Error('Disk full');},new AbortController().signal)).rejects.toThrow('Disk full');
  expect(state.section).toBe(0);expect(state.counts).toEqual({});
 });
});

it('refuses an incomplete or unprojected Postgres device_export_page HTTP200 envelope before emitting any page',async()=>{
 const cases=[
  {label:'missing SQL numeric encoding description',changes:{numeric_encoding:undefined}},
  {label:'missing SQL consistency provenance',changes:{consistency:undefined}},
  {label:'unexpected unselected secret field',changes:{unexpected_secret:'should never be in source RPC'}},
  {label:'wrong numeric encoding attestation',changes:{numeric_encoding:'JSON numbers coerced to binary64'}},
  {label:'wrong consistency attestation',changes:{consistency:'Transactional verified backup'}},
 ];
 for(const {label,changes} of cases){
  const initial=beginDeviceExport(device),records:string[]=[];
  await expect(writeDeviceExportPart(initial,async args=>readPage(args,changes),async text=>{records.push(text)},new AbortController().signal),label).rejects.toThrow(/Invalid export|Unexpected device export/);
  expect(records).toHaveLength(1);
  expect(JSON.parse(records[0]).type).toBe('manifest');
  expect(initial.section).toBe(0);
  expect(initial.snapshot).toBeNull();
 }
});
it('retains verified SQL numeric encoding descriptors and exact uint64 source rows without changing manifest scope',async()=>{
 const records:string[]=[];
 const result=await writeDeviceExportPart(beginDeviceExport(device),async args=>readPage(args,{
   numeric_encoding:'top-level SQL numbers are decimal strings; nested wire JSON preserves its original encoding',
   consistency:'telemetry revision guarded; mutable control rows observed per page; not a database backup'
 }),async text=>{records.push(text)},new AbortController().signal);
 expect(result.complete).toBe(true);
 expect(records.map(x=>JSON.parse(x)).filter(x=>x.type==='page')).toHaveLength(exportSections.length);
 expect(JSON.parse(records[1]).rows[0].rx_bytes).toBe('18446744073709551615');
 expect(JSON.parse(records.at(-1)!).complete).toBe(true);
});
it('defers a page without advancing its cursor when the part byte budget is exhausted',async()=>{
 const load=vi.fn(async(args:Record<string,unknown>)=>readPage(args,{rows:[{message:'x'.repeat(900000)}]}));
 const lines:string[]=[];
 const first=await writeDeviceExportPart(beginDeviceExport(device),load,async v=>{lines.push(v);},new AbortController().signal,{reads:64,bytes:2*1024*1024});
 expect(first.complete).toBe(false);expect(first.state.section).toBe(2);
 expect(first.reads).toBe(3);
 expect(first.bytes).toBeLessThanOrEqual(2*1024*1024);
 const next=await writeDeviceExportPart(first.state,load,async()=>{},new AbortController().signal,{reads:1,bytes:2*1024*1024});
 expect(next.state.section).toBe(3);
 expect(load.mock.calls[2][0]).toEqual(load.mock.calls[3][0]);
});

it('includes opaque billing identities and nested exact dynamic boundary values',async()=>{
 const scope='uplink:'+ 'a'.repeat(32),rows={billing_scopes:[{scope,first_received_at:'2026-12-01T00:00:00Z'}],billing_boundaries:[{dynamic_scopes:{[scope]:{rx_bytes:'18446744073709551615',tx_bytes:'0'}}}]};
 const lines:string[]=[];
 await writeDeviceExportPart(beginDeviceExport(device),async args=>readPage(args,{rows:rows[args.p_section as keyof typeof rows]??[]}),async v=>{lines.push(v);},new AbortController().signal);
 const parsed=lines.map(x=>JSON.parse(x));
 expect(parsed[0].sections).toContain('billing_scopes');
 for(const [section,value] of Object.entries(rows))expect(parsed.find(x=>x.section===section).rows).toEqual(value);
});


it('refuses invalid owner page civil timestamps and offset-less time without writing a page or completion marker',async()=>{
 const malformed=[
  '2026-02-30T18:00:00Z',
  '2026-04-31T00:00:00+05:30',
  '2026-12-06T00:00:00',
  '2026-12-06T00:00:00+24:00',
  'not-an-instant',
 ];
 for(const observed_at of malformed){
  const initial=beginDeviceExport(device),writes:string[]=[];
  const load=vi.fn(async args=>readPage(args,{observed_at}));
  await expect(writeDeviceExportPart(initial,load,async v=>{writes.push(v);},new AbortController().signal)).rejects.toThrow(/Invalid export page/);
  expect(load).toHaveBeenCalledTimes(1);
  expect(writes).toHaveLength(1);
  expect(JSON.parse(writes[0]).type).toBe('manifest');
  expect(initial).toMatchObject({section:0,cursor:null,snapshot:null,counts:{},part:1});
 }
});

it('accepts real leap day and offsets including fractional seconds without changing exact exported values',async()=>{
 const times=['2024-02-29T23:59:59+05:30','2026-12-06T18:00:00.123456Z','2026-12-06T18:00:00.123456-08:00'];
 for(const observed_at of times){
  const outputs:string[]=[];
  const r=await writeDeviceExportPart(beginDeviceExport(device),async args=>readPage(args,{observed_at}),async v=>{outputs.push(v);},new AbortController().signal);
  expect(r.complete).toBe(true);
  expect(outputs.map(x=>JSON.parse(x)).filter(x=>x.type==='page')).toHaveLength(exportSections.length);
  expect(JSON.parse(outputs[1]).observed_at).toBe(observed_at);
  expect(JSON.parse(outputs[1]).rows[0].rx_bytes).toBe('18446744073709551615');
 }
});
