// @vitest-environment jsdom
import React from 'react';
import {cleanup,fireEvent,render,screen} from '@testing-library/react';
import {afterEach,beforeEach,expect,it,vi} from 'vitest';
const mock=vi.hoisted(()=>({setOption:vi.fn(),dispose:vi.fn(),connect:vi.fn(),on:vi.fn(),getOption:vi.fn(),dispatchAction:vi.fn(),failInit:false,instances:[] as Array<{group?:string}>}));
vi.mock('echarts/core',()=>({use:vi.fn(),connect:mock.connect,init:()=>{if(mock.failInit)throw Error("fixture chart error");const inst={group:undefined as string|undefined,setOption:mock.setOption,dispose:mock.dispose,resize:vi.fn(),on:mock.on,getOption:mock.getOption,dispatchAction:mock.dispatchAction};mock.instances.push(inst);return inst;}}));
vi.mock('echarts/charts',()=>({LineChart:{},BarChart:{}}));
vi.mock('echarts/components',()=>({DataZoomComponent:{},GridComponent:{},TooltipComponent:{},LegendComponent:{},AxisPointerComponent:{}}));
vi.mock('echarts/renderers',()=>({CanvasRenderer:{}}));
vi.mock('../lib/data',()=>({useMonitor:()=>({zone:'Asia/Kolkata',theme:'dark'})}));
import Chart from './Chart';
import type { Sample } from '../lib/model';
import VolumeChart from './ChartBars';
beforeEach(()=>{vi.clearAllMocks();mock.instances.length=0;mock.failInit=false;vi.stubGlobal('ResizeObserver',class{observe(){}disconnect(){}});});
afterEach(()=>{cleanup();vi.unstubAllGlobals();});
it('configures the tooltip and crosshair header in the display timezone',()=>{render(<Chart data={[]} metric="cpu_pct"/>);const option=mock.setOption.mock.calls[0][0];const ts=Date.parse('2026-11-25T00:00:00Z');const formatted=option.xAxis.axisPointer.label.formatter({value:ts});expect(formatted).toContain('5:30:00');expect(formatted).toContain('25 Nov 2026');const tooltipHtml=option.tooltip.formatter([{axisValue:ts,seriesName:'CPU',marker:'<span></span>',value:[ts,42]}]);expect(tooltipHtml).toContain('5:30:00');expect(tooltipHtml).toContain('25 Nov 2026');});
it('connects overview telemetry charts in one group and isolates firmware comparison charts',()=>{render(<><Chart data={[]} metric="cpu_pct"/><Chart data={[]} metric="temp_c"/><Chart data={[]} metric="cpu_pct" compare={{baseline:[],comparison:[],metric:'cpu_pct'}}/></>);expect(mock.instances[0].group).toBe('telemetry');expect(mock.instances[1].group).toBe('telemetry');expect(mock.instances[2].group).toBe('compare');expect(mock.connect).toHaveBeenCalledWith('telemetry');expect(mock.connect).toHaveBeenCalledWith('compare');});

it('keeps the chart and its zoom when new samples arrive', () => {
  const view = render(<Chart data={[]} metric="cpu_pct" group="zoom-retention" />);
  mock.getOption.mockReturnValueOnce({dataZoom: [{start: 12, end: 84}]});
  mock.on.mock.calls.find(([name]) => name === 'datazoom')?.[1]();
  const sample = {received_at: '2026-01-01T00:00:00Z', cpu_pct: 15, mem_available_kb: null,
    temp_c: null, rx_bytes_delta: null, tx_bytes_delta: null, elapsed_s: null};
  view.rerender(<Chart data={[sample]} metric="cpu_pct" group="zoom-retention" />);
  expect(mock.instances).toHaveLength(1);
  expect(mock.dispose).not.toHaveBeenCalled();
  expect(mock.setOption.mock.lastCall?.[0].dataZoom[0]).toMatchObject({start: 12, end: 84});
});

