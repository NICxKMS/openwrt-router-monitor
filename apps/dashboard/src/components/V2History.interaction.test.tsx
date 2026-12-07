// @vitest-environment jsdom
import {afterEach,it,expect,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import V2History from './V2History';
const rpc=vi.hoisted(()=>vi.fn());
vi.mock('../lib/client',()=>({db:{schema:()=>({rpc})}}));
afterEach(()=>{cleanup();vi.resetAllMocks()});
it('keeps draft resolution and dates local until apply and refreshes the applied range',async()=>{
 const base={revision:'10',retention_epoch:'2',has_more:false,reset_required:false,rows:[]};
 rpc.mockImplementation(()=>({abortSignal:()=>Promise.resolve({data:base,error:null})}));
 render(<V2History id="fixture-device"/>);
 await screen.findByText('No retained observations in this range.');
 const first=rpc.mock.calls[0][1];
 fireEvent.change(screen.getByLabelText('History period'),{target:{value:'custom'}});
 fireEvent.change(screen.getByLabelText('Start (UTC)'),{target:{value:'2026-12-01T09:00'}});
 fireEvent.change(screen.getByLabelText('End (UTC, exclusive)'),{target:{value:'2026-12-01T11:00'}});
 fireEvent.change(screen.getByLabelText('Resolution'),{target:{value:'hour'}});
 expect(rpc).toHaveBeenCalledTimes(1);
 fireEvent.click(screen.getByRole('button',{name:'Apply range'}));
 await waitFor(()=>expect(rpc).toHaveBeenCalledTimes(2));
 await screen.findByText('No retained observations in this range.');
 expect(rpc.mock.calls[1][0]).toBe('rollup_history');
 expect(rpc.mock.calls[1][1]).toMatchObject({p_from:'2026-12-01T09:00:00.000Z',p_to:'2026-12-01T11:00:00.000Z',p_resolution:'hour'});
 fireEvent.change(screen.getByLabelText('Resolution'),{target:{value:'day'}});
 fireEvent.click(screen.getByRole('button',{name:'Refresh this range'}));
 await waitFor(()=>expect(rpc).toHaveBeenCalledTimes(3));
 expect(rpc.mock.calls[2][1]).toMatchObject({p_from:'2026-12-01T09:00:00.000Z',p_to:'2026-12-01T11:00:00.000Z',p_resolution:'hour'});
 fireEvent.click(screen.getByRole('button',{name:'Revert draft'}));
 expect((screen.getByLabelText('Resolution') as HTMLSelectElement).value).toBe('hour');
 fireEvent.click(screen.getByRole('button',{name:'Latest window'}));
 await waitFor(()=>expect(rpc).toHaveBeenCalledTimes(4));
 expect(rpc.mock.calls[3][1].p_from).not.toBe('2026-12-01T09:00:00.000Z');
 expect(first.p_from).toBeDefined();
});

it('loads genuinely retained weekly/monthly source buckets instead of coarse leap-year fallback',async()=>{
 vi.useFakeTimers({toFake:['Date']});
 vi.setSystemTime(new Date('2020-03-20T12:00:00.000Z'));
 try{
  rpc.mockImplementation(()=>({abortSignal:()=>Promise.resolve({data:{revision:'10',retention_epoch:'2',has_more:false,reset_required:false,rows:[]},error:null})}));
  for(const [from,to,resolution,alignedFrom,alignedTo] of [
   ['2018-03-21T00:00:00.000Z','2018-03-21T01:00:00.000Z','week','2018-03-19T00:00:00.000Z','2018-03-26T00:00:00.000Z'],
   ['2015-03-01T00:00:00.000Z','2015-03-01T01:00:00.000Z','month','2015-03-01T00:00:00.000Z','2015-04-01T00:00:00.000Z'],
  ] as const){
   const view=render(<V2History id="fixture-device" initial={{page:'History',stream:'cpu',tier:'auto',range:{from,to}}}/>);
   await waitFor(()=>expect(rpc.mock.calls.at(-1)?.[0]).toBe('rollup_history'));
   const args=rpc.mock.calls.at(-1)![1];
   expect(args).toMatchObject({p_resolution:resolution,p_from:alignedFrom,p_to:alignedTo});
   expect(await screen.findByText('No retained observations in this range.')).toBeTruthy();
   view.unmount();
  }
 }finally{vi.useRealTimers();}
});

it('keeps same-time rows independently inspectable with a full-width detail region and focus return',async()=>{
 const at='2026-12-01T09:15:00Z';
 const rows=['1','2'].map(producer_key=>({producer_key,seq:1,effective_at:at,status:1,values:{cpu_pct:35}}));
 rpc.mockImplementation((name:string)=>({abortSignal:()=>Promise.resolve({data:name==='observation_detail'?{}:{revision:'10',retention_epoch:'2',has_more:false,reset_required:false,rows},error:null})}));
 render(<V2History id="fixture-device" initial={{page:'History',stream:'cpu',tier:'raw',range:{from:'2026-12-01T09:00:00Z',to:'2026-12-01T11:00:00Z'}}}/>);
 const buttons=await screen.findAllByRole('button',{name:/View detail:/});
 expect(buttons).toHaveLength(2);
 expect(buttons[0].getAttribute('aria-label')).toContain('producer 1');
 expect(buttons[1].getAttribute('aria-label')).toContain('producer 2');
 fireEvent.click(buttons[1]);
 const inspector=await screen.findByRole('region',{name:'Selected observation detail'});
 expect(inspector.closest('td')).toBeNull();
 expect(document.activeElement).toBe(screen.getByRole('heading',{name:'Selected observation detail'}));
 expect(screen.getByRole('button',{name:/Hide detail:.*producer 2/}).getAttribute('aria-expanded')).toBe('true');
 fireEvent.click(screen.getByRole('button',{name:'Close selected detail'}));
 expect(screen.queryByRole('region',{name:'Selected observation detail'})).toBeNull();
 expect(document.activeElement).toBe(buttons[1]);
});

it('groups coincident observations at unchanged coordinates and cycles exact producer identities locally',async()=>{
 const at='2026-12-01T09:15:00Z';
 const rows=['1','2'].map(producer_key=>({producer_key,seq:1,effective_at:at,status:1,values:{cpu_pct:0.0001}}));
 rpc.mockImplementation(()=>({abortSignal:()=>Promise.resolve({data:{revision:'10',retention_epoch:'2',has_more:false,reset_required:false,rows},error:null})}));
 render(<V2History id="fixture-device" initial={{page:'History',stream:'cpu',tier:'raw',range:{from:'2026-12-01T09:00:00Z',to:'2026-12-01T11:00:00Z'}}}/>);
 const plot=await screen.findByRole('img',{name:/Historical.*scatter chart/});
 const group=plot.querySelector('[data-observation-group="2"]')!;
 expect(group).toBeTruthy();
 const panel=screen.getByRole('region',{name:'Selected chart observation'});
 expect(panel.textContent).toContain('0.0001 %');
 expect(panel.textContent).toContain('Producer / record: 2 / 1');
 fireEvent.click(group);
 expect(panel.textContent).toContain('Producer / record: 1 / 1');
 fireEvent.click(within(panel).getByRole('button',{name:'Next observation'}));
 expect(panel.textContent).toContain('Producer / record: 2 / 1');
 expect(rpc).toHaveBeenCalledTimes(1);
});
it('draws an hourly summary as a bucket interval rather than a connected raw trace',async()=>{
 const rows=[{bucket:'2026-12-01T09:00:00Z',bucket_end:'2026-12-01T10:00:00Z',mean:20}];
 rpc.mockImplementation(()=>({abortSignal:()=>Promise.resolve({data:{revision:'10',retention_epoch:'2',has_more:false,reset_required:false,rows},error:null})}));
 render(<V2History id="fixture-device" initial={{page:'History',stream:'cpu',tier:'hour',range:{from:'2026-12-01T09:00:00Z',to:'2026-12-01T11:00:00Z'}}}/>);
 const plot=await screen.findByRole('img',{name:/Historical.*scatter chart/});
 const segment=plot.querySelector('[data-observation-group] line[stroke-width="4"]')!;
 expect(segment).toBeTruthy();
 expect(Number(segment.getAttribute('x2'))).toBeGreaterThan(Number(segment.getAttribute('x1')));
 expect(segment.getAttribute('y1')).toBe(segment.getAttribute('y2'));
 expect(screen.getByText(/Horizontal segments show full bucket boundaries/)).toBeTruthy();
});

it('plots reported zero channel occupancy without negative ticks and does not invent missing measurements',async()=>{
 const base={revision:'10',retention_epoch:'2',has_more:false,reset_required:false};
 const at={bucket:'2026-12-01T09:00:00Z',bucket_end:'2026-12-01T10:00:00Z'};
 const request={page:'History' as const,stream:'wifi',tier:'hour' as const,chartMetric:'secondary' as const,range:{from:'2026-12-01T09:00:00Z',to:'2026-12-01T11:00:00Z'}};
 rpc.mockImplementation(()=>({abortSignal:()=>Promise.resolve({data:{...base,rows:[{...at,mean:-70,secondary_mean:0}]},error:null})}));
 const view=render(<V2History id="fixture-device" initial={request}/>);
 const plot=await screen.findByRole('img',{name:/Historical Highest reported channel busy interval/});
 const ticks=[...plot.querySelectorAll('g > text.monitor-axis-label')].map(e=>Number(e.textContent));
 expect(ticks).toContain(0);expect(ticks.every(v=>v>=0)).toBe(true);
 expect(within(screen.getByRole('region',{name:'Selected chart observation'})).getByText('0 %')).toBeTruthy();
 expect(screen.getByText('Selected measure: Highest reported channel busy interval (%)')).toBeTruthy();
 fireEvent.change(screen.getByLabelText('Chart metric'),{target:{value:'primary'}});
 expect(screen.getByText('Selected measure: Weakest reported radio mean signal (dBm)')).toBeTruthy();
 expect(screen.getByRole('img',{name:/Historical Weakest reported radio mean signal/})).toBeTruthy();
 expect(rpc).toHaveBeenCalledTimes(1);

 view.unmount();
 rpc.mockImplementation(()=>({abortSignal:()=>Promise.resolve({data:{...base,rows:[{...at,mean:-70,secondary_mean:null}]},error:null})}));
 render(<V2History id="fixture-device" initial={request}/>);
 await screen.findByText(/no numeric observations for this measure/);
 expect(screen.getByText('Selected measure: Highest reported channel busy interval (%)')).toBeTruthy();
 expect(screen.queryByRole('img',{name:/Historical Highest reported channel busy interval/})).toBeNull();
});

it('explains missing history directions without turning zero into unavailable or guessing a cause',async()=>{
 const rows=[{producer_key:'1',seq:1,effective_at:'2026-12-01T09:15:00Z',status:2,values:{rx_bytes_delta:'0',tx_bytes_delta:null}}];
 rpc.mockImplementation(()=>({abortSignal:()=>Promise.resolve({data:{revision:'10',retention_epoch:'2',has_more:false,reset_required:false,rows},error:null})}));
 render(<V2History id="fixture-device" initial={{page:'History',stream:'traffic',tier:'raw',range:{from:'2026-12-01T09:00:00Z',to:'2026-12-01T11:00:00Z'}}}/>);
 const table=await screen.findByRole('table');
 expect(within(table).getByText('0 B')).toBeTruthy();
 expect(within(table).getByText('Not reported (partial observation; reason unknown)')).toBeTruthy();
 expect(table.textContent).not.toContain('— B');
});

it('keeps known raw CPU and memory readings while explaining absent core fields',async()=>{
 for(const [stream,values,known,missing] of [
  ['cpu',{load1:0},'load1: 0','cpu pct: Not reported'],
  ['memory',{mem_total_kb:444272},'mem total kb:','mem available kb: Not reported'],
 ] as const){
  rpc.mockImplementation(()=>({abortSignal:()=>Promise.resolve({data:{revision:'10',retention_epoch:'2',has_more:false,reset_required:false,rows:[{producer_key:'1',seq:1,effective_at:'2026-12-01T09:15:00Z',status:2,values}]},error:null})}));
  const view=render(<V2History id="fixture-device" initial={{page:'History',stream,tier:'raw',range:{from:'2026-12-01T09:00:00Z',to:'2026-12-01T11:00:00Z'}}}/>);
  const table=await screen.findByRole('table');
  expect(table.textContent).toContain(known);
  expect(table.textContent).toContain(missing+' (partial observation; reason unknown)');
  view.unmount();
 }
});

it('explains missing core rollup measures independently of measured zero and retained observation count',async()=>{
 const bucket={bucket:'2026-12-01T09:00:00Z',bucket_end:'2026-12-01T10:00:00Z',sample_count:2,valid_status_count:0};
 for(const [stream,fields,expected] of [
  ['cpu',{mean:null,min:null,max:null,count:0,secondary_mean:0,secondary_count:1,cpu_interval_mean:null,cpu_window_ms:0},['No numeric observations · 0/2 numeric values','Interval-weighted CPU: No numeric CPU windows','Load 1 mean: 0 (1 numeric values)']],
  ['memory',{mean:0,min:0,max:0,count:1,secondary_mean:null,secondary_count:0},['Mean 0 · min 0 · max 0 · 1/2 numeric values','Used-memory sample mean: No numeric observations']],
  ['temperature',{mean:null,min:null,max:null,count:0},['No numeric observations · 0/2 numeric values']],
 ] as const){
  rpc.mockImplementation(()=>({abortSignal:()=>Promise.resolve({data:{revision:'10',retention_epoch:'2',has_more:false,reset_required:false,rows:[{...bucket,...fields}]},error:null})}));
  const view=render(<V2History id="fixture-device" initial={{page:'History',stream,tier:'hour',range:{from:'2026-12-01T09:00:00Z',to:'2026-12-01T11:00:00Z'}}}/>);
  const table=await screen.findByRole('table');
  for(const label of expected)expect(table.textContent).toContain(label);
  expect(table.textContent).not.toContain('— %');
  view.unmount();
 }
});


it('explains raw rich-source history without hiding native partial detail or claiming zero, then charts measured hourly PSI',async()=>{
 // Raw status/values mirror UI03 exact source→owner SQL softnet #7 unavailable
 // and #8 partial (independent fixtures); the hour bucket mirrors measured
 // pressure PSI 2.2/0.12 in another exact independent source witness.
 const from='2026-12-01T09:00:00Z',to='2026-12-01T11:00:00Z';
 const rawRows=[
  {producer_key:'7',seq:1,effective_at:'2026-12-01T09:15:00Z',clock_quality:1,status:3,values:null},
  {producer_key:'8',seq:1,effective_at:'2026-12-01T09:16:00Z',clock_quality:1,status:2,values:null}
 ];
 const hourly=[{bucket:'2026-12-01T09:00:00Z',bucket_end:'2026-12-01T10:00:00Z',
  mean:2.2,count:1,secondary_mean:0.12,secondary_count:1,sample_count:1,valid_status_count:0}];
 rpc.mockImplementation((name:string)=>({abortSignal:()=>Promise.resolve({data:{revision:'10',retention_epoch:'2',has_more:false,reset_required:false,rows:name==='raw_history'?rawRows:hourly},error:null})}));
 const view=render(<V2History id="fixture-device" initial={{page:'History',stream:'pressure',tier:'raw',range:{from,to}}}/>);
 const note=await screen.findByRole('note');
 expect(note.textContent).toContain('does not return chart-ready scalar values');
 expect(note.textContent).toContain('No raw chart does not establish zero');
 const table=await screen.findByRole('table');
 expect(table.textContent).toContain('Unavailable');
 expect(table.textContent).toContain('Partial');
 expect(table.textContent).not.toContain('2.2');
 expect(screen.getAllByRole('button',{name:/View detail:/})).toHaveLength(2);
 expect(screen.queryByRole('img',{name:/Historical.*scatter chart/})).toBeNull();
 expect(rpc.mock.calls[0][0]).toBe('raw_history');
 view.unmount();
 render(<V2History id="fixture-device" initial={{page:'History',stream:'pressure',tier:'hour',range:{from,to}}}/>);
 await waitFor(()=>expect(rpc.mock.calls.at(-1)?.[0]).toBe('rollup_history'));
 expect(screen.queryByRole('note')).toBeNull();
 expect(await screen.findByRole('img',{name:/Historical Memory PSI some avg10/})).toBeTruthy();
 expect(within(screen.getByRole('region',{name:'Selected chart observation'})).getByText('2.2 %')).toBeTruthy();
 expect(screen.getByText(/1 numeric observations/)).toBeTruthy();
 expect(rpc.mock.calls).toHaveLength(2);
});
