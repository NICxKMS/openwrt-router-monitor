import { num, type Sample } from './model';

export interface SeriesPointMeta {
  value: [number, number | null];
  cpuMeanMethod?: Sample["cpu_mean_method"];
  sampleCount?: number;
  elapsedS?: number | null;
  symbolSize?: number;
  showSymbol?: boolean;
}

type TimeMode = 'time' | 'uptime';
type TimelineEntry = { x: number; sample: Sample; sampleCount: number | undefined; elapsedS: number | null; gapBefore: number | null };

/** Shared ordering and gap geometry for series with identical input rows. */
export function prepareTimeline(data: Sample[], xMode: TimeMode = 'time'): TimelineEntry[] {
  const sorted: TimelineEntry[] = [];
  for (const sample of data) {
    const x = xMode === 'uptime' ? (typeof sample.uptime_s === 'number' ? sample.uptime_s : NaN) : Date.parse(String(sample.bucket || sample.observed_at || sample.received_at));
    if (Number.isFinite(x)) sorted.push({x,sample,sampleCount:num(sample.sample_count)??undefined,elapsedS:num(sample.elapsed_s),gapBefore:null});
  }
  sorted.sort((a,b)=>a.x-b.x);
  const intervals: number[] = [];
  for(let i=1;i<sorted.length;i++){
    const delta=sorted[i].x-sorted[i-1].x;
    if(delta>0)intervals.push(delta);
  }
  intervals.sort((a,b)=>a-b);
  const median=intervals[Math.floor(intervals.length/2)]||0;
  const threshold=median>0?(xMode==='uptime'?median*3:Math.max(median*2.5,35000)):0;
  if(threshold)for(let i=1;i<sorted.length;i++){
    if(sorted[i].x-sorted[i-1].x>threshold)sorted[i].gapBefore=sorted[i-1].x+median;
  }
  return sorted;
}

/** Fresh output per series; null values and isolated symbols are metric-specific. */
export function projectSeries(timeline: ReturnType<typeof prepareTimeline>, extract: (d: Sample)=>number|null): (SeriesPointMeta | [number,null])[] {
  const values=timeline.map(p=>extract(p.sample));
  const out: (SeriesPointMeta | [number,null])[]=[];
  for(let i=0;i<timeline.length;i++){
    const p=timeline[i],y=values[i];
    if(p.gapBefore!==null)out.push([p.gapBefore,null]);
    const prevValid=i>0&&values[i-1]!==null&&p.gapBefore===null;
    const nextValid=i+1<timeline.length&&values[i+1]!==null&&timeline[i+1].gapBefore===null;
    out.push({value:[p.x,y],sampleCount:p.sampleCount,elapsedS:p.elapsedS,...(p.sample.cpu_mean_method?{cpuMeanMethod:p.sample.cpu_mean_method}:{}),...(y!==null&&!prevValid&&!nextValid?{showSymbol:true,symbolSize:5}:{})});
  }
  return out;
}