it('omits redundant min/max CPU series on raw single-sample windows and plots bars for consumed traffic volume', () => {
  const rawSample = {received_at: '2026-11-25T01:00:00Z', cpu_pct: 22, cpu_min: 22, cpu_max: 22, sample_count: 1, rx_delta_count:1, tx_delta_count:1, mem_available_kb: null, temp_c: null, rx_bytes_delta: 5_242_880, tx_bytes_delta: 1_048_576, elapsed_s: 10};
  render(<Chart data={[rawSample]} metric="cpu_pct" />);
  expect(mock.setOption.mock.lastCall?.[0].series).toHaveLength(1);
  render(<VolumeChart data={[rawSample]} metric="network_mib" />);
  const volSeries = mock.setOption.mock.lastCall?.[0].series;
  expect(volSeries).toHaveLength(2);
  expect(volSeries[0].type).toBe('bar');
  expect(volSeries[1].type).toBe('bar');
});

it('aggregates daily_traffic rows per billing calendar day into a dual bar chart', () => {
  render(<VolumeChart data={[]} metric="daily_traffic" billingTimezone="Asia/Kolkata" dailyRows={[
    {day: '2026-11-25', interface_name: 'eth0', role: 'wan', rx_bytes: 1_048_576 * 100, tx_bytes: 1_048_576 * 20},
    {day: '2026-11-25', interface_name: 'usb0', role: 'usbwan', rx_bytes: 1_048_576 * 50, tx_bytes: 1_048_576 * 10},
  ]} />);
  const option = mock.setOption.mock.lastCall?.[0];
  expect(option.xAxis.data).toEqual(['2026-11-25']);
  expect(option.series[0].data).toEqual([150]);
  expect(option.series[1].data).toEqual([30]);
  expect(option.tooltip.formatter([{axisValue:'2026-11-25',value:150}])).toContain('Asia/Kolkata');
});

it('keeps an isolated point visible in a dense series', () => {
  const data = Array.from({ length: 16 }, (_, index) => ({
    received_at: new Date(Date.UTC(2026, 0, 1, 0, 0, index * 10)).toISOString(),
    cpu_pct: index === 13 || index === 15 ? null : 20,
    mem_available_kb: null, temp_c: null, rx_bytes_delta: null, tx_bytes_delta: null, elapsed_s: null,
  }));
  render(<Chart data={data} metric="cpu_pct" />);
  const series = mock.setOption.mock.lastCall?.[0].series[0];
  expect(series.showSymbol).toBe(true);
  expect(series.symbol).toBe('none');
  expect(series.data[0].symbol).toBeUndefined();
  expect(series.data[14].symbol).toBe('circle');
  expect(series.data[14].symbolSize).toBe(5);
});

it('keeps uptime labels after zooming a comparison', () => {
  render(<Chart data={[]} metric="cpu_pct" compare={{baseline: [], comparison: [], metric: 'cpu_pct'}} />);
  mock.getOption.mockReturnValueOnce({dataZoom: [{start: 12, end: 84}]});
  mock.on.mock.calls.find(([name]) => name === 'datazoom')?.[1]();
  expect(mock.setOption.mock.lastCall?.[0].xAxis.axisLabel.formatter(3600)).toBe('1h');
});

it('retains unknown days, measured zero, and small volumes next to GiB values', () => {
  const mixed = { received_at: '2026-11-25T00:00:00Z', cpu_pct: null, mem_available_kb: null,
    temp_c: null, rx_bytes_delta: 1024 ** 3, tx_bytes_delta: 100000, elapsed_s: 10 };
  render(<VolumeChart data={[mixed]} metric="network_mib" />);
  expect(mock.setOption.mock.lastCall?.[0].series[1].data[0].value[1]).toBe(100000 / 1024 ** 3);
  render(<VolumeChart data={[]} metric="daily_traffic" dailyRows={[
    {day: '2026-11-25', rx_bytes: mixed.rx_bytes_delta, tx_bytes: mixed.tx_bytes_delta},
    {day: '2026-11-26', rx_bytes: null, tx_bytes: 0},
    {day: '2026-11-27', rx_bytes: 0, tx_bytes: null},
    {day: '2026-11-26', rx_bytes: 512, tx_bytes: 0},
    {day: '2026-11-27', rx_bytes: 0, tx_bytes: 512},
  ]} />);
  const series = mock.setOption.mock.lastCall?.[0].series;
  expect(series[0].data).toEqual([1, null, 0]);
  expect(series[1].data).toEqual([100000 / 1024 ** 3, 0, null]);
  expect(series.map((bar: { barMinHeight: number }) => bar.barMinHeight)).toEqual([0, 0]);
  const tooltip = mock.setOption.mock.lastCall?.[0].tooltip.formatter;
  expect(tooltip([{axisValue: '2026-11-25', value: series[1].data[0]}])).toContain('97.7 KiB');
  expect(tooltip([{axisValue: '2026-11-27', value: null}])).toContain('—');
});

