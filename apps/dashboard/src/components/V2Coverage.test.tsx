// @vitest-environment jsdom
import {afterEach,it,expect} from 'vitest';
import {cleanup,render,screen,within} from '@testing-library/react';
import {V2Coverage} from './V2Coverage';
const detail={coverage:{version:1,streams:{traffic:[2,1,3,0,4,1]}},local_loss_count:5,skipped_slots:2,server_rejected_count:4,reader_dropped_occurrences:null,queue_allocated_kb:16,adaptive_active:0,source_uptime_s:10};
afterEach(cleanup);
it('renders attributed loss separately from misses and server rejections',()=>{
 render(<V2Coverage detail={detail} labels={{traffic:'WAN traffic'}}/>);
 const row=screen.getByRole('row',{name:/WAN traffic/});
 expect(within(row).getAllByRole('cell').map(c=>c.textContent)).toEqual(['2','1','3','0','4','1']);
 expect(screen.getByText('Not reported')).toBeTruthy();
 expect(screen.getByText(/not counts for the selected billing period/)).toBeTruthy();
});
it('explains actual rejected per-item receipts without implying an HTTP failure or successful storage',()=>{
 const {rerender}=render(<V2Coverage detail={detail} labels={{traffic:'WAN traffic'}}/>);
 expect(screen.getByText(/Rejected items were not stored/)).toBeTruthy();
 expect(screen.getByText(/HTTP 200 can include rejected per-item outcomes/)).toBeTruthy();
 expect(screen.getByText(/does not identify rejection reasons or establish a current outage/)).toBeTruthy();
 expect(within(screen.getByText('Rejected observations').parentElement!).getByText('4',{exact:true})).toBeTruthy();
 rerender(<V2Coverage detail={{...detail,coverage:{version:1,streams:{traffic:[2,1,3,0,0,1]}},server_rejected_count:0}}/>);
 expect(screen.queryByText(/Rejected items were not stored/)).toBeNull();
 expect(screen.queryByText(/all measurements were delivered|no observations were lost/i)).toBeNull();
});

it('distinguishes old or invalid snapshots from zero reported losses',()=>{
 const {rerender}=render(<V2Coverage detail={{local_loss_count:0}}/>);
 expect(screen.getByText(/unavailable in this snapshot/)).toBeTruthy();
 rerender(<V2Coverage detail={{...detail,coverage:{version:1,streams:{}},local_loss_count:0,skipped_slots:0,server_rejected_count:0}}/>);
 expect(screen.getByText(/No per-stream loss counter rows reported.*complete coverage is not established/)).toBeTruthy();
});

it('reports uncertain raw reader loss separately from counted spool losses',()=>{
 render(<V2Coverage detail={{...detail,reader_backlog_discard_uncertain:true,reader_dropped_occurrences:12}}/>);
 expect(screen.getByText(/number of affected occurrences is not known/)).toBeTruthy();
 expect(screen.getByText(/reset when the reader restarts/)).toBeTruthy();
});

it('distinguishes counted closed slots from unknown restart tails and lost health reports',()=>{
 render(<V2Coverage detail={{...detail,session_gap_uncertain:true}}/>);
 expect(screen.getByText(/an open slot is not a miss/)).toBeTruthy();
 expect(screen.getByText(/unobserved remainder of a prior session/)).toBeTruthy();
 expect(screen.getByText(/including health or failure reports/)).toBeTruthy();
});

it('keeps aggregate counters and per-stream omissions independent and preserves saturation',()=>{
 const {rerender}=render(<V2Coverage detail={{...detail,coverage:{version:1,streams:{}},local_loss_count:0,skipped_slots:0,server_rejected_count:0,reader_dropped_occurrences:5}}/>);
 expect(screen.getByText(/No per-stream loss counter rows reported/)).toBeTruthy();
 expect(screen.getByText('5')).toBeTruthy();
 rerender(<V2Coverage detail={{...detail,coverage:{version:1,streams:{traffic:[0,0,0,0,0,0],unknown:[999999999,1,0,0,2,3]}},local_loss_count:4,skipped_slots:999999999,server_rejected_count:2}}/>);
 const table=screen.getByRole('table');
 expect(within(table).getAllByRole('row')).toHaveLength(2);
 const row=screen.getByRole('row',{name:/Unattributed/});
 expect(within(row).getAllByRole('cell').map(x=>x.textContent)).toEqual([(999999999).toLocaleString(),'1','0','0','2','3']);
 expect(screen.getByText(/counters saturate at 999,999,999/)).toBeTruthy();
});

