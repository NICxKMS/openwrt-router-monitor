
// @vitest-environment jsdom
import {afterEach,describe,it,expect,vi} from 'vitest';
import {render,screen,fireEvent,waitFor,cleanup,within} from '@testing-library/react';
import {V2MonthlyUsage,decimalGB,reportedHours,periodWidths} from './V2MonthlyUsage';
import {displayUsage} from './v2-analytics-format';
import {quotaProgress,readableBytes} from '../lib/v2-format';
import {freezeRelation} from '../lib/v2-cutover';
import {ownerApi} from '../lib/client';
import {downloadV2Export} from '../lib/v2-export';
vi.mock('../lib/v2-export',()=>({downloadV2Export:vi.fn()}));
vi.mock('../lib/client',()=>({db:null,configured:false,ownerApi:vi.fn()}));
function openContext(){const el=screen.getByText('Change period type or ledger');if(!(el.parentElement as HTMLDetailsElement).open)fireEvent.click(el);}
const device='00000000-0000-4000-8000-000000000001';
const usage={rx_bytes_exact:'1000000000',tx_bytes_exact:'500000000',rx_possible_additional:'10000000',tx_possible_additional:null,unallocated_all_retained:{rx_bytes:null,tx_bytes:null}};
const acknowledged=(revision:string,scope='combined',day=15,zone='Asia/Kolkata')=>({
 revision,scope,start_day:day,timezone:zone,effective_at:'2026-12-06T17:00:00+00:00',
});
const summary=(mode:string)=>({mode,start_date:mode==='calendar_month'?'2026-11-01':'2026-11-08',end_date:mode==='calendar_month'?'2026-12-01':'2026-12-08',start_at:mode==='calendar_month'?'2026-10-31T18:30:00Z':'2026-11-07T18:30:00Z',end_at:mode==='calendar_month'?'2026-11-30T18:30:00Z':'2026-12-07T18:30:00Z',previous_start_date:mode==='calendar_month'?'2026-10-01':'2026-10-08',timezone:'Asia/Kolkata',billing_start_day:8,policy_revision:'1',current:usage,previous:usage});
afterEach(()=>{cleanup();localStorage.clear();vi.resetAllMocks();});
describe('V2 monthly usage card',()=>{
 it('preserves exact integer arithmetic and nulls',()=>{
  expect(decimalGB('18446744073709551615')).toBe('18,44,67,44,073.71 GB');
  expect(decimalGB(null)).toBe('—');
  expect(decimalGB('0')).toBe('0.00 GB');
 });
 it('switches modes without saving policy, and navigates using the pinned revision',async()=>{
  vi.mocked(ownerApi).mockImplementation(async(path)=>{const params=new URLSearchParams(path.split('?')[1]);const current=summary(params.get('mode')==='billing_cycle'?'billing_cycle':'calendar_month');return params.get('reference')==='2026-11-07T18:29:59.999Z'&&params.get('revision')==='1'?{...current,start_date:'2026-10-08',end_date:'2026-11-08',start_at:'2026-10-07T18:30:00Z',end_at:'2026-11-07T18:30:00Z',previous_start_date:'2026-09-08'}:current;});
  render(<V2MonthlyUsage deviceId={device} refreshBucket={0}/>);
  await screen.findByText(/2026-11-01 → 2026-12-01/,{selector:'.analytics-range'});
  openContext();fireEvent.click(screen.getByRole('button',{name:'Billing cycle'}));
  await screen.findByText(/2026-11-08 → 2026-12-08/,{selector:'.analytics-range'});
  expect(vi.mocked(ownerApi).mock.calls.every(c=>c[2]==='GET')).toBe(true);
  fireEvent.click(screen.getByRole('button',{name:'Previous period'}));
  await screen.findByText(/2026-10-08 → 2026-11-08 \(end exclusive\)/,{selector:'.analytics-range'});
  const params=new URLSearchParams(vi.mocked(ownerApi).mock.calls.at(-1)?.[0].split('?')[1]);
  expect(params.get('revision')).toBe('1');expect(params.get('reference')).toBe('2026-11-07T18:29:59.999Z');
  const reads=vi.mocked(ownerApi).mock.calls.length;
  openContext();fireEvent.click(screen.getByRole('button',{name:'Billing cycle'}));
  expect(screen.getByLabelText('Traffic scope').getAttribute('aria-describedby')).toBe('billing-context-change-note');
  expect(screen.getByText(/Changing the period type or ledger opens the current period/)).toBeTruthy();
  expect(vi.mocked(ownerApi).mock.calls).toHaveLength(reads);
  expect(screen.getByText(/2026-10-08 → 2026-11-08 \(end exclusive\)/,{selector:'.analytics-range'})).toBeTruthy();
  fireEvent.click(screen.getByRole('button',{name:'Return to current period'}));
  await screen.findByText(/2026-11-08 → 2026-12-08/,{selector:'.analytics-range'});
  expect(screen.getByRole('button',{name:'Current period'})).toHaveProperty('disabled',true);
  const latest=new URLSearchParams(vi.mocked(ownerApi).mock.calls.at(-1)?.[0].split('?')[1]);
  expect(latest.has('reference')).toBe(false);expect(latest.has('revision')).toBe(false);expect(latest.get('scope')).toBe('combined');
  expect(vi.mocked(ownerApi).mock.calls.every(c=>c[2]==='GET')).toBe(true);
 });
 it('saves a revisioned custom day and timezone separately',async()=>{
  vi.mocked(ownerApi).mockImplementation(async(path)=>path.endsWith('/billing-policy')?acknowledged('2'):summary('calendar_month'));
  render(<V2MonthlyUsage deviceId={device} refreshBucket={0}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Edit billing settings'}));
  fireEvent.change(screen.getByLabelText('Billing start day'),{target:{value:'15'}});
  fireEvent.click(screen.getByRole('button',{name:'Save billing settings'}));
  await waitFor(()=>expect(ownerApi).toHaveBeenCalledWith('/api/v2/devices/'+device+'/billing-policy',{expected_revision:'1',start_day:15,timezone:'Asia/Kolkata'},'PUT'));
 });
});

it('preserves interval metadata without implying complete wall-clock coverage',async()=>{
 vi.mocked(ownerApi).mockResolvedValue({...summary('calendar_month'),current:{...usage,rx_reported_interval_ms:'7200000',tx_reported_interval_ms:'0',rx_count:120,tx_count:0}});
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0}/>);
 await screen.findByText('2.0 h');
 expect(screen.getByText('0.0 h')).toBeTruthy();
 expect(screen.getByText('120 intervals')).toBeTruthy();
 expect(screen.getByText(/not verified uptime or a completeness percentage/)).toBeTruthy();
 expect(reportedHours(undefined)).toBe('Not reported');
 expect(reportedHours('10000')).toBe('<0.1 h');
});