it('does not rebuild chart options for an equivalent range object',()=>{
  const data:React.ComponentProps<typeof Chart>['data']=[{received_at:'2026-11-25T00:30:00Z',cpu_pct:42,mem_available_kb:null,temp_c:null,rx_bytes_delta:null,tx_bytes_delta:null,elapsed_s:null}];
  const range={from:'2026-11-25T00:00:00Z',to:'2026-11-25T01:00:00Z',hours:1,live:true};
  const view=render(<Chart data={data} metric="cpu_pct" rangeOverride={range}/>);
  const calls=mock.setOption.mock.calls.length;
  view.rerender(<Chart data={data} metric="cpu_pct" rangeOverride={{...range}}/>);
  expect(mock.setOption).toHaveBeenCalledTimes(calls);
  view.rerender(<Chart data={data} metric="cpu_pct" rangeOverride={{...range,to:'2026-11-25T01:01:00Z'}}/>);
  expect(mock.setOption.mock.calls.length).toBeGreaterThan(calls);
  expect(mock.setOption.mock.lastCall?.[0].xAxis.max).toBe(Date.parse('2026-11-25T01:01:00Z'));
  expect(mock.instances).toHaveLength(1);
});


it('offers keyboard-operable zoom and pan controls with bounded windows',()=>{
 render(<Chart data={[]} metric="cpu_pct" label="CPU navigation" group="navigation-test"/>);
 fireEvent.click(screen.getByText('Chart navigation'));
 mock.getOption.mockReturnValue({dataZoom:[{start:0,end:100}]});
 fireEvent.click(screen.getByRole('button',{name:'CPU navigation zoom in'}));
 expect(mock.dispatchAction).toHaveBeenLastCalledWith({type:'dataZoom',dataZoomId:'x-zoom-inside',start:25,end:75});
 mock.getOption.mockReturnValue({dataZoom:[{start:25,end:75}]});
 React.act(()=>mock.on.mock.calls.find(([name])=>name==='datazoom')?.[1]());
 fireEvent.click(screen.getByRole('button',{name:'CPU navigation earlier data'}));
 expect(mock.dispatchAction).toHaveBeenLastCalledWith({type:'dataZoom',dataZoomId:'x-zoom-inside',start:0,end:50});
 fireEvent.click(screen.getByRole('button',{name:'CPU navigation reset zoom'}));
 expect(mock.setOption.mock.lastCall?.[0].dataZoom[0]).toMatchObject({start:0,end:100});
});
it('retries a failed chart initialization locally',()=>{
 mock.failInit=true;
 render(<Chart data={[]} metric="cpu_pct" label="Recovery fixture"/>);
 expect(screen.getByRole('alert').textContent).toContain('Retry this chart');
 mock.failInit=false;
 fireEvent.click(screen.getByRole('button',{name:'Retry chart'}));
 expect(screen.queryByRole('alert')).toBeNull();
 expect(mock.instances).toHaveLength(1);
});

