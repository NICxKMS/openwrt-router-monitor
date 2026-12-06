// @vitest-environment jsdom
import {afterEach,beforeEach,it,expect,vi} from 'vitest';
import {cleanup,fireEvent,render,screen,waitFor,within} from '@testing-library/react';
import {readFileSync} from 'node:fs';
import V2SelectedHistory,{SelectionPicker,SelectedHistoryRecords,selectedPoints,validateSelectedPage,type HistorySelection} from './V2SelectedHistory';
import {selectedHistorySchema} from '@nicx/shared/v2/selected-history';
const rpc=vi.hoisted(()=>vi.fn());
vi.mock('../lib/client',()=>({db:{schema:()=>({rpc})}}));
const at='2026-12-02T10:00:00Z',from='2026-12-02T09:00:00.000Z',to='2026-12-02T11:00:00.000Z';
const range={from,to};
const row={producer_key:'9007199254740993',seq:1,source_ms:20000,interval_start_ms:null,effective_at:at,observed_at:null,clock_quality:2,status:2,policy_revision:1,revision:'12',values:null,event:null,detail_source_uptime_s:19};
const fence={revision:'12',retention_epoch:'1',generation:'9007199254740993'};
const base={reset_required:false,...fence,from,to,has_more:true,cursor:{at,producer:row.producer_key,seq:1}};
const selection:HistorySelection={stream:'process_memory',selectors:['dnsmasq','network']};
const zero={cpu_pct:0,core_equivalent_pct:0,window_s:10,memory_bytes:0,memory_state:'active',verified_instances:1,memory_instances:1};
const response={...base,...selection,rows:[{...row,selected:[zero,{...zero,memory_bytes:123,memory_state:'partial',verified_instances:2}]}]};
const queue={interface:'wan',handle:'1:',kind:'cake' as const,attachment:'root' as const};
const qselection:HistorySelection={stream:'sqm',selectors:[queue]};
const queueValue={bytes:'18446744073709551615',bandwidth_bps:1000000,rate_mode:'limited',capacity_estimate_bps:2000000,max_tin_avg_delay_ms:null,max_tin_peak_delay_ms:0};
const queueResponse={...base,...qselection,rows:[{...row,selected:[queueValue]}]};
beforeEach(()=>{vi.spyOn(Date,'now').mockReturnValue(Date.parse('2026-12-02T12:00:00Z'));});
afterEach(()=>{cleanup();vi.resetAllMocks();vi.restoreAllMocks();});
function dates(){fireEvent.change(screen.getByLabelText('From (UTC)'),{target:{value:from.slice(0,16)}});fireEvent.change(screen.getByLabelText('To (UTC, exclusive)'),{target:{value:to.slice(0,16)}});}
function reply(value:unknown){return {abortSignal:()=>Promise.resolve({data:value,error:null})};}
it('only selects up to two valid reported identities',()=>{
 const open=vi.fn();
 render(<SelectionPicker options={{stream:'process_memory',selectors:['dnsmasq','network','firewall','bad/name','dnsmasq']}} onOpen={open}/>);
 expect(screen.queryByLabelText('bad/name')).toBeNull();
 expect(screen.getByRole('button',{name:'Open selected history'})).toHaveProperty('disabled',true);
 fireEvent.click(screen.getByLabelText('dnsmasq'));fireEvent.click(screen.getByLabelText('network'));
 expect(screen.getByLabelText('firewall')).toHaveProperty('disabled',true);
 fireEvent.click(screen.getByRole('button',{name:/Inspect selected history|Compare selected history/}));
 expect(open).toHaveBeenCalledExactlyOnceWith(selection);
 expect(rpc).not.toHaveBeenCalled();
});
it('reads only on request, retains partial memory separately, and sends exact cursor then discards reset',async()=>{
 rpc.mockReturnValueOnce(reply(response)).mockReturnValueOnce(reply({...fence,retention_epoch:'2',reset_required:true}));
 render(<V2SelectedHistory device="fixture-device" selection={selection} onBack={()=>{}}/>);
 expect(rpc).not.toHaveBeenCalled();dates();
 fireEvent.click(screen.getByRole('button',{name:'Read first comparison page'}));
 await screen.findByText('Partial measured subset · 1/2 verified instances');
 expect(screen.getByText('Complete verified coverage · 1/1 verified instances')).toBeTruthy();
 expect(screen.getByText('Charged memory: 0 B')).toBeTruthy();
 expect(screen.getByText('Charged memory: 123 B')).toBeTruthy();
 fireEvent.change(screen.getByLabelText('Comparison metric'),{target:{value:'memory'}});
 expect(screen.getByText(/1 measured point ·/)).toBeTruthy();
 expect(rpc).toHaveBeenCalledTimes(1);
 fireEvent.click(screen.getByRole('button',{name:'Next comparison page'}));
 await screen.findByText('Retention or producer generation changed. Read the first page again.');
 expect(rpc).toHaveBeenLastCalledWith('selected_detail_history',{p_device:'fixture-device',p_stream:'process_memory',p_selectors:selection.selectors,p_from:from,p_to:to,p_limit:120,p_snapshot:'12',p_epoch:'1',p_generation:'9007199254740993',p_after_at:at,p_after_producer:row.producer_key,p_after_seq:1});
 expect(screen.queryByRole('table')).toBeNull();
});
it('retains the exact prior cursor after a failed or hidden continuation',async()=>{
 let pendingSignal:AbortSignal|undefined;
 rpc.mockReturnValueOnce(reply(response)).mockReturnValueOnce({abortSignal:()=>Promise.resolve({data:null,error:{message:'fixture read failed'}})})
  .mockReturnValueOnce({abortSignal:(signal:AbortSignal)=>{pendingSignal=signal;return new Promise(()=>{});}})
  .mockReturnValueOnce(reply({...response,has_more:false,cursor:{at:'2026-12-02T10:01:00Z',producer:row.producer_key,seq:2},rows:[{...response.rows[0],seq:2,effective_at:'2026-12-02T10:01:00Z'}]}));
 render(<V2SelectedHistory device="fixture-device" selection={selection} onBack={()=>{}}/>);dates();
 fireEvent.click(screen.getByRole('button',{name:'Read first comparison page'}));
 const next=await screen.findByRole('button',{name:'Next comparison page'});
 fireEvent.click(next);await screen.findByRole('alert');
 expect(screen.getByRole('table')).toBeTruthy();expect(next).toHaveProperty('disabled',false);
 fireEvent.click(next);
 const visibility=vi.spyOn(document,'visibilityState','get').mockReturnValue('hidden');
 fireEvent(document,new Event('visibilitychange'));
 expect(pendingSignal?.aborted).toBe(true);
 expect(screen.getByRole('table')).toBeTruthy();
 visibility.mockReturnValue('visible');fireEvent(document,new Event('visibilitychange'));
 fireEvent.click(next);await screen.findByText(/End of retained rows/);
 expect(rpc.mock.calls[1]).toEqual(rpc.mock.calls[2]);expect(rpc.mock.calls[2]).toEqual(rpc.mock.calls[3]);
});
it('displays exact cumulative queue bytes, distinct applied/capacity and measured zero delay',async()=>{
 rpc.mockReturnValue(reply(queueResponse));
 render(<V2SelectedHistory device="fixture-device" selection={qselection} onBack={()=>{}}/>);dates();
 fireEvent.click(screen.getByRole('button',{name:'Read first comparison page'}));
 const exact=await screen.findByText('18446744073709551615',{exact:true});
 expect(exact.className).toContain('analytics-exact-token');
 expect(exact.parentElement?.textContent).toBe('Cumulative bytes: 18446744073709551615 (exact)');
 expect(screen.getByText('Applied bandwidth: 1000000 bit/s · limited')).toBeTruthy();
 expect(screen.getByText('Capacity estimate: 2000000 bit/s')).toBeTruthy();
 fireEvent.change(screen.getByLabelText('Comparison metric'),{target:{value:'average'}});
 expect(screen.getByText('No numeric measurements for this comparison metric in the loaded page.')).toBeTruthy();
 fireEvent.change(screen.getByLabelText('Comparison metric'),{target:{value:'peak'}});
 expect(screen.getByRole('img',{name:'Peak tin delay scatter chart'})).toBeTruthy();
 expect(rpc).toHaveBeenCalledTimes(1);
});
it('rejects wrong echo, page over UI cap and changed continuation fence',()=>{
 const first=validateSelectedPage(response,selection,range,null);
 if(first.reset_required)throw Error('unexpected reset');
 expect(()=>validateSelectedPage({...response,selectors:['network','dnsmasq']},selection,range,null)).toThrow(/scope/);
 expect(()=>validateSelectedPage({...response,rows:Array(121).fill(response.rows[0])},selection,range,null)).toThrow(/scope/);
 expect(()=>validateSelectedPage({...response,generation:'2'},selection,range,first)).toThrow(/snapshot changed/);
 expect(()=>validateSelectedPage(response,selection,range,first)).toThrow(/not strictly ordered/);
 const later='2026-12-02T10:00:00.000001Z',next={...response,has_more:false,cursor:{at:later,producer:row.producer_key,seq:2},rows:[{...response.rows[0],effective_at:later,seq:2}]};
 expect(validateSelectedPage(next,selection,range,first)).toEqual(next);
 const missing=selectedHistorySchema.parse({...response,rows:[{...row,selected:[null,null]}]});
 if(!missing.reset_required)expect(selectedPoints(missing,'cpu')).toEqual([]);
});
it('does not issue a read for an invalid range and cancels when leaving the comparison',async()=>{
 let signal:AbortSignal|undefined;
 rpc.mockReturnValue({abortSignal:(s:AbortSignal)=>{signal=s;return new Promise(()=>{});}});
 const {unmount}=render(<V2SelectedHistory device="fixture-device" selection={selection} onBack={()=>{}}/>);dates();
 fireEvent.change(screen.getByLabelText('From (UTC)'),{target:{value:'2026-11-01T09:00'}});
 fireEvent.click(screen.getByRole('button',{name:'Read first comparison page'}));expect(screen.getByRole('alert')).toBeTruthy();expect(rpc).not.toHaveBeenCalled();
 dates();fireEvent.click(screen.getByRole('button',{name:'Read first comparison page'}));
 await waitFor(()=>expect(signal).toBeDefined());unmount();expect(signal?.aborted).toBe(true);
});
// Optional supplemental native-shaped PG fixture test. CI ordinary tests use
// deterministic compact cases above; this verifies independently retained full
// pages without committing bulky historical fixture files.
const fixtureDir=process.env.NICX_SELECTED_HISTORY_FIXTURE_DIR;
if(fixtureDir)it('renders actual retained 120/240-row native-shaped local PG pages',async()=>{
 for(const stream of ['process_memory','sqm'] as const)for(const limit of [120,240]){
  const parsed=selectedHistorySchema.parse(JSON.parse(readFileSync(fixtureDir+'/'+stream+'-'+limit+'.response.json','utf8')));
  if(parsed.reset_required)throw Error('unexpected reset');
  expect(parsed.rows).toHaveLength(limit);
  expect(selectedPoints(parsed,stream==='sqm'?'applied':'cpu').length).toBeGreaterThan(0);
  // Normal UI reads 120 only; 240 is schema/point-model compatibility evidence.
  if(limit===120){
   const sel:HistorySelection=parsed.stream==='sqm'?{stream:parsed.stream,selectors:parsed.selectors}:{stream:parsed.stream,selectors:parsed.selectors};
   expect(validateSelectedPage(parsed,sel,{from:parsed.from,to:parsed.to},null)).toEqual(parsed);
   const view=render(<SelectedHistoryRecords page={parsed}/>);
   const table=screen.getByRole('table',{name:'Selected retained observations in this page'});
   expect(within(table).getAllByRole('row')).toHaveLength(121);
   if(parsed.stream==='sqm')expect(within(table).getAllByText('9007199254740993',{exact:true,selector:'.analytics-exact-token'}).length).toBeGreaterThan(0);
   else expect(within(table).getAllByText(/Partial measured subset/).length).toBeGreaterThan(0);
   view.unmount();
  }
 }
});

