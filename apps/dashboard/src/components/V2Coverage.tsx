import {agentCoverageSchema,coverageReasons} from '@nicx/shared/v2/coverage';

const reasonLabels=['Missed slots','Collection failures','Queue evictions','Privacy discards','Server rejections','Fenced discards'];
export function V2Coverage({detail,labels={}}:{detail:unknown;labels?:Record<string,string>}){
 const parsed=agentCoverageSchema.safeParse(detail);
 if(!parsed.success)return <p className="muted">Per-stream loss reporting unavailable in this snapshot. Missing information is not zero loss.</p>;
 const v=parsed.data;
 const rows=Object.entries(v.coverage.streams).filter(([,row])=>row?.some(n=>n>0));
 return <section className="stack" aria-label="Reported data loss">
  <h3>Reported data loss</h3>
  <p className="small muted">Cumulative counters for this producer's RAM scope; not counts for the selected billing period. Closed missed slots are counted during collection sessions; an open slot is not a miss. Unobserved restart tails, unreported failures and partial observations may be absent.</p>
  <p className="small muted">Reported spool allocation {v.queue_allocated_kb.toLocaleString()} KiB · {v.adaptive_active===1?'Adaptive pressure deferral active':'Normal collection policy'}</p>
  <p className="small muted">Captured queue: {v.queue_record_count==null?'Pending record count unknown':v.queue_record_count.toLocaleString()+' queued records (including pinned)'} · {v.queue_oldest_age_ms==null?'Oldest queued age unknown':'Oldest queued record at capture: '+v.queue_oldest_age_ms/1000+' s'}.</p>
  <p className="small muted">Allocation is not the number of queued observations or their age. Current backlog and delivery state cannot be inferred from this accepted snapshot.</p>
  <div className="ops-counter-grid">
   <div><span>Missed schedule slots</span><strong>{v.skipped_slots.toLocaleString()}</strong></div>
   <div><span>Local losses</span><strong>{v.local_loss_count.toLocaleString()}</strong></div>
   <div><span>Rejected observations</span><strong>{v.server_rejected_count.toLocaleString()}</strong></div>
   <div><span>Dropped log occurrences (current reader)</span><strong>{v.reader_dropped_occurrences?.toLocaleString()??'Not reported'}</strong></div>
  </div>
  {rows.length===0?<p>No losses reported by this snapshot. Complete coverage is not established.</p>:<div role="region" aria-label="Per-stream loss counters table scroll area" tabIndex={0} style={{overflowX:'auto'}}><table><caption>Per-stream counters (reported only)</caption><thead><tr><th scope="col">Stream</th>{coverageReasons.map((r,i)=><th key={r} scope="col">{reasonLabels[i]}</th>)}</tr></thead><tbody>{rows.map(([id,row])=><tr key={id}><th scope="row">{id==='unknown'?'Unattributed / older counters':labels[id]??id.replaceAll('_',' ')}</th>{row!.map((n,i)=><td key={i}>{n.toLocaleString()}</td>)}</tr>)}</tbody></table></div>}
  {v.session_gap_uncertain&&<p className="notice warn">The agent restarted in this producer scope. Time between collection sessions and the unobserved remainder of a prior session are not included in exact missed-slot counts.</p>}
  {!!v.uncertain_fast_streams?.length&&<p className="notice warn">Fast collection interrupted: {v.uncertain_fast_streams.map(s=>labels[s]??s).join(', ')}. Exact loss and interval coverage are not established.</p>}
  {!!v.uncertain_slow_streams?.length&&<p className="notice warn">Collection interrupted during a prior agent session: {v.uncertain_slow_streams.map(s=>labels[s]??s.replaceAll('_',' ')).join(', ')}. The number of affected measurements is unknown; not included in exact loss counters.</p>}
  {v.reader_backlog_discard_uncertain&&<p className="notice warn">Raw log-reader backlog may have been lost or discarded. The number of affected occurrences is not known.</p>}
  <p className="small muted">Reader occurrence counts reset when the reader restarts; they are not producer-lifetime totals.</p>
  <p className="small muted">Local losses exclude missed slots and server rejections; they include failed attempts and discarded queued records (including health or failure reports), not a count of missing underlying measurements. Log occurrences and grouped records are different units. Counters saturate at 999,999,999.</p>
 </section>;
}
