import { useEffect, useRef, useState } from 'react';
import { ChevronLeft, ChevronRight, Minus, Plus, RotateCcw } from 'lucide-react';
import { Button } from './ui/primitives';
import * as echarts from 'echarts/core';
import { LineChart } from 'echarts/charts';
import { DataZoomComponent, GridComponent, TooltipComponent, LegendComponent, AxisPointerComponent } from 'echarts/components';
import { CanvasRenderer } from 'echarts/renderers';
import type { ECharts } from 'echarts/core';
import { useMonitor } from '../lib/data';
import { getSavedZoom, setSavedZoom, subscribeZoomReset, resetChartZoom } from '../lib/chartZoom';
import { axisTimeLabel, bytes, compactAxisTime, durationShort, fmt, num, rate, timeRangeKey, trafficDelta, observedTrafficDelta, dailyCalendarDays, type Row, type Sample, type TimeRange } from '../lib/model';

echarts.use([LineChart, DataZoomComponent, GridComponent, TooltipComponent, LegendComponent, AxisPointerComponent, CanvasRenderer]);

export type ChartMode =
  | 'sqm_rate_comparison'
  | 'sqm_queue_delay'
  | 'sqm_probe_rtt'
  | 'cpu_pct'
  | 'mem_available_mib'
  | 'mem_used_pct'
  | 'temp_c'
  | 'network_mbps'
  | 'network_mib'
  | 'daily_traffic'
  | 'rx_mbps'
  | 'rx_bytes_delta'
  | 'tx_bytes_delta'
  | 'mem_available_kb';

export interface CompareData {
  baseline: Sample[];
  comparison: Sample[];
  metric: 'cpu_pct' | 'mem_available_kb' | 'temp_c' | 'rx_mbps';
}

interface SeriesPointMeta {
  cpuMeanMethod?: Sample["cpu_mean_method"];
  value: [number, number | null];
  sampleCount?: number;
  elapsedS?: number | null;
  symbolSize?: number;
  symbol?: string;
  showSymbol?: boolean;
}

function escapeHtml(s: string): string {
  return s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;').replaceAll('"', '&quot;');
}

interface TimedSample {x:number;sample:Sample;sampleCount?:number;elapsedS:number|null}
interface SeriesGeometry {sorted:TimedSample[];median:number;gapThreshold:number}
// data.tsx builds fresh history arrays via readHistory and mergeHistoryTail; cached
// frozen windows are reused without mutation. Callers must replace arrays/rows,
// not mutate them. Weak keys let obsolete windows be collected.
const geometryCache=new WeakMap<Sample[],Partial<Record<'time'|'uptime',SeriesGeometry>>>();
function seriesGeometry(data:Sample[],xMode:'time'|'uptime'):SeriesGeometry{
  const cached=geometryCache.get(data);
  if(cached?.[xMode])return cached[xMode]!;
  const sorted=data.map(sample=>({
    sample,
    x:xMode==='uptime'?(typeof sample.uptime_s==='number'?sample.uptime_s:NaN):Date.parse(String(sample.bucket||sample.observed_at||sample.received_at)),
    sampleCount:num(sample.sample_count)??undefined,
    elapsedS:num(sample.elapsed_s),
  })).filter(v=>Number.isFinite(v.x));
  if(sorted.some((p,i)=>i>0&&p.x<sorted[i-1].x))sorted.sort((a,b)=>a.x-b.x);
  const intervals:number[]=[];
  for(let i=1;i<sorted.length;i++){const delta=sorted[i].x-sorted[i-1].x;if(delta>0)intervals.push(delta);}
  intervals.sort((a,b)=>a-b);
  const median=intervals[Math.floor(intervals.length/2)]||0;
  const gapThreshold=median>0?(xMode==='uptime'?median*3:Math.max(median*2.5,35000)):0;
  const geometry={sorted,median,gapThreshold};
  geometryCache.set(data,{...cached,[xMode]:geometry});
  return geometry;
}

