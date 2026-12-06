// @vitest-environment jsdom
import {afterEach,it,expect,vi} from 'vitest';
import {render,screen,fireEvent,waitFor,cleanup} from '@testing-library/react';
import V2DailyUsage,{dailyCoverage,dailyBarWidth} from './V2DailyUsage';
import {ownerApi} from '../lib/client';
import {downloadV2Export} from '../lib/v2-export';
vi.mock('../lib/client',()=>({ownerApi:vi.fn()}));
vi.mock('../lib/v2-export',()=>({downloadV2Export:vi.fn()}));
const device='00000000-0000-4000-8000-000000000001';
afterEach(()=>{cleanup();vi.resetAllMocks()});
it('shows exact daily counts, explicit gaps, coverage and bounded export without extra reads',async()=>{
 vi.mocked(ownerApi).mockImplementation(async(path)=>{
  const p=new URLSearchParams(path.split('?')[1]),from=p.get('from')!,to=p.get('to')!;
  const rows=Array.from({length:(Date.parse(to)-Date.parse(from))/86400000},(_,i)=>{
   const start=new Date(Date.parse(from)+i*86400000).toISOString(),end=new Date(Date.parse(start)+86400000).toISOString();
   return {day:start.slice(0,10),start_at:start,end_at:end,totals:{rx_bytes_exact:i===0?'18446744073709551615':null,tx_bytes_exact:i===0?'0':null,rx_possible_additional:null,tx_possible_additional:null,wall_coverage:{elapsed_ms:'86400000',rx_observed_wall_ms:'10000',tx_observed_wall_ms:'0',rx_unconfirmed_ms:'86390000',tx_unconfirmed_ms:'86400000',rx_fragment_limit:false,tx_fragment_limit:false,retention_limited:false}}};
  });
  return {device_id:device,scope:'usbwan',timezone:'UTC',from,to,computed_at:'2026-12-02T00:00:00Z',rows};
 });
 render(<V2DailyUsage device={device} scope="usbwan" zone="UTC"/>);
 await screen.findByText('18446744073709551615 B');
 const firstDay=screen.getByRole('button',{name:/Download\s*≈18\.45 EB/});
 expect(firstDay).toBeTruthy();
 expect(firstDay.querySelector('[data-zero=true]')).not.toBeNull();
 expect(document.querySelector('[data-missing=true]')).not.toBeNull();
 fireEvent.click(firstDay!);
 expect(screen.getByRole('region',{name:'Selected daily usage'}).textContent).toContain('≈18.45 EB');
 expect(ownerApi).toHaveBeenCalledTimes(1);
 expect(document.querySelector('tr[aria-current=true]')?.textContent).toContain('Inspected');
 expect(screen.getAllByText('Not reported').length).toBeGreaterThan(0);
 expect(dailyCoverage('99999','100000')).toBe('99.99%');
 expect(dailyCoverage('1','86400000')).toBe('<0.01%');
 expect(dailyCoverage('0','86400000')).toBe('0.00%');
 fireEvent.change(screen.getByLabelText('Daily history start (inclusive)'),{target:{value:'2026-11-01'}});
 fireEvent.change(screen.getByLabelText('Daily history end (exclusive)'),{target:{value:'2026-12-03'}});
 fireEvent.click(screen.getByRole('button',{name:'Apply daily range'}));
 await screen.findByText(/Select 1–31 valid/);
 expect(ownerApi).toHaveBeenCalledTimes(1);
 fireEvent.change(screen.getByLabelText('Daily history end (exclusive)'),{target:{value:'2026-11-03'}});
 expect(screen.getByText('Draft: 2 calendar dates, last included 2026-11-02. Actual elapsed time can vary.')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Apply daily range'}));
 await waitFor(()=>expect(screen.getByRole('rowheader',{name:'2026-11-02'})).toBeTruthy());
 fireEvent.click(screen.getByRole('button',{name:'Export daily JSON'}));
 expect(downloadV2Export).toHaveBeenCalledWith(expect.objectContaining({kind:'daily-usage-usbwan',metadata:expect.objectContaining({from:'2026-11-01',to:'2026-11-03'})}),expect.arrayContaining([expect.objectContaining({totals:expect.objectContaining({rx_bytes_exact:'18446744073709551615'})})]),'json');
 expect(ownerApi).toHaveBeenCalledTimes(2);
 fireEvent.click(screen.getByRole('button',{name:'Today'}));
 const today=await screen.findByRole('region',{name:'Today recorded usage'});
 expect(today.textContent).toContain('≈18.45 EB');
 expect(ownerApi).toHaveBeenCalledTimes(3);
 fireEvent.click(screen.getByRole('button',{name:'Today'}));
 expect(ownerApi).toHaveBeenCalledTimes(3);
 expect(screen.getByRole('button',{name:'Refresh daily range'})).toBeTruthy();
 const todayQuery=new URLSearchParams(vi.mocked(ownerApi).mock.calls.at(-1)![0].split('?')[1]);
 expect(Date.parse(todayQuery.get('to')!)-Date.parse(todayQuery.get('from')!)).toBe(86400000);
 fireEvent.click(screen.getByRole('button',{name:'Last 30 calendar days'}));
 await waitFor(()=>expect(screen.getAllByRole('row')).toHaveLength(31));
 const monthQuery=new URLSearchParams(vi.mocked(ownerApi).mock.calls.at(-1)![0].split('?')[1]);
 expect(Date.parse(monthQuery.get('to')!)-Date.parse(monthQuery.get('from')!)).toBe(30*86400000);
 expect(ownerApi).toHaveBeenCalledTimes(4);
 fireEvent.click(screen.getByRole('button',{name:'Last 30 calendar days'}));
 expect(ownerApi).toHaveBeenCalledTimes(4);
 expect(screen.getByRole('region',{name:'Today recorded usage'}).textContent).toContain('Not reported');
 const chart=screen.getByRole('figure');
 expect(chart.querySelectorAll('.product-daily-row')).toHaveLength(30);
 fireEvent.click(screen.getByRole('button',{name:'Show last seven days'}));
 expect(chart.querySelectorAll('.product-daily-row')).toHaveLength(7);
 fireEvent.click(screen.getByRole('button',{name:'Show all 30 days'}));
 expect(chart.querySelectorAll('.product-daily-row')).toHaveLength(30);
 fireEvent.click(screen.getByRole('button',{name:'Show last seven days'}));
 expect(chart.querySelectorAll('.product-daily-row')).toHaveLength(7);
 fireEvent.change(screen.getByLabelText('Selected calendar day'),{target:{value:monthQuery.get('from')}});
 expect(screen.getByRole('region',{name:'Selected daily usage'}).textContent).toContain('≈18.45 EB');
 fireEvent.click(screen.getByRole('button',{name:'Reveal selected day'}));
 expect(chart.querySelectorAll('.product-daily-row')).toHaveLength(30);
 expect(ownerApi).toHaveBeenCalledTimes(4);
 fireEvent.click(screen.getByRole('button',{name:'Refresh daily range'}));
 await waitFor(()=>expect(ownerApi).toHaveBeenCalledTimes(5));
 await screen.findByRole('region',{name:'Selected daily usage'});
 expect((screen.getByLabelText('Selected calendar day') as HTMLSelectElement).value).toBe(monthQuery.get('from'));
});

it('plots exact decimal strings proportionately without treating missing as zero',()=>{
 const max=18446744073709551615n;
 expect(dailyBarWidth(String(max),max)).toBe(100);
 expect(dailyBarWidth('9223372036854775807',max)).toBe(49.99);
 expect(dailyBarWidth('0',max)).toBe(0);
 expect(dailyBarWidth(null,max)).toBeNull();
 expect(dailyBarWidth(null,0n)).toBeNull();
});


it('shows a positive one-byte day as nonzero in the daily summary',async()=>{
 vi.mocked(ownerApi).mockImplementation(async(path)=>{
  const p=new URLSearchParams(path.split('?')[1]),from=p.get('from')!,to=p.get('to')!;
  const rows=Array.from({length:(Date.parse(to)-Date.parse(from))/86400000},(_,i)=>{
   const start=new Date(Date.parse(from)+i*86400000).toISOString(),end=new Date(Date.parse(start)+86400000).toISOString();
   return {day:start.slice(0,10),start_at:start,end_at:end,totals:{rx_bytes_exact:'1',tx_bytes_exact:'0',rx_possible_additional:null,tx_possible_additional:null,wall_coverage:{elapsed_ms:'86400000',rx_observed_wall_ms:'10000',tx_observed_wall_ms:'0',rx_unconfirmed_ms:'86390000',tx_unconfirmed_ms:'86400000',rx_fragment_limit:false,tx_fragment_limit:false,retention_limited:false}}};
  });
  return {device_id:device,scope:'usbwan',timezone:'UTC',from,to,computed_at:'2026-12-05T00:00:00Z',rows};
 });
 render(<V2DailyUsage device={device} scope="usbwan" zone="UTC"/>);
 const today=await screen.findByRole('region',{name:'Today recorded usage'});
 expect(today.textContent).toContain('1 B');
 expect(today.textContent).not.toContain('0.00 GB');
 expect(ownerApi).toHaveBeenCalledTimes(1);
});

it.each([
 {zone:'America/New_York',day:'2026-03-08',next:'2026-03-09',start:'2026-03-08T00:00:00-05:00',end:'2026-03-09T00:00:00-04:00',elapsed:'82800000',observed:'41400000'},
 {zone:'America/New_York',day:'2026-11-01',next:'2026-11-02',start:'2026-11-01T00:00:00-04:00',end:'2026-11-02T00:00:00-05:00',elapsed:'90000000',observed:'45000000'},
])('preserves authoritative civil-day boundaries and denominator across $day DST transition',async({zone,day,next,start,end,elapsed,observed})=>{
 const rows=[{day,start_at:start,end_at:end,totals:{rx_bytes_exact:'18446744073709551615',tx_bytes_exact:'0',rx_possible_additional:null,tx_possible_additional:null,wall_coverage:{elapsed_ms:elapsed,rx_observed_wall_ms:observed,tx_observed_wall_ms:'0',rx_unconfirmed_ms:observed,tx_unconfirmed_ms:elapsed,rx_fragment_limit:false,tx_fragment_limit:false,retention_limited:false}}}];
 vi.mocked(ownerApi).mockResolvedValue({device_id:device,scope:'usbwan',timezone:zone,from:day,to:next,computed_at:'2026-12-05T00:00:00Z',rows});
 render(<V2DailyUsage device={device} scope="usbwan" zone={zone} initialPeriod={{from:day,to:next}}/>);
 const inspector=await screen.findByRole('region',{name:'Selected daily usage'});
 expect(inspector.textContent).toContain('50.00% elapsed coverage');
 expect(inspector.textContent).toContain('0.00% elapsed coverage');
 expect(screen.getByText('Applied: 1 calendar date, last included '+day+'. Actual elapsed time can vary.')).toBeTruthy();
 expect(screen.getByText('Elapsed: '+elapsed+' ms')).toBeTruthy();
 fireEvent.click(screen.getByRole('button',{name:'Export daily JSON'}));
 expect(downloadV2Export).toHaveBeenCalledWith(expect.objectContaining({device,metadata:expect.objectContaining({scope:'usbwan',calendar_timezone:zone,from:day,to:next})}),rows,'json');
 expect(ownerApi).toHaveBeenCalledTimes(1);
});

it('retains a skipped civil date as no elapsed day, never a measured zero or inferred 24 hours',async()=>{
 const day='2011-12-30',next='2011-12-31',zone='Pacific/Apia';
 const boundary='2011-12-31T00:00:00+14:00';
 const rows=[{day,start_at:boundary,end_at:boundary,totals:null}];
 vi.mocked(ownerApi).mockResolvedValue({device_id:device,scope:'combined',timezone:zone,from:day,to:next,computed_at:'2026-12-05T00:00:00Z',rows});
 render(<V2DailyUsage device={device} scope="combined" zone={zone} initialPeriod={{from:day,to:next}}/>);
 const inspector=await screen.findByRole('region',{name:'Selected daily usage'});
 expect(inspector.textContent).toContain('No elapsed local calendar day');
 expect(inspector.textContent).not.toContain('0 B');
 expect(screen.getByText('No attributed daily traffic to plot.')).toBeTruthy();
 expect(screen.queryByRole('figure')).toBeNull();
 fireEvent.click(screen.getByRole('button',{name:'Export daily JSON'}));
 expect(downloadV2Export).toHaveBeenCalledWith(expect.objectContaining({device,metadata:expect.objectContaining({calendar_timezone:zone,from:day,to:next})}),rows,'json');
 expect(ownerApi).toHaveBeenCalledTimes(1);
});

it.each([
 {rx:'123',tx:null,headline:'Download: 123 B',missing:'Upload'},
 {rx:null,tx:'0',headline:'Upload: 0 B',missing:'Download'},
])('shows the known direction in Today without inventing a combined total ($headline)',async({rx,tx,headline,missing})=>{
 vi.mocked(ownerApi).mockImplementation(async(path)=>{
  const p=new URLSearchParams(path.split('?')[1]),from=p.get('from')!,to=p.get('to')!;
  const rows=Array.from({length:(Date.parse(to)-Date.parse(from))/86400000},(_,i)=>{
   const start=new Date(Date.parse(from)+i*86400000).toISOString(),end=new Date(Date.parse(start)+86400000).toISOString();
   return {day:start.slice(0,10),start_at:start,end_at:end,totals:{rx_bytes_exact:rx,tx_bytes_exact:tx,rx_possible_additional:null,tx_possible_additional:null,wall_coverage:{elapsed_ms:'86400000',rx_observed_wall_ms:rx===null?'0':'10000',tx_observed_wall_ms:tx===null?'0':'10000',rx_unconfirmed_ms:rx===null?'86400000':'86390000',tx_unconfirmed_ms:tx===null?'86400000':'86390000',rx_fragment_limit:false,tx_fragment_limit:false,retention_limited:false}}};
  });
  return {device_id:device,scope:'usbwan',timezone:'UTC',from,to,computed_at:new Date().toISOString(),rows};
 });
 render(<V2DailyUsage device={device} scope="usbwan" zone="UTC"/>);
 const today=await screen.findByRole('region',{name:'Today recorded usage'});
 expect(today.querySelector('strong')?.textContent).toBe(headline);
 expect(today.textContent).toContain(missing+' not reported; combined total unavailable.');
 expect(ownerApi).toHaveBeenCalledTimes(1);
});

it('explains that neither direction has attributed measurements on an unobserved today',async()=>{
 vi.mocked(ownerApi).mockImplementation(async(path)=>{
  const p=new URLSearchParams(path.split('?')[1]),from=p.get('from')!,to=p.get('to')!;
  const rows=Array.from({length:(Date.parse(to)-Date.parse(from))/86400000},(_,i)=>{
   const start=new Date(Date.parse(from)+i*86400000).toISOString(),end=new Date(Date.parse(start)+86400000).toISOString();
   return {day:start.slice(0,10),start_at:start,end_at:end,totals:{rx_bytes_exact:null,tx_bytes_exact:null,rx_possible_additional:null,tx_possible_additional:null,wall_coverage:{elapsed_ms:'86400000',rx_observed_wall_ms:'0',tx_observed_wall_ms:'0',rx_unconfirmed_ms:'86400000',tx_unconfirmed_ms:'86400000',rx_fragment_limit:false,tx_fragment_limit:false,retention_limited:false}}};
  });
  return {device_id:device,scope:'combined',timezone:'UTC',from,to,computed_at:new Date().toISOString(),rows};
 });
 render(<V2DailyUsage device={device} scope="combined" zone="UTC"/>);
 const today=await screen.findByRole('region',{name:'Today recorded usage'});
 expect(today.querySelector('strong')?.textContent).toBe('Not reported');
 expect(today.textContent).toContain('Neither direction has exactly attributed bytes. Combined total unavailable.');
 expect(today.textContent).not.toContain('Recorded download + upload only');
 expect(ownerApi).toHaveBeenCalledTimes(1);
});
