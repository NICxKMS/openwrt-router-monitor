import {useEffect,useRef,useState} from 'react';
import {archiveSections,type ArchiveSection} from '@nicx/shared/v2/archive';
import {archiveGet,archivePath,archivePagePath,verifiedManifest,verifiedPage,sameArchive,archivePageCount,exportArchivePart,ArchiveReadError,type VerifiedManifest,type VerifiedPage} from '../lib/v2-archive';
import {Button,Card} from './ui/primitives';

const titles:Record<ArchiveSection,string>={daily:'Original daily usage (UTC dates)',buckets:'Original quarter-hour buckets (UTC)',historical_imports:'Historical import adjustments',diagnostics:'Diagnostic archive metadata'};
const lineages={utc_day28:'Original UTC billing calendar',configured_zone_day31:'Configured billing timezone',effective_zone_day31:'Effective billing timezone',effective_zone_history_imports_day31:'Effective timezone with historical imports',effective_zone_history_asof_day31:'Effective timezone with as-of historical import accounting'};
const fieldLabels:Record<string,string>={day:'Original UTC day',bucket:'Bucket timestamp (UTC)',interface_name:'Original interface',role:'Original role',rx_bytes:'Download bytes (original)',tx_bytes:'Upload bytes (original)',coverage_s:'Reported coverage (s)',uncertain_intervals:'Uncertain intervals',cutover_at:'Historical import boundary (UTC)',recovered_rx_bytes:'Recovered download bytes',recovered_tx_bytes:'Recovered upload bytes',rx_adjustment:'Download adjustment (signed)',tx_adjustment:'Upload adjustment (signed)',id:'Original diagnostic ID',boot_id:'Original boot ID',created_at:'Original timestamp (UTC)'};
function download(name:string,parts:string[],type:string){
 const url=URL.createObjectURL(new Blob(parts,{type})),a=document.createElement('a');a.href=url;a.download=name;
 try{document.body.appendChild(a);a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
}
function rows(v:VerifiedPage){
 const fields=Object.keys(v.page.rows[0]);
 function value(row:VerifiedPage['page']['rows'][number],key:string){
  if(key==='object'&&'object' in row)return row.object.state==='inline_payload_private'?'Original inline payload retained privately. No browser payload.':<>Verified private copy: {row.object.bytes} bytes · SHA-256 <code>{row.object.sha256}</code>. No browser payload.</>;
  const x=(row as Record<string,unknown>)[key];
  return x===null?'Unknown (null)':String(x);
 }
 return <div className="table-wrap" role="region" aria-label="Original V1 records scroll area" tabIndex={0}><table aria-label="Original V1 records"><thead><tr>{fields.map(key=><th scope="col" key={key}>{key==='object'?'Private diagnostic object metadata':fieldLabels[key]??key}</th>)}</tr></thead><tbody>{v.page.rows.map((row,i)=><tr key={i}>{fields.map(key=><td key={key}>{value(row,key)}</td>)}</tr>)}</tbody></table></div>;
}
export default function V2LegacyArchive({owner,device,onFrozenAt}:{owner:string;device:string;onFrozenAt?:(value:string|null)=>void}){
 const [root,setRoot]=useState<VerifiedManifest|null>(null),[page,setPage]=useState<VerifiedPage|null>(null),[section,setSection]=useState<ArchiveSection>('daily'),[busy,setBusy]=useState(false),[error,setError]=useState(''),[notice,setNotice]=useState(''),[offset,setOffset]=useState(0),[exportDone,setExportDone]=useState(false);
 const running=useRef<AbortController|null>(null);
 useEffect(()=>()=>{running.current?.abort();running.current=null;},[]);
 useEffect(()=>{const hide=()=>{if(document.visibilityState!=='visible')running.current?.abort();};document.addEventListener('visibilitychange',hide);return()=>document.removeEventListener('visibilitychange',hide);},[]);
 const base=archivePath(device);
 function clear(){onFrozenAt?.(null);setRoot(null);setPage(null);setOffset(0);setExportDone(false);setNotice('');}
 async function run(work:(signal:AbortSignal)=>Promise<void>){
  if(running.current)return;
  const c=new AbortController();running.current=c;setBusy(true);setError('');setNotice('');
  try{await work(c.signal);}catch(e){if(running.current===c){clear();setError(c.signal.aborted?'Archive read cancelled. Reopen to verify access.':e instanceof ArchiveReadError?e.message:'Archive could not be verified. Reopen to retry.');}}
  finally{if(running.current===c){running.current=null;setBusy(false);}}
 }
 async function load(signal:AbortSignal){
  const x=await verifiedManifest(await archiveGet(owner,base,signal),owner,device);signal.throwIfAborted();return x;
 }
 async function read(x:VerifiedManifest,s:ArchiveSection,index:number,signal:AbortSignal){
  const v=await verifiedPage(await archiveGet(owner,archivePagePath(x,s,index),signal),x,s,index);signal.throwIfAborted();return v;
 }
 function open(){clear();void run(async signal=>{const x=await load(signal);setSection('daily');setRoot(x);onFrozenAt?.(x.manifest.frozen_at);});}
 function navigate(s:ArchiveSection,index:number){if(!root)return;setPage(null);setSection(s);void run(async signal=>setPage(await read(root,s,index,signal)));}
 function exportPart(){if(!root)return;void run(async signal=>{
  // Recheck current authenticated association before every explicit export.
  const current=await load(signal);
  if(!sameArchive(root,current))throw new ArchiveReadError(409,'Archive association changed. Reopen it to verify the new manifest.');
  const result=await exportArchivePart(current,offset,(s,i)=>read(current,s,i,signal),signal);
  signal.throwIfAborted();download('nicx-v1-'+current.reply.archive_id+'-pages-'+offset+'-'+result.next+'.jsonl',result.parts,'application/x-ndjson;charset=utf-8');
  setOffset(result.next);setExportDone(result.complete);setNotice(result.complete?'All listed archive pages verified and download requested. Verify every saved part and the final footer.':'Verified part download requested. Continue with the next part.');
 });}
 const descriptor=root?.manifest.sections[section],total=root?archivePageCount(root):0;
 return <section aria-label="Retained V1 archive view"><Card title="Retained V1 archive" description="Independent original V1 records. Never automatically summed with exact V2 ledgers. No live V1 service or diagnostic payload access.">
  {!root&&<Button disabled={busy} onClick={open}>Open retained V1 archive</Button>}
  {busy&&<><p role="status">Verifying archive access and exact source bytes…</p><Button onClick={()=>running.current?.abort()}>Cancel archive read</Button></>}
  {error&&<p role="alert" className="notice warn">{error}</p>}
  {root&&<>
   <p>Source: {lineages[root.manifest.source_lineage]} · Legacy billing day {root.manifest.billing_day} · {root.manifest.billing_timezone}</p>
   <p>V1 frozen boundary (UTC): <code>{root.manifest.frozen_at}</code></p>
   <p className="small muted">Original V1 device <code>{root.manifest.device_id}</code> · Archive <code>{root.reply.archive_id}</code> · Manifest SHA-256 <code>{root.reply.manifest_sha256}</code></p>
   <p className="notice">V1 rows retain original decimal precision, nulls, estimates and signed corrections. V2 measured totals and unallocated intervals remain separate. A billing cycle crossing this boundary may have incomplete or differently attributed contributions. Do not add daily, bucket or import representations together.</p>
   <Button disabled={busy} onClick={clear}>Close retained V1 archive</Button>
   <label>Original archive section <select className="input" value={section} disabled={busy} onChange={e=>{setSection(e.target.value as ArchiveSection);setPage(null);}}>{archiveSections.map(s=><option key={s} value={s}>{titles[s]}</option>)}</select></label>
   {descriptor?.state==='absent_in_source'?<p>This relation was absent in the original source. No values inferred.</p>:descriptor?.rows===0?<p>Source relation present, known empty (0 rows).</p>:descriptor&&<>
    <p>{descriptor.rows} original rows · {descriptor.pages.length} verified manifest page descriptors. One page loaded at a time.</p>
    {!page?<Button disabled={busy} onClick={()=>navigate(section,0)}>Read first archive page</Button>:<>
     <div role="group" aria-label="Archive page navigation"><Button disabled={busy||page.page.page===0} onClick={()=>navigate(section,page.page.page-1)}>Previous archive page</Button><Button disabled={busy||page.reply.next_page===null} onClick={()=>navigate(section,page.reply.next_page!)}>Next archive page</Button></div>
     <p role="status">Verified page {page.page.page+1} of {descriptor.pages.length} · {page.page.rows.length} rows</p>
     {rows(page)}
    </>}
   </>}
   <section className="stack" aria-label="Legacy archive export"><h3>Export original archive records</h3>
    <p className="small muted">Separate JSON Lines parts contain the exact original UTF-8 manifest and verified page text, including the final newline, and their SHA-256 values. At most 16 pages and 8 MiB per action. No private diagnostic content. Keep every part with the same archive and manifest hash; completion is not a restore backup.</p>
    <p>{offset} of {total} pages traversed for export.</p>
    <Button disabled={busy||exportDone} onClick={exportPart}>{offset?'Download next legacy archive part':'Start legacy archive export'}</Button>
    {(offset>0||exportDone)&&!busy&&<Button onClick={()=>{setOffset(0);setExportDone(false);setNotice('New export traversal started; previous downloads are separate.');}}>Restart legacy archive export</Button>}
    {notice&&<p role="status">{notice}</p>}
   </section>
  </>}
 </Card></section>;
}
