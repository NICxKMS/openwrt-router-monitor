// @vitest-environment jsdom
import {afterEach,expect,it} from 'vitest';
import {cleanup,render,screen,within} from '@testing-library/react';
import {overviewSchema} from '@nicx/shared/v2/overview';
import {V2CoreObservation} from './V2CoreObservation';
import type {LiveObservation} from '../lib/v2-live';
afterEach(cleanup);
const at='2026-12-06T00:00:00Z';
function observed(stream:string,values:LiveObservation['values'],status=1):LiveObservation{
 const row={revision:'9007199254740993',producer_key:'9007199254740994',source_ms:61000,interval_start_ms:1000,effective_at:at,status,clock_quality:2,values};
 return overviewSchema.parse({device_id:'10000000-0000-4000-8000-000000000001',observed_at:at,heartbeat_ms:60000,live:{structure_revision:'1',active_producer_key:row.producer_key,last_active_receipt_at:at,registered_at:at,summary:{[stream]:row}},cadence:null,maintenance:{status:'current',last_run_at:at,gap_started_at:null,gap_detected_at:null}}).live!.summary[stream];
}
function value(label:string){return screen.getByText(label,{exact:true}).nextElementSibling?.textContent;}
it('reads the temperature scalar instead of treating the expected empty detail as unsupported',()=>{
 const {rerender}=render(<V2CoreObservation stream="temperature" observation={observed('temperature',{temp_c:54.25})}/>);
 expect(value('Reported temperature')).toBe('54.25 °C');
 expect(screen.getByText(/does not supply a separate sensor breakdown/)).toBeTruthy();
 rerender(<V2CoreObservation stream="temperature" observation={observed('temperature',{temp_c:0},2)}/>);
 expect(value('Reported temperature')).toBe('0 °C');
 rerender(<V2CoreObservation stream="temperature" observation={observed('temperature',{temp_c:-12.5})}/>);
 expect(value('Reported temperature')).toBe('-12.5 °C');
 for(const o of [observed('temperature',{temp_c:null},3),observed('temperature',{temp_c:null},4),observed('temperature',{temp_c:201}),observed('temperature',{temp_c:55},5)]){
  rerender(<V2CoreObservation stream="temperature" observation={o}/>);
  expect(value('Reported temperature')).toBe('Not reported');
 }
});
it('shows CPU scalar and one-minute load independently, even without rich detail',()=>{
 const {rerender}=render(<V2CoreObservation stream="cpu" observation={observed('cpu',{cpu_pct:25.25,load1:1.75})}/>);
 expect(value('Overall CPU utilization')).toBe('25.25 %');
 expect(value('1-minute load average')).toBe('1.75');
 rerender(<V2CoreObservation stream="cpu" observation={observed('cpu',{cpu_pct:null,load1:0},2)}/>);
 expect(value('Overall CPU utilization')).toBe('Not reported');
 expect(value('1-minute load average')).toBe('0');
});
it('preserves managed-memory pair, known zero and invalid-pair distinction',()=>{
 const {rerender}=render(<V2CoreObservation stream="memory" observation={observed('memory',{mem_total_kb:444272,mem_available_kb:144192})}/>);
 expect(value('Linux-managed RAM')).toBe('444272 KiB');expect(value('Available RAM')).toBe('144192 KiB');
 rerender(<V2CoreObservation stream="memory" observation={observed('memory',{mem_total_kb:100,mem_available_kb:0})}/>);
 expect(value('Available RAM')).toBe('0 KiB');
 rerender(<V2CoreObservation stream="memory" observation={observed('memory',{mem_total_kb:100,mem_available_kb:101})}/>);
 expect(value('Available RAM')).toBe('Not reported');
});
it('keeps exact combined bytes and measured duration separate from absent directions',()=>{
 const {rerender}=render(<V2CoreObservation stream="traffic" observation={observed('traffic',{rx_bytes_delta:'600000000',tx_bytes_delta:'0'})}/>);
 expect(value('Combined download')).toBe('600000000 B');expect(value('Combined upload')).toBe('0 B');
 expect(value('Measured interval')).toBe('60 s');expect(value('Download rate')).toBe('80 Mbps');expect(value('Upload rate')).toBe('0 Mbps');
 const o=observed('traffic',{rx_bytes_delta:'18446744073709551615',tx_bytes_delta:null},2);
 rerender(<V2CoreObservation stream="traffic" observation={o}/>);
 expect(value('Combined download')).toBe('18446744073709551615 B');expect(value('Combined upload')).toBe('Not reported');expect(value('Upload rate')).toBe('Not reported');
 rerender(<V2CoreObservation stream="traffic" observation={{...o,interval_start_ms:null}}/>);
 expect(value('Download rate')).toBe('Not reported');expect(value('Measured interval')).toBe('Not reported');
});
it('does not create a scalar summary for non-core detail streams',()=>{
 render(<V2CoreObservation stream="wifi" observation={observed('wifi',null)}/>);
 expect(screen.queryByRole('region',{name:'Core observation values'})).toBeNull();
});