function seriesPoints(
  data:Sample[],
  extract:(d:Sample)=>number|null,
  xMode:'time'|'uptime'='time',
):(SeriesPointMeta|[number,null])[]{
  const {sorted,median,gapThreshold}=seriesGeometry(data,xMode);
  const values=sorted.map(p=>extract(p.sample));
  const out: (SeriesPointMeta | [number, null])[] = [];
  for (let i = 0; i < sorted.length; i++) {
    const curr = sorted[i];
    if (i > 0 && gapThreshold && curr.x - sorted[i - 1].x > gapThreshold) {
      out.push([sorted[i - 1].x + (median || 10000), null]);
    }
    const prevValid = i > 0 && values[i-1] !== null && (!gapThreshold || curr.x - sorted[i - 1].x <= gapThreshold);
    const nextValid = i < sorted.length - 1 && values[i+1] !== null && (!gapThreshold || sorted[i + 1].x - curr.x <= gapThreshold);
    const isolated = values[i] !== null && !prevValid && !nextValid;
    out.push({
      value: [curr.x, values[i]],
      sampleCount: curr.sampleCount,
      cpuMeanMethod: curr.sample.cpu_mean_method,
      elapsedS: curr.elapsedS,
      ...(isolated ? { showSymbol: true, symbolSize: 5 } : {}),
    });
  }
  return out;
}