it('switches independent uplink ledgers without adding totals or applying combined quota',async()=>{
 vi.mocked(ownerApi).mockImplementation(async(path)=>{
  const scope=new URLSearchParams(path.split('?')[1]).get('scope')??'combined';
  return {...summary('billing_cycle'),scope,quota_gb:1000,current:scope==='usbwan'?{...usage,rx_bytes_exact:null,tx_bytes_exact:null}:usage};
 });
 localStorage.setItem('nicx-v2-usage:'+device,'billing_cycle');
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0}/>);
 await screen.findByText(/ISP quota:/);
 openContext();fireEvent.change(screen.getByLabelText('Traffic scope'),{target:{value:'usbwan'}});
 await screen.findByText(/No exactly attributed observations for this uplink/);
 expect(screen.queryByText(/ISP quota:/)).toBeNull();
 expect(vi.mocked(ownerApi).mock.calls.at(-1)?.[0]).toContain('scope=usbwan');
 expect(screen.getByText(/never add them to the combined total/)).toBeTruthy();
});

it('reports clock-uncertain retained duration separately from selected period usage',async()=>{
 vi.mocked(ownerApi).mockResolvedValue({...summary('calendar_month'),current:{...usage,unallocated_all_retained:{rx_bytes:'20000000',tx_bytes:'0',rx_reported_interval_ms:'3600000',tx_reported_interval_ms:'10000'}}});
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0}/>);
 const notice=await screen.findByText(/Clock-uncertain bytes across all retained periods/);
 expect(notice.textContent).toContain('download 1.0 h, upload <0.1 h');
 expect(notice.textContent).toContain('not a gap count for this period');
});

it('shows unique coverage independently of bytes and excludes future time from the denominator',async()=>{
 const wall={elapsed_ms:'100000',rx_observed_wall_ms:'75000',tx_observed_wall_ms:'99999',rx_unconfirmed_ms:'25000',tx_unconfirmed_ms:'1',rx_fragment_limit:true,tx_fragment_limit:false,retention_limited:true};
 vi.mocked(ownerApi).mockResolvedValue({...summary('calendar_month'),current:{...usage,wall_coverage:wall}});
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0}/>);
 await screen.findByText('Download: 75.00% of elapsed wall time reported');
 expect(screen.getByText('Upload: 99.99% of elapsed wall time reported')).toBeTruthy();
 expect(screen.getByText(/Future time is excluded/)).toBeTruthy();
 expect(screen.getByText(/fragmented coverage exceeded/)).toBeTruthy();
 expect(screen.getByText(/extends beyond the billing retention window/)).toBeTruthy();
 expect(screen.getByText(/not verified uptime or proof of billing completeness/)).toBeTruthy();
});
it('does not show a percentage when the period has no elapsed time',async()=>{
 const wall={elapsed_ms:'0',rx_observed_wall_ms:'0',tx_observed_wall_ms:'0',rx_unconfirmed_ms:'0',tx_unconfirmed_ms:'0',rx_fragment_limit:false,tx_fragment_limit:false,retention_limited:false};
 vi.mocked(ownerApi).mockResolvedValue({...summary('calendar_month'),current:{...usage,wall_coverage:wall}});
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0}/>);
 await screen.findByText('No elapsed time in this period.');
 expect(screen.queryByLabelText('Download reported wall-time coverage')).toBeNull();
});

