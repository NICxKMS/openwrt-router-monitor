import './v2-analytics.css';
import {useEffect,useRef,useState} from 'react';
import {archiveSections,type ArchiveSection} from '@nicx/shared/v2/archive';
import {archiveGet,archivePath,archivePagePath,verifiedManifest,verifiedPage,sameArchive,archivePageCount,exportArchivePart,ArchiveReadError,type VerifiedManifest,type VerifiedPage} from '../lib/v2-archive';
import {Button,Card} from './ui/primitives';

// Titles cover the complete agreed imported-telemetry contract. Rendering
// is driven only by validated section descriptors from the shared schema.
const titles:Record<ArchiveSection,string>={daily:'Original daily usage (UTC dates)',buckets:'Original quarter-hour buckets (UTC)',historical_imports:'Historical import adjustments',diagnostics:'Diagnostic archive metadata',raw_samples:'Original raw samples',rollups:'Original aggregated samples',logs:'Original system logs',boots:'Original boot sessions',latest:'Original latest observation',diagnostic_observations:'Original diagnostic observations'};
const lineages={utc_day28:'Original UTC billing calendar',configured_zone_day31:'Configured billing timezone',effective_zone_day31:'Effective billing timezone',effective_zone_history_imports_day31:'Effective timezone with historical imports',effective_zone_history_asof_day31:'Effective timezone with as-of historical import accounting'};
const fieldLabels:Record<string,string>={at:'Original timestamp (UTC)',record:'Original telemetry record (exact JSON text)',day:'Original UTC day',bucket:'Bucket timestamp (UTC)',interface_name:'Original interface',role:'Original role',rx_bytes:'Download bytes (original)',tx_bytes:'Upload bytes (original)',coverage_s:'Reported coverage (s)',uncertain_intervals:'Uncertain intervals',cutover_at:'Historical import boundary (UTC)',recovered_rx_bytes:'Recovered download bytes',recovered_tx_bytes:'Recovered upload bytes',rx_adjustment:'Download adjustment (signed)',tx_adjustment:'Upload adjustment (signed)',id:'Original diagnostic ID',boot_id:'Original boot ID',created_at:'Original timestamp (UTC)'};
function download(name:string,parts:string[],type:string){
 const url=URL.createObjectURL(new Blob(parts,{type})),a=document.createElement('a');a.href=url;a.download=name;
 try{document.body.appendChild(a);a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
}
// React renders the validated string as text, not HTML and not a parsed
// number. In particular, uint64 and decimal values keep their original text.
export function ImportedRecordText({record,rowNumber}:{record:string;rowNumber:number}){
 return <pre aria-label={`Exact original telemetry record, row ${rowNumber}`} tabIndex={0}>{record}</pre>;
}
export function ArchiveRecords({page:v}:{page:VerifiedPage}){
 const [selected,setSelected]=useState<number|null>(null);
 const fields=Object.keys(v.page.rows[0]);
 function value(row:VerifiedPage['page']['rows'][number],key:string,rowNumber:number){
  if(key==='object'&&'object' in row)return row.object.state==='inline_payload_private'?'Original inline payload retained privately. No browser payload.':<>Verified private copy: {row.object.bytes} bytes · SHA-256 <code>{row.object.sha256}</code>. No browser payload.</>;
  const x=(row as Record<string,unknown>)[key];
  if(key==='record'&&typeof x==='string')return <Button variant="ghost" aria-pressed={selected===rowNumber-1} onClick={()=>setSelected(rowNumber-1)}>Inspect record {rowNumber}</Button>;
  return x===null?'Unknown (null)':String(x);
 }
 return <div className="stack"><p className="small muted">Scroll the table for original fields.{fields.includes('record')&&' Inspect a record to read its exact original text below.'}</p><div className="table-wrap analytics-table ui04-archive-table" role="region" aria-label="Imported records scroll area" tabIndex={0}><table aria-label="Imported records"><thead><tr>{fields.map(key=><th scope="col" key={key}>{key==='object'?'Private diagnostic object metadata':fieldLabels[key]??key}</th>)}</tr></thead><tbody>{v.page.rows.map((row,i)=><tr key={i}>{fields.map(key=><td key={key}>{value(row,key,i+1)}</td>)}</tr>)}</tbody></table></div>
 {selected!==null&&<section aria-label="Selected original record" className="ui04-archive-record">
  <h4>Exact original record {selected+1} on this page</h4>
  <ImportedRecordText record={String((v.page.rows[selected] as Record<string,unknown>).record)} rowNumber={selected+1}/>
 </section>}
 </div>;
}
export default function V2LegacyArchive({owner,device,onFrozenAt}:{owner:string;device:string;onFrozenAt?:(value:string|null)=>void}){
 const [root,setRoot]=useState<VerifiedManifest|null>(null),[page,setPage]=useState<VerifiedPage|null>(null),[section,setSection]=useState<ArchiveSection>('daily'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[offset,setOffset]=useState(0),[exportDone,setExportDone]=useState(false);
 const running=useRef<AbortController|null>(null);
 const [requested,setRequested]=useState('');
 const [task,setTask]=useState<'index'|'page'|'export'>('index');
 useEffect(()=>()=>{running.current?.abort();running.current=null;},[]);
 useEffect(()=>{const hide=()=>{if(document.visibilityState!=='visible')running.current?.abort();};document.addEventListener('visibilitychange',hide);return()=>document.removeEventListener('visibilitychange',hide);},[]);
 const base=archivePath(device);
 function clear(){onFrozenAt?.(null);setRoot(null);setPage(null);setOffset(0);setExportDone(false);setNotice('');}
 async function run(work:(signal:AbortSignal)=>Promise<void>){
  if(running.current)return;
  const c=new AbortController();running.current=c;setBusy(true);setError('');setNotice('');
  try{await work(c.signal);}catch(e){if(running.current===c){clear();setError((c.signal.aborted?'Archive operation interrupted or cancelled. Reopen to verify access; the local archive view and export position were cleared.':e instanceof ArchiveReadError?e.message:'Archive could not be verified. Reopen to retry.')+' Earlier download requests do not establish whether files were saved.');}}
  finally{if(running.current===c){running.current=null;setBusy(false);setRequested('');}}
 }
 async function load(signal:AbortSignal){
  const x=await verifiedManifest(await archiveGet(owner,base,signal),owner,device);signal.throwIfAborted();return x;
 }
 async function read(x:VerifiedManifest,s:ArchiveSection,index:number,signal:AbortSignal){
  const v=await verifiedPage(await archiveGet(owner,archivePagePath(x,s,index),signal),x,s,index);signal.throwIfAborted();return v;
 }
 function open(){clear();setTask('index');setRequested('Verifying archive index…');void run(async signal=>{const x=await load(signal);setSection('daily');setRoot(x);onFrozenAt?.(x.manifest.frozen_at);});}
 function navigate(s:ArchiveSection,index:number){if(!root)return;setPage(null);setSection(s);setTask('page');setRequested('Verifying '+titles[s]+', page '+(index+1)+'…');void run(async signal=>setPage(await read(root,s,index,signal)));}
 function exportPart(){if(!root)return;setTask('export');setRequested('Verifying next export part…');void run(async signal=>{
  // Recheck current authenticated association before every explicit export.
  const current=await load(signal);
  if(!sameArchive(root,current))throw new ArchiveReadError(409,'Archive association changed. Reopen it to verify the new manifest.');
  const result=await exportArchivePart(current,offset,(s,i)=>read(current,s,i,signal),signal);
  signal.throwIfAborted();download('nicx-imported-'+current.reply.archive_id+'-pages-'+offset+'-'+result.next+'.jsonl',result.parts,'application/x-ndjson;charset=utf-8');
  setOffset(result.next);setExportDone(result.complete);setNotice('Download requested for page offsets '+offset+'–'+result.next+' (end exclusive). '+(result.complete?'All listed archive pages verified and download requested. Verify every saved part and the final footer.':'Verified part download requested. Continue with the next part.'));
 });}
 const descriptor=root?.manifest.sections[section],total=root?archivePageCount(root):0;
 return <section className="analytics-archive" aria-label="Imported telemetry archive view"><Card title="Imported telemetry archive" description="Original telemetry preserved for the same device. These observations are separate from current V2 accounting; no live legacy service is required. Sanitized diagnostic observations are available; private diagnostic objects are not exposed.">
  <p className="small muted">Keep this tab visible during verification or export. Leaving it interrupts the active operation; reopen the archive to verify access again.</p>
  {!root&&<Button disabled={busy} onClick={open}>Open imported telemetry archive</Button>}
  {busy&&<><p role="status">{requested||'Verifying archive access and exact source bytes…'}</p><Button onClick={()=>running.current?.abort()}>{task==='index'?'Cancel index verification':task==='page'?'Cancel page verification':'Cancel export part'}</Button></>}
  {error&&<p role="alert" className="notice warn">{error}</p>}
  {root&&<>
   <div className="analytics-range"><span className="analytics-kicker">Historical archive · read only</span><p>Source: {lineages[root.manifest.source_lineage]} · Historical billing day {root.manifest.billing_day} · {root.manifest.billing_timezone}</p>
   <p>Original telemetry frozen boundary (UTC): <code>{root.manifest.frozen_at}</code></p></div>
   <details className="ui04-disclosure"><summary>Verified archive identity and manifest</summary><p className="small muted">Preserved device identity <code>{root.manifest.device_id}</code> · Archive <code>{root.reply.archive_id}</code> · Manifest SHA-256 <code>{root.reply.manifest_sha256}</code></p></details>
   <p className="notice">Imported rows retain original decimal precision, nulls, estimates and signed corrections. V2 measured totals and unallocated intervals remain separate. A billing cycle crossing this boundary may have incomplete or differently attributed contributions. Do not add daily, bucket or import representations together.</p>
   <Button disabled={busy} onClick={clear}>Close imported telemetry archive</Button>
   <p className="small">{page?'Archive index and selected page verified.':'Archive index verified. Choose a section and explicitly read its first page.'}</p>
   <label>Original archive section <select className="input" value={section} disabled={busy} onChange={e=>{setSection(e.target.value as ArchiveSection);setPage(null);}}>{archiveSections.map(s=><option key={s} value={s}>{titles[s]}</option>)}</select></label>
   {descriptor?.state==='absent_in_source'?<p>This relation was absent in the original source. No values inferred.</p>:descriptor?.rows===0?<p>Source relation present, known empty (0 rows).</p>:descriptor&&<>
    <p>{descriptor.rows} original {descriptor.rows===1?'row':'rows'} · {descriptor.pages.length} {descriptor.pages.length===1?'page':'pages'} in verified manifest. One page loaded at a time.</p>
    {!page?(busy?null:<Button disabled={busy} onClick={()=>navigate(section,0)}>Read first archive page</Button>):<>
     {descriptor.pages.length>1&&<div className="analytics-toolbar" role="group" aria-label="Archive page navigation"><Button disabled={busy||page.page.page===0} onClick={()=>navigate(section,page.page.page-1)}>Previous archive page</Button><Button disabled={busy||page.reply.next_page===null} onClick={()=>navigate(section,page.reply.next_page!)}>Next archive page</Button></div>}
     <p role="status">Verified page {page.page.page+1} of {descriptor.pages.length} · {page.page.rows.length} {page.page.rows.length===1?'row':'rows'}</p>
     <ArchiveRecords key={section+':'+page.page.page} page={page}/>
    </>}
   </>}
   <section className="stack analytics-archive-export" aria-label="Imported archive export"><h3>Export original archive records</h3>
    <p className="small muted">Separate JSON Lines parts contain the exact original UTF-8 manifest and verified page text, including the final newline, and their SHA-256 values. At most 16 pages and 8 MiB per action. No private diagnostic objects. Keep every part with the same archive and manifest hash; completion is not a restore backup.</p>
    <p>{offset} of {total} pages traversed for export.</p>
    {!exportDone&&<Button disabled={busy} onClick={exportPart}>{offset?'Download next imported archive part':'Start imported archive export'}</Button>}
    {exportDone&&<p className="small"><strong>Traversal complete.</strong> Check every requested part in your downloads, verify the matching manifest and final footer. This is not a saved-file confirmation.</p>}
    {(offset>0||exportDone)&&!busy&&<Button onClick={()=>{setOffset(0);setExportDone(false);setNotice('New export traversal started; previous downloads are separate.');}}>Start over from first archive page</Button>}
    {notice&&<p role="status">{notice}</p>}
   </section>
  </>}
 </Card></section>;
}
