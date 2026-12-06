// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {afterEach,it,expect,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import V2Alerts,{RuleEditor} from './V2Alerts';
const {from,ownerApi}=vi.hoisted(()=>({from:vi.fn(),ownerApi:vi.fn()}));
vi.mock('../lib/client',()=>({db:{schema:()=>({from})},ownerApi}));
const id='10000000-0000-4000-8000-000000000001';
const rule={rule_id:'10000000-0000-4000-8000-000000000002',default_rule:false,metric:'cpu' as const,enabled:true,operator:'gt' as const,threshold:90,hysteresis:5,duration_s:60,max_gap_s:120,cooldown_s:0};
const incident={id:'10000000-0000-4000-8000-000000000003',metric:'cpu',rule_id:rule.rule_id,opened_at:'2026-12-04T00:00:00Z',resolved_at:null,acknowledged_at:null,value:99};
function fixture(){
 from.mockImplementation((table:string)=>{
  const builder={select:()=>builder,eq:()=>builder,order:()=>builder,limit:()=>builder,abortSignal:()=>Promise.resolve({data:table==='alert_rules'?[rule]:[incident],error:null})};
  return builder;
 });
}
afterEach(()=>{cleanup();vi.resetAllMocks();});
it('preserves small nonzero recovery thresholds',()=>{
 render(<RuleEditor id={id} existing={{...rule,threshold:5e-9,hysteresis:1e-9}} close={()=>{}} onSaved={()=>{}}/>);
 expect(screen.getByText(/Recovery threshold:/).textContent).toContain('4e-9');
});
it('fetches newly visible alert modes without reading the hidden section',async()=>{
 fixture();const {rerender}=render(<V2Alerts id={id} refresh={0} mode="incidents"/>);
 await screen.findByRole('region',{name:'Incident '+incident.id});
 expect(from.mock.calls.map(c=>c[0])).toEqual(['alert_incidents']);
 rerender(<V2Alerts id={id} refresh={0} mode="rules"/>);
 await screen.findByRole('region',{name:'Rule '+rule.rule_id});
 expect(from.mock.calls.map(c=>c[0])).toEqual(['alert_incidents','alert_rules']);
 rerender(<V2Alerts id={id} refresh={0} mode="incidents"/>);
 await screen.findByRole('region',{name:'Incident '+incident.id});
 expect(from.mock.calls.map(c=>c[0])).toEqual(['alert_incidents','alert_rules','alert_incidents']);
});
it('keeps a failed deletion visible in rules-only mode',async()=>{
 fixture();ownerApi.mockRejectedValue(new Error('Fixture deletion not confirmed'));
 render(<V2Alerts id={id} refresh={0} mode="rules"/>);
 const section=await screen.findByRole('region',{name:'Rule '+rule.rule_id});
 fireEvent.click(within(section).getByRole('button',{name:'Delete rule'}));
 fireEvent.click(within(section).getByRole('button',{name:'Confirm delete rule'}));
 await screen.findByText('Fixture deletion not confirmed');
 expect(screen.getByRole('alert').textContent).toContain('Fixture deletion not confirmed');
 expect(screen.getByRole('region',{name:'Rule '+rule.rule_id})).toBeTruthy();
 await waitFor(()=>expect(ownerApi).toHaveBeenCalledTimes(1));
});

it('focuses rule deletion confirmation and returns focus on cancellation',async()=>{
 fixture();
 render(<V2Alerts id={id} refresh={0} mode="rules"/>);
 const section=await screen.findByRole('region',{name:'Rule '+rule.rule_id});
 const trigger=within(section).getByRole('button',{name:'Delete rule'});
 fireEvent.click(trigger);
 const panel=within(section).getByRole('region',{name:'Confirm rule deletion'});
 expect(document.activeElement).toBe(panel);
 fireEvent.click(within(panel).getByRole('button',{name:'Cancel deletion'}));
 expect(document.activeElement).toBe(trigger);
 expect(ownerApi).not.toHaveBeenCalled();
});

