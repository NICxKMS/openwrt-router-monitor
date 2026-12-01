export type Row = Record<string, unknown>;
export interface Device {
  id: string;
  name: string;
  model: string | null;
  created_at?: string;
  last_seen_at: string | null;
  last_boot_id?: string | null;
  revoked_at: string | null;
  dropped_samples?: number;
  dropped_logs?: number;
  storage_degraded_at?: string | null;
  notification_enabled_at?: string | null;
  storage_mode?: 'normal' | 'degraded' | 'blocked' | null;
  config: Record<string, unknown>;
}
export interface AlertRecord {
  id: string;
  device_id: string;
  rule_key: string;
  severity: 'info' | 'warning' | 'critical' | string;
  message: string;
  opened_at: string;
  resolved_at: string | null;
  acknowledged_at: string | null;
}
export interface Sample {
  bucket?: string;
  received_at?: string;
  observed_at?: string;
  effective_at?: string | null;
  boot_id?: string;
  seq?: number;
  uptime_s?: number;
  cpu_pct: number | null;
  cpu_min?: number | null;
  cpu_max?: number | null;
  cpu_mean_method?: 'window_weighted' | 'sample_mean' | 'observation' | 'unavailable';
  load1?: number | null;
  mem_available_kb: number | null;
  mem_total_kb?: number | null;
  mem_free_kb?: number | null;
  cached_kb?: number | null;
  slab_kb?: number | null;
  sreclaimable_kb?: number | null;
  sunreclaim_kb?: number | null;
  temp_c: number | null;
  rx_bytes_delta: number | null;
  tx_bytes_delta: number | null;
  elapsed_s: number | null;
  detail?: Row;
  interfaces?: Row[];
  sample_count?: number;
  cpu_count?: number | null;
  cpu_window_s?: number | null;
  cpu_interval_avg?: number | null;
  mem_available_count?: number | null;
  temp_count?: number | null;
  mem_available_min?: number | null;
  mem_available_max?: number | null;
  temp_min?: number | null;
  temp_max?: number | null;
  rx_delta_count?: number | null;
  tx_delta_count?: number | null;
  traffic_window_exact?: boolean;
  shaper_rate_mbps?: number | null;
  qdisc_throughput_mbps?: number | null;
  qdisc_avg_delay_ms?: number | null;
  qdisc_peak_delay_ms?: number | null;
  ipv4_rtt_ms?: number | null;
  ipv6_rtt_ms?: number | null;
  gateway_rtt_ms?: number | null;
  service_cpu_pct?: number | null;
  service_memory_mib?: number | null;
}
export interface TimeRange { from: string; to: string; live: boolean; hours: number }

export const nowRange = (hours = 6): TimeRange => {
  const now=Date.now();
  return {from:new Date(now-hours*3600000).toISOString(),to:new Date(now).toISOString(),live:true,hours};
};

/** Frozen preview presets use the recorded contact, not the browser clock. */
export function snapshotAnchor(device:Device|null):number|null {
  const value=Date.parse(device?.last_seen_at??device?.created_at??'');
  return Number.isFinite(value)?value+1:null;
}
/** Convert the exclusive snapshot history boundary back to its inclusive contact instant. */
export function snapshotClock(anchor:number|null|undefined,fallback:number):number {
  return anchor==null?fallback:anchor-1;
}
export function snapshotRange(anchor:number,hours=6):TimeRange {
  return {from:new Date(anchor-hours*3600000).toISOString(),to:new Date(anchor).toISOString(),live:false,hours};
}

/** Match the server's whole-window rollup selection, not the range preset label. */
export function historyResolution(from:number,to:number,now:number):number{
  const day=86400000,span=to-from;
  return from>=now-30*day&&span<=2*day?60:
    from>=now-180*day&&span<=14*day?900:
    from>=now-365*day?3600:86400;
}

/** Slower-changing summaries need not be recomputed on every telemetry tick.
 * The manual refresh epoch remains independently tracked by useQuery. */
export function summaryRefreshBucket(now:number,periodSeconds=120):number{
  return Math.floor(now/(periodSeconds*1000));
}

/** The server rounds a tail request down to its bucket boundary. Replace from
 * the earliest returned bucket as well as the requested boundary. */