export default function Chart({
  data,
  dailyRows,
  dailyFrom,
  dailyThrough,
  billingTimezone,
  metric = 'cpu_pct',
  label = 'CPU',
  unit = '%',
  memTotalKb,
  compare,
  height,
  group,
  onZoomStateChange,
  rangeOverride,
}: {
  data: Sample[];
  dailyRows?: Row[];
  dailyFrom?:string;
  dailyThrough?:string;
  billingTimezone?: string;
  metric: ChartMode | keyof Sample;
  label?: string;
  unit?: string;
  memTotalKb?: number | null;
  compare?: CompareData;
  height?: number;
  group?: string;
  onZoomStateChange?: (zoomed: boolean, scopeKey: string) => void;
  rangeOverride?: TimeRange;
}) {
  const element = useRef<HTMLDivElement>(null);
  const instance = useRef<ECharts | null>(null);
  const { zone, theme, device, range:monitorRange } = useMonitor();
  const range=metric==='daily_traffic'?undefined:rangeOverride??monitorRange;
  const [error, setError] = useState('');
  const [retryVersion,setRetryVersion]=useState(0);
  const [zoomWindow,setZoomWindow]=useState({start:0,end:100});
  const chartGroup = group || (compare ? 'compare' : metric === 'daily_traffic' ? 'daily' : 'telemetry');
  const zoomScopeKey = `${device?.id || 'none'}:${range ? timeRangeKey(range) : 'default'}:${chartGroup}`;
  const fullSpanRef = useRef<number>(6 * 3600000);
  const zoneRef = useRef(zone);
  const zoomCbRef = useRef(onZoomStateChange);
  useEffect(() => { zoomCbRef.current = onZoomStateChange; }, [onZoomStateChange]);
  useEffect(() => { zoneRef.current = zone; }, [zone]);

  useEffect(() => {
    const host = element.current;
    if (!host) return;
    let observer: ResizeObserver | undefined;
    let resizeFrame=0;
    let lastWidth=0,lastHeight=0;
    try {
      const chart = echarts.init(host, undefined, { renderer: 'canvas' });
      instance.current = chart;
      chart.group = chartGroup;
      echarts.connect?.(chartGroup);
      chart.on?.('datazoom', () => {
        const currentOption = chart.getOption?.() as { dataZoom?: Array<{ start?: number; end?: number }> } | undefined;
        const zoom = currentOption?.dataZoom?.[0];
        if (zoom && typeof zoom.start === 'number' && typeof zoom.end === 'number') {
          setZoomWindow({start:zoom.start,end:zoom.end});
          const isZoomed = zoom.start > 0.5 || zoom.end < 99.5;
          setSavedZoom(zoomScopeKey, isZoomed ? { start: zoom.start, end: zoom.end } : undefined);
          zoomCbRef.current?.(isZoomed, zoomScopeKey);
          const visibleSpan = Math.max(60000, ((zoom.end - zoom.start) / 100) * fullSpanRef.current);
          chart.setOption({
            xAxis: {
              axisLabel: {
                formatter: (v: number) => compare ? durationShort(v) : compactAxisTime(v, zoneRef.current, visibleSpan),
              },
            },
          });
        }
      });
      observer = new ResizeObserver(() => {
        if(resizeFrame)return;
        resizeFrame=requestAnimationFrame(()=>{
          resizeFrame=0;
          const width=host.clientWidth,height=host.clientHeight;
          if(width>0&&height>0&&(width!==lastWidth||height!==lastHeight)){
            lastWidth=width;lastHeight=height;chart.resize();
          }
        });
      });
      observer.observe(host);
    } catch {
      setError('Chart could not load. Retry this chart.');
    }
    const unsubscribeReset = subscribeZoomReset(zoomScopeKey, () => {
      const chart = instance.current;
      if (!chart) return;
      setZoomWindow({start:0,end:100});
      zoomCbRef.current?.(false, zoomScopeKey);
      chart.setOption({
        dataZoom: [
          { id: 'x-zoom-inside', start: 0, end: 100 },
          { id: 'x-zoom-slider', start: 0, end: 100 },
        ],
        xAxis: {
          axisLabel: {
            formatter: (v: number) => compare ? durationShort(v) : compactAxisTime(v, zoneRef.current, fullSpanRef.current),
          },
        },
      });
    });
    return () => {
      unsubscribeReset();
      observer?.disconnect();
      if(resizeFrame)cancelAnimationFrame(resizeFrame);
      instance.current?.dispose();
      instance.current = null;
    };
  }, [chartGroup, zoomScopeKey, !!compare,retryVersion]);

  useEffect(() => {
    const chart = instance.current;
    if (!chart) return;
    const styles=getComputedStyle(document.documentElement);
    const token=(key:string,fallback:string)=>styles.getPropertyValue(key).trim()||fallback;
    const dark=theme==='dark';
    const palette={
      text:token('--muted',dark?'#adb5c4':'#505b6d'),
      split:token('--border',dark?'#363d4a':'#cbd1dc'),
      axisLine:token('--chart-axis',dark?'#778195':'#7b8699'),
      tooltipBg:token('--surface',dark?'#1a1d24':'#ffffff'),
      tooltipBorder:token('--border',dark?'#363d4a':'#cbd1dc'),
      tooltipText:token('--text',dark?'#f1f3f7':'#202530'),
      primary:token('--chart-primary',dark?'#7cb5ff':'#1d5cb5'),
      secondary:token('--chart-secondary',dark?'#f6ba78':'#a34d12'),
      tertiary:token('--chart-tertiary',dark?'#c4a5ff':'#7543b4'),
      mutedLine:token('--chart-muted',dark?'#a0a9b9':'#626e81'),
      areaFill:token('--chart-fill',dark?'rgba(124,181,255,.10)':'rgba(29,92,181,.09)'),
    };

    try {
      const savedZoom = getSavedZoom(zoomScopeKey);
      setZoomWindow(old=>{const start=savedZoom?.start??0,end=savedZoom?.end??100;return old.start===start&&old.end===end?old:{start,end};});
      zoomCbRef.current?.(Boolean(savedZoom && ((savedZoom.start ?? 0) > 0.5 || (savedZoom.end ?? 100) < 99.5)), zoomScopeKey);
      const isCompare = Boolean(compare);
      const isDaily = metric === 'daily_traffic';

      const rangeFromMs = range ? Date.parse(range.from) : NaN;
      const rangeToMs = range ? Date.parse(range.to) : NaN;
      const timestamps=seriesGeometry(data,'time').sorted;
      const hasPointsInsideRange =
        Number.isFinite(rangeFromMs) &&
        Number.isFinite(rangeToMs) &&
        (!timestamps.length || timestamps.some(({x})=>x>=rangeFromMs-60000&&x<=rangeToMs+60000));
      const hasValidRangeBounds = !isCompare && !isDaily && hasPointsInsideRange && rangeToMs > rangeFromMs;

      const extent=[timestamps[0]?.x??Infinity,timestamps.at(-1)?.x??-Infinity];
      const fullSpanMs = hasValidRangeBounds
        ? rangeToMs - rangeFromMs
        : timestamps.length > 1
          ? extent[1] - extent[0]
          : 6 * 3600000;
      fullSpanRef.current = fullSpanMs;
      const zoomFraction = savedZoom && typeof savedZoom.start === 'number' && typeof savedZoom.end === 'number' ? (savedZoom.end - savedZoom.start) / 100 : 1;
      const visibleSpanMs = Math.max(60000, fullSpanMs * zoomFraction);

      const makeLine = (
        name: string,
        color: string,
        pts: (SeriesPointMeta | [number, null])[],
        opts: { dashed?: boolean; area?: boolean; width?: number } = {},
      ) => {
        const validCount = pts.filter((p) => !Array.isArray(p) && p.value[1] !== null).length;
        return {
          name,
          type: 'line' as const,
          showSymbol: true,
          symbol: validCount>12?'none':'circle',
          symbolSize: 5,
          connectNulls: false,
          lineStyle: { width: opts.width ?? (opts.dashed ? 1.25 : 2), type: opts.dashed ? ('dashed' as const) : ('solid' as const) },
          itemStyle: { color },
          ...(opts.area ? { areaStyle: { color: palette.areaFill } } : {}),
          data: validCount>12?pts.map(point=>!Array.isArray(point)&&point.showSymbol?{...point,symbol:'circle'}:point):pts,
        };
      };

      const makeBar = (name: string, color: string, pts: (SeriesPointMeta | [number, null])[] | (number | null)[]) => ({
        name,
        type: 'bar' as const,
        barMaxWidth: isDaily ? 34 : 18,
        barMinHeight: 0,
        itemStyle: { color, borderRadius: [4, 4, 0, 0] },
        data: pts,
      });

      let effectiveUnit = unit;
      let yBounds: { min: number | null; max: number | null } = { min: null, max: null };
      let series: Array<ReturnType<typeof makeLine> | ReturnType<typeof makeBar>> = [];
      let showLegend = false;
      let categories: string[] = [];

      if (compare) {
        const key = compare.metric;
        const extract = (d: Sample) => {
          if (key === 'rx_mbps') {
            const r = rate(trafficDelta(d, 'rx'), d.elapsed_s);
            return r === null ? null : Number(r.toFixed(3));
          }
          const val = num(d[key]);
          if (val === null) return null;
          return key === 'mem_available_kb' ? Number((val / 1024).toFixed(2)) : val;
        };
        effectiveUnit = key === 'cpu_pct' ? '%' : key === 'mem_available_kb' ? ' MiB' : key === 'rx_mbps' ? ' Mbps' : ' °C';
        if (key === 'cpu_pct') yBounds = { min: 0, max: 100 };
        if (key === 'rx_mbps') yBounds = { min: 0, max: null };
        showLegend = true;
        series = [
          makeLine('Baseline boot', palette.mutedLine, seriesPoints(compare.baseline, extract, 'uptime'), { dashed: true }),
          makeLine('Comparison boot', palette.primary, seriesPoints(compare.comparison, extract, 'uptime'), { area: true }),
        ];
      } else if (isDaily) {
        const byDay = new Map<string, { rx: number | null; tx: number | null }>();
        for (const row of dailyRows || []) {
          const day = String(row.day || '');
          if (!day) continue;
          const previous = byDay.get(day) ?? { rx: 0, tx: 0 };
          const rx = num(row.rx_bytes);
          const tx = num(row.tx_bytes);
          byDay.set(day, {
            rx: previous.rx === null || rx === null ? null : previous.rx + rx,
            tx: previous.tx === null || tx === null ? null : previous.tx + tx,
          });
        }
        const observedDays=Array.from(byDay.keys()).sort((a,b)=>a.localeCompare(b));
        const days=dailyCalendarDays(dailyFrom??observedDays[0]??'',dailyThrough??observedDays.at(-1)??'');
        categories=days.length?days:observedDays;
        let maxDayBytes = 0;
        for (const { rx, tx } of byDay.values()) maxDayBytes = Math.max(maxDayBytes, rx ?? 0, tx ?? 0);
        const useGib = maxDayBytes >= 1024 ** 3;
        const divisor = useGib ? 1024 ** 3 : 1048576;
        effectiveUnit = useGib ? ' GiB' : ' MiB';
        yBounds = { min: 0, max: null };
        showLegend = true;
        const values = (direction: 'rx' | 'tx') => categories.map((day) => {
          const value = byDay.get(day)?.[direction];
          return value == null ? null : value / divisor;
        });
        series = [
          makeBar('Downloaded (Rx)', palette.primary, values('rx')),
          makeBar('Uploaded (Tx)', palette.secondary, values('tx')),
        ];
      } else if (metric === 'cpu_pct') {
        effectiveUnit = '%';
        yBounds = { min: 0, max: 100 };
        const hasSpread = data.some(
          (d) =>
            (num(d.sample_count) ?? 1) > 1 ||
            (num(d.cpu_min) !== null && num(d.cpu_max) !== null && num(d.cpu_min) !== num(d.cpu_max)),
        );
        showLegend = hasSpread;
        series = hasSpread
          ? [
              makeLine('Minimum', palette.mutedLine, seriesPoints(data, (d) => num(d.cpu_min)), { dashed: true }),
              makeLine('Maximum', palette.secondary, seriesPoints(data, (d) => num(d.cpu_max)), { dashed: true }),
              makeLine(label, palette.primary, seriesPoints(data, (d) => num(d.cpu_pct)), { area: true }),
            ]
          : [makeLine(label, palette.primary, seriesPoints(data, (d) => num(d.cpu_pct)), { area: true })];
      } else if (metric === 'mem_available_mib' || metric === 'mem_available_kb') {
        effectiveUnit = ' MiB';
        showLegend = false;
        series = [
          makeLine(
            label || 'Available RAM',
            palette.primary,
            seriesPoints(data, (d) => {
              const v = num(d.mem_available_kb);
              return v !== null ? Number((v / 1024).toFixed(2)) : null;
            }),
            { area: true },
          ),
        ];
      } else if (metric === 'mem_used_pct' && memTotalKb && memTotalKb > 0) {
        effectiveUnit = '%';
        yBounds = { min: 0, max: 100 };
        series = [
          makeLine(
            label || 'Memory in use',
            palette.primary,
            seriesPoints(data, (d) => {
              const v = num(d.mem_available_kb);
              return v !== null ? Number((((memTotalKb - v) / memTotalKb) * 100).toFixed(2)) : null;
            }),
            { area: true },
          ),
        ];
      } else if (metric === 'sqm_probe_rtt') {
        effectiveUnit=' ms';yBounds={min:0,max:null};showLegend=true;
        series=([
          ['ipv4_rtt_ms','IPv4 RTT',palette.primary],
          ['ipv6_rtt_ms','IPv6 RTT',palette.secondary],
          ['gateway_rtt_ms','Gateway RTT',palette.mutedLine]
        ] as const).filter(([key])=>data.some(d=>num(d[key])!==null)).map(([key,name,color])=>makeLine(name,color,seriesPoints(data.filter(d=>key in d),d=>num(d[key]))));
      } else if (metric === 'sqm_rate_comparison' || metric === 'sqm_queue_delay') {
        const delay=metric==='sqm_queue_delay';
        effectiveUnit=delay?' ms':' Mbps';
        yBounds={min:0,max:null};showLegend=true;
        series=delay?[
          makeLine('Highest tin average delay',palette.primary,seriesPoints(data,d=>num(d.qdisc_avg_delay_ms))),
          makeLine('Highest tin peak delay',palette.secondary,seriesPoints(data,d=>num(d.qdisc_peak_delay_ms)))
        ]:[
          makeLine('Applied CAKE bandwidth',palette.primary,seriesPoints(data,d=>num(d.shaper_rate_mbps))),
          makeLine('Queue-accounted throughput',palette.secondary,seriesPoints(data,d=>num(d.qdisc_throughput_mbps)))
        ];
      } else if (metric === 'network_mbps') {
        effectiveUnit = ' Mbps';
        yBounds = { min: 0, max: null };
        showLegend = true;
        series = [
          makeLine(
            'Download speed (Rx)',
            palette.primary,
            seriesPoints(data, (d) => {
              const r = rate(trafficDelta(d, 'rx'), d.elapsed_s);
              return r === null ? null : Number(r.toFixed(3));
            }),
            { area: true },
          ),
          makeLine(
            'Upload speed (Tx)',
            palette.secondary,
            seriesPoints(data, (d) => {
              const r = rate(trafficDelta(d, 'tx'), d.elapsed_s);
              return r === null ? null : Number(r.toFixed(3));
            }),
          ),
        ];
      } else if (metric === 'network_mib') {
        const peakBytes = data.reduce(
          (peak, sample) => Math.max(peak, observedTrafficDelta(sample, 'rx') ?? 0, observedTrafficDelta(sample, 'tx') ?? 0),
          0,
        );
        const useGib = peakBytes >= 1024 ** 3;
        const divisor = useGib ? 1024 ** 3 : 1048576;
        effectiveUnit = useGib ? ' GiB' : ' MiB';
        yBounds = { min: 0, max: null };
        showLegend = true;
        series = [
          makeBar(
            'Downloaded volume (Rx)',
            palette.primary,
            seriesPoints(data, (d) => {
              const v = observedTrafficDelta(d, 'rx');
              return v !== null ? v / divisor : null;
            }),
          ),
          makeBar(
            'Uploaded volume (Tx)',
            palette.secondary,
            seriesPoints(data, (d) => {
              const v = observedTrafficDelta(d, 'tx');
              return v !== null ? v / divisor : null;
            }),
          ),
        ];
      } else {
        const key = metric as keyof Sample;
        if(metric==='shaper_rate_mbps'||metric==='service_memory_mib')yBounds={min:0,max:null};
        if(metric==='service_cpu_pct')yBounds={min:0,max:100};
        series = [
          makeLine(
            label,
            palette.primary,
            seriesPoints(data, (d) => num(d[key])),
            { area: true },
          ),
        ];
      }

      const isVolume = isDaily || metric === 'network_mib';
      const volumeDivisor = effectiveUnit === ' GiB' ? 1024 ** 3 : 1048576;
      const formatValue = (v: unknown) => {
        if (typeof v !== 'number' || !Number.isFinite(v)) return isVolume ? '—' : 'Unavailable';
        if (isVolume) return bytes(v * volumeDivisor);
        if (effectiveUnit === ' Mbps' && v > 0 && v < 1) {
          return v < 0.01 ? `${fmt(v * 1000, ' Kbps', 0)}` : `${fmt(v, ' Mbps', 2)}`;
        }
        return `${v.toLocaleString(undefined, { maximumFractionDigits: 2 })}${effectiveUnit}`;
      };

      chart.setOption(
        {
          animation: false,
          backgroundColor: 'transparent',
          grid: {
            left: 12,
            right: 16,
            top: showLegend ? 36 : 24,
            bottom: isDaily ? 28 : 48,
            containLabel: true,
          },
          tooltip: {
            trigger: 'axis',
            backgroundColor: palette.tooltipBg,
            borderColor: palette.tooltipBorder,
            borderWidth: 1,
            extraCssText: 'box-shadow: none; border-radius: 8px;',
            textStyle: { color: palette.tooltipText, fontSize: 12 },
            axisPointer: { type: isDaily ? 'shadow' : 'cross', lineStyle: { color: palette.axisLine }, crossStyle: { color: palette.axisLine } },
            valueFormatter: formatValue,
            formatter: (params: unknown) => {
              const items = Array.isArray(params) ? params : [params];
              const first = items[0] as {
                axisValue?: unknown;
                data?: SeriesPointMeta;
              } | undefined;
              if (!first) return '';
              const xVal = first.axisValue;
              const header = isDaily
                ? `${escapeHtml(String(xVal ?? ''))} (${escapeHtml(billingTimezone??'billing timezone')})`
                : isCompare
                  ? `Uptime ${escapeHtml(durationShort(Number(xVal)))}`
                  : escapeHtml(axisTimeLabel(xVal, zone));
              const sampleCount = first.data?.sampleCount;
              const elapsedS = first.data?.elapsedS;
              const metaParts: string[] = [];
              if (sampleCount && sampleCount > 1) metaParts.push(`${sampleCount} samples in bucket`);
              if (metric === 'cpu_pct' || (isCompare && compare?.metric === 'cpu_pct')) {
                const method=first.data?.cpuMeanMethod;
                if(method==='window_weighted')metaParts.push('CPU window-weighted mean (by interval end)');
                else if(method==='sample_mean'||(!method && (sampleCount??0)>1))metaParts.push('CPU sample mean; durations unavailable');
              }
              if (elapsedS && elapsedS > 0 && (metric === 'network_mbps' || metric === 'network_mib')) {
                metaParts.push(`interval ${durationShort(elapsedS)}`);
              }
              const rowsHtml = items
                .map((item) => {
                  const p = item as { marker?: string; seriesName?: string; value?: unknown; data?: SeriesPointMeta };
                  const rawVal = Array.isArray(p.value) ? p.value[1] : p.data?.value?.[1] ?? p.value;
                  const formatted = formatValue(typeof rawVal === 'number' ? rawVal : null);
                  return `<div style="display:flex;align-items:center;justify-content:space-between;gap:14px;margin-top:3px"><span>${p.marker || ''}${escapeHtml(String(p.seriesName || ''))}</span><strong style="font-family:JetBrains Mono,ui-monospace,monospace">${escapeHtml(formatted)}</strong></div>`;
                })
                .join('');
              const metaLine = metaParts.length ? `<div style="opacity:.72;font-size:11px;margin-top:2px">${escapeHtml(metaParts.join(' · '))}</div>` : '';
              return `<div style="font-weight:600;margin-bottom:2px">${header}</div>${metaLine}${rowsHtml}`;
            },
          },
          legend: {
            show: showLegend,
            top: 0,
            right: 0,
            icon: 'rect',
            textStyle: { color: palette.text, fontSize: 11 },
            itemWidth: 12,
            itemHeight: isDaily || metric === 'network_mib' ? 8 : 3,
            itemGap: 14,
          },
          axisPointer: { link: [{ xAxisIndex: 'all' }] },
          xAxis: isDaily
            ? {
                type: 'category',
                data: categories,
                axisLabel: { color: palette.text, hideOverlap:true, fontSize: 11, formatter:(value:string)=>/^\d{4}-\d{2}-\d{2}$/.test(value)?value.slice(8)+'/'+value.slice(5,7):value },
                axisLine: { lineStyle: { color: palette.axisLine } },
              }
            : isCompare
              ? {
                  type: 'value',
                  name: 'Uptime',
                  nameTextStyle: { color: palette.text, fontSize: 11 },
                  axisPointer: {
                    label: {
                      backgroundColor: palette.tooltipBg,
                      borderColor: palette.tooltipBorder,
                      borderWidth: 1,
                      color: palette.tooltipText,
                      formatter: (params: { value: unknown }) => `Uptime ${durationShort(Number(params.value))}`,
                    },
                  },
                  axisLabel: {
                    color: palette.text,
                    hideOverlap: true,
                    fontFamily: 'JetBrains Mono, ui-monospace, monospace',
                    fontSize: 11,
                    formatter: (v: number) => durationShort(v),
                  },
                  axisLine: { lineStyle: { color: palette.axisLine } },
                  splitLine: { show: true, lineStyle: { color: palette.split } },
                }
              : {
                  type: 'time',
                  ...(hasValidRangeBounds ? { min: rangeFromMs, max: rangeToMs } : {}),
                  axisPointer: {
                    label: {
                      backgroundColor: palette.tooltipBg,
                      borderColor: palette.tooltipBorder,
                      borderWidth: 1,
                      color: palette.tooltipText,
                      formatter: (params: { value: unknown }) => axisTimeLabel(params.value, zone),
                    },
                  },
                  axisLabel: {
                    color: palette.text,
                    hideOverlap: true,
                    fontFamily: 'JetBrains Mono, ui-monospace, monospace',
                    fontSize: 11,
                    formatter: (v: number) => compactAxisTime(v, zone, visibleSpanMs),
                  },
                  axisLine: { lineStyle: { color: palette.axisLine } },
                },
          yAxis: {
            type: 'value',
            name: effectiveUnit.trim(),
            nameTextStyle: { color: palette.text, fontSize: 11 },
            splitNumber: 4,
            axisLabel: { color: palette.text, fontFamily: 'JetBrains Mono, ui-monospace, monospace', fontSize: 11 },
            splitLine: { lineStyle: { color: palette.split } },
            ...yBounds,
          },
          dataZoom: isDaily
            ? []
            : [
                {
                  id: 'x-zoom-inside',
                  type: 'inside',
                  filterMode: 'none',
                  zoomOnMouseWheel: 'ctrl',
                  moveOnMouseMove: false,
                  moveOnMouseWheel: false,
                  ...(savedZoom?.start !== undefined ? { start: savedZoom.start } : {}),
                  ...(savedZoom?.end !== undefined ? { end: savedZoom.end } : {}),
                },
                {
                  id: 'x-zoom-slider',
                  type: 'slider',
                  height: 16,
                  bottom: 5,
                  ...(savedZoom?.start !== undefined ? { start: savedZoom.start } : {}),
                  ...(savedZoom?.end !== undefined ? { end: savedZoom.end } : {}),
                  backgroundColor: 'transparent',
                  borderColor: palette.tooltipBorder,
                  fillerColor: palette.areaFill,
                  dataBackground: {
                    lineStyle: { color: palette.split, width: 1 },
                    areaStyle: { color: 'transparent' },
                  },
                  selectedDataBackground: {
                    lineStyle: { color: palette.primary, width: 1 },
                    areaStyle: { color: palette.areaFill },
                  },
                  showDetail: false,
                  moveHandleSize: 0,
                  handleSize: '85%',
                  handleStyle: { color: palette.text, borderColor: palette.tooltipBorder, borderWidth: 1 },
                },
              ],
          series,
        },
        { replaceMerge: ['series', 'dataZoom'] },
      );
      setError('');
    } catch {
      setError('Chart could not load. Retry this chart.');
    }
  }, [data, dailyRows, dailyFrom, dailyThrough, billingTimezone, metric, label, unit, memTotalKb, compare, zone, theme, range, chartGroup, zoomScopeKey,retryVersion]);

  const changeWindow=(action:'in'|'out'|'earlier'|'later')=>{
    const chart=instance.current;
    if(!chart||error)return;
    const zoom=chart.getOption()?.dataZoom as Array<{start?:number;end?:number}>|undefined;
    const start=zoom?.[0]?.start??zoomWindow.start,end=zoom?.[0]?.end??zoomWindow.end;
    const span=end-start;
    const width=action==='in'?Math.max(1,span/2):action==='out'?Math.min(100,span*2):span;
    const midpoint=(start+end)/2+(action==='earlier'?-span/2:action==='later'?span/2:0);
    const nextStart=Math.max(0,Math.min(100-width,midpoint-width/2));
    chart.dispatchAction({type:'dataZoom',dataZoomId:'x-zoom-inside',start:nextStart,end:nextStart+width});
  };

  return (
    <>
      <div
        role="img"
        aria-label={`${label} history. ${metric === 'daily_traffic' ? 'Daily breakdown by observed volume. Blank dates have no observations.' : 'Use the range slider or chart navigation controls to zoom; Control + wheel also zooms.'}`}
        className="chart"
        style={height ? { height } : undefined}
        ref={element}
      />
      {error ? <div className="notice danger chart-recovery" role="alert"><span>{error}</span><Button onClick={()=>setRetryVersion(n=>n+1)}>Retry chart</Button></div> : metric!=='daily_traffic'&&<details className="chart-navigation">
        <summary>Chart navigation</summary>
        <div className="chart-navigation-body" role="group" aria-label={label+' chart navigation'}>
          <Button className="sm" aria-label={label+' zoom in'} disabled={zoomWindow.end-zoomWindow.start<=1} onClick={()=>changeWindow('in')}><Plus size={15} aria-hidden="true"/> Zoom in</Button>
          <Button className="sm" aria-label={label+' zoom out'} disabled={zoomWindow.end-zoomWindow.start>=99.5} onClick={()=>changeWindow('out')}><Minus size={15} aria-hidden="true"/> Zoom out</Button>
          <Button className="sm" aria-label={label+' earlier data'} disabled={zoomWindow.start<=1e-7} onClick={()=>changeWindow('earlier')}><ChevronLeft size={15} aria-hidden="true"/> Earlier</Button>
          <Button className="sm" aria-label={label+' later data'} disabled={zoomWindow.end>=100-1e-7} onClick={()=>changeWindow('later')}><ChevronRight size={15} aria-hidden="true"/> Later</Button>
          <Button className="sm" aria-label={label+' reset zoom'} disabled={zoomWindow.start<=0.5&&zoomWindow.end>=99.5} onClick={()=>resetChartZoom(zoomScopeKey)}><RotateCcw size={15} aria-hidden="true"/> Reset zoom</Button>
        </div>
      </details>}
      <span className="sr-only">
        {metric === 'daily_traffic' ? `${dailyRows?.length || 0} daily rows.` : `${data.length} recorded observations.`} Use CSV export for accessible values.
      </span>
    </>
  );
}