it('retains rejected billing draft and original revision',async()=>{
 vi.mocked(ownerApi).mockImplementation(async(path)=>{if(path.endsWith('/billing-policy'))throw Object.assign(new Error('Rejected timezone'),{status:400});return summary('calendar_month');});
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0}/>);
 fireEvent.click(await screen.findByRole('button',{name:'Edit billing settings'}));
 fireEvent.change(screen.getByLabelText('Billing start day'),{target:{value:'15'}});
 fireEvent.change(screen.getByLabelText('Billing timezone'),{target:{value:'Invalid/Zone'}});
 fireEvent.click(screen.getByRole('button',{name:'Save billing settings'}));
 await screen.findByRole('alert');
 expect((screen.getByLabelText('Billing start day') as HTMLInputElement).value).toBe('15');
 expect((screen.getByLabelText('Billing timezone') as HTMLInputElement).value).toBe('Invalid/Zone');
 expect(vi.mocked(ownerApi).mock.calls.filter(c=>c[2]==='GET')).toHaveLength(1);
 fireEvent.change(screen.getByLabelText('Billing timezone'),{target:{value:'Asia/Kolkata'}});
 fireEvent.click(screen.getByRole('button',{name:'Save billing settings'}));
 await waitFor(()=>expect(ownerApi).toHaveBeenCalledWith('/api/v2/devices/'+device+'/billing-policy',{expected_revision:'1',start_day:15,timezone:'Asia/Kolkata'},'PUT'));
});
it('exports only the selected ledger and exact comparison values without another request',async()=>{
 const exact={...usage,rx_bytes_exact:'18446744073709551615',tx_bytes_exact:'0',rx_possible_additional:null,tx_reported_interval_ms:'0',unallocated_all_retained:{rx_bytes:null,tx_bytes:'0'}};
 vi.mocked(ownerApi).mockImplementation(async(path)=>{
  const scope=new URLSearchParams(path.split('?')[1]).get('scope')??'combined';
  return {...summary('calendar_month'),scope,policy_revision:'9007199254740993',current:exact};
 });
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0}/>);
 await screen.findByText(/2026-11-01 → 2026-12-01/,{selector:'.analytics-range'});
 openContext();fireEvent.change(screen.getByLabelText('Traffic scope'),{target:{value:'usbwan'}});
 await waitFor(()=>expect(vi.mocked(ownerApi).mock.calls.at(-1)?.[0]).toContain('scope=usbwan'));
 await waitFor(()=>expect((screen.getByRole('button',{name:'Export usage JSON'}) as HTMLButtonElement).disabled).toBe(false));
 const reads=vi.mocked(ownerApi).mock.calls.length;
 fireEvent.click(screen.getByRole('button',{name:'Export usage JSON'}));
 const [scope,rows,format]=vi.mocked(downloadV2Export).mock.calls[0];
 expect(scope).toMatchObject({device,timezone:'UTC',kind:'usage-usbwan-calendar_month',metadata:{scope:'usbwan',calendar_timezone:'Asia/Kolkata',policy_revision:'9007199254740993'}});
 expect(rows).toEqual([{period:'selected',start_date:'2026-11-01',end_date:'2026-12-01',start_at:'2026-10-31T18:30:00Z',end_at:'2026-11-30T18:30:00Z',...exact},{period:'previous',start_date:'2026-10-01',end_date:'2026-11-01',end_at:'2026-10-31T18:30:00Z',...usage}]);
 expect(format).toBe('json');expect(vi.mocked(ownerApi).mock.calls).toHaveLength(reads);
 fireEvent.click(screen.getByRole('button',{name:'Edit billing settings'}));
 expect((screen.getByRole('button',{name:'Export usage JSON'}) as HTMLButtonElement).disabled).toBe(true);
});
it('refuses a mismatched mode rather than displaying or exporting another period',async()=>{
 vi.mocked(ownerApi).mockResolvedValue(summary('billing_cycle'));
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0}/>);
 await screen.findByText('Unexpected usage mode or traffic ledger scope');
 expect(screen.queryByRole('button',{name:'Export usage JSON'})).toBeNull();
});

it('edits only the selected uplink, clears old navigation on switching and shows its own quota',async()=>{
 vi.mocked(ownerApi).mockImplementation(async(path)=>{
  if(path.endsWith('/billing-policy'))return acknowledged('4','usbwan',26);
  const scope=new URLSearchParams(path.split('?')[1]).get('scope')??'combined';
  return {...summary('billing_cycle'),scope,policy_scope:scope,policy_revision:scope==='usbwan'?'3':'1',billing_start_day:scope==='usbwan'?25:8,quota_gb:scope==='usbwan'?75:250,
   ...(scope==='usbwan'?{start_date:'2026-11-25',end_date:'2026-12-25',previous_start_date:'2026-10-25',
    start_at:'2026-11-24T18:30:00Z',end_at:'2026-12-24T18:30:00Z',previous_start_at:'2026-10-24T18:30:00Z'}:{})};
 });
 localStorage.setItem('nicx-v2-usage:'+device,'billing_cycle');
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0}/>);
 await screen.findByText('ISP quota: 250 GB');
 fireEvent.click(screen.getByRole('button',{name:'Previous period'}));
 await waitFor(()=>expect(vi.mocked(ownerApi).mock.calls.at(-1)?.[0]).toContain('revision=1'));
 openContext();fireEvent.change(screen.getByLabelText('Traffic scope'),{target:{value:'usbwan'}});
 await screen.findByText('ISP quota: 75 GB');
 expect(vi.mocked(ownerApi).mock.calls.at(-1)?.[0]).not.toContain('reference=');
 expect(vi.mocked(ownerApi).mock.calls.at(-1)?.[0]).not.toContain('revision=');
 fireEvent.click(await screen.findByRole('button',{name:'Edit billing settings'}));
 fireEvent.change(screen.getByLabelText('Billing start day'),{target:{value:'26'}});
 fireEvent.click(screen.getByRole('button',{name:'Save billing settings'}));
 await waitFor(()=>expect(ownerApi).toHaveBeenCalledWith('/api/v2/devices/'+device+'/billing-policy',{expected_revision:'3',scope:'usbwan',start_day:26,timezone:'Asia/Kolkata',quota_gb:75},'PUT'));
});

