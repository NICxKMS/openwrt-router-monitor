// @vitest-environment jsdom
import '@testing-library/jest-dom/vitest';
import {afterEach,it,expect,vi} from 'vitest';
import {act,cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import V2Alerts,{RuleEditor} from './V2Alerts';
const {from,ownerApi}=vi.hoisted(()=>({from:vi.fn(),ownerApi:vi.fn()}));
vi.mock('../lib/client',()=>({db:{schema:()=>({from})},ownerApi}));
const id='10000000-0000-4000-8000-000000000001';
const rule={device_id:id,rule_id:'10000000-0000-4000-8000-000000000002',default_rule:false,metric:'cpu' as const,enabled:true,operator:'gt' as const,threshold:90,hysteresis:5,duration_s:60,max_gap_s:120,cooldown_s:0};
const incident={device_id:id,id:'10000000-0000-4000-8000-000000000003',metric:'cpu',rule_id:rule.rule_id,billing_scope:null,event_boot_id:null,event_time_quality:null,quota_cycle_start:null,quota_cycle_end:null,quota_policy_revision:null,quota_lower_bound_bytes:null,quota_limit_bytes:null,opened_at:'2026-12-04T00:00:00Z',resolved_at:null,acknowledged_at:null,value:99};
function fixture(){
 from.mockImplementation((table:string)=>{
  const builder={select:()=>builder,eq:()=>builder,order:()=>builder,limit:()=>builder,abortSignal:()=>Promise.resolve({data:table==='alert_rules'?[rule]:[incident],error:null})};
  return builder;
 });
}
afterEach(()=>{cleanup();vi.resetAllMocks();});
const nativeIncident=(changes:Record<string,unknown>={})=>({...incident,...changes});
function incidentOwnerRows(rows:unknown[]){
 const selections:string[]=[];
 from.mockImplementation(()=>{const builder={
  select:(columns:string)=>{selections.push(columns);return builder;},
  eq:()=>builder,order:()=>builder,limit:()=>builder,
  abortSignal:()=>Promise.resolve({data:rows,error:null})
 };return builder;});
 return selections;
}
const id2='20000000-0000-4000-8000-000000000001';
const validBill=nativeIncident({
 id:id2,metric:'billing_quota',rule_id:null,value:0,
 billing_scope:'combined',quota_cycle_start:'2026-12-01T00:00:00.123456Z',
 quota_cycle_end:'2027-01-01T00:00:00Z',quota_policy_revision:'17',
 quota_lower_bound_bytes:'18446744073709551615',quota_limit_bytes:'10000000000000000000'
});
const positiveEvent=nativeIncident({
 id:id2,metric:'oom',rule_id:null,value:null,
 event_boot_id:'30000000-0000-4000-8000-000000000003',
 event_time_quality:'receipt_inferred',resolved_at:incident.opened_at
});
const invalidOwnerRows=[
 ['foreign owner', [nativeIncident({device_id:id2})]],
 ['invalid UUID variant',[nativeIncident({id:'30000000-0000-4000-0000-000000000003'})]],
 ['impossible civil day',[nativeIncident({opened_at:'2026-02-30T00:00:00Z'})]],
 ['missing timezone offset',[nativeIncident({opened_at:'2026-12-04T00:00:00'})]],
 ['submicrosecond timestamp',[nativeIncident({opened_at:'2026-12-04T00:00:00.1234567Z'})]],
 ['resolved before opening',[nativeIncident({resolved_at:'2026-12-03T23:59:59Z'})]],
 ['acknowledged before opening',[nativeIncident({acknowledged_at:'2026-12-03T23:59:59Z'})]],
 ['duplicate incident identity',[nativeIncident(),nativeIncident()]],
 ['extra projection key',[nativeIncident({unexpected_private_metadata:'not in select'})]],
 ['missing projected nullable column', [{...incident,acknowledged_at:undefined}]],
 ['nonfinite value',[nativeIncident({value:Infinity})]],
 ['invalid rule UUID',[nativeIncident({rule_id:'not-a-uuid'})]],
 ['impossible quota cycle date',[{...validBill,quota_cycle_start:'2026-02-30T00:00:00Z'}]],
 ['invalid quota revision',[{...validBill,quota_policy_revision:'invented_revision'}]],
 ['missing quota context',[{...validBill,quota_lower_bound_bytes:null}]],
 ['nonbilling row with quota context',[nativeIncident({billing_scope:'wan'})]],
 ['event time quality missing',[{...positiveEvent,event_time_quality:null}]],
 ['wrong open-first chronology',[nativeIncident({resolved_at:'2026-12-04T00:00:00Z'}),nativeIncident({id:id2})]],
 ['reversed microsecond order',[nativeIncident({opened_at:'2026-12-04T00:00:00.123451Z'}),nativeIncident({id:id2,opened_at:'2026-12-04T00:00:00.123459Z'})]],
] as const;
it.each(invalidOwnerRows)('rejects owner incident HTTP200 %s without exposing any user action',async(_label,rows)=>{
 const selections=incidentOwnerRows([...rows]);
 const mutation=vi.fn();
 render(<V2Alerts id={id} refresh={0} mode='incidents' onInvestigate={mutation}/>);
 await screen.findByText(/Incident owner readback was not verified|Incident quota readback was not verified|Incident provenance readback was not verified/);
 expect(screen.queryByRole('region',{name:'Incident '+incident.id})).toBeNull();
 expect(screen.queryByRole('button',{name:'Acknowledge'})).toBeNull();
 expect(mutation).not.toHaveBeenCalled();
 expect(selections).toHaveLength(1);
 expect(selections[0].split(',')[0]).toBe('device_id');
});
it('accepts authentic-shaped CPU zero, billing 64-bit context and event metadata without losing exact units',async()=>{
 const rows=[nativeIncident({opened_at:'2026-12-06T00:00:00.123456Z',value:0}),validBill,{...positiveEvent,id:'30000000-0000-4000-8000-000000000004',opened_at:'2026-12-03T00:00:00Z',resolved_at:'2026-12-03T00:00:00Z'}];
 incidentOwnerRows(rows);
 render(<V2Alerts id={id} refresh={0} mode='incidents'/>);
 await screen.findByRole('region',{name:'Incident '+incident.id});
 expect(screen.getByRole('region',{name:'Incident '+id2})).toBeTruthy();
 expect(screen.getByRole('region',{name:'Incident 30000000-0000-4000-8000-000000000004'})).toBeTruthy();
 expect(screen.getByText(/18446744073709551615 bytes/)).toBeTruthy();
 expect(screen.getAllByText(/Observed value:/).length).toBeGreaterThan(0);
 expect(screen.queryByText(/Incident owner readback was not verified/)).toBeNull();
});
it('retains previously verified incidents read-only on failed refresh and re-enables actions only after owner recovery',async()=>{
 const rows:unknown[]=[{...incident}];
 const selections=incidentOwnerRows(rows),investigate=vi.fn();
 const {rerender}=render(<V2Alerts id={id} refresh={0} mode='incidents' onInvestigate={investigate}/>);
 const section=await screen.findByRole('region',{name:'Incident '+incident.id});
 const acknowledge=within(section).getByRole('button',{name:'Acknowledge'});
 const explore=within(section).getByRole('button',{name:'Investigate incident'});
 expect(acknowledge).not.toBeDisabled();
 expect(explore).not.toBeDisabled();
 (rows[0] as Record<string,unknown>).device_id=id2;
 rerender(<V2Alerts id={id} refresh={1} mode='incidents' onInvestigate={investigate}/>);
 await screen.findByText(/Incident owner readback was not verified/);
 expect(screen.getByText('Showing the last successful results.')).toBeTruthy();
 expect(section).toBeTruthy();
 expect(acknowledge).toBeDisabled();
 expect(explore).toBeDisabled();
 fireEvent.click(explore);fireEvent.click(acknowledge);
 expect(investigate).not.toHaveBeenCalled();
 expect(ownerApi).not.toHaveBeenCalled();
 (rows[0] as Record<string,unknown>).device_id=id;
 rerender(<V2Alerts id={id} refresh={2} mode='incidents' onInvestigate={investigate}/>);
 await waitFor(()=>expect(acknowledge).not.toBeDisabled());
 expect(explore).not.toBeDisabled();
 expect(screen.queryByText('Showing the last successful results.')).toBeNull();
 expect(selections).toHaveLength(3);
});
it('disables retained incident actions while owner revalidation is still in flight',async()=>{
 let finish!: (value:{data:(typeof incident)[];error:null})=>void;
 const pending=new Promise<{data:(typeof incident)[];error:null}>(resolve=>{finish=resolve;});
 let reads=0;
 from.mockImplementation(()=>{const builder={
  select:()=>builder,eq:()=>builder,order:()=>builder,limit:()=>builder,
  abortSignal:()=>++reads===1?Promise.resolve({data:[incident],error:null}):pending
 };return builder;});
 const mutation=vi.fn();
 const {rerender}=render(<V2Alerts id={id} refresh={0} mode='incidents' onInvestigate={mutation}/>);
 const row=await screen.findByRole('region',{name:'Incident '+incident.id});
 const ack=within(row).getByRole('button',{name:'Acknowledge'});
 const investigate=within(row).getByRole('button',{name:'Investigate incident'});
 expect(ack).not.toBeDisabled();
 rerender(<V2Alerts id={id} refresh={1} mode='incidents' onInvestigate={mutation}/>);
 await waitFor(()=>expect(ack).toBeDisabled());
 expect(investigate).toBeDisabled();
 fireEvent.click(ack);fireEvent.click(investigate);
 expect(ownerApi).not.toHaveBeenCalled();
 expect(mutation).not.toHaveBeenCalled();
 await act(async()=>finish({data:[incident],error:null}));
 await waitFor(()=>expect(ack).not.toBeDisabled());
 expect(investigate).not.toBeDisabled();
 expect(reads).toBe(2);
});
it('accepts genuine empty owner incident page without falsely claiming no incident has ever occurred',async()=>{
 const selected=incidentOwnerRows([]);
 render(<V2Alerts id={id} refresh={0} mode='incidents'/>);
 await screen.findByText(/No retained incidents/);
 expect(selected).toHaveLength(1);
 expect(screen.queryByRole('button',{name:'Acknowledge'})).toBeNull();
});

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