export function mergeHistoryTail(cached:Sample[],incoming:Sample[],from:number,tail:number):Sample[]{
  const start=incoming.reduce((min,row)=>{const t=Date.parse(String(row.bucket));return Number.isFinite(t)?Math.min(min,t):min;},tail);
  const byBucket=new Map<number,Sample>();
  for(const row of cached){const t=Date.parse(String(row.bucket));if(t>=from&&t<start)byBucket.set(t,row);}
  for(const row of incoming){const t=Date.parse(String(row.bucket));if(t>=from)byBucket.set(t,row);}
  return [...byBucket.values()].sort((a,b)=>Date.parse(String(a.bucket))-Date.parse(String(b.bucket)));
}

export const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v)
    ? v
    : typeof v === 'string' && v.trim() !== '' && Number.isFinite(Number(v))
      ? Number(v)
      : null;

/** Combine bucket means by the number of valid observations, not by
 * bucket count or elapsed network-counter time. Legacy responses without
 * per-metric counts fall back explicitly to equal plotted-point weighting. */
export function summarizeGauge(history: Sample[], metric: 'cpu_pct' | 'mem_available_kb' | 'temp_c') {
  const fields = metric === 'cpu_pct' ? ['cpu_count','cpu_min','cpu_max'] as const :
    metric === 'mem_available_kb' ? ['mem_available_count','mem_available_min','mem_available_max'] as const :
    ['temp_count','temp_min','temp_max'] as const;
  let sum=0,weighted=0,weight=0,points=0,min=Infinity,max=-Infinity,latest=0,exact=true,extremaExact=true;
  for (const row of history) {
    const value=num(row[metric]);
    if(value===null)continue;
    const total=num(row.sample_count);
    const count=num(row[fields[0]]);
    const validCount=count!==null&&Number.isSafeInteger(count)&&count>0&&(total===null||count<=total);
    const single=total===1;
    if(!validCount&&!single)exact=false;
    const n=validCount?count:1;
    weighted+=value*n;weight+=n;sum+=value;points++;latest=value;
    const lo=num(row[fields[1]]),hi=num(row[fields[2]]);
    const validExtrema=lo!==null&&hi!==null&&lo<=value&&hi>=value;
    if(!validExtrema&&!single)extremaExact=false;
    min=Math.min(min,validExtrema?lo:value);max=Math.max(max,validExtrema?hi:value);
  }
  return points?{min,max,avg:exact?weighted/weight:sum/points,latest,points,observationCount:exact?weight:null,extremaExact}:null;
}

/** A duration-weighted mean of reported CPU intervals, not wall-clock coverage.
 * Never substitute network elapsed time or mix timed and untimed observations.
 * Complete rollup buckets carry an additive duration and interval mean. */
export function summarizeCpuIntervals(history: Sample[]) {
  let weighted=0,duration=0;
  for(const row of history){
    const cpu=num(row.cpu_pct);
    if(cpu===null)continue;
    const seconds=num(row.cpu_window_s);
    const count=num(row.cpu_count)??(num(row.sample_count)===1?1:null);
    const mean=num(row.cpu_interval_avg)??(num(row.sample_count)===1?cpu:null);
    if(count===null||!Number.isSafeInteger(count)||count<1||mean===null||mean<0||mean>100||seconds===null||seconds<0.001||seconds>3600*count)return null;
    weighted+=mean*seconds;duration+=seconds;
  }
  return duration>0?{avg:weighted/duration,duration}:null;
}

/** Freshness must allow a full adaptive sample interval as well as upload cadence.
 * Missing reports fall back conservatively to configured upload and worst adaptive sampling.
 */
/** Effective observation time is separate from the transport receipt. */
export function observationStamp(sample:Sample|null|undefined):string|null {
  const value=sample?.effective_at;
  return typeof value==='string'&&Number.isFinite(Date.parse(value))?value:null;
}
export function observationStale(device:Device|null,sample:Sample|null,deadlineMs:number,now=Date.now()):boolean {
  const stamp=observationStamp(sample);
  return !stamp || Boolean(device?.last_boot_id&&sample?.boot_id!==device.last_boot_id)
    || now-Date.parse(stamp)>=deadlineMs || Date.parse(stamp)>now+300000;
}