const scopeA='uplink:'+ 'a'.repeat(32),scopeB='uplink:'+ 'b'.repeat(32),scopeC='uplink:'+ 'c'.repeat(32),at='2026-12-01T00:00:00Z';
const entry=(scope:string,configured:boolean|null)=>({scope,first_received_at:at,configured,policy_revision:'3',policy_scope:scope,start_day:25,timezone:'UTC',quota_gb:75,policy_effective_at:at});
const catalog=(after:string|null=null)=>({device_id:device,observed_at:at,reported_membership:{producer_key:'2',source_ms:1000,effective_at:at,scope_ids:[scopeA]},scopes:after?[entry(scopeC,false)]:[entry(scopeA,true),entry(scopeB,false)],next:after?null:scopeB,has_more:!after});
it('discovers arbitrary retained scopes lazily, pages without accumulating and preserves independent exact ledgers',async()=>{
 vi.mocked(ownerApi).mockImplementation(async(path)=>{
  const p=new URLSearchParams(path.split('?')[1]),scope=p.get('scope')??'combined';
  if(path.includes('/billing-scopes?'))return catalog(p.get('after'));
  return {...summary('calendar_month'),scope,policy_scope:scope,policy_revision:scope==='combined'?'1':'3',timezone:scope==='combined'?'Asia/Kolkata':'UTC',current:{...usage,rx_bytes_exact:scope==='combined'?null:'18446744073709551615',tx_bytes_exact:scope==='combined'?null:'0'}};
 });
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0}/>);
 await screen.findByText(/2026-11-01 → 2026-12-01/,{selector:'.analytics-range'});
 expect(vi.mocked(ownerApi).mock.calls.some(c=>c[0].includes('billing-scopes'))).toBe(false);
 openContext();fireEvent.click(screen.getByRole('button',{name:'Browse retained uplink identities'}));
 await screen.findByText(scopeA,{exact:true});
 expect(screen.getByText('Not in last reported topology (retained)')).toBeTruthy();
 const openLedger=screen.getByRole('button',{name:'View ledger '+scopeB});
 expect(openLedger.textContent).toBe('View ledger');
 expect(openLedger.getAttribute('aria-describedby')).toBe('billing-context-change-note');
 fireEvent.click(openLedger);
 await screen.findByText('18446744073709551615 B (exact)');
 expect((screen.getByLabelText('Traffic scope') as HTMLSelectElement).value).toBe(scopeB);
 fireEvent.click(screen.getByRole('button',{name:'Next identities'}));
 await screen.findByText(scopeC,{exact:true});
 expect(screen.queryByRole('button',{name:'View ledger '+scopeA})).toBeNull();
 expect((screen.getByLabelText('Traffic scope') as HTMLSelectElement).value).toBe(scopeB);
 fireEvent.click(screen.getByRole('button',{name:'Export usage JSON'}));
 expect(vi.mocked(downloadV2Export).mock.calls[0][0]).toMatchObject({metadata:{scope:scopeB,policy_revision:'3',calendar_timezone:'UTC'}});
 expect(vi.mocked(downloadV2Export).mock.calls[0][1][0]).toMatchObject({rx_bytes_exact:'18446744073709551615',tx_bytes_exact:'0'});
 fireEvent.click(screen.getByRole('button',{name:'View ledger '+scopeC}));
 await waitFor(()=>expect(vi.mocked(ownerApi).mock.calls.at(-1)?.[0]).toContain(scopeC.replace(':','%3A')));
});
it('rejects a wrong-device catalog and an out-of-order continuation',async()=>{
 let wrong=true;
 vi.mocked(ownerApi).mockImplementation(async(path)=>{
  if(path.includes('/billing-scopes?'))return wrong?{...catalog(),device_id:'00000000-0000-4000-8000-000000000002'}:catalog();
  return summary('calendar_month');
 });
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0}/>);
 await screen.findByText(/2026-11-01 → 2026-12-01/,{selector:'.analytics-range'});
 openContext();fireEvent.click(screen.getByRole('button',{name:'Browse retained uplink identities'}));
 await screen.findByText('Unexpected billing catalog device or continuation');
 expect(screen.queryByRole('button',{name:'View ledger '+scopeA})).toBeNull();
 wrong=false;fireEvent.click(screen.getByRole('button',{name:'Refresh identities'}));
 await screen.findByRole('button',{name:'View ledger '+scopeA});
 fireEvent.click(screen.getByRole('button',{name:'Next identities'}));
 await screen.findByText('Unexpected billing catalog device or continuation');
 expect(screen.queryByRole('button',{name:'View ledger '+scopeA})).toBeNull();
});