it('explains invalid numeric drafts without submitting',()=>{
 render(<RuleEditor id={id} existing={rule} close={()=>{}} onSaved={()=>{}}/>);
 expect(screen.getByLabelText('Enable this rule when saved')).toBeChecked();
 const duration=screen.getByLabelText('Sustained seconds');
 fireEvent.change(duration,{target:{value:'-1'}});
 expect(duration).toHaveAttribute('aria-invalid','true');
 expect(duration).toHaveAccessibleDescription('Enter a whole number from 0 to 86400.');
 expect(screen.getByRole('button',{name:'Save rule'})).toBeDisabled();
 expect(ownerApi).not.toHaveBeenCalled();
});
it('retains the selected incident category when it disappears from returned records',async()=>{
 let rows=[incident];
 from.mockImplementation(()=>{const builder={select:()=>builder,eq:()=>builder,order:()=>builder,limit:()=>builder,abortSignal:()=>Promise.resolve({data:rows,error:null})};return builder;});
 const {rerender}=render(<V2Alerts id={id} refresh={0} mode="incidents"/>);
 await screen.findByRole('region',{name:'Incident '+incident.id});
 const select=screen.getByLabelText('Incident category');
 fireEvent.change(select,{target:{value:'cpu'}});
 rows=[{...incident,metric:'memory'}];
 rerender(<V2Alerts id={id} refresh={1} mode="incidents"/>);
 await screen.findByText('CPU utilization (not in returned records)');
 expect(select).toHaveValue('cpu');
 expect(screen.getByText(/0 matching of 1 returned incidents/)).toBeTruthy();
 expect(ownerApi).not.toHaveBeenCalled();
 fireEvent.change(select,{target:{value:'all'}});
 expect(screen.getByText(/1 matching of 1 returned incidents/)).toBeTruthy();
});

it('keeps incident counts informational and uses one native status filter',async()=>{
 fixture();
 render(<V2Alerts id={id} refresh={0} mode="incidents"/>);
 await screen.findByRole('region',{name:'Incident '+incident.id});
 const counts=screen.getByLabelText('Returned incident counts');
 expect(within(counts).queryByRole('button')).toBeNull();
 expect(within(counts).getByText('Unacknowledged')).toBeTruthy();
 fireEvent.change(screen.getByLabelText('Incident filter'),{target:{value:'closed'}});
 expect(screen.getByText(/0 matching of 1 returned incidents/)).toBeTruthy();
 expect(ownerApi).not.toHaveBeenCalled();
});

it('keeps exact seconds and shows their human duration without changing the draft',()=>{
 render(<RuleEditor id={id} existing={rule} close={()=>{}} onSaved={()=>{}}/>);
 const input=screen.getByLabelText('Sustained seconds');
 fireEvent.change(input,{target:{value:'3661'}});
 expect(input).toHaveValue(3661);
 expect(screen.getByText('Equivalent duration: 1h 1m 1s')).toBeTruthy();
 expect(screen.getByText(/3661 seconds \(1h 1m 1s\)/)).toBeTruthy();
 expect(ownerApi).not.toHaveBeenCalled();
});

it('protects edited local drafts when changing metric or closing the editor',()=>{
 const close=vi.fn(),confirm=vi.spyOn(window,'confirm').mockReturnValue(false);
 try{
  render(<RuleEditor id={id} close={close} onSaved={()=>{}}/>);
  const metric=screen.getByLabelText('Metric'),threshold=screen.getByLabelText('Threshold (%)');
  fireEvent.change(threshold,{target:{value:'73'}});
  fireEvent.change(metric,{target:{value:'temperature'}});
  expect(metric).toHaveValue('cpu');
  expect(threshold).toHaveValue(73);
  fireEvent.click(screen.getByRole('button',{name:'Discard draft'}));
  expect(close).not.toHaveBeenCalled();
  expect(ownerApi).not.toHaveBeenCalled();
  confirm.mockReturnValue(true);
  fireEvent.change(metric,{target:{value:'temperature'}});
  expect(screen.getByLabelText('Threshold (°C)')).toHaveValue(85);
  fireEvent.click(screen.getByRole('button',{name:'Close editor'}));
  expect(close).toHaveBeenCalledTimes(1);
 }finally{confirm.mockRestore();}
});