it('uses requested-window ticks and retains exact observation seconds in a sparse selected-history page',async()=>{
 const times=['2026-12-02T10:00:00Z','2026-12-02T10:00:10Z','2026-12-02T10:00:20Z'];
 rpc.mockReturnValue(reply({...queueResponse,has_more:false,cursor:{at:times[2],producer:row.producer_key,seq:3},rows:times.map((effective_at,i)=>({...row,effective_at,seq:i+1,selected:[queueValue]}))}));
 render(<V2SelectedHistory device="fixture-device" selection={qselection} onBack={()=>{}}/>);dates();
 fireEvent.click(screen.getByRole('button',{name:'Read first comparison page'}));
 const chart=await screen.findByRole('img',{name:'Reported applied bandwidth scatter chart'});
 const labels=[...chart.querySelectorAll('text')].map(t=>t.textContent??'').filter(t=>/\d{2}:\d{2}/.test(t));
 expect(labels).toHaveLength(3);expect(new Set(labels).size).toBe(3);
 expect(labels[0]).toContain('14:30');expect(labels.at(-1)).toContain('16:30');
 expect([...chart.querySelectorAll('title')].some(t=>t.textContent?.includes('15:30:10'))).toBe(true);
});

it('preserves the comparison metric on compatible pages and uses requested time coordinates',async()=>{
 const early='2026-12-02T09:15:00Z',late='2026-12-02T10:30:00Z';
 const first={...queueResponse,cursor:{at:early,producer:row.producer_key,seq:1},rows:[{...queueResponse.rows[0],effective_at:early}]};
 const second={...queueResponse,has_more:false,cursor:{at:late,producer:row.producer_key,seq:2},rows:[{...queueResponse.rows[0],effective_at:late,seq:2}]};
 rpc.mockReturnValueOnce(reply(first)).mockReturnValueOnce(reply(second));
 render(<V2SelectedHistory device="fixture-device" selection={qselection} onBack={()=>{}}/>);dates();
 fireEvent.click(screen.getByRole('button',{name:'Read first comparison page'}));
 await screen.findByRole('img',{name:'Reported applied bandwidth scatter chart'});
 fireEvent.change(screen.getByLabelText('Comparison metric'),{target:{value:'capacity'}});
 const firstChart=screen.getByRole('img',{name:'Separate capacity estimate scatter chart'});
 const x=Number(firstChart.querySelector('circle')?.getAttribute('cx'));
 const lines=firstChart.querySelectorAll('line');
 const left=Number(lines[0].getAttribute('x1')),right=Number(lines[0].getAttribute('x2'));
 expect((x-left)/(right-left)).toBeCloseTo(.125);
 fireEvent.click(screen.getByRole('button',{name:'Next comparison page'}));
 await screen.findByText(/End of retained rows/);
 expect((screen.getByLabelText('Comparison metric') as HTMLSelectElement).value).toBe('capacity');
 expect(screen.getByRole('img',{name:'Separate capacity estimate scatter chart'})).toBeTruthy();
 expect(rpc).toHaveBeenCalledTimes(2);
});

