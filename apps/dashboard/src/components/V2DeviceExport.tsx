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
 const [phase,setPhase]=useState('');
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
  setPhase(stream?'Choose the destination file…':'Reading bounded pages for this part…');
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
   setPhase(stream?'Reading and writing bounded pages…':'Reading bounded pages for this part…');
   const result=await writeDeviceExportPart(start,async(args,signal)=>{
    const r=await db!.schema('monitor_v2').rpc('device_export_page',args).abortSignal(signal);
    if(r.error)throw new Error(r.error.message);return r.data;
   },async text=>{if(writable)await writable.write(text);else chunks.push(text);},controller.signal,stream?{reads:512,bytes:64*1024*1024}:undefined);
   controller.signal.throwIfAborted();
   setPhase(writable?'Closing the destination file…':'Requesting the browser download…');
   if(writable)await writable.close();else downloadPart(name,chunks);
   if(running.current!==controller)return;
   setState(result.state);
   const saved=stream?'Part '+start.part+' written.':'Part '+start.part+' download requested; verify that your browser saved it.';
   setNotice(saved+' '+(result.complete?'All listed sections traversed. Keep every part with the same export ID and check the final footer. This is not a transactional restore backup.':'More retained data remains. Continue with the next part.'));
  }catch(e){
   if(writable)try{await writable.abort();}catch{}
   if(running.current===controller)setError(controller.signal.aborted?'Export cancelled. No new part is confirmed; any incomplete file must be discarded.':actionError(e));
  }finally{
   if(running.current===controller){running.current=null;setBusy(false);setPhase('');lock.current(false);}
  }
 }
 return <section className="stack ui04-export" aria-label="Export retained router data">
  <h3>Export retained router data</h3>
  <p>Export retained measurements, exact billing ledgers, redacted details, settings, alerts and diagnostics. Credentials, internal hashes, expired history and V1 archives are excluded.</p>
  <div className="ui04-export-preparation"><h4>Before you start</h4>
   <p className="small">Stop router uploads and keep this tab visible. Leaving the tab interrupts the current part. Telemetry revision or retention changes require a restart. Large exports consume free-tier egress.</p>
   <p className="small muted">Settings and alerts are observed per page, not in one database transaction. This is not a transactional restore backup.</p>
  </div>
  <details className="ui04-disclosure"><summary>Export format and bounds</summary><p className="small">JSON Lines includes all retained numeric tiers, original export metadata, a manifest and completion footer. Streaming supports up to 64 MiB or 512 requests per action; bounded downloads up to 8 MiB or 64 requests per action.</p></details>
  {state&&<div className="ui04-export-progress"><progress aria-label="Export sections completed" max={exportSections.length} value={Math.min(state.section,exportSections.length)}/><p role="status">{Math.min(state.section,exportSections.length)} of {exportSections.length} sections finished · {Object.values(state.counts).reduce((a,b)=>a+(b??0),0).toLocaleString()} rows · {state.part-1} {state.part===2?'part':'parts'} traversed. {complete?'All listed sections traversed.':'Next section: '+exportSections[state.section][1]}</p><p className="small muted">Section count is not a measure of total bytes or time remaining.</p></div>}
  {!complete&&<div className="stack" role="group" aria-label="Export actions">
   {!busy&&<p className="small"><strong>{state?'Next part '+state.part:'First part'}</strong> — choose a save method.</p>}
   <div className="ui04-action-row">
    {!!savePicker()&&<Button disabled={disabled||busy||complete} onClick={()=>void run(true)}>{state?'Stream next export part':'Stream retained data to file'}</Button>}
    <Button variant="default" disabled={disabled||busy||complete} onClick={()=>void run(false)}>{state?'Download next export part':'Download first export part'}</Button>
    {busy&&<Button onClick={()=>{setPhase('Cancellation requested…');running.current?.abort();}}>Cancel current part</Button>}
   </div>
   {!busy&&<p className="small muted">Download: up to 8 MiB per part.{!!savePicker()?' Stream: up to 64 MiB per part.':''}</p>}
  </div>}
  {busy&&<p role="status">{phase}</p>}
  {complete&&<div className="ui04-export-preparation"><h4>Verify your files</h4><p>Traversal is complete. Check that all {state!.part-1} {state!.part===2?'part belongs':'parts belong'} to the same export ID, are present in your chosen destination, and that the final footer says complete.</p><p className="small muted">A requested browser download does not establish that a file was saved.</p></div>}
  {state&&!busy&&<div className="stack"><p className="small muted">A new export starts a separate traversal. Previously requested or written files remain separate.</p><div className="ui04-action-row"><Button variant="ghost" disabled={disabled} onClick={()=>{if(!complete&&!window.confirm('Start over and abandon this export’s local continuation? Previously requested or written files are unchanged; keep them separate from the new export.'))return;setState(null);setNotice('Previous export parts are separate; do not combine them with a new export.');setError('');}}>{complete?'Start a new export':'Start over with a new export'}</Button></div></div>}
  {notice&&<p role="status">{notice}</p>}{error&&<p role="alert">{error}</p>}
 </section>;
}