export function freshnessCadence(config: Row, sample: Sample | null) {
  const cadence=object(object(sample?.detail).cadence);
  const valid=(value:unknown,min:number,max:number)=>typeof value==='number'&&Number.isInteger(value)&&value>=min&&value<=max?value:null;
  const configuredUpload=valid(config.upload_interval,15,900)??60;
  const configuredSample=valid(config.sample_interval,5,300)??10;
  const upload=valid(cadence.upload_s,15,900)??configuredUpload;
  const sampleSeconds=valid(cadence.sample_s,5,300)??Math.min(300,Math.max(30,configuredSample*3));
  return {upload,sampleSeconds,deadlineMs:Math.max(120,3*Math.max(upload,sampleSeconds))*1000,reported:valid(cadence.upload_s,15,900)!==null};
}

export function validTimezone(value:unknown): value is string {
  if(typeof value!=='string'||value.length>80||! /^[A-Za-z0-9_+/-]+$/.test(value))return false;
  try{new Intl.DateTimeFormat('en',{timeZone:value});return true;}catch{return false;}
}
export function routerTimezone(sample:Pick<Sample,'detail'>|null|undefined):string|null {
  const zone=sample?.detail?.router_timezone;
  return validTimezone(zone)?zone:null;
}
export function resolveTimezone(selection:unknown,routerZone:string|null):string {
  return validTimezone(selection)?selection:routerZone??'UTC';
}
export function timezoneOptions(...extra:unknown[]):string[] {
  const supported=typeof Intl.supportedValuesOf==='function'?Intl.supportedValuesOf('timeZone'):[];
  return Array.from(new Set(['UTC',...supported,'Asia/Kolkata','America/New_York','Europe/London',Intl.DateTimeFormat().resolvedOptions().timeZone,...extra.filter(validTimezone)])).sort();
}

export const fmt = (v: unknown, suffix = '', digits = 1): string => {
  const n = typeof v === 'number' && Number.isFinite(v) ? v : null;
  return n === null ? '—' : `${n.toLocaleString(undefined, { maximumFractionDigits: digits })}${suffix}`;
};

export function bytes(v: unknown): string {
  const n = typeof v === 'string' ? Number(v) : typeof v === 'number' && Number.isFinite(v) ? v : null;
  if (n === null || !Number.isFinite(n)) return '—';
  const unit = n === 0 ? 0 : Math.min(4, Math.max(0, Math.floor(Math.log(Math.abs(n)) / Math.log(1024))));
  return `${(n / 1024 ** unit).toLocaleString(undefined, { maximumFractionDigits: 1 })} ${['B', 'KiB', 'MiB', 'GiB', 'TiB'][unit]}`;
}

export function mib(kb: unknown, digits = 1): string {
  const n = typeof kb === 'number' && Number.isFinite(kb) ? kb : null;
  return n === null ? '—' : `${(n / 1024).toLocaleString(undefined, { maximumFractionDigits: digits })} MiB`;
}

export const rate = (delta: unknown, seconds: unknown): number | null => {
  const d = num(delta);
  const s = num(seconds);
  return d !== null && s !== null && s > 0 ? (d * 8) / s / 1e6 : null;
};

export function formatMbps(v: number | null): string {
  if (v === null || !Number.isFinite(v)) return '—';
  if (v === 0) return '0 Mbps';
  if (v > 0 && v < 0.001) return '<1 Kbps';
  if (v > 0 && v < 0.01) return fmt(v * 1000, ' Kbps', 0);
  if (v < 1) return fmt(v, ' Mbps', 2);
  return fmt(v, ' Mbps', 1);
}

type TrafficSample = Pick<Sample, 'rx_bytes_delta' | 'tx_bytes_delta' | 'rx_delta_count' | 'tx_delta_count' | 'sample_count'>;

export function trafficDelta(sample: TrafficSample, direction: 'rx' | 'tx'): number | null {
  const count = num(sample[`${direction}_delta_count`]);
  const expected = num(sample.sample_count);
  // Raw latest observations have no aggregate count. History aggregates must
  // carry an exact validity count; missing measurements remain unavailable.
  if (expected !== null && count !== expected) return null;
  return num(sample[`${direction}_bytes_delta`]);
}