it('inspects each coincident series without additional reads or displacement',async()=>{
 rpc.mockReturnValue(reply(response));
 render(<V2SelectedHistory device="fixture-device" selection={selection} onBack={()=>{}}/>);dates();
 fireEvent.click(screen.getByRole('button',{name:'Read first comparison page'}));
 const panel=await screen.findByRole('region',{name:'Selected comparison observation'});
 expect(panel.textContent).toContain('network: 0 %');
 const plot=screen.getByRole('img',{name:'CPU share of total capacity scatter chart'});
 const group=plot.querySelector('[data-observation-group="2"]')!;
 expect(group).toBeTruthy();
 fireEvent.click(within(panel).getByRole('button',{name:'Previous observation'}));
 expect(panel.textContent).toContain('dnsmasq: 0 %');
 fireEvent.click(group);
 expect(panel.textContent).toContain('network: 0 %');
 expect(panel.textContent).toContain('Producer 9007199254740993 · record 1');
 expect(rpc).toHaveBeenCalledTimes(1);
});


it('keeps missing selected measurements unitless and measured zero explicit',()=>{
 const servicePage=selectedHistorySchema.parse({...response,rows:[{...row,detail_source_uptime_s:null,selected:[{...zero,cpu_pct:null,core_equivalent_pct:null,window_s:null,memory_bytes:null,memory_state:'unavailable',memory_instances:0},zero]}]});
 if(servicePage.reset_required)throw Error('unexpected reset');
 const view=render(<SelectedHistoryRecords page={servicePage}/>);
 const table=screen.getByRole('table',{name:'Selected retained observations in this page'});
 expect(within(table).getByText('Source uptime Not reported · observation uptime 20 s')).toBeTruthy();
 expect(within(table).getByText('CPU share: Not reported')).toBeTruthy();
 expect(within(table).getByText('Core-equivalent: Not reported · window Not reported')).toBeTruthy();
 expect(within(table).getByText('Charged memory: Not reported')).toBeTruthy();
 expect(within(table).getByText('CPU share: 0 %')).toBeTruthy();
 expect(within(table).getByText('Charged memory: 0 B')).toBeTruthy();
 view.unmount();
 const queuePage=selectedHistorySchema.parse({...queueResponse,rows:[{...row,selected:[{...queueValue,bandwidth_bps:null,rate_mode:'unknown',capacity_estimate_bps:null,max_tin_avg_delay_ms:0,max_tin_peak_delay_ms:null}]}]});
 if(queuePage.reset_required)throw Error('unexpected reset');
 render(<SelectedHistoryRecords page={queuePage}/>);
 expect(screen.getByText('18446744073709551615',{exact:true}).parentElement?.textContent).toBe('Cumulative bytes: 18446744073709551615 (exact)');
 expect(screen.getByText('Applied bandwidth: Not reported · unknown')).toBeTruthy();
 expect(screen.getByText('Capacity estimate: Not reported')).toBeTruthy();
 expect(screen.getByText('Tin delay average / peak: 0 ms / Not reported')).toBeTruthy();
 expect(rpc).not.toHaveBeenCalled();
});

