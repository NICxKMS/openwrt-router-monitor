// @vitest-environment jsdom
import {afterEach,describe,it,expect,vi} from 'vitest';
import {render,screen,fireEvent,waitFor,cleanup} from '@testing-library/react';
import V2DeviceExport from './V2DeviceExport';
import {exportSections} from '../lib/v2-device-export';
const mocks=vi.hoisted(()=>({rpc:vi.fn(),read:vi.fn()}));
vi.mock('../lib/client',()=>({db:{schema:()=>({rpc:(name:string,args:unknown)=>{mocks.rpc(name,args);return {abortSignal:(signal:AbortSignal)=>mocks.read(args,signal)};}})}}));
const id='00000000-0000-4000-8000-000000000001',snapshot={active_producer:'9007199254740993',state_revision:'7',revision:'9007199254740994',retention_epoch:'2'};
const response=(a:Record<string,unknown>,extra:Record<string,unknown>={})=>({error:null,data:{device_id:id,section:a.p_section,snapshot,reset_required:false,observed_at:'2026-12-01T00:00:00Z',rows:[{rx_bytes:'18446744073709551615'}],has_more:false,next:null,numeric_encoding:'top-level SQL numbers are decimal strings; nested wire JSON preserves its original encoding',consistency:'telemetry revision guarded; mutable control rows observed per page; not a database backup',...extra}});
// Actual monitor_v2.device_export_page on snapshot drift returns only FOUR fields.
const resetResponse=(a:Record<string,unknown>)=>({error:null,data:{device_id:id,section:a.p_section,snapshot,reset_required:true}});
const btn=(name:string)=>screen.getByRole('button',{name}) as HTMLButtonElement;
const blob=vi.fn(),click=vi.fn(),revoke=vi.fn();
function setup(){const onLock=vi.fn();const view=render(<V2DeviceExport id={id} disabled={false} onLock={onLock}/>);return {onLock,...view};}
afterEach(()=>{cleanup();vi.restoreAllMocks();vi.unstubAllGlobals();vi.resetAllMocks();delete (window as any).showSaveFilePicker;});
describe('retained export UI',()=>{
 it('does not read eagerly and downloads bounded JSONL with clear saving status',async()=>{
  vi.stubGlobal('URL',class extends URL{static createObjectURL=blob.mockReturnValue('blob:fixture');static revokeObjectURL=revoke;});
  vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(click);
  mocks.read.mockImplementation(async a=>response(a));
  const {onLock}=setup();
  expect(mocks.rpc).not.toHaveBeenCalled();
  fireEvent.click(btn('Download first export part'));
  await screen.findByText(/verify that your browser saved it/);
  expect(mocks.rpc).toHaveBeenCalledTimes(exportSections.length);
  expect(blob).toHaveBeenCalledTimes(1);expect(click).toHaveBeenCalledTimes(1);
  expect(onLock.mock.calls).toEqual([[true],[false]]);
  expect(screen.getByText(/verify that your browser saved it/)).toBeTruthy();
  expect(screen.queryByRole('button',{name:'Download next export part'})).toBeNull();
  const checklist=screen.getByRole('heading',{name:'Verify your files'});
  expect(checklist).toBeTruthy();
  expect(screen.getByText('Check the exported part in your chosen destination.')).toBeTruthy();
  expect(screen.getByText('Verify the export ID and that the final footer says complete.')).toBeTruthy();
  const receipt=screen.getByText(/verify that your browser saved it/);
  expect(receipt.compareDocumentPosition(checklist)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
  expect(screen.queryByText('Section count is not a measure of total bytes or time remaining.')).toBeNull();
 });
 it('cancels a held read and releases the lock without downloading',async()=>{
  let signal:AbortSignal|undefined;
  mocks.read.mockImplementation(async (_a,s:AbortSignal)=>{signal=s;return new Promise((_resolve,reject)=>s.addEventListener('abort',()=>reject(new DOMException('Cancelled','AbortError')),{once:true}));});
  const {onLock}=setup();
  fireEvent.click(btn('Download first export part'));
  await waitFor(()=>expect(signal).toBeDefined());
  fireEvent.click(btn('Cancel current part'));
  await screen.findByText(/Export cancelled/);
  expect(signal?.aborted).toBe(true);expect(mocks.rpc).toHaveBeenCalledTimes(1);expect(onLock.mock.calls).toEqual([[true],[false]]);
 });
 it('releases the lock on unmount during a held read',async()=>{
  let signal:AbortSignal|undefined;
  mocks.read.mockImplementation(async (_a,s:AbortSignal)=>{signal=s;return new Promise((_r,reject)=>s.addEventListener('abort',()=>reject(new DOMException('Cancelled','AbortError')),{once:true}));});
  const {onLock,unmount}=setup();fireEvent.click(btn('Download first export part'));
  await waitFor(()=>expect(signal).toBeDefined());unmount();
  expect(signal?.aborted).toBe(true);expect(onLock.mock.calls).toEqual([[true],[false]]);
 });
 it('treats file-picker dismissal as cancellation without starting a read',async()=>{
  (window as any).showSaveFilePicker=vi.fn().mockRejectedValue(new DOMException('The operation was aborted','AbortError'));
  const {onLock}=setup();fireEvent.click(btn('Stream retained data to file'));
  await screen.findByText('Export cancelled. No new part was started.');
  expect(screen.queryByRole('alert')).toBeNull();expect(mocks.rpc).not.toHaveBeenCalled();
  expect(onLock.mock.calls).toEqual([[true],[false]]);
 });
 it('aborts an incomplete streamed file on snapshot reset',async()=>{
  const writable={write:vi.fn().mockResolvedValue(undefined),close:vi.fn(),abort:vi.fn().mockResolvedValue(undefined)};
  (window as any).showSaveFilePicker=vi.fn().mockResolvedValue({createWritable:vi.fn().mockResolvedValue(writable)});
  mocks.read.mockImplementation(async a=>resetResponse(a));
  const {onLock}=setup();fireEvent.click(btn('Stream retained data to file'));
  await screen.findByText(/Telemetry changed during export/);
  expect(writable.abort).toHaveBeenCalledTimes(1);expect(writable.close).not.toHaveBeenCalled();
  expect(onLock.mock.calls).toEqual([[true],[false]]);
 });
});

it('keeps incomplete local continuation when the restart review is declined',async()=>{
 vi.stubGlobal('URL',class extends URL{static createObjectURL=blob.mockReturnValue('blob:fixture');static revokeObjectURL=revoke;});
 vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(click);
 let page=0;
 mocks.read.mockImplementation(async a=>response(a,{has_more:true,next:[String(++page)]}));
 const confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
 setup();
 fireEvent.click(btn('Download first export part'));
 await screen.findByText(/More retained data remains/);
 const reads=mocks.rpc.mock.calls.length;
 expect(btn('Download next export part').disabled).toBe(false);
 fireEvent.click(btn('Start over with a new export'));
 expect(confirm).toHaveBeenCalledTimes(1);
 expect(btn('Download next export part').disabled).toBe(false);
 expect(mocks.rpc).toHaveBeenCalledTimes(reads);
 confirm.mockReturnValue(true);
 fireEvent.click(btn('Start over with a new export'));
 expect(btn('Download first export part').disabled).toBe(false);
 expect(mocks.rpc).toHaveBeenCalledTimes(reads);
 expect(click).toHaveBeenCalledTimes(1);
});

it.each([
 ['missing owner-verified numeric encoding',{numeric_encoding:undefined}],
 ['incorrect consistency claim',{consistency:'a transactional restore backup'}],
 ['unexpected extra export source field',{unreviewed_private_field:'untrusted'}],
])('rejects HTTP200 export part with %s without downloading or confirming a save',async(_name,untrusted)=>{
 vi.stubGlobal('URL',class extends URL{static createObjectURL=blob.mockReturnValue('blob:fixture');static revokeObjectURL=revoke;});
 vi.spyOn(HTMLAnchorElement.prototype,'click').mockImplementation(click);
 mocks.read.mockImplementation(async args=>response(args,untrusted));
 const {onLock}=setup();
 fireEvent.click(btn('Download first export part'));
 await screen.findByText('Unexpected device export response.');
 expect(mocks.rpc).toHaveBeenCalledTimes(1);
 expect(blob).not.toHaveBeenCalled();
 expect(click).not.toHaveBeenCalled();
 expect(onLock.mock.calls).toEqual([[true],[false]]);
 expect(screen.queryByText(/verify that your browser saved it/)).toBeNull();
});