export function sumTrafficBytes(samples: TrafficSample[]): { rx: number | null; tx: number | null; total: number | null } | null {
  let rx = 0;
  let tx = 0;
  let rxComplete = true;
  let txComplete = true;
  let seen = false;
  for (const sample of samples) {
    const received = trafficDelta(sample, 'rx');
    const transmitted = trafficDelta(sample, 'tx');
    if (received === null) rxComplete = false;
    else { rx += received; seen = true; }
    if (transmitted === null) txComplete = false;
    else { tx += transmitted; seen = true; }
  }
  if (!seen) return null;
  return { rx: rxComplete ? rx : null, tx: txComplete ? tx : null, total: rxComplete && txComplete ? rx + tx : null };
}

/** Stored sums are observed amounts even if the original validity count has expired.
 * Never use an incomplete sum as an exact speed or complete window total. */
export function observedTrafficDelta(sample: TrafficSample,direction:'rx'|'tx'):number|null {
  const value=num(sample[`${direction}_bytes_delta`]);
  return value!==null&&value>=0?value:null;
}
export function sumWindowTraffic(samples: Sample[]):({rx:number|null;tx:number|null;total:number|null;approximate:boolean;partial?:boolean})|null {
  const totals = sumTrafficBytes(samples);
  if(totals&&totals.total!==null)return {...totals,approximate:samples.some(s=>s.traffic_window_exact!==true)};
  const sum=(direction:'rx'|'tx')=>{
    const values=samples.map(s=>observedTrafficDelta(s,direction)).filter((n):n is number=>n!==null);
    return values.length?values.reduce((a,b)=>a+b,0):null;
  };
  const rx=sum('rx'),tx=sum('tx');
  if(rx===null&&tx===null)return null;
  return {rx,tx,total:rx===null||tx===null?null:rx+tx,approximate:true,partial:true};
}

export function bucketCadenceLabel(samples: Sample[]): string {
  if (!samples.length) return '';
  const hasRollup = samples.some((s) => (num(s.sample_count) ?? 1) > 1);
  if (!hasRollup && samples.length > 1) {
    const times = samples
      .map((s) => Date.parse(String(s.bucket || s.observed_at || s.received_at)))
      .filter(Number.isFinite)
      .sort((a, b) => a - b);
    const diffs = times.slice(1).map((t, i) => (t - times[i]) / 1000).filter((d) => d > 0);
    if (diffs.length) {
      const median = diffs.sort((a, b) => a - b)[Math.floor(diffs.length / 2)];
      return median < 55 ? `${Math.round(median)}s raw samples` : `${durationShort(median)} samples`;
    }
    return 'Raw samples';
  }
  const times = samples
    .map((s) => Date.parse(String(s.bucket || s.observed_at || s.received_at)))
    .filter(Number.isFinite)
    .sort((a, b) => a - b);
  const diffs = times.slice(1).map((t, i) => (t - times[i]) / 1000).filter((d) => d > 0);
  const median = diffs.length ? diffs.sort((a, b) => a - b)[Math.floor(diffs.length / 2)] : null;
  if (median !== null && median >= 55) return `${durationShort(median)} buckets`;
  return hasRollup ? 'Aggregated buckets' : 'Raw samples';
}

// Date formatters are expensive to construct on every chart axis tick and
// tooltip. Bound the cache so switching arbitrary timezones cannot grow it.
const dateFormatters=new Map<string,Intl.DateTimeFormat>();
function cachedDateFormatter(options:Intl.DateTimeFormatOptions):Intl.DateTimeFormat{
  const key=JSON.stringify(options);
  const previous=dateFormatters.get(key);
  if(previous)return previous;
  const formatter=new Intl.DateTimeFormat('en-IN',options);
  if(dateFormatters.size>=32){const oldest=dateFormatters.keys().next().value;if(oldest!==undefined)dateFormatters.delete(oldest);}
  dateFormatters.set(key,formatter);
  return formatter;
}

