// @vitest-environment jsdom
import {afterEach,expect,it} from 'vitest';
import {cleanup,render,screen} from '@testing-library/react';
import {V2CollectorDetail} from './V2CollectorDetail';

// Native nv_link_errors_parse reads the two /proc/net/dev headings, ignores
// loopback, and returns link_ok=true, link_total=0, link_reported=0 when
// there are no non-loopback interfaces. core-wire serializes an observed
// zero count with an empty array, not a query failure or unsupported source.
const routes={routing_status:{status:'observed',total_interfaces:0,rows:[]},routing_status_uptime_s:1};
afterEach(cleanup);
it('treats source-observed zero non-loopback link interfaces as a valid empty measurement, not an unreported failure',()=>{
 render(<V2CollectorDetail stream="routing" detail={{
  ...routes,link_errors:{status:'observed',total_interfaces:0,rows:[]},link_errors_uptime_s:1
 }}/>);
 expect(screen.getByText('No non-loopback link interfaces reported at capture.')).toBeTruthy();
 expect(screen.queryByText(/Link error detail not reported; reason unknown/)).toBeNull();
});
it('still reports genuinely failed and absent link reads independently of the observed empty case',()=>{
 const {rerender}=render(<V2CollectorDetail stream="routing" detail={{
  ...routes,link_errors:{status:'query_failed'},link_errors_uptime_s:1
 }}/>);
 expect(screen.getByText('Link error query failed; counters unavailable.')).toBeTruthy();
 rerender(<V2CollectorDetail stream="routing" detail={routes}/>);
 expect(screen.getByText('Link error detail not reported; reason unknown.')).toBeTruthy();
});