it('distinguishes unavailable observation from ambiguous selection and omits units on absent measurements',()=>{
 const {rerender}=render(<SelectedHistoryRecords page={selectedHistorySchema.parse({...response,rows:[{...row,status:3,detail_source_uptime_s:null,selected:[null,null]}]}) as Exclude<ReturnType<typeof selectedHistorySchema.parse>,{reset_required:true}>}/>);
 expect(screen.getAllByText('Not reported — observation unavailable')).toHaveLength(2);
 rerender(<SelectedHistoryRecords page={selectedHistorySchema.parse({...response,rows:[{...row,selected:[null,{...zero,cpu_pct:null,core_equivalent_pct:null,window_s:null}]}]}) as Exclude<ReturnType<typeof selectedHistorySchema.parse>,{reset_required:true}>}/>);
 expect(screen.getByText('Not reported or ambiguous; reason unknown')).toBeTruthy();
 expect(screen.getByText('CPU share: Not reported')).toBeTruthy();
 expect(screen.getByText('Core-equivalent: Not reported · window Not reported')).toBeTruthy();
 expect(screen.getByText('Charged memory: 0 B')).toBeTruthy();
});

const exactSelectedWitness=process.env.NICX_SELECTED_HISTORY_WITNESS;
if(exactSelectedWitness)it('replays all eight exact native Worker SQL selected-history pages through the owner read and chart/table path',async()=>{
 const witness=JSON.parse(readFileSync(exactSelectedWitness,'utf8'));
 for(const item of witness.independent){
  const data=selectedHistorySchema.parse(item.derived.page);
  if(data.reset_required)throw Error('unexpected reset');
  const sel:HistorySelection=data.stream==='sqm'?{stream:data.stream,selectors:data.selectors}:{stream:data.stream,selectors:data.selectors};
  vi.mocked(Date.now).mockReturnValue(Date.parse(data.to)+60000);
  rpc.mockClear();rpc.mockReturnValue(reply(item.derived.page));
  const view=render(<V2SelectedHistory device={item.overview.device_id} selection={sel} onBack={()=>{}}/>);
  fireEvent.change(screen.getByLabelText('From (UTC)'),{target:{value:new Date(data.from).toISOString().slice(0,16)}});
  fireEvent.change(screen.getByLabelText('To (UTC, exclusive)'),{target:{value:new Date(data.to).toISOString().slice(0,16)}});
  expect(rpc).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole('button',{name:'Read first comparison page'}));
  const table=await screen.findByRole('table',{name:'Selected retained observations in this page'});
  expect(rpc).toHaveBeenCalledExactlyOnceWith('selected_detail_history',{p_device:item.overview.device_id,p_stream:sel.stream,p_selectors:sel.selectors,p_from:new Date(data.from).toISOString(),p_to:new Date(data.to).toISOString(),p_limit:120});
  const cells=within(table).getAllByRole('cell');
  const row=data.rows[0];
  expect(row.selected).toEqual(item.derived.expected);
  row.selected.forEach((v,i)=>{
   if(v===null)expect(cells[i].textContent).toContain(row.status===3?'observation unavailable':'reason unknown');
   else if('cpu_pct' in v){
    expect(cells[i].textContent).toContain('CPU share: '+(v.cpu_pct===null?'Not reported':v.cpu_pct+' %'));
    expect(cells[i].textContent).toContain('Charged memory: '+(v.memory_bytes===null?'Not reported':v.memory_bytes+' B'));
   }else{
    expect(cells[i].textContent).toContain('Cumulative bytes: '+v.bytes+' (exact)');
    expect(cells[i].textContent).toContain('Applied bandwidth: '+(v.bandwidth_bps===null?'Not reported':v.bandwidth_bps+' bit/s'));
   }
  });
  const metrics=data.stream==='process_memory'?['cpu','memory'] as const:['applied','capacity','average','peak'] as const;
  for(const metric of metrics){
   fireEvent.change(screen.getByLabelText('Comparison metric'),{target:{value:metric}});
   const expected=metric==='memory'?row.selected.filter(v=>v&&'memory_state' in v&&v.memory_state==='active'&&v.memory_instances===v.verified_instances&&v.memory_bytes!==null).length:row.selected.filter(v=>v&&(metric==='cpu'&&'cpu_pct' in v?v.cpu_pct!==null:metric==='applied'&&'bandwidth_bps' in v?v.bandwidth_bps!==null:metric==='capacity'&&'capacity_estimate_bps' in v?v.capacity_estimate_bps!==null:metric==='average'&&'max_tin_avg_delay_ms' in v?v.max_tin_avg_delay_ms!==null:metric==='peak'&&'max_tin_peak_delay_ms' in v?v.max_tin_peak_delay_ms!==null:false)).length;
   expect(within(screen.getByRole('region',{name:'Selected comparison plot'})).getByText(expected+(expected===1?' point':' points'),{exact:true})).toBeTruthy();
  }
  expect(rpc).toHaveBeenCalledTimes(1);
  console.log('EXACT_SELECTED_HISTORY '+item.label+' PASS');
  view.unmount();
 }
});