it('compares original UTC fractional seconds and end-exclusive periods',()=>{
 expect(freezeRelation('2026-12-02 08:38:41.610944+00','2026-12-01T00:00:00Z','2027-01-01T00:00:00Z')).toBe('crosses');
 expect(freezeRelation('2026-12-02T08:38:41.610944+00:00','2026-12-02T08:38:41.610943Z','2026-12-02T08:38:41.610944Z')).toBe('before_or_ends_at');
 expect(freezeRelation('2026-12-02T08:38:41.610944Z','2026-12-02T14:08:41.610944+05:30','2026-12-02T14:08:41.610945+05:30')).toBe('at_or_after');
 expect(freezeRelation('invalid','2026-12-01T00:00:00Z','2027-01-01T00:00:00Z')).toBe('unknown');
});
it('keeps the exact V2 ledger and unallocated bytes separate from verified archive context',async()=>{
 const witness={...usage,rx_bytes_exact:'9007199254740993',tx_bytes_exact:'0',unallocated_all_retained:{rx_bytes:'321',tx_bytes:null}};
 vi.mocked(ownerApi).mockResolvedValue({...summary('calendar_month'),start_date:'2026-12-01',end_date:'2027-01-01',previous_start_date:'2026-11-01',start_at:'2026-12-01T00:00:00Z',end_at:'2027-01-01T00:00:00Z',current:witness});
 const frozen='2026-12-02 08:38:41.610944+00';
 const {rerender}=render(<V2MonthlyUsage deviceId={device} refreshBucket={0} archiveFrozenAt={frozen}/>);
 await screen.findByText(/Selected period crosses the V1 frozen boundary/);
 expect(screen.getByText('9007199254740993 B (exact)')).toBeTruthy();
 expect(screen.getByText(/321 B exact/)).toBeTruthy();
 expect(screen.getByText(/first trusted V2 interval and any gap at cutover are not reported/)).toBeTruthy();
 const calls=vi.mocked(ownerApi).mock.calls.length;
 fireEvent.click(screen.getByRole('button',{name:'Export usage JSON'}));
 const args=vi.mocked(downloadV2Export).mock.calls.at(-1)!;
 expect(args[0].metadata.legacy_archive_context).toMatchObject({frozen_at:frozen,selected_period_relation:'crosses'});
 expect(args[1][0]).toMatchObject({rx_bytes_exact:'9007199254740993',tx_bytes_exact:'0',unallocated_all_retained:{rx_bytes:'321',tx_bytes:null}});
 rerender(<V2MonthlyUsage deviceId={device} refreshBucket={0} archiveFrozenAt={null}/>);
 expect(screen.queryByRole('region',{name:'V1 to V2 cutover context'})).toBeNull();
 expect(vi.mocked(ownerApi).mock.calls.length).toBe(calls);
});

it('reads the original incident scope and pinned cycle revision without persisting a billing preference',async()=>{
 const scope='uplink:'+'a'.repeat(32),revision='9007199254740993',start='2026-11-08T00:00:00.000Z',end='2026-12-08T00:00:00.000Z';
 vi.mocked(ownerApi).mockImplementation(async(path)=>{
  const p=new URLSearchParams(path.split('?')[1]);
  expect(p.get('scope')).toBe(scope);
  expect(p.get('mode')).toBe('billing_cycle');
  if(p.has('reference')){expect(p.get('reference')).toBe(start);expect(p.get('revision')).toBe(revision);}
  return {...summary('billing_cycle'),scope,policy_scope:scope,policy_revision:revision,start_at:start,end_at:end};
 });
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0} initialBilling={{scope,revision,start,end}}/>);
 await screen.findByRole('region',{name:'Original incident billing context'});
 await screen.findByRole('button',{name:'Export usage JSON'});
 expect(screen.getByLabelText('Traffic scope')).toHaveProperty('value',scope);
 expect(localStorage.getItem('nicx-v2-usage:'+device)).toBeNull();
 expect(screen.queryByRole('button',{name:'Edit billing settings'})).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Open current billing period'}));
 await waitFor(()=>expect(new URLSearchParams(vi.mocked(ownerApi).mock.calls.at(-1)?.[0].split('?')[1]).has('reference')).toBe(false));
 expect(screen.queryByRole('region',{name:'Original incident billing context'})).toBeNull();
});
it('rejects a shape-valid retained period that does not match the original incident bounds',async()=>{
 const scope='wan',revision='2',start='2026-11-08T00:00:00.000Z',end='2026-12-08T00:00:00.000Z';
 vi.mocked(ownerApi).mockResolvedValue({...summary('billing_cycle'),scope,policy_scope:scope,policy_revision:revision,start_at:'2026-11-08T00:00:00.000001Z',end_at:end});
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0} initialBilling={{scope,revision,start,end}}/>);
 await screen.findByText('Retained billing period does not match the original incident cycle.');
 expect(screen.queryByRole('button',{name:'Export usage JSON'})).toBeNull();
 expect(screen.getByRole('button',{name:'Open current billing period'})).toBeTruthy();
 expect(vi.mocked(ownerApi).mock.calls.every(c=>c[2]==='GET')).toBe(true);
});

it('compares recorded periods without treating a missing period as zero or requesting another read',async()=>{
 vi.mocked(ownerApi).mockResolvedValue({...summary('calendar_month'),current:{...usage,rx_bytes_exact:'0',tx_bytes_exact:'0'},previous:{...usage,rx_bytes_exact:null,tx_bytes_exact:null}});
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0}/>);
 const comparison=await screen.findByRole('region',{name:'Reported usage comparison'});
 expect(comparison.textContent).toContain('Selected period0 B');
 expect(comparison.textContent).toContain('Previous periodNot reported');
 expect(comparison.querySelectorAll('[data-missing=true]')).toHaveLength(2);
 expect(ownerApi).toHaveBeenCalledTimes(1);
});

it('keeps tiny usage visible and quota arithmetic exact without implying remaining ISP allowance',()=>{
 expect(readableBytes('1')).toBe('1 B');
 expect(readableBytes('1000000')).toBe('1 MB');
 expect(readableBytes(null)).toBe('Not reported');
 expect(quotaProgress('999999999','1',1)).toEqual({percent:100,remaining:'0',reached:true});
 expect(quotaProgress('0',null,1)).toBeNull();
 expect(quotaProgress('999999999','0',1)?.reached).toBe(false);
 expect(quotaProgress('999999999','0',1)?.percent).toBe(99.99);
});

