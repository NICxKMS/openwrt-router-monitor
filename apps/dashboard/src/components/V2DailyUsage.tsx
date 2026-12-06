import './v2-analytics.css';
import {useDisplayTime} from '../lib/v2-timezone';
import {useState} from 'react';
import {dailyUsageQuerySchema,dailyUsageHistorySchema,type TrafficScope} from '@nicx/shared/v2/billing';
import {ownerApi} from '../lib/client';
import {useV2Query as useQuery} from '../lib/query';
import {downloadV2Export} from '../lib/v2-export';
import {actionError} from '../lib/async';
import {readableBytes,formatCoverage} from '../lib/v2-format';
import {displayUsage} from './v2-analytics-format';
import {Button,Input,QueryState} from './ui/primitives';

type Range={from:string;to:string};
function addDay(date:string,days:number){
 return new Date(Date.parse(date)+days*86400000).toISOString().slice(0,10);
}
function initialRange(zone:string,days=7,now=new Date()):Range{
 const parts=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit'}).formatToParts(now);
 const field=(k:string)=>parts.find(x=>x.type===k)?.value;
 const day=field('year')+'-'+field('month')+'-'+field('day');
 return {from:addDay(day,1-days),to:addDay(day,1)};
}
// Visual proportions use bounded integer arithmetic; the table retains exact values.
export function dailyBarWidth(value:string|null,max:bigint){
 if(value===null||max<=0n)return null;
 return Number(BigInt(value)*10000n/max)/100;
}
function DailyBars({rows,selected,onSelect}:{rows:readonly {day:string;totals:{rx_bytes_exact:string|null;tx_bytes_exact:string|null}|null}[];selected:string;onSelect:(day:string)=>void}){
 const [expanded,setExpanded]=useState(true);
 // Keep the comparison scale fixed over the complete loaded range, not
 // the seven visible days. The inspector can select any retained date.
 const shown=expanded?rows:rows.slice(-7);
 const max=rows.reduce((n,row)=>{for(const v of [row.totals?.rx_bytes_exact,row.totals?.tx_bytes_exact])if(v!=null&&BigInt(v)>n)n=BigInt(v);return n;},0n);
 const peak=rows.flatMap(row=>(['rx_bytes_exact','tx_bytes_exact'] as const).map(k=>({day:row.day,direction:k==='rx_bytes_exact'?'Download':'Upload',value:row.totals?.[k]??null}))).find(p=>p.value!==null&&BigInt(p.value)===max);
 const lastObserved=[...rows].reverse().find(row=>row.totals?.rx_bytes_exact!=null||row.totals?.tx_bytes_exact!=null);
 if(!lastObserved)return <p>No attributed daily traffic to plot.</p>;
 return <figure className="monitor-daily-chart">
  <figcaption className="analytics-heading"><div><h4>Daily attributed traffic</h4><p className="small muted">Common byte scale across the loaded period. Gaps are not reported.</p></div><span className="analytics-count">Peak: {readableBytes(String(max))} · {peak?.direction} · {peak?.day}</span></figcaption>
  <div className="monitor-chart-legend analytics-legend"><span>Download</span><span>Upload</span><span className="analytics-zero-key">Zero</span><span className="analytics-missing-key">Not reported</span><span className="analytics-subpixel-key">Positive under 1% of scale</span></div>
  {rows.length>7&&<div className="product-daily-window"><p className="small muted">{expanded?'All '+rows.length+' loaded days':'Last seven of '+rows.length+' loaded days'} · full-range byte scale</p><Button aria-expanded={expanded} onClick={()=>setExpanded(v=>!v)}>{expanded?'Show last seven days':'Show all '+rows.length+' days'}</Button></div>}
  {!shown.some(row=>row.totals?.rx_bytes_exact!=null||row.totals?.tx_bytes_exact!=null)&&!expanded&&rows.length>7&&<p className="small muted">No attributed traffic in the displayed seven days. <Button onClick={()=>{setExpanded(true);onSelect(lastObserved.day);}}>Reveal last reported day</Button></p>}
  {selected&&!shown.some(row=>row.day===selected)&&<p className="small muted">Selected {selected} is outside this focus. <Button onClick={()=>setExpanded(true)}>Reveal selected day</Button></p>}
  <div className="monitor-daily-rows">{shown.map(row=><button type="button" key={row.day} className="monitor-daily-row product-daily-row" aria-pressed={selected===row.day} onClick={()=>onSelect(row.day)}><span>{row.day.slice(5)}<span className="sr-only"> ({row.day})</span></span><span className="monitor-daily-tracks" aria-hidden="true" data-skipped={row.totals===null||undefined}>{(['rx_bytes_exact','tx_bytes_exact'] as const).map((key,i)=>{const value=row.totals?.[key]??null,width=dailyBarWidth(value,max);return <span key={key} className="monitor-daily-track" data-direction={i===0?'rx':'tx'} data-missing={value===null||undefined} data-zero={value==='0'||undefined} data-subpixel={value!==null&&value!=='0'&&width!==null&&width<1||undefined} title={value===null?'Not reported':value+' B'}>{value!==null&&<span className="monitor-daily-bar" style={{width:(width??0)+'%'}}/>}</span>;})}</span><span className="product-daily-values">{row.totals===null?<span>No elapsed day</span>:<><span><span className="sr-only">Download </span>{readableBytes(row.totals?.rx_bytes_exact??null)}</span><span><span className="sr-only">Upload </span>{readableBytes(row.totals?.tx_bytes_exact??null)}</span></>}</span></button>)}</div>
  <p className="small muted">Exact bytes and coverage are listed in the following table; possible additional bytes are excluded.</p>
 </figure>;
}
function bytes(v:string|null){return v===null?'Not reported':v+' B';}
export function dailyCoverage(covered:string,elapsed:string){
 return formatCoverage(covered,elapsed).label;
}
export default function V2DailyUsage({device,scope,zone,manualRefreshBucket=0,initialPeriod}:{device:string;scope:TrafficScope;zone:string;manualRefreshBucket?:number;initialPeriod?:Range}){
 const when=useDisplayTime();
 const [range,setRange]=useState(()=>{
  if(!initialPeriod)return initialRange(zone);
  const end=initialRange(zone,1).to;
  const next={from:initialPeriod.from,to:initialPeriod.to<end?initialPeriod.to:end};
  return dailyUsageQuerySchema.safeParse({...next,scope,timezone:zone}).success?next:initialRange(zone);
 });
 const [draft,setDraft]=useState(range),[error,setError]=useState(''),[exportError,setExportError]=useState(''),[exportStatus,setExportStatus]=useState('');
 const [reload,setReload]=useState(0),[selectedDay,setSelectedDay]=useState('');
 const query=useQuery(async signal=>{
  const args={...range,timezone:zone,scope};
  const data=dailyUsageHistorySchema.parse(await ownerApi('/api/v2/devices/'+device+'/daily-usage?'+new URLSearchParams(args),undefined,'GET',signal));
  if(data.device_id!==device||data.scope!==scope||data.timezone!==zone||data.from!==range.from||data.to!==range.to)
   throw new Error('Unexpected daily usage range or ledger');
  return {data,error:null};
 },[device,scope,zone,range.from,range.to,reload],[manualRefreshBucket]);
 const result=query.data;
 const now=new Date(),todayRange=initialRange(zone,1,now),weekRange=initialRange(zone,7,now),monthRange=initialRange(zone,30,now);
 const today=todayRange.from;
 const draftChanged=draft.from!==range.from||draft.to!==range.to;
 const draftValid=dailyUsageQuerySchema.safeParse({...draft,scope,timezone:zone}).success;
 const draftDays=draftValid?(Date.parse(draft.to)-Date.parse(draft.from))/86400000:0;
 const inspected=result?.rows.find(row=>row.day===selectedDay)??result?.rows.at(-1);
 const todayTotals=result?.rows.find(row=>row.day===today)?.totals;
 const todayBytes=todayTotals?.rx_bytes_exact!=null&&todayTotals?.tx_bytes_exact!=null?String(BigInt(todayTotals.rx_bytes_exact)+BigInt(todayTotals.tx_bytes_exact)):null;
 const todayDirection=todayBytes===null&&todayTotals?.rx_bytes_exact!=null?{name:'Download',missing:'Upload',bytes:todayTotals.rx_bytes_exact}:todayBytes===null&&todayTotals?.tx_bytes_exact!=null?{name:'Upload',missing:'Download',bytes:todayTotals.tx_bytes_exact}:null;
 function apply(next:Range,refreshSame=false){
  if(!dailyUsageQuerySchema.safeParse({...next,scope,timezone:zone}).success){
   setError('Select 1–31 valid calendar days, with the end date exclusive.');return;
  }
  const changed=next.from!==range.from||next.to!==range.to;
  setError('');setDraft(next);
  if(!changed&&!refreshSame)return;
  setExportError('');setExportStatus('');
  if(changed)setSelectedDay('');
  setRange(next);setReload(v=>v+1);
 }
 return <section className="stack analytics-daily" aria-label="Daily usage history">
  <div className="analytics-heading"><h3>Daily usage history</h3><span className="analytics-count">{zone}</span></div>
  <p className="small muted">Independent calendar-day view · {zone} · selected {scope} ledger. End date exclusive. Exact attributed bytes only; gaps and ambiguous boundary intervals are not allocated to a day. Never add overlapping ledger totals or possible additional bytes. This snapshot is refreshed only on request.</p>
  {initialPeriod&&<p className="small muted">Selected billing dates: {initialPeriod.from} → {initialPeriod.to} (exclusive). {range.from===initialPeriod.from&&range.to===initialPeriod.to?'Showing this complete calendar range.':range.from===initialPeriod.from&&range.to<initialPeriod.to?'Showing dates through today only.':'Showing an independent bounded date range; it may differ from the selected billing dates.'}</p>}
  {!query.loading&&!query.error&&!query.refreshError&&result&&result.rows.some(row=>row.day===today)&&<section className="monitor-today" aria-label="Today recorded usage"><span>Today · {today}</span><strong>{todayDirection?todayDirection.name+': '+displayUsage(todayDirection.bytes):displayUsage(todayBytes)}</strong><p className="small muted">{todayDirection?todayDirection.missing+' not reported; combined total unavailable. ':todayBytes===null?'Neither direction has exactly attributed bytes. Combined total unavailable. ':'Recorded download + upload only. '}Day is in progress and may have gaps.</p></section>}
  <p className="small muted">Applied range: {range.from} → {range.to} (end exclusive), {zone}. A different preset loads immediately; use Refresh daily range to reread the applied dates. Custom dates below are a draft.</p><div role="group" aria-label="Daily history presets" className="product-daily-presets"><Button aria-pressed={range.from===today&&range.to===todayRange.to} onClick={()=>apply(todayRange)}>Today</Button><Button aria-pressed={range.from===weekRange.from&&range.to===weekRange.to} onClick={()=>apply(weekRange)}>Last seven calendar days</Button><Button aria-pressed={range.from===monthRange.from&&range.to===monthRange.to} onClick={()=>apply(monthRange)}>Last 30 calendar days</Button></div>
  <form className="monitor-form-row" onSubmit={e=>{e.preventDefault();apply(draft,true);}}>
   <label>Daily history start (inclusive) <Input type="date" required aria-invalid={!!error} aria-describedby={error?'daily-range-error':undefined} value={draft.from} onChange={e=>setDraft(v=>({...v,from:e.target.value}))}/></label>
   <label>Daily history end (exclusive) <Input type="date" required aria-invalid={!!error} aria-describedby={error?'daily-range-error':undefined} value={draft.to} onChange={e=>setDraft(v=>({...v,to:e.target.value}))}/></label>
   {draftValid&&<p className="small muted">{draftChanged?'Draft':'Applied'}: {draftDays} {draftDays===1?'calendar date':'calendar dates'}, last included {addDay(draft.to,-1)}. Actual elapsed time can vary.</p>}
   <Button type="submit">{draftChanged?'Apply daily range':'Refresh daily range'}</Button>{draftChanged&&<Button type="button" onClick={()=>{setDraft(range);setError('');}}>Revert daily draft</Button>}

  </form>
  {error&&<p role="alert" id="daily-range-error">{error}</p>}
  <QueryState {...query} error={query.error||query.refreshError} refreshError={undefined}>
   {result&&<>
    <p className="small muted">Loaded {result.from} to {result.to} · calculated {when(result.computed_at)}. Coverage is a lower bound, not verified uptime.</p>

    <DailyBars key={result.from+":"+result.to} rows={result.rows} selected={inspected?.day??''} onSelect={setSelectedDay}/>
    {inspected&&<section className="product-day-inspector" aria-label="Selected daily usage"><div className="product-day-heading"><div><h4>Inspect a day</h4><p className="small muted">{inspected.day} · {zone}{!selectedDay?' · last returned date':''}</p></div><label>Selected calendar day <select value={inspected.day} onChange={e=>setSelectedDay(e.target.value)}>{result.rows.map(row=><option key={row.day} value={row.day}>{row.day}</option>)}</select></label></div>{inspected.totals?<><div className="product-billing-split"><div><span>Download</span><strong>{readableBytes(inspected.totals.rx_bytes_exact)}</strong><span className="small muted analytics-exact">Exact: {inspected.totals.rx_bytes_exact===null?"not reported":inspected.totals.rx_bytes_exact+" B"}</span><span className="small muted">{dailyCoverage(inspected.totals.wall_coverage.rx_observed_wall_ms,inspected.totals.wall_coverage.elapsed_ms)} elapsed coverage (lower bound)</span></div><div><span>Upload</span><strong>{readableBytes(inspected.totals.tx_bytes_exact)}</strong><span className="small muted analytics-exact">Exact: {inspected.totals.tx_bytes_exact===null?"not reported":inspected.totals.tx_bytes_exact+" B"}</span><span className="small muted">{dailyCoverage(inspected.totals.wall_coverage.tx_observed_wall_ms,inspected.totals.wall_coverage.elapsed_ms)} elapsed coverage (lower bound)</span></div></div><p className="small muted">Full daily accounting and possible additional usage are in the horizontally scrollable table below.</p></>:<p>No elapsed local calendar day (timezone transition).</p>}</section>}
    <div className="table-wrap analytics-table product-daily-exact" role="region" aria-label="Daily usage table scroll area" tabIndex={0} style={{overflowX:'auto'}}>
     <table><caption>Retained daily usage by local calendar date</caption><thead><tr><th scope="col">Date</th><th scope="col">Download</th><th scope="col">Upload</th><th scope="col">Possible additional Rx / Tx</th><th scope="col">Reported elapsed coverage (lower bound)</th></tr></thead>
      <tbody>{result.rows.map(r=><tr key={r.day} data-inspected={r.day===inspected?.day||undefined} aria-current={r.day===inspected?.day?'true':undefined}><th scope="row">{r.day}{r.day===inspected?.day&&<span className="analytics-inspected-label" aria-hidden="true">Inspected</span>}</th>{r.totals?<><td>{bytes(r.totals.rx_bytes_exact)}</td><td>{bytes(r.totals.tx_bytes_exact)}</td><td><div>Download: {bytes(r.totals.rx_possible_additional)}</div><div>Upload: {bytes(r.totals.tx_possible_additional)}</div></td><td><div>Download: {dailyCoverage(r.totals.wall_coverage.rx_observed_wall_ms,r.totals.wall_coverage.elapsed_ms)}</div><div>Upload: {dailyCoverage(r.totals.wall_coverage.tx_observed_wall_ms,r.totals.wall_coverage.elapsed_ms)}</div><div className="small muted">Elapsed: {r.totals.wall_coverage.elapsed_ms} ms</div>{r.totals.wall_coverage.retention_limited?' · retention limited':''}{r.totals.wall_coverage.rx_fragment_limit||r.totals.wall_coverage.tx_fragment_limit?' · fragmented coverage':''}</td></>:<td colSpan={4}>No elapsed local calendar day (timezone transition)</td>}</tr>)}</tbody></table>
    </div>
    <p className="small muted">Export all {result.rows.length} loaded dates, {result.from} → {result.to} (exclusive), {zone}, {scope}; not only the selected day or visible chart.</p><div role="group" aria-label="Daily usage export">{(['json','csv'] as const).map(format=><Button key={format} disabled={!query.isCurrent||query.refreshing||!!query.refreshError||!!query.error} onClick={()=>{try{
     downloadV2Export({device,kind:'daily-usage-'+scope,timezone:'UTC',metadata:{calendar_timezone:zone,scope,from:result.from,to:result.to,computed_at:result.computed_at,semantics:'Exact attributed bytes per day; possible additional boundary bytes may overlap days; missing is not zero; unallocated retained totals excluded.'}},result.rows,format);setExportError('');setExportStatus(format.toUpperCase()+' download requested for the loaded daily range.');
    }catch(e){setExportStatus('');setExportError(actionError(e));}}}>Export daily {format.toUpperCase()}</Button>)}</div>
    {exportError&&<p role="alert">{exportError}</p>}{exportStatus&&<p role="status">{exportStatus}</p>}
   </>}
  </QueryState>
 </section>;
}