it('allows panning to small remaining gaps at either edge',()=>{
 render(<Chart data={[]} metric="cpu_pct" label="Edge" group="edge-test"/>);
 const emit=(start:number,end:number)=>{mock.getOption.mockReturnValue({dataZoom:[{start,end}]});React.act(()=>mock.on.mock.calls.find(([name])=>name==='datazoom')?.[1]());};
 emit(.5,1.5);
 expect(screen.getByRole<HTMLButtonElement>('button',{name:'Edge earlier data'}).disabled).toBe(false);
 emit(0,1);
 expect(screen.getByRole<HTMLButtonElement>('button',{name:'Edge earlier data'}).disabled).toBe(true);
 emit(98.5,99.5);
 fireEvent.click(screen.getByRole('button',{name:'Edge later data'}));
 expect(mock.dispatchAction).toHaveBeenLastCalledWith({type:'dataZoom',dataZoomId:'x-zoom-inside',start:99,end:100});
 emit(99,100-1e-10);
 expect(screen.getByRole<HTMLButtonElement>('button',{name:'Edge later data'}).disabled).toBe(true);
});

it('discloses CPU averaging method in each rollup tooltip',()=>{
 const base={received_at:'2026-11-25T00:00:00Z',cpu_pct:50,mem_available_kb:null,temp_c:null,rx_bytes_delta:null,tx_bytes_delta:null,elapsed_s:null,sample_count:2};
 render(<Chart data={[{...base,cpu_mean_method:'window_weighted'}]} metric="cpu_pct"/>);
 let option=mock.setOption.mock.lastCall?.[0];
 expect(option.tooltip.formatter([{axisValue:Date.parse(base.received_at),data:option.series.at(-1).data[0]}])).toContain('window-weighted mean');
 render(<Chart data={[{...base,cpu_mean_method:'sample_mean'}]} metric="cpu_pct"/>);
 option=mock.setOption.mock.lastCall?.[0];
 expect(option.tooltip.formatter([{axisValue:Date.parse(base.received_at),data:option.series.at(-1).data[0]}])).toContain('sample mean; durations unavailable');
});

it.each([false,true])('preserves sorted observations, missing intervals and metadata when reusing geometry across series (bucket=%s)',(bucket)=>{
 const data=[
  {received_at:'2026-11-25T00:02:00Z',cpu_pct:20,cpu_min:10,cpu_max:30,sample_count:3,elapsed_s:10},
  {received_at:'2026-11-25T00:00:00Z',cpu_pct:10,cpu_min:5,cpu_max:15,sample_count:2,elapsed_s:10},
  {received_at:'2026-11-25T00:00:10Z',cpu_pct:12,cpu_min:6,cpu_max:18,sample_count:2,elapsed_s:10},
  {received_at:'2026-11-25T00:00:20Z',cpu_pct:14,cpu_min:7,cpu_max:21,sample_count:2,elapsed_s:10},
 ].map(row=>({...row,...(bucket?{bucket:row.received_at,received_at:'2026-11-26T00:00:00Z'}:{}),mem_available_kb:null,temp_c:null,rx_bytes_delta:null,tx_bytes_delta:null}));
 render(<Chart data={data} metric="cpu_pct"/>);
 const series=mock.setOption.mock.lastCall?.[0].series;
 expect(series).toHaveLength(3);
 expect(series[2].data.map((p:any)=>Array.isArray(p)?p[1]:p.value[1])).toEqual([10,12,14,null,20]);
 expect(series[2].data.at(-1)).toMatchObject({sampleCount:3,elapsedS:10,showSymbol:true});
 expect(series[0].data[0].value[1]).toBe(5);
 expect(series[1].data[0].value[1]).toBe(15);
});

it('retains the chart when the zoom callback changes and calls the latest callback',()=>{
 const first=vi.fn(),second=vi.fn(),data:Sample[]=[];
 const view=render(<Chart data={data} metric="cpu_pct" group="callback-change" onZoomStateChange={first}/>);
 view.rerender(<Chart data={data} metric="cpu_pct" group="callback-change" onZoomStateChange={second}/>);
 expect(mock.instances).toHaveLength(1);
 expect(mock.dispose).not.toHaveBeenCalled();
 first.mockClear();second.mockClear();
 mock.getOption.mockReturnValueOnce({dataZoom:[{start:12,end:84}]});
 mock.on.mock.calls.find(([name])=>name==='datazoom')?.[1]();
 expect(first).not.toHaveBeenCalled();
 expect(second).toHaveBeenCalledWith(true,expect.any(String));
});