it('keeps product scope controls mounted during a ledger change and a failed read',async()=>{
 let release:((value:unknown)=>void)|undefined;
 vi.mocked(ownerApi).mockImplementation(async(path)=>{
  const scope=new URLSearchParams(path.split('?')[1]).get('scope');
  if(scope==='wan')return new Promise(resolve=>{release=resolve;});
  if(scope==='usbwan')throw new Error('Ledger unavailable');
  return {...summary('calendar_month'),scope:'combined'};
 });
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0} periodDaily/>);
 await screen.findByText(/2026-11-01 → 2026-12-01/,{selector:'.analytics-range'});
 openContext();const selector=screen.getByLabelText('Traffic scope');
 selector.focus();
 fireEvent.change(selector,{target:{value:'wan'}});
 await waitFor(()=>expect(release).toBeDefined());
 expect(screen.getByLabelText('Traffic scope')).toBe(selector);
 expect(document.activeElement).toBe(selector);
 expect(screen.queryByText('Exactly attributed observed bytes (not ISP meter)')).toBeNull();
 release!({...summary('calendar_month'),scope:'wan'});
 await screen.findByText('Calendar month · WAN uplink');
 expect(screen.getByLabelText('Traffic scope')).toBe(selector);
 fireEvent.change(selector,{target:{value:'usbwan'}});
 await screen.findByText('Ledger unavailable');
 expect(screen.getByLabelText('Traffic scope')).toBe(selector);
 expect(screen.queryByText('Exactly attributed observed bytes (not ISP meter)')).toBeNull();
 fireEvent.change(selector,{target:{value:'combined'}});
 await screen.findByText('Calendar month · Combined WAN');
});

it('compares directions with a common exact byte denominator, not floating point totals',()=>{
 expect(periodWidths('18446744073709551615','18446744073709551615',36893488147419103230n)).toEqual([50,50]);
 expect(periodWidths('0','0',100n)).toEqual([0,0]);
 expect(periodWidths('1',null,100n)).toBeNull();
 expect(periodWidths('0','0',0n)).toBeNull();
});

it('compares unequal recorded totals with independent partial coverage and no extra read',async()=>{
 const coverage={elapsed_ms:'100000',rx_observed_wall_ms:'75000',tx_observed_wall_ms:'25000',rx_unconfirmed_ms:'25000',tx_unconfirmed_ms:'75000',rx_fragment_limit:false,tx_fragment_limit:false,retention_limited:false};
 vi.mocked(ownerApi).mockResolvedValue({...summary('calendar_month'),current:{...usage,wall_coverage:coverage},previous:{...usage,rx_bytes_exact:'250000000',tx_bytes_exact:'250000000',wall_coverage:{...coverage,rx_observed_wall_ms:'50000',rx_unconfirmed_ms:'50000'}}});
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0} periodDaily/>);
 const compare=await screen.findByRole('region',{name:'Reported usage comparison'});
 const rows=compare.querySelectorAll('.monitor-period-row');
 expect(rows).toHaveLength(2);
 expect(within(rows[0] as HTMLElement).getByText('1.5 GB')).toBeTruthy();
 expect(within(rows[1] as HTMLElement).getByText('500 MB')).toBeTruthy();
 expect(rows[0].textContent).toContain('75.00%');
 expect(rows[1].textContent).toContain('50.00%');
 expect((rows[1].querySelector('[data-direction="rx"]') as HTMLElement).style.width).toBe('16.66%');
 const nav=screen.getByRole('group',{name:'Period navigation'});
 expect(nav.compareDocumentPosition(compare)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 openContext();
 const primary=screen.getByRole('region',{name:'Billing period and ledger controls'});
 const secondary=screen.getByRole('region',{name:'Additional ledger controls'});
 const total=screen.getByText('Recorded total');
 expect(primary.compareDocumentPosition(total)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 expect(nav.compareDocumentPosition(total)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 expect(primary.contains(secondary)).toBeTruthy();
 expect(within(secondary).getByRole('button',{name:'Browse retained uplink identities'})).toBeTruthy();

 expect(ownerApi).toHaveBeenCalledTimes(1);
});


it('distinguishes positive below-scale usage from measured zero without inflating bars or quota',async()=>{
 expect(displayUsage('1')).toBe('1 B');
 expect(displayUsage('0')).toBe('0 B');
 expect(displayUsage(null)).toBe('Not reported');
 expect(displayUsage('500000000')).toBe('500 MB');
 vi.mocked(ownerApi).mockResolvedValue({...summary('billing_cycle'),scope:'combined',policy_scope:'combined',quota_gb:1000,current:{...usage,rx_bytes_exact:'1',tx_bytes_exact:'0'},previous:{...usage,rx_bytes_exact:'18446744073709551615',tx_bytes_exact:'0'}});
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0} initialCycle/>);
 const comparison=await screen.findByRole('region',{name:'Reported usage comparison'});
 const selected=comparison.querySelector('.monitor-period-row') as HTMLElement;
 expect(within(selected).getByText('1 B')).toBeTruthy();
 expect(within(selected).getByText('Nonzero direction below bar scale')).toBeTruthy();
 expect(selected.querySelector('[data-zero=true]')).toBeNull();
 expect((selected.querySelector('[data-direction="rx"]') as HTMLElement).style.width).toBe('0%');
 expect(screen.getByText('<0.01% recorded')).toBeTruthy();
 expect(ownerApi).toHaveBeenCalledTimes(1);
});

