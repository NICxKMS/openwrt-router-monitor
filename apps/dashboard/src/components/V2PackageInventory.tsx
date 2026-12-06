import {useRef,useState} from 'react';
import {Button} from './ui/primitives';

// Presentation of an already schema-validated diagnostic snapshot.
import type {PackageInventorySnapshot} from '@nicx/shared/v2/diagnostics';
type Order='name_asc'|'name_desc'|'version_asc'|'version_desc';
const compare=(a:string,b:string)=>a<b?-1:a>b?1:0;

export function V2PackageInventory({snapshot}:{snapshot:PackageInventorySnapshot}){
 const [text,setText]=useState(''),searchField=useRef<HTMLInputElement>(null);
 const [order,setOrder]=useState<Order>('name_asc');
 if(snapshot.status==='unavailable_or_oversize')return <p>Installed-package inventory unavailable or exceeded the safe capture limit. No package count is known.</p>;
 const {rows,total_rows,status}=snapshot;
 const query=text.trim().toLowerCase();
 const visible=rows.filter(r=>!query||r.name.toLowerCase().includes(query)||r.version.toLowerCase().includes(query)).sort((a,b)=>{
  const version=order.startsWith('version');
  const result=version?compare(a.version,b.version):compare(a.name,b.name);
  return (order.endsWith('_desc')?-result:result)||compare(a.name,b.name);
 });
 return <section className="stack ops-package-inventory" aria-label="Installed-package inventory">
  <h3>Captured installed packages</h3>
  <p>Capture uptime: {snapshot.started_uptime_s}–{snapshot.finished_uptime_s} s. This is an on-demand snapshot, not a live package list.</p>
  <p>{rows.length} reported of {total_rows===null?'unknown':total_rows} installed packages.</p>
  {status==='observed_partial'&&<p className="notice warn">{total_rows===null?'The full installed count is unknown.':(total_rows-rows.length)+(total_rows-rows.length===1?' installed package was not reported.':' installed packages were not reported.')} This partial snapshot may omit entries due to capture, privacy or byte limits. Search covers reported rows only.</p>}
  {status==='observed'&&rows.length===0?<p>The coherent inventory reported zero installed packages.</p>:rows.length===0?<p>No package rows were reported. This does not establish that no packages are installed.</p>:<>
   <div className="monitor-filter-grid">
    <label>Search reported names or versions <input className="input" ref={searchField} maxLength={128} value={text} onChange={e=>setText(e.target.value)}/></label>
    <label>Sort reported packages <select value={order} onChange={e=>setOrder(e.target.value as Order)}><option value="name_asc">Name A–Z</option><option value="name_desc">Name Z–A</option><option value="version_asc">Version text A–Z (lexical)</option><option value="version_desc">Version text Z–A (lexical)</option></select></label>
   </div>
   <p className="small muted" role="status">{visible.length} of {rows.length} reported rows match. Version sorting is lexical, not an update assessment. {query?"Active search: "+text.trim()+". ":""}Filtering and sorting affect only this displayed subset; snapshot exports include all reported rows.</p>
   {text&&<Button onClick={()=>{setText('');searchField.current?.focus();}}>Clear package search</Button>}
   {visible.length?<><p className="small muted ops-package-scroll-hint">Scroll the package table sideways if a name or version extends beyond the phone width.</p><div className="ops-package-table" role="region" tabIndex={0} aria-label="Installed packages table scroll area"><table><caption>Reported installed package names and versions</caption><thead><tr><th scope="col">Package</th><th scope="col">Installed version</th></tr></thead><tbody>{visible.map(r=><tr key={r.name}><th scope="row">{r.name}</th><td>{r.version}</td></tr>)}</tbody></table></div></>:<p>{status==='observed'?'No matching rows in this complete on-demand inventory. A package name absent here was not reported as installed at capture; another package or provider may supply the feature. Current installation state is not verified.':'No matching reported packages. The partial inventory cannot establish whether a package is installed.'}</p>}
  </>}
 </section>;
}