it('shows the captured queue count and age without equating them with spool allocation or live delivery',()=>{
 const {rerender}=render(<V2Coverage detail={{...detail,queue_record_count:3,queue_oldest_age_ms:1234}}/>);
 expect(screen.getByText(/3 queued records \(including pinned\).*1\.234 s/)).toBeTruthy();
 expect(screen.getByText(/spool allocation 16 KiB/)).toBeTruthy();
 expect(screen.getByText(/Adaptive pressure deferral inactive at capture/)).toBeTruthy();
 rerender(<V2Coverage detail={{...detail,queue_record_count:0,queue_oldest_age_ms:null}}/>);
 expect(screen.getByText(/0 queued records.*Oldest queued age not applicable \(no queued records\)/)).toBeTruthy();
 rerender(<V2Coverage detail={detail}/>);
 expect(screen.getByText(/Pending record count unknown.*Oldest queued age unknown/)).toBeTruthy();
 expect(screen.getByText(/Current backlog and delivery state cannot be inferred/)).toBeTruthy();
});

it('distinguishes zero queued records from unknown queue source age without inferring delivered count',()=>{
 const {rerender}=render(<V2Coverage detail={{...detail,queue_record_count:0,queue_oldest_age_ms:null,adaptive_active:0}}/>);
 expect(screen.getByText(/Oldest queued age not applicable \(no queued records\)/)).toBeTruthy();
 expect(screen.queryByText(/Oldest queued age unknown/)).toBeNull();
 expect(screen.getByText(/Adaptive pressure deferral inactive at capture/)).toBeTruthy();
 rerender(<V2Coverage detail={{...detail,queue_record_count:null,queue_oldest_age_ms:null}}/>);
 expect(screen.getByText(/Pending record count unknown.*Oldest queued age unknown/)).toBeTruthy();
 rerender(<V2Coverage detail={{...detail,queue_record_count:1,queue_oldest_age_ms:0,adaptive_active:1}}/>);
 expect(screen.getByText(/1 queued record.*Oldest queued record at capture: 0 s/)).toBeTruthy();
 expect(screen.getByText(/Adaptive pressure deferral active/)).toBeTruthy();
});

it('does not claim zero total loss when per-stream counters are empty but log-reader dropped occurrences exist',()=>{
 const {rerender}=render(<V2Coverage detail={{...detail,coverage:{version:1,streams:{}},local_loss_count:0,skipped_slots:0,server_rejected_count:0,reader_dropped_occurrences:12,reader_backlog_discard_uncertain:true}}/>);
 expect(screen.getByText(/No per-stream loss counter rows reported in this snapshot/)).toBeTruthy();
 expect(screen.getByText(/Other streams, log-reader drops, unobserved gaps and missing reports may be unknown/)).toBeTruthy();
 expect(screen.getByText('12')).toBeTruthy();
 expect(screen.getByText(/Raw log-reader backlog may have been lost or discarded/)).toBeTruthy();
 expect(screen.queryByRole('table',{name:'Per-stream counters (reported only)'})).toBeNull();
 rerender(<V2Coverage detail={{...detail,coverage:{version:1,streams:{}},local_loss_count:0,skipped_slots:0,server_rejected_count:0,reader_dropped_occurrences:0,reader_backlog_discard_uncertain:false}}/>);
 expect(screen.getByText(/No per-stream loss counter rows reported/)).toBeTruthy();
 expect(screen.getByText(/complete coverage is not established/)).toBeTruthy();
});

it('distinguishes reported zero per-stream counters from no reported stream counters',()=>{
 const base={...detail,local_loss_count:0,skipped_slots:0,server_rejected_count:0,reader_dropped_occurrences:12};
 const {rerender}=render(<V2Coverage detail={{...base,coverage:{version:1,streams:{}}}}/>);
 expect(screen.getByText(/No per-stream loss counter rows reported in this snapshot/)).toBeTruthy();
 rerender(<V2Coverage detail={{...base,coverage:{version:1,streams:{cpu:[0,0,0,0,0,0],memory:[0,0,0,0,0,0]}}}}/>);
 expect(screen.getByText(/All reported per-stream loss counters were zero for 2 reported coverage buckets/)).toBeTruthy();
 expect(screen.queryByText(/No per-stream loss counter rows reported/)).toBeNull();
 expect(screen.getByText('12',{exact:true})).toBeTruthy();
 expect(screen.queryByRole('table',{name:'Per-stream counters (reported only)'})).toBeNull();
});


it('exposes focusable locally scrolling loss reasons and a phone cue only for measured nonzero source buckets',()=>{
 const {rerender}=render(<V2Coverage detail={detail} labels={{traffic:'WAN traffic'}}/>);
 const cue=screen.getByText('Scroll the per-stream loss table sideways to see all six reason counts.');
 expect(cue.className).toContain('ops-loss-scroll-hint');
 const region=screen.getByRole('region',{name:'Per-stream loss counters table scroll area'});
 expect(region.tabIndex).toBe(0);
 expect(region.style.overflowX).toBe('auto');
 expect(within(region).getAllByRole('columnheader')).toHaveLength(7);
 rerender(<V2Coverage detail={{...detail,coverage:{version:1,streams:{traffic:[0,0,0,0,0,0]}}}}/>);
 expect(screen.queryByText('Scroll the per-stream loss table sideways to see all six reason counts.')).toBeNull();
 expect(screen.queryByRole('region',{name:'Per-stream loss counters table scroll area'})).toBeNull();
});