export function latestSeen(device:Device|null,sample:Sample|null):string|null{
  const a=device?.last_seen_at,b=sample?.received_at;
  const at=Date.parse(a??''),bt=Date.parse(b??'');
  return Number.isFinite(bt)&&(!Number.isFinite(at)||bt>at)?b!:Number.isFinite(at)?a!:null;
}

export function date(v: unknown, zone: string, full = false): string {
  if (typeof v !== 'string' || !Number.isFinite(Date.parse(v))) return '—';
  return cachedDateFormatter({
    timeZone: zone,
    ...(full
      ? { dateStyle: 'medium' as const, timeStyle: 'medium' as const }
      : { hour: '2-digit' as const, minute: '2-digit' as const, second: '2-digit' as const }),
  }).format(new Date(v));
}

export function compactAxisTime(value: unknown, zone: string, spanMs = 6 * 3600000): string {
  const time = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  if (!Number.isFinite(time)) return '';
  const d = new Date(time);
  if (spanMs <= 20 * 60000) {
    return cachedDateFormatter({
      timeZone: zone,
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    }).format(d);
  }
  if (spanMs > 14 * 86400000) {
    return cachedDateFormatter({
      timeZone: zone,
      day: 'numeric',
      month: 'short',
      ...(spanMs > 365 * 86400000 ? { year: 'numeric' as const } : {}),
    }).format(d);
  }
  if (spanMs > 36 * 3600000) {
    return cachedDateFormatter({
      timeZone: zone,
      day: 'numeric',
      month: 'short',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false,
    }).format(d);
  }
  return cachedDateFormatter({
    timeZone: zone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).format(d);
}

export function relativeAge(v: unknown, nowMs = Date.now()): string {
  if (typeof v !== 'string') return '—';
  const ts = Date.parse(v);
  if (!Number.isFinite(ts)) return '—';
  const diffS = Math.max(0, Math.floor((nowMs - ts) / 1000));
  if (diffS < 15) return 'just now';
  if (diffS < 60) return `${diffS}s ago`;
  const diffM = Math.floor(diffS / 60);
  if (diffM < 60) return `${diffM}m ago`;
  const diffH = Math.floor(diffM / 60);
  if (diffH < 48) return `${diffH}h ${diffM % 60}m ago`;
  const diffD = Math.floor(diffH / 24);
  return `${diffD}d ago`;
}

export function durationShort(seconds: unknown): string {
  const n = typeof seconds === 'number' && Number.isFinite(seconds) ? Math.max(0, Math.round(seconds)) : null;
  if (n === null) return '—';
  if (n < 60) return `${n}s`;
  if (n < 3600) {
    const m = Math.floor(n / 60);
    const s = n % 60;
    return s ? `${m}m ${s}s` : `${m}m`;
  }
  const h = Math.floor(n / 3600);
  const m = Math.floor((n % 3600) / 60);
  return m ? `${h}h ${m}m` : `${h}h`;
}

export const uptime = (v: unknown): string =>
  typeof v === 'number' && Number.isFinite(v)
    ? `${Math.floor(v / 86400)}d ${Math.floor((v % 86400) / 3600)}h ${Math.floor((v % 3600) / 60)}m`
    : '—';

/** Date/time form fields represent the selected display zone, never browser-local time. */
export function toLocalDateTimeInput(iso: string, zone: string): string {
  const ms=Date.parse(iso);
  if(!Number.isFinite(ms))return '';
  const parts=new Intl.DateTimeFormat('en-CA',{timeZone:zone,year:'numeric',month:'2-digit',day:'2-digit',hour:'2-digit',minute:'2-digit',hourCycle:'h23'}).formatToParts(new Date(ms));
  const part=(key:string)=>parts.find(p=>p.type===key)?.value??'';
  return part('year')+'-'+part('month')+'-'+part('day')+'T'+part('hour')+':'+part('minute');
}
/** Reject nonexistent and ambiguous DST wall times rather than selecting the wrong instant. */
export function fromLocalDateTimeInput(value:string,zone:string):string|null {
  if(!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(value)||!validTimezone(zone))return null;
  const wall=Date.parse(value+':00Z');
  if(!Number.isFinite(wall)||new Date(wall).toISOString().slice(0,16)!==value)return null;
  const candidates=new Set<number>();
  // Probe both sides of a potential offset transition, including non-hour offsets.
  for(const hours of [-36,-12,0,12,36]){
    const probe=wall+hours*3600000;
    const local=Date.parse(toLocalDateTimeInput(new Date(probe).toISOString(),zone)+':00Z');
    if(!Number.isFinite(local))continue;
    const candidate=wall-(local-probe);
    if(toLocalDateTimeInput(new Date(candidate).toISOString(),zone)===value)candidates.add(candidate);
  }
  return candidates.size===1?new Date([...candidates][0]).toISOString():null;
}

export function safeCsv(rows: Row[]): string {
  if (!rows.length) return '';
  const keys = Array.from(new Set(rows.flatMap(Object.keys)));
  const cell = (v: unknown) => {
    let s = typeof v === 'object' ? JSON.stringify(v) : String(v ?? '');
    if (/^[\s\u0000-\u001f]*[=+@-]/.test(s)) s = "'" + s;
    return '"' + s.replaceAll('"', '""') + '"';
  };
  return [keys.map(cell).join(','), ...rows.map((r) => keys.map((k) => cell(r[k])).join(','))].join('\r\n');
}

export function download(rows: Row[], name: string, type: 'csv' | 'json') {
  const a = document.createElement('a');
  const url = URL.createObjectURL(
    new Blob([type === 'csv' ? safeCsv(rows) : JSON.stringify(rows, null, 2)], {
      type: type === 'csv' ? 'text/csv;charset=utf-8' : 'application/json',
    }),
  );
  a.href = url;
  a.download = `${name}.${type}`;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export function readPreference<T>(key: string, fallback: T): T {
  try {
    const value = localStorage.getItem('nicx:' + key);
    return value ? (JSON.parse(value) as T) : fallback;
  } catch {
    return fallback;
  }
}

export function writePreference(key: string, value: unknown) {
  try {
    localStorage.setItem('nicx:' + key, JSON.stringify(value));
  } catch {
    /* Browser storage may be disabled. */
  }
}

export const object = (v: unknown): Row =>
  v && typeof v === 'object' && !Array.isArray(v) ? (v as Row) : {};

export const rows = (v: unknown): Row[] =>
  Array.isArray(v) ? (v.filter((x) => x && typeof x === 'object') as Row[]) : [];

export function matchUptimeWindows(a: Sample[], b: Sample[], start: number, end: number) {
  const from = Math.max(start, a[0]?.uptime_s ?? Infinity, b[0]?.uptime_s ?? Infinity);
  const to = Math.min(end, a.at(-1)?.uptime_s ?? -Infinity, b.at(-1)?.uptime_s ?? -Infinity);
  if (from >= to) return null;
  return {
    a: a.filter((v) => v.uptime_s! >= from && v.uptime_s! <= to),
    b: b.filter((v) => v.uptime_s! >= from && v.uptime_s! <= to),
    from,
    to,
  };
}

export const timeRangeKey = (range: TimeRange) => (range.live ? 'live:' + range.hours : range.from + ':' + range.to);
export const MAX_RAW_SAMPLES = 30000;
export const retainedSampleEstimate = (sampleInterval: number, days: number) =>
  Math.min(MAX_RAW_SAMPLES, Math.ceil((days * 86400) / sampleInterval));

export function cloudConfig(config: Row): Row {
  return Object.fromEntries(
    Object.entries(config).filter(([key]) => !['buffer_kb', 'log_severity', 'privacy_addresses'].includes(key)),
  );
}

export function axisTimeLabel(value: unknown, zone: string): string {
  const time = typeof value === 'number' ? value : typeof value === 'string' ? Date.parse(value) : NaN;
  return Number.isFinite(time) ? date(new Date(time).toISOString(), zone, true) : '—';
}

export function memoryCategories(sample: Partial<Sample> | null): Row[] {
  const info = object(object(sample?.detail).meminfo);
  return [
    ['mem_free_kb', 'Free pages'],
    ['cached_kb', 'Page cache (includes shared memory)'],
    ['slab_kb', 'Total slab'],
    ['sreclaimable_kb', 'Reclaimable slab'],
    ['sunreclaim_kb', 'Unreclaimable slab'],
  ].map(([key, name]) => ({
    key,
    name,
    bytes:
      typeof info[key] === 'number' && Number.isFinite(info[key])
        ? Number(info[key]) * 1024
        : typeof sample?.[key as keyof Sample] === 'number' && Number.isFinite(sample?.[key as keyof Sample])
          ? Number(sample?.[key as keyof Sample]) * 1024
          : null,
  }));
}

// Keep missing directions unknown, and do not sum coverage across simultaneous interfaces.
export function dailyUsageSummary(records:Row[]):Row[]{
  const grouped=new Map<string,Row[]>();
  for(const row of records){
    const day=String(row.day??'');
    if(!/^\d{4}-\d{2}-\d{2}$/.test(day))continue;
    const list=grouped.get(day);if(list)list.push(row);else grouped.set(day,[row]);
  }
  return [...grouped.entries()].sort(([a],[b])=>b.localeCompare(a)).map(([day,items])=>{
    const traffic=sumTrafficBytes(items.map(r=>({rx_bytes_delta:num(r.rx_bytes),tx_bytes_delta:num(r.tx_bytes)})));
    return {day,rx_bytes:traffic?.rx??null,tx_bytes:traffic?.tx??null,total:traffic?.total??null,records:items.length};
  });
}

export function probeState(raw:unknown):'reachable'|'failed'|'unavailable'{
  const probe=object(raw);
  if(probe.available===false)return 'unavailable';
  return probe.reachable===true?'reachable':probe.reachable===false?'failed':'unavailable';
}

export function wifiBand(freqMhz: unknown): string {
  const f = typeof freqMhz === 'number' ? freqMhz : null;
  if (f === null) return '';
  if (f >= 2400 && f < 2500) return '2.4 GHz';
  if (f >= 5000 && f < 5925) return '5 GHz';
  if (f >= 5925 && f <= 7125) return '6 GHz';
  return `${f} MHz`;
}

export function serviceCheckLabel(code: unknown): string {
  const map: Record<string, string> = {
    nft_table_present: 'fw4 table active',
    nft_table_absent: 'fw4 table missing',
    nft_unavailable: 'nft tool unavailable',
    nft_query_unknown: 'fw4 check inconclusive',
    procd_status_success: 'Active (procd)',
    procd_status_stopped: 'Stopped (procd)',
    procd_status_failed: 'Failed (procd)',
    procd_status_transition: 'Transitioning (procd)',
    procd_status_unavailable: 'Status unavailable (procd)',
  };
  return typeof code === 'string' ? map[code] || code.replaceAll('_', ' ') : 'Not checked';
}

export const ALERT_METRICS: Record<
  string,
  { label: string; unit: string; defaultOperator: 'gt' | 'lt'; defaultThreshold: string; defaultHysteresis: string; hint: string }
> = {
  cpu_pct: {
    label: 'CPU utilization (%)',
    unit: '%',
    defaultOperator: 'gt',
    defaultThreshold: '90',
    defaultHysteresis: '5',
    hint: 'Percentage of total CPU capacity (0–100%).',
  },
  temp_c: {
    label: 'Temperature (°C)',
    unit: '°C',
    defaultOperator: 'gt',
    defaultThreshold: '80',
    defaultHysteresis: '3',
    hint: 'Primary thermal sensor reading in degrees Celsius.',
  },
  mem_available_kb: {
    label: 'Available RAM (KiB)',
    unit: 'KiB',
    defaultOperator: 'lt',
    defaultThreshold: '65536',
    defaultHysteresis: '8192',
    hint: '65,536 KiB = 64 MiB. Alert when available memory drops below threshold.',
  },
  latency_ms: {
    label: 'IPv4 latency (ms)',
    unit: 'ms',
    defaultOperator: 'gt',
    defaultThreshold: '150',
    defaultHysteresis: '20',
    hint: 'Requires optional connectivity probes enabled on the router.',
  },
  loss_pct: {
    label: 'IPv4 packet loss (%)',
    unit: '%',
    defaultOperator: 'gt',
    defaultThreshold: '10',
    defaultHysteresis: '5',
    hint: 'Percentage of lost ping probes on IPv4 target.',
  },
  memory_psi_full_avg10: {
    label: 'Memory pressure, full avg10 (%)',
    unit: '%',
    defaultOperator: 'gt',
    defaultThreshold: '10',
    defaultHysteresis: '2',
    hint: 'Linux PSI full stall percentage over 10s (if kernel exposes /proc/pressure).',
  },
  conntrack_pct: {
    label: 'Connection table use (%)',
    unit: '%',
    defaultOperator: 'gt',
    defaultThreshold: '80',
    defaultHysteresis: '5',
    hint: 'Percentage of nf_conntrack_max currently allocated.',
  },
};

export function incidentEvidence(ruleKey:unknown,openedAt:unknown,now=Date.now()):{page:string;section?:string;range:TimeRange}|null{
  const event=typeof openedAt==='string'?Date.parse(openedAt):NaN;
  if(!Number.isFinite(event)||event>now)return null;
  const key=typeof ruleKey==='string'?ruleKey:'';
  // Alert timestamps are detection/receipt times, not necessarily the instant of the fault.
  const end=Math.min(now,event+30*60000);
  const range={from:new Date(event-90*60000).toISOString(),to:new Date(end).toISOString(),live:false,hours:0};
  if(key.startsWith('oom:'))return {page:'Memory',section:'Available memory',range};
  if(key.startsWith('ath11k:'))return {page:'Wi-Fi',section:'Radios and channel state',range};
  if(key.startsWith('reachability:'))return {page:'Internet & ISP',section:'Internet reachability',range};
  if(key==='monthly_quota')return {page:'Network',section:'Daily internet usage',range};
  if(key.startsWith('reboot:'))return {page:'CPU & system',section:'Processor utilization',range};
  // Unknown threshold rules and heartbeat failures: inspect logs, not an invented cause.
  return {page:'Logs',range};
}

export function ruleCategoryLabel(ruleKey: unknown): string {
  if (typeof ruleKey !== 'string') return 'Rule';
  if (ruleKey === 'offline') return 'Heartbeat';
  if (ruleKey === 'cloud_gap') return 'Cloud maintenance';
  if (ruleKey === 'monthly_quota') return 'Traffic quota';
  if (ruleKey.startsWith('reboot:')) return 'Reboot';
  if (ruleKey.startsWith('oom:')) return 'Kernel OOM';
  if (ruleKey.startsWith('ath11k:')) return 'Wi-Fi driver';
  if (ruleKey.startsWith('reachability:')) return 'Reachability';
  return 'Threshold';
}

export function capabilityLabel(key: string): string {
  const labels: Record<string, string> = {
    psi: 'Linux PSI (/proc/pressure)',
    wifi: 'Wi-Fi survey & stations (iw)',
    ppe: 'Hardware PPE offload counters',
    debugfs: 'Kernel debugfs inspection',
    slab_attribution: 'Per-slab memory attribution',
    dns_counters: 'DNS query counters',
    dns_queries: 'DNS query logging',
  };
  return labels[key] || sentenceCase(key);
}

export function sentenceCase(key: string): string {
  const spaced = key.replaceAll('_', ' ').trim();
  return spaced ? spaced.charAt(0).toUpperCase() + spaced.slice(1) : spaced;
}

export function vmstatLabel(key: string): string {
  const labels: Record<string, string> = {
    pgfault: 'Page faults',
    pgmajfault: 'Major page faults',
    pswpin: 'Pages swapped in',
    pswpout: 'Pages swapped out',
    oom_kill: 'OOM kills',
    pgscan_kswapd: 'kswapd page scans',
    pgsteal_kswapd: 'kswapd page steals',
  };
  return labels[key] || key;
}


/** Daily labels are UTC arithmetic on calendar dates, not local instants.
 * Preserve gaps in the selected calendar without inventing zero observations. */
export function dailyCalendarDays(from:string,through:string):string[]{
  const start=Date.parse(from+'T00:00:00Z'),end=Date.parse(through+'T00:00:00Z');
  if(!Number.isFinite(start)||!Number.isFinite(end)||end<start||end-start>400*86400000)return [];
  return Array.from({length:Math.floor((end-start)/86400000)+1},(_,i)=>new Date(start+i*86400000).toISOString().slice(0,10));
}
