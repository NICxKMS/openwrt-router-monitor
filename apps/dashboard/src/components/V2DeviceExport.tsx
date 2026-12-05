import {useEffect,useRef,useState} from 'react';
import {db} from '../lib/client';
import {actionError} from '../lib/async';
import {beginDeviceExport,exportSections,writeDeviceExportPart,type ExportState} from '../lib/v2-device-export';
import {Button} from './ui/primitives';

type Writable={write:(text:string)=>Promise<void>;close:()=>Promise<void>;abort:()=>Promise<void>};
type SavePicker=(opts:{suggestedName:string;types:{description:string;accept:Record<string,string[]>}[]})=>Promise<{createWritable:()=>Promise<Writable>}>;
const savePicker=()=> (window as Window&{showSaveFilePicker?:SavePicker}).showSaveFilePicker;
function downloadPart(name:string,parts:string[]){
 const url=URL.createObjectURL(new Blob(parts,{type:'application/x-ndjson;charset=utf-8'})),a=document.createElement('a');
 a.href=url;a.download=name;
 try{document.body.appendChild(a);a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
}
export default function V2DeviceExport({id,disabled,onLock}:{id:string;disabled:boolean;onLock:(v:boolean)=>void}){
 const [state,setState]=useState<ExportState|null>(null),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState('');
 const running=useRef<AbortController|null>(null);
 const lock=useRef(onLock);lock.current=onLock;
 useEffect(()=>()=>{
  const controller=running.current;running.current=null;
  if(controller){controller.abort();lock.current(false);}
 },[id]);
 useEffect(()=>{
  const hidden=()=>{if(document.visibilityState!=='visible')running.current?.abort();};
  document.addEventListener('visibilitychange',hidden);return()=>document.removeEventListener('visibilitychange',hidden);
 },[]);
 const complete=state?.section===exportSections.length;
 async function run(stream:boolean){
  if(running.current||disabled||complete)return;
  const controller=new AbortController();running.current=controller;
  setBusy(true);setError('');setNotice('');onLock(true);
  const start=state??beginDeviceExport(id),name='nicx-v2-'+start.id+'-part-'+start.part+'.jsonl';
  let writable:Writable|undefined;
  const chunks:string[]=[];
  try{
   const picker=savePicker();
   if(stream){if(!picker)throw new Error('This browser does not support streaming file saves. Use bounded download parts.');
    let handle;
    try{handle=await picker.call(window,{suggestedName:name,types:[{description:'Router export JSON Lines',accept:{'application/x-ndjson':['.jsonl']}}]});}
    catch(e){if(e instanceof DOMException&&e.name==='AbortError'){if(running.current===controller)setNotice('Export cancelled. No new part was started.');return;}throw e;}
    controller.signal.throwIfAborted();writable=await handle.createWritable();
   }
   const result=await writeDeviceExportPart(start,async(args,signal)=>{
    const r=await db!.schema('monitor_v2').rpc('device_export_page',args).abortSignal(signal);
    if(r.error)throw new Error(r.error.message);return r.data;
   },async text=>{if(writable)await writable.write(text);else chunks.push(text);},controller.signal,stream?{reads:512,bytes:64*1024*1024}:undefined);
   controller.signal.throwIfAborted();
   if(writable)await writable.close();else downloadPart(name,chunks);
   if(running.current!==controller)return;
   setState(result.state);
   const saved=stream?'Part written.':'Part download requested; verify that your browser saved it.';
   setNotice(saved+' '+(result.complete?'All listed sections traversed. Keep every part with the same export ID and check the final footer. This is not a transactional restore backup.':'More retained data remains. Continue with the next part.'));
  }catch(e){
   if(writable)try{await writable.abort();}catch{}
   if(running.current===controller)setError(controller.signal.aborted?'Export cancelled. No new part is confirmed; any incomplete file must be discarded.':actionError(e));
  }finally{
   if(running.current===controller){running.current=null;setBusy(false);lock.current(false);}
  }
 }
 return <section className="stack ui04-export" aria-label="Export retained router data">
  <h3>Export retained router data</h3>
  <p className="small muted">Includes retained raw data and redacted detail, all numeric tiers, exact billing ledgers and owner-visible settings, alerts and diagnostics. Credentials, internal hashes, expired history and V1 archives are excluded. Export can be large and consumes your free-tier egress. Stop router uploads before starting; a telemetry revision or retention change requires restart. Settings and alerts are observed per page, not in one database transaction.</p>
  <p className="small muted">JSON Lines includes a manifest and a completion footer. On supported browsers, stream directly to a file (up to 64 MiB or 512 requests per action). Otherwise download bounded parts (up to 8 MiB or 64 requests per action). Keep every part of the same export ID, and check that the final footer says complete.</p>
  {state&&<div className="ui04-export-progress"><progress aria-label="Export sections completed" max={exportSections.length} value={Math.min(state.section,exportSections.length)}/><p role="status">{Math.min(state.section,exportSections.length)} of {exportSections.length} sections finished · {Object.values(state.counts).reduce((a,b)=>a+(b??0),0).toLocaleString()} rows · {state.part-1} parts requested. {complete?'All listed sections traversed.':exportSections[state.section][1]}</p></div>}
  <div className="ui04-action-row" role="group" aria-label="Export actions">
   {!!savePicker()&&<Button disabled={disabled||busy||complete} onClick={()=>void run(true)}>{state?'Stream next export part':'Stream retained data to file'}</Button>}
   <Button variant="default" disabled={disabled||busy||complete} onClick={()=>void run(false)}>{state?'Download next export part':'Start retained data export'}</Button>
   {busy&&<Button onClick={()=>running.current?.abort()}>Cancel export</Button>}
   {state&&!busy&&<Button disabled={disabled} onClick={()=>{setState(null);setNotice('Previous export parts are separate; do not combine them with a new export.');setError('');}}>Start a new export</Button>}
  </div>
  {busy&&<p role="status">Reading bounded pages…</p>}
  {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
 </section>;
}