it('keeps tiny positive reported coverage distinct from zero in both summary and progress',async()=>{
 const wall={elapsed_ms:'86400000',rx_observed_wall_ms:'1',tx_observed_wall_ms:'0',rx_unconfirmed_ms:'86399999',tx_unconfirmed_ms:'86400000',rx_fragment_limit:false,tx_fragment_limit:false,retention_limited:false};
 vi.mocked(ownerApi).mockResolvedValue({...summary('calendar_month'),current:{...usage,wall_coverage:wall}});
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0}/>);
 await screen.findByText('Download: <0.01% of elapsed wall time reported');
 expect(screen.getByText('Upload: 0.00% of elapsed wall time reported')).toBeTruthy();
 const progress=screen.getByLabelText('Download reported wall-time coverage') as HTMLProgressElement;
 expect(progress.value).toBeGreaterThan(0);
 expect(progress.getAttribute('aria-valuetext')).toBe('<0.01%');
 expect(screen.getByText('(1 ms / 86400000 ms exact)')).toBeTruthy();
});

it('shows an unbounded exact quota ratio and overage without claiming ISP remaining allowance',async()=>{
 vi.mocked(ownerApi).mockResolvedValue({...summary('billing_cycle'),scope:'combined',policy_scope:'combined',quota_gb:1,current:{...usage,rx_bytes_exact:'1250000000',tx_bytes_exact:'500000000'}});
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0} initialCycle/>);
 const progress=await screen.findByLabelText('Known usage as a share of quota') as HTMLProgressElement;
 expect(progress.value).toBe(100);
 expect(progress.getAttribute('aria-valuetext')).toBe('175% recorded against configured quota');
 expect(screen.getByText('1750000000 B / 1000000000 B')).toBeTruthy();
 expect(screen.getByText('750 MB recorded above configured quota')).toBeTruthy();
 expect(screen.getByText(/not guaranteed remaining allowance/)).toBeTruthy();
 expect(screen.getByText('Recorded total').compareDocumentPosition(progress)&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 expect(progress.compareDocumentPosition(screen.getByRole('region',{name:'Reported usage comparison'}))&Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
 expect(ownerApi).toHaveBeenCalledTimes(1);
});

it('plots a known direction independently without fabricating a combined period total',async()=>{
 vi.mocked(ownerApi).mockResolvedValue({...summary('calendar_month'),current:{...usage,rx_bytes_exact:'1000000000',tx_bytes_exact:null}});
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0}/>);
 const comparison=await screen.findByRole('region',{name:'Reported usage comparison'});
 const row=comparison.querySelector('.monitor-period-row')!;
 expect(row.querySelector('strong')?.textContent).toBe('Not reported');
 expect(row.querySelector('.analytics-period-partial [data-direction=rx]')).toBeTruthy();
 expect(row.querySelector('.analytics-period-partial [data-direction=tx]')).toBeNull();
 expect(row.querySelectorAll('[data-missing=true]')).toHaveLength(1);
 expect(ownerApi).toHaveBeenCalledTimes(1);
});

it('explains the parent calendar reset before changing a daily-first period',async()=>{
 vi.mocked(ownerApi).mockImplementation(async(path)=>{
  const params=new URLSearchParams(path.split('?')[1]);
  if(path.includes('/daily-usage?'))return {device_id:device,scope:'combined',timezone:'Asia/Kolkata',from:params.get('from'),to:params.get('to'),computed_at:'2026-12-06T00:00:00Z',rows:[]};
  return params.has('reference')?{...summary('calendar_month'),start_date:'2026-10-01',end_date:'2026-11-01',start_at:'2026-09-30T18:30:00Z',end_at:'2026-10-31T18:30:00Z',previous_start_date:'2026-09-01'}:summary('calendar_month');
 });
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0} initialDaily periodDaily/>);
 const nav=await screen.findByRole('group',{name:'Period navigation'});
 expect(nav.getAttribute('aria-describedby')).toBe('daily-parent-period-note');
 expect(screen.getByText(/Changing it resets the independent daily range and draft/)).toBeTruthy();
 await waitFor(()=>expect(vi.mocked(ownerApi).mock.calls.filter(c=>c[0].includes('/daily-usage?'))).toHaveLength(1));
 fireEvent.click(within(nav).getByRole('button',{name:'Previous period'}));
 await waitFor(()=>expect(vi.mocked(ownerApi).mock.calls.filter(c=>c[0].includes('/daily-usage?'))).toHaveLength(2));
 const last=new URLSearchParams(vi.mocked(ownerApi).mock.calls.filter(c=>c[0].includes('/daily-usage?')).at(-1)![0].split('?')[1]);
 expect(last.get('from')).toBe('2026-10-01');
 expect(last.get('to')).toBe('2026-11-01');
 expect(last.get('scope')).toBe('combined');
});

it('does not label an all-missing period comparison with a measured zero maximum',async()=>{
 const empty={...usage,rx_bytes_exact:null,tx_bytes_exact:null,rx_possible_additional:null};
 vi.mocked(ownerApi).mockResolvedValue({...summary('calendar_month'),current:empty,previous:empty});
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0}/>);
 const comparison=await screen.findByRole('region',{name:'Reported usage comparison'});
 expect(within(comparison).getByText('No attributed measurements in either period')).toBeTruthy();
 expect(comparison.textContent).not.toContain('common maximum 0 B');
 expect(comparison.querySelectorAll('[data-missing=true]')).toHaveLength(4);
 expect(comparison.querySelectorAll('[data-zero=true]')).toHaveLength(0);
 expect(ownerApi).toHaveBeenCalledTimes(1);
});

