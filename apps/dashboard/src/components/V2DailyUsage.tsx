import {useDisplayTime} from '../lib/v2-timezone';
import {useState} from 'react';
import {dailyUsageQuerySchema,dailyUsageHistorySchema,type TrafficScope} from '@nicx/shared/v2/billing';
import {ownerApi} from '../lib/client';
import {useV2Query as useQuery} from '../lib/query';
import {downloadV2Export} from '../lib/v2-export';
import {actionError} from '../lib/async';
import {Button,Input,QueryState} from './ui/primitives';

type Range={from:string;to:string};
function addDay(date:string,days:number){
 return new Date(Date.parse(date)+days*86400000).toISOString().slice(0,10);
}
function initialRange(zone:string):Range{
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(new Date());
 const field=(k:string)=>parts.find(x=>x.type===k)?.value;
 const day=field('year')+'-'+field('month')+'-'+field('day');
 return {from:addDay(day,-6),to:addDay(day,1)};
}
function bytes(v:string|null){return v===null?'Not reported':v+' B';}
export function dailyCoverage(covered:string,elapsed:string){
 const denominator=BigInt(elapsed);
 if(!denominator)return 'No elapsed time';
 const basis=BigInt(covered)*10000n/denominator;
 return String(basis/100n)+'.'+String(basis%100n).padStart(2,'0')+'%';
}
export default function V2DailyUsage({device,scope,zone,manualRefreshBucket=0}:{device:string;scope:TrafficScope;zone:string;manualRefreshBucket?:number}){
 const when=useDisplayTime();
 const [range,setRange]=useState(()=>initialRange(zone));
 const [draft,setDraft]=useState(range),[error,setError]=useState(''),[exportError,setExportError]=useState('');
 const [reload,setReload]=useState(0);
 const query=useQuery(async signal=>{
  const args={...range,timezone:zone,scope};
  const data=dailyUsageHistorySchema.parse(await ownerApi('/api/v2/devices/'+device+'/daily-usage?'+new URLSearchParams(args),undefined,'GET',signal));
  if(data.device_id!==device||data.scope!==scope||data.timezone!==zone||data.from!==range.from||data.to!==range.to)
   throw new Error('Unexpected daily usage range or ledger');
  return {data,error:null};
 },[device,scope,zone,range.from,range.to,reload],[manualRefreshBucket]);
 const result=query.data;
 function apply(next:Range){
  if(!dailyUsageQuerySchema.safeParse({...next,scope,timezone:zone}).success){
   setError('Select 1–31 valid calendar days, with the end date exclusive.');return;
  }
  setError('');setExportError('');setDraft(next);setRange(next);setReload(v=>v+1);
 }
 return <section className="stack" aria-label="Daily usage history">
  <h3>Daily usage history</h3>
  <p className="small muted">Independent calendar-day view · {zone} · selected {scope} ledger. End date exclusive. Exact attributed bytes only; gaps and ambiguous boundary intervals are not allocated to a day. Never add overlapping ledger totals or possible additional bytes. This snapshot is refreshed only on request.</p>
  <form className="stack" onSubmit={e=>{e.preventDefault();apply(draft);}}>
   <label>Daily history start <Input type="date" required value={draft.from} onChange={e=>setDraft(v=>({...v,from:e.target.value}))}/></label>
   <label>Daily history end (exclusive) <Input type="date" required value={draft.to} onChange={e=>setDraft(v=>({...v,to:e.target.value}))}/></label>
   <div role="group" aria-label="Daily history actions"><Button type="submit">Apply daily range</Button><Button onClick={()=>apply(initialRange(zone))}>Last seven calendar days</Button></div>
  </form>
  {error&&<p role="alert">{error}</p>}
  <QueryState {...query} error={query.error||query.refreshError} refreshError={undefined}>
   {result&&<>
    <p className="small muted">Loaded {result.from} to {result.to} · calculated {when(result.computed_at)}. Coverage is a lower bound, not verified uptime.</p>
    <div role="region" aria-label="Daily usage table scroll area" tabIndex={0} style={{overflowX:'auto'}}>
     <table><caption>Retained daily usage by local calendar date</caption><thead><tr><th scope="col">Date</th><th scope="col">Download</th><th scope="col">Upload</th><th scope="col">Possible additional Rx / Tx</th><th scope="col">Reported elapsed coverage (Rx / Tx)</th></tr></thead>
      <tbody>{result.rows.map(r=><tr key={r.day}><th scope="row">{r.day}</th>{r.totals?<><td>{bytes(r.totals.rx_bytes_exact)}</td><td>{bytes(r.totals.tx_bytes_exact)}</td><td>{bytes(r.totals.rx_possible_additional)} / {bytes(r.totals.tx_possible_additional)}</td><td>{dailyCoverage(r.totals.wall_coverage.rx_observed_wall_ms,r.totals.wall_coverage.elapsed_ms)} / {dailyCoverage(r.totals.wall_coverage.tx_observed_wall_ms,r.totals.wall_coverage.elapsed_ms)}{r.totals.wall_coverage.retention_limited?' · retention limited':''}{r.totals.wall_coverage.rx_fragment_limit||r.totals.wall_coverage.tx_fragment_limit?' · fragmented coverage':''}</td></>:<td colSpan={4}>No elapsed local calendar day (timezone transition)</td>}</tr>)}</tbody></table>
    </div>
    <div role="group" aria-label="Daily usage export">{(['json','csv'] as const).map(format=><Button key={format} disabled={!query.isCurrent||query.refreshing||!!query.refreshError||!!query.error} onClick={()=>{try{
     downloadV2Export({device,kind:'daily-usage-'+scope,timezone:'UTC',metadata:{calendar_timezone:zone,scope,from:result.from,to:result.to,computed_at:result.computed_at,semantics:'Exact attributed bytes per day; possible additional boundary bytes may overlap days; missing is not zero; unallocated retained totals excluded.'}},result.rows,format);setExportError('');
    }catch(e){setExportError(actionError(e));}}}>Export daily {format.toUpperCase()}</Button>)}</div>
    {exportError&&<p role="alert">{exportError}</p>}
   </>}
  </QueryState>
 </section>;
}
