import './v2-analytics.css';
import {agentCoverageSchema,coverageReasons} from '@nicx/shared/v2/coverage';

const reasonLabels:Record<(typeof coverageReasons)[number],string>={skipped:'Missed slots',failed:'Collection failures',evicted:'Queue evictions',privacy:'Privacy discards',rejected:'Server rejections',quarantined:'Fenced discards'};
export function V2Coverage({detail,labels={}}:{detail:unknown;labels?:Record<string,string>}){
 const parsed=agentCoverageSchema.safeParse(detail);
 if(!parsed.success)return <p className="muted">Per-stream loss reporting unavailable in this snapshot. Missing information is not zero loss.</p>;
 const v=parsed.data;
 const rows=Object.entries(v.coverage.streams).filter(([,row])=>row?.some(n=>n>0));
 const streamsWithCounters=Object.values(v.coverage.streams).filter((row):row is NonNullable<typeof row>=>row!==undefined).length;
 return <section className="stack analytics-coverage-report" aria-label="Reported data loss">
  <h3>Reported data loss</h3>
  <p>Cumulative producer RAM counters; not counts for the selected billing period. Unobserved losses may be absent. Complete coverage is not established.</p>
  {v.session_gap_uncertain&&<p className="notice warn">The agent restarted in this producer scope. Time between collection sessions and the unobserved remainder of a prior session are not included in exact missed-slot counts.</p>}
  {!!v.uncertain_fast_streams?.length&&<p className="notice warn">Fast collection interrupted: {v.uncertain_fast_streams.map(s=>labels[s]??s).join(', ')}. Exact loss and interval coverage are not established.</p>}
  {!!v.uncertain_slow_streams?.length&&<p className="notice warn">Collection interrupted during a prior agent session: {v.uncertain_slow_streams.map(s=>labels[s]??s.replaceAll('_',' ')).join(', ')}. The number of affected measurements is unknown; not included in exact loss counters.</p>}
  {v.reader_backlog_discard_uncertain&&<p className="notice warn">Raw log-reader backlog may have been lost or discarded. The number of affected occurrences is not known.</p>}
  <div className="ops-counter-grid">
   <div><span>Missed schedule slots</span><strong>{v.skipped_slots.toLocaleString()}</strong></div>
   <div><span>Local losses</span><strong>{v.local_loss_count.toLocaleString()}</strong></div>
   <div><span>Rejected observations</span><strong>{v.server_rejected_count.toLocaleString()}</strong></div>
   <div><span>Dropped log occurrences (current reader)</span><strong>{v.reader_dropped_occurrences?.toLocaleString()??'Not reported'}</strong></div>
  </div>
  {v.server_rejected_count>0&&<p className="small muted">Rejected items were not stored: the server's per-item receipt marked them rejected. HTTP 200 can include rejected per-item outcomes; transport success does not prove that every observation was persisted. This cumulative count does not identify rejection reasons or establish a current outage.</p>}
  {rows.length===0?<p>{streamsWithCounters===0?'No per-stream loss counter rows reported in this snapshot.':'All reported per-stream loss counters were zero for '+streamsWithCounters+' reported coverage buckets.'} Other streams, log-reader drops, unobserved gaps and missing reports may be unknown; complete coverage is not established.</p>:<><p className="small muted ops-loss-scroll-hint">Scroll the per-stream loss table sideways to see all six reason counts.</p><div className="analytics-table analytics-loss-table" role="region" aria-label="Per-stream loss counters table scroll area" tabIndex={0} style={{overflowX:'auto'}}><table><caption>Streams with reported nonzero loss counters</caption><thead><tr><th scope="col">Stream</th>{coverageReasons.map(r=><th key={r} scope="col">{reasonLabels[r]}</th>)}</tr></thead><tbody>{rows.map(([id,row])=><tr key={id}><th scope="row">{id==='unknown'?'Unattributed / older counters':labels[id]??id.replaceAll('_',' ')}</th>{row!.map((n,i)=><td key={i}>{n.toLocaleString()}</td>)}</tr>)}</tbody></table></div></>}
  <p className="small muted">Zero-only stream rows are omitted; counters saturate at 999,999,999. Different reason counts must not be added into one missing-measurement total.</p>
  <section className="analytics-buffer-evidence" aria-label="Reported buffer state"><h4>Reported buffer state</h4>
  <p className="small muted">Reported spool allocation {v.queue_allocated_kb.toLocaleString()} KiB · {v.adaptive_active===1?'Adaptive pressure deferral active':'Adaptive pressure deferral inactive at capture'}</p>
  <p className="small muted">Captured queue: {v.queue_record_count==null?'Pending record count unknown':v.queue_record_count.toLocaleString()+' queued '+(v.queue_record_count===1?'record':'records')+' (including pinned)'} · {v.queue_record_count===0?'Oldest queued age not applicable (no queued records)':v.queue_oldest_age_ms==null?'Oldest queued age unknown':'Oldest queued record at capture: '+v.queue_oldest_age_ms/1000+' s'}.</p>
  <p className="small muted">Allocation is not the number of queued observations or their age. Current backlog and delivery state cannot be inferred from this accepted snapshot.</p>
  </section>
  <details><summary>Counter definitions and limitations</summary><p className="small muted">Closed missed slots are counted during collection sessions; an open slot is not a miss. Unobserved restart tails, unreported failures and partial observations may be absent.</p>
  <p className="small muted">Reader occurrence counts reset when the reader restarts; they are not producer-lifetime totals.</p>
  <p className="small muted">Local losses exclude missed slots and server rejections; they include failed attempts and discarded queued records (including health or failure reports), not a count of missing underlying measurements. Log occurrences and grouped records are different units.</p></details>
 </section>;
}