it('preserves server computation, reference and policy provenance plus both exact UTC comparison bounds in export',async()=>{
 const provenance={
  previous_start_at:'2026-09-30T18:30:00+00:00',
  reference:'2026-11-20T12:30:00.123456+00:00',
  computed_at:'2026-12-06T15:00:00.987654+00:00',
  policy_effective_at:'2026-10-15T09:30:00.123456+00:00',
  start_day:1,
 };
 vi.mocked(ownerApi).mockResolvedValue({...summary('calendar_month'),...provenance});
 render(<V2MonthlyUsage deviceId={device} refreshBucket={0}/>);
 await screen.findByText(/Calculated /);
 fireEvent.click(screen.getByRole('button',{name:'Export usage JSON'}));
 const [meta,rows,format]=vi.mocked(downloadV2Export).mock.calls[0];
 expect(meta).toMatchObject({metadata:provenance});
 expect(rows[0]).toMatchObject({start_at:'2026-10-31T18:30:00Z',end_at:'2026-11-30T18:30:00Z'});
 expect(rows[1]).toMatchObject({start_at:provenance.previous_start_at,end_at:'2026-10-31T18:30:00Z'});
 expect(format).toBe('json');expect(ownerApi).toHaveBeenCalledTimes(1);
});


describe('billing settings mutation acknowledgment integrity',()=>{
 const good=acknowledged('2');
 const bad=[
  ['missing object',null],
  ['false success',{ok:false}],
  ['incomplete positive receipt',{revision:'2'}],
  ['wrong scope',{...good,scope:'wan'}],
  ['wrong day',{...good,start_day:16}],
  ['wrong timezone',{...good,timezone:'UTC'}],
  ['missing effective time',{...good,effective_at:undefined}],
  ['malformed effective time',{...good,effective_at:'not-a-time'}],
  ['obsolete revision',{...good,revision:'0'}],
  ['overlong revision',{...good,revision:'9'.repeat(20)}],
  ['out-of-int64 revision',{...good,revision:'9223372036854775808'}],
  ['nonexistent calendar day',{...good,effective_at:'2026-02-30T17:00:00Z'}],

  ['unexpected field',{...good,token:'must-not-be-accepted'}],
 ] as const;
 it.each(bad)('retains exact editable draft after malformed HTTP200 %s',async(_reason,reply)=>{
  vi.mocked(ownerApi).mockImplementation(async(path)=>path.endsWith('/billing-policy')?reply:summary('calendar_month'));
  render(<V2MonthlyUsage deviceId={device} refreshBucket={0}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Edit billing settings'}));
  fireEvent.change(screen.getByLabelText('Billing start day'),{target:{value:'15'}});
  fireEvent.click(screen.getByRole('button',{name:'Save billing settings'}));
  await screen.findByText(/Billing settings save was not confirmed/);
  expect((screen.getByLabelText('Billing start day') as HTMLInputElement).value).toBe('15');
  expect((screen.getByLabelText('Billing timezone') as HTMLInputElement).value).toBe('Asia/Kolkata');
  expect(vi.mocked(ownerApi).mock.calls.filter(c=>c[2]==='PUT')).toHaveLength(1);
 });
 it('keeps original compare-and-swap revision and does not resubmit automatically after lost reply',async()=>{
  let attempt=0;
  vi.mocked(ownerApi).mockImplementation(async(path)=>{
   if(path.endsWith('/billing-policy')){attempt++;if(attempt===1)throw new Error('Connection lost after commit');return acknowledged('2');}
   return summary('calendar_month');
  });
  render(<V2MonthlyUsage deviceId={device} refreshBucket={0}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Edit billing settings'}));
  fireEvent.change(screen.getByLabelText('Billing start day'),{target:{value:'15'}});
  fireEvent.click(screen.getByRole('button',{name:'Save billing settings'}));
  await screen.findByText(/Connection lost after commit/);
  expect(attempt).toBe(1);
  expect((screen.getByLabelText('Billing start day') as HTMLInputElement).value).toBe('15');
  fireEvent.click(screen.getByRole('button',{name:'Save billing settings'}));
  await waitFor(()=>expect(attempt).toBe(2));
  expect(vi.mocked(ownerApi).mock.calls.filter(c=>c[2]==='PUT').map(c=>c[1])).toEqual([
   {expected_revision:'1',start_day:15,timezone:'Asia/Kolkata'},
   {expected_revision:'1',start_day:15,timezone:'Asia/Kolkata'},
  ]);
  await waitFor(()=>expect(screen.queryByLabelText('Billing start day')).toBeNull());
 });
 it('does not accept other ledger receipt even when it is newer',async()=>{
  vi.mocked(ownerApi).mockImplementation(async(path)=>path.endsWith('/billing-policy')?acknowledged('9007199254740993','wan'):summary('calendar_month'));
  render(<V2MonthlyUsage deviceId={device} refreshBucket={0}/>);
  fireEvent.click(await screen.findByRole('button',{name:'Edit billing settings'}));
  fireEvent.click(screen.getByRole('button',{name:'Save billing settings'}));
  await screen.findByText(/Billing settings save was not confirmed/);
  expect(screen.getByLabelText('Billing timezone')).toBeTruthy();
 });
});
