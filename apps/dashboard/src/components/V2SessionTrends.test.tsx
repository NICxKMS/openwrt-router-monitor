// @vitest-environment jsdom
import {afterEach,expect,it,vi} from 'vitest';
import {cleanup,render,screen,fireEvent} from '@testing-library/react';
import {overviewSchema} from '@nicx/shared/v2/overview';
import V2SessionTrends from './V2SessionTrends';
const at='2026-12-04T00:00:00Z';
function fixture(){return overviewSchema.parse({device_id:'10000000-0000-4000-8000-000000000001',observed_at:at,heartbeat_ms:60000,live:{structure_revision:'1',active_producer_key:'1',registered_at:at,last_active_receipt_at:at,summary:{cpu:{revision:'1',producer_key:'1',source_ms:1000,effective_at:at,status:1,clock_quality:2,policy_revision:1,values:{cpu_pct:0}}}},cadence:{revision:1,streams:{cpu:{sample_ms:10000,publish_ms:60000,points:0}}},maintenance:{status:'current',last_run_at:at,gap_started_at:null,gap_detected_at:null}});}
afterEach(cleanup);
it('only plots confirmed distinct samples and opens retained history',()=>{
 const a=fixture(),go=vi.fn();
 const {rerender,container}=render(<V2SessionTrends overview={a} current go={go}/>);
 expect(screen.getByText(/Waiting for at least two/)).toBeTruthy();
 expect(screen.queryByRole('img')).toBeNull();
 const b=fixture();b.observed_at='2026-12-04T00:01:00Z';Object.assign(b.live!.summary.cpu,{revision:'2',effective_at:b.observed_at,values:{cpu_pct:35}});
 rerender(<V2SessionTrends overview={b} current go={go}/>);
 expect(screen.getByRole('img',{name:/CPU observed session samples: 2 points/})).toBeTruthy();
 expect(container.querySelectorAll('circle')).toHaveLength(2);
 expect(container.querySelectorAll('.analytics-session-value strong span')).toHaveLength(0);
 expect(container.querySelector('.analytics-session-value strong')?.textContent).toBe('35 %');
 expect(container.querySelector('.analytics-session-value > span')?.textContent).toBe('Latest sample');
 expect(container.querySelectorAll('polyline')).toHaveLength(0);
 fireEvent.click(screen.getByRole('button',{name:'Open retained cpu history'}));expect(go).toHaveBeenCalledWith({page:'Explore',stream:'cpu'});
 const c=fixture();c.live!.active_producer_key='2';
 rerender(<V2SessionTrends overview={c} current={false} go={go}/>);
 expect(screen.queryByRole('img')).toBeNull();
});

it('expires a paused session chart even if no new snapshot arrives',()=>{
 const a=fixture(),go=vi.fn();
 let elapsed=0;
 const clock=vi.spyOn(performance,'now').mockImplementation(()=>elapsed);
 try{
  const {rerender}=render(<V2SessionTrends overview={a} current go={go}/>);
  const b=fixture();b.observed_at='2026-12-04T00:01:00Z';Object.assign(b.live!.summary.cpu,{revision:'2',effective_at:b.observed_at,values:{cpu_pct:35}});
  rerender(<V2SessionTrends overview={b} current go={go}/>);
  expect(screen.getByRole('img',{name:/CPU observed session samples/})).toBeTruthy();
  elapsed=1800001;
  rerender(<V2SessionTrends overview={b} current={false} go={go}/>);
  expect(screen.queryByRole('img')).toBeNull();
 }finally{clock.mockRestore();}
});
