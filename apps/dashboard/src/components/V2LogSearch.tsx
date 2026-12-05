import {useDisplayTime,useDisplayZone} from '../lib/v2-timezone';
import {useState} from 'react';
import {Search,Download} from 'lucide-react';
import {db} from '../lib/client';
import {useV2Query} from '../lib/query';
import {scanRetainedLogs,type LogFilter,type LogPage,type LogContinuation} from '../lib/v2-log-search';
import {downloadV2Export} from '../lib/v2-export';
import {actionError} from '../lib/async';
import {V2LogMessage} from './V2LogMessage';
import {Button,Input,QueryState} from './ui/primitives';
const severities=['Emergency','Alert','Critical','Error','Warning','Notice','Info','Debug'];
const severityLabel=(value:unknown)=>typeof value==='number'?severities[value]??String(value):String(value??'Not reported');
const empty:LogFilter={text:'',service:'',severity:''};
export default function V2LogSearch({id,stream,range}:{id:string;stream:string;range:{from:string;to:string}}){
 const when=useDisplayTime(),displayZone=useDisplayZone();
 const [draft,setDraft]=useState<LogFilter>(empty);
 const [search,setSearch]=useState<{filter:LogFilter;continuation:LogContinuation|null;run:number}|null>(null);
 const [error,setError]=useState('');
 const q=useV2Query(async signal=>{
  if(!search)return {data:null,error:null};
  const data=await scanRetainedLogs(async args=>{
   const r=await db!.schema('monitor_v2').rpc('raw_history',{p_device:id,p_stream:stream,p_from:range.from,p_to:range.to,...args}).abortSignal(signal);
   if(r.error)throw new Error(r.error.message);
   return r.data as LogPage;
  },search.filter,signal,search.continuation);
  return {data,error:null};
 },[id,stream,range.from,range.to,search]);
 const result=q.data;
 const filtersChanged=!!search&&(draft.text!==search.filter.text||draft.service!==search.filter.service||draft.severity!==search.filter.severity);
 const applied=search?.filter;
 return <section className="stack ui04-log-search" aria-label="Search retained event range">
  <h3>Search retained event range</h3>
  <p className="small muted">Search redacted event groups in the selected time window, not just the displayed page.</p><details className="ui04-disclosure"><summary>Search scope and limits</summary><p className="small muted">Each action reads at most 500 retained grouped records using one frozen snapshot. Continue explicitly to search more. Omitted records and expired history cannot be recovered.</p></details>
  <form className="monitor-filter-grid ui04-search-form" onSubmit={e=>{e.preventDefault();setError('');setSearch({filter:{...draft},continuation:null,run:(search?.run??0)+1});}}>
   <label>Message contains <Input maxLength={128} value={draft.text} onChange={e=>setDraft(v=>({...v,text:e.target.value}))}/></label>
   <label>Service contains <Input maxLength={80} value={draft.service} onChange={e=>setDraft(v=>({...v,service:e.target.value}))}/></label>
   <label>Severity <select aria-label="Severity" value={draft.severity} onChange={e=>setDraft(v=>({...v,severity:e.target.value}))}><option value="">Any severity</option>{(stream==='critical'?[0,1,2,3]:[4,5,6,7]).map(n=><option key={n} value={String(n)}>{n} — {['Emergency','Alert','Critical','Error','Warning','Notice','Info','Debug'][n]}</option>)}</select></label>
   <div className="monitor-filter-wide ui04-action-row ui04-quick-filters" role="group" aria-label="Quick log filters">
    {stream==='critical'?<><Button variant="ghost" onClick={()=>setDraft(v=>({...v,text:'out of memory'}))}>Out of memory</Button><Button variant="ghost" onClick={()=>setDraft(v=>({...v,severity:'3'}))}>Errors</Button></>:<Button variant="ghost" onClick={()=>setDraft(v=>({...v,severity:'4'}))}>Warnings</Button>}
    <Button variant="ghost" onClick={()=>setDraft(empty)}>Reset filters</Button>
   </div><p className="small muted monitor-filter-wide">{filtersChanged?'Filters changed. Search range starts a new scan; Continue search uses the previous filters.':'Search range applies your filters.'}</p>
   <div className="monitor-filter-wide ui04-action-row" role="group" aria-label="Search actions"><Button variant="default" type="submit" disabled={q.loading||q.refreshing}><Search size={16} aria-hidden="true"/>Search range</Button><Button variant="ghost" disabled={!search} onClick={()=>{setSearch(null);setError('');}}>Clear search</Button></div>
  </form>
  {search&&<QueryState {...q}>
   {result?.reset?<p role="alert">Retention changed. Restart the search to use a new retained snapshot.</p>:result&&<>
    <div className="ui04-search-summary"><p role="status"><strong>{result.rows.length} {result.rows.length===1?'match':'matches'} in this scan</strong> · {result.totalScanned} grouped records searched in this snapshot. {result.next?'More retained records remain; results are incomplete.':'Reached the end of the selected retained range.'}</p>
    {applied&&<dl className="ui04-applied-filters" aria-label="Applied search filters"><dt>Message</dt><dd>{applied.text.trim()||'Any'}</dd><dt>Service</dt><dd>{applied.service.trim()||'Any'}</dd><dt>Severity</dt><dd>{applied.severity?severityLabel(Number(applied.severity)):'Any'}</dd></dl>}
    {filtersChanged&&<p className="small muted">Results and exports below use the applied filters, not your edited draft.</p>}</div>
    {result.rows.length>0?<div className="monitor-table product-log-search-table" role="region" aria-label="Matching events scroll area" tabIndex={0} style={{overflowX:'auto'}}><table role="table"><caption>Matching retained event groups</caption><thead role="rowgroup"><tr role="row">{['Observation time','Severity','Service','Message','Occurrences'].map(v=><th scope="col" role="columnheader" key={v}>{v}</th>)}</tr></thead><tbody role="rowgroup">{result.rows.map(row=><tr role="row" key={row.producer_key+':'+row.seq}><td role="cell" className="product-log-time">{when(row.effective_at)}{row.clock_quality===1?' (estimated)':row.clock_quality===0?' (clock uncertain)':''}</td><td role="cell" className="product-log-severity"><span className="product-cell-label" aria-hidden="true">Severity</span>{severityLabel(row.event?.severity)}</td><td role="cell"><span className="product-cell-label" aria-hidden="true">Service</span>{String(row.event?.service??'Not reported')}</td><td role="cell" className="product-log-message"><V2LogMessage key={String(row.event?.message)} message={row.event?.message}/></td><td role="cell"><span className="product-cell-label" aria-hidden="true">Occurrences</span>{String(row.event?.count??'Not reported')}</td></tr>)}</tbody></table></div>:<div className="ui04-empty"><Search size={20} aria-hidden="true"/><p>No matches in this scan.</p><p className="small muted">{result.next?'Continue searching the retained snapshot or change your filters.':'Try a wider time range or different filters.'}</p></div>}
    <div className="ui04-action-row ui04-search-export" role="group" aria-label="Export matching events">{(['json','csv'] as const).map(format=><Button variant="ghost" key={format} disabled={q.refreshing||!!q.refreshError||!result.rows.length} onClick={()=>{try{
     downloadV2Export({device:id,kind:stream+'-search',timezone:'UTC',metadata:{display_timezone:displayZone,range,stream,filter:search.filter,revision:result.revision,retention_epoch:result.epoch,scanned:result.scanned,total_scanned:result.totalScanned,has_more:!!result.next,scope:'matches from this bounded scan only; grouped occurrences'}},result.rows,format);setError('');
    }catch(e){setError(actionError(e));}}}><Download size={15} aria-hidden="true"/>Export matches {format.toUpperCase()}</Button>)}</div>
    {result.next&&<Button variant="default" disabled={q.refreshing||!!q.refreshError} onClick={()=>{setError('');setSearch({filter:search.filter,continuation:result.next,run:search.run+1});}}>Continue search</Button>}
   </>}
  </QueryState>}
  {error&&<p role="alert">{error}</p>}
 </section>;
}
