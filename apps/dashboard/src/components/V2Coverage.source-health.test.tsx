// @vitest-environment jsdom
import {afterEach,expect,it} from 'vitest';
import {cleanup,render,screen,within} from '@testing-library/react';
import {V2Coverage} from './V2Coverage';
import sourceCases from '../test-fixtures/source-native-field-r70.json';
// Deterministic source-snapshot projections from ui03/agent-health native C wire source;
// local source hashes attached, no hosted or real installed-router data.
const nativeHealth=sourceCases.agent_health as unknown as Array<{label:string;source_sha256:string;replay_equal:boolean;detail:unknown}>;
function detail(n:number){const c=nativeHealth[n];expect(c.replay_equal).toBe(true);return c.detail as Record<string,any>;}
afterEach(cleanup);
it('original C health with logged losses keeps 7 dropped log occurrences separate from empty queue and positive losses',()=>{
 const source=detail(0);expect(source.queue_record_count).toBe(0);
 render(<V2Coverage detail={source}/>);
 const section=screen.getByRole('region',{name:'Reported data loss'});
 expect(section).toBeVisible();
 expect(screen.getByText('161')).toBeTruthy();
 expect(screen.getByText('42')).toBeTruthy();
 expect(screen.getByText('33')).toBeTruthy();
 expect(screen.getByText('Dropped log occurrences (current reader)').parentElement?.querySelector('strong')?.textContent).toBe('7');
 expect(screen.getByText(/0 queued records.*Oldest queued age not applicable/)).toBeTruthy();
 expect(screen.getByText(/Adaptive pressure deferral active/)).toBeTruthy();
 expect(screen.getByText(/unobserved remainder of a prior session/)).toBeTruthy();
 const table=within(screen.getByRole('table',{name:'Streams with reported nonzero loss counters'}));
 expect(table.getAllByRole('row').length).toBeGreaterThan(1);
});
it('original C zero spool losses and unknown reader drops do not fabricate zero dropped occurrences',()=>{
 const source=detail(1);expect(source.reader_dropped_occurrences).toBeNull();
 render(<V2Coverage detail={source}/>);
 expect(screen.getByText(/No per-stream loss counter rows reported in this snapshot/)).toBeTruthy();
 expect(screen.getByText('Not reported')).toBeTruthy();
 expect(screen.getByText(/Raw log-reader backlog may have been lost or discarded/)).toBeTruthy();
 expect(screen.getByText(/0 queued records.*Oldest queued age not applicable/)).toBeTruthy();
 expect(screen.queryByRole('table',{name:'Streams with reported nonzero loss counters'})).toBeNull();
});
