import { describe, expect, it } from 'vitest';
import {
  ALERT_METRICS,
  axisTimeLabel,
  bytes,
  dailyCalendarDays,
  cloudConfig,
  compactAxisTime,
  date,
  durationShort,
  fmt,
  formatMbps,
  freshnessCadence,
  observationStamp,
  observationStale,
  latestSeen,
  mergeHistoryTail,
  historyResolution,
  summaryRefreshBucket,
  nowRange,
  routerTimezone,
  resolveTimezone,
  timezoneOptions,
  matchUptimeWindows,
  memoryCategories,
  mib,
  rate,
  relativeAge,
  retainedSampleEstimate,
  ruleCategoryLabel,
  incidentEvidence,
  safeCsv,
  sentenceCase,
  serviceCheckLabel,
  sumTrafficBytes,
  sumWindowTraffic,
  summarizeGauge,
  summarizeCpuIntervals,
  toLocalDateTimeInput,
  fromLocalDateTimeInput,
  uptime,
  vmstatLabel,
  wifiBand,
  type Sample,
} from './model';

describe('honest measurement formatting', () => {
  it('does not convert missing or invalid readings to zero', () => {
    expect(fmt(null, '%')).toBe('—');
    expect(fmt(undefined)).toBe('—');
    expect(bytes(null)).toBe('—');
    expect(mib(null)).toBe('—');
    expect(rate(null, 10)).toBeNull();
    expect(rate(30, 0)).toBeNull();
    expect(uptime(null)).toBe('—');
    expect(date('invalid', 'Asia/Kolkata')).toBe('—');
    expect(relativeAge('invalid')).toBe('—');
    expect(durationShort(null)).toBe('—');
  });

  it('preserves valid zero and calculates throughput with elapsed time', () => {
    expect(fmt(0, '%')).toBe('0%');
    expect(bytes('1099511627776')).toBe('1 TiB');
    expect(mib(2048)).toBe('2 MiB');
    expect(rate(12500000, 10)).toBe(10);
  });

  it('escapes spreadsheet formulas, quotes, multiline fields, and union columns', () => {
    const csv = safeCsv([{ message: '=HYPERLINK("bad")', service: 'dns\nline' }, { message: ' \t+CMD()', count: 3 }]);
    expect(csv).toContain('"\'=HYPERLINK(""bad"")"');
    expect(csv).toContain('"\' \t+CMD()"');
    expect(csv).toContain('"dns\nline"');
    expect(csv.split('\r\n')[0]).toBe('"message","service","count"');
  });

  it('uses the selected timezone rather than the browser timezone', () => {
    expect(date('2026-11-25T00:00:00Z', 'Asia/Kolkata')).toContain('05:30');
    expect(compactAxisTime(Date.parse('2026-11-25T00:00:00Z'), 'Asia/Kolkata', 6 * 3600000)).toBe('05:30');
    expect(compactAxisTime(Date.parse('2026-11-25T00:00:15Z'), 'Asia/Kolkata', 15 * 60000)).toBe('05:30:15');
    expect(compactAxisTime(Date.parse('2026-11-25T00:00:00Z'), 'Asia/Kolkata', 30 * 86400000)).toBe('25 Nov');
    expect(compactAxisTime(Date.parse('2026-11-25T00:00:00Z'), 'Asia/Kolkata', 400 * 86400000)).toBe('25 Nov 2026');
    expect(rate('12500000', '10')).toBe(10);
    expect(formatMbps(0.005)).toBe('5 Kbps');
    expect(formatMbps(0.42)).toBe('0.42 Mbps');
    expect(formatMbps(2)).toBe('2 Mbps');
    expect(sumTrafficBytes([{ rx_bytes_delta: null, tx_bytes_delta: null } as Sample])).toBeNull();
    expect(sumTrafficBytes([{ rx_bytes_delta: 300, tx_bytes_delta: null } as Sample])).toEqual({ rx: 300, tx: null, total: null });
    expect(sumTrafficBytes([{ rx_bytes_delta: 0, tx_bytes_delta: 0 } as Sample])).toEqual({ rx: 0, tx: 0, total: 0 });
    expect(sumTrafficBytes([{ rx_bytes_delta: 300, tx_bytes_delta: 100 } as Sample])).toEqual({ rx: 300, tx: 100, total: 400 });
    expect(sumTrafficBytes([{ rx_bytes_delta: 300, tx_bytes_delta: 100, sample_count: 2,
      rx_delta_count: 1, tx_delta_count: 2 } as Sample])).toEqual({ rx: null, tx: 100, total: null });
  });
});

describe('firmware uptime alignment', () => {
  const sample = (uptime_s: number, cpu_pct = 10) => ({ uptime_s, cpu_pct }) as Sample;

  it('clips both groups to their actual shared observation window', () => {
    const result = matchUptimeWindows([sample(600), sample(1200), sample(1800)], [sample(1000), sample(1200), sample(1600)], 600, 1800);
    expect(result?.from).toBe(1000);
    expect(result?.to).toBe(1600);
    expect(result?.a.map((s) => s.uptime_s)).toEqual([1200]);
    expect(result?.b.map((s) => s.uptime_s)).toEqual([1000, 1200, 1600]);
  });

  it('refuses comparisons with missing or disjoint data', () => {
    expect(matchUptimeWindows([], [], 0, 3600)).toBeNull();
    expect(matchUptimeWindows([sample(10), sample(20)], [sample(30), sample(40)], 0, 3600)).toBeNull();
  });
});

describe('review regression guards', () => {
  it('protects formulas after every ASCII control character', () => {
    for (let code = 0; code < 32; code++) {
      const value = String.fromCharCode(code) + '=SUM(1,1)';
      expect(safeCsv([{ value }])).toContain('"\'' + value + '"');
    }
  });

  it('limits retained sample planning to the enforced device cap', () => {
    expect(retainedSampleEstimate(10, 7)).toBe(30000);
    expect(retainedSampleEstimate(300, 1)).toBe(288);
  });

  it('never sends router-local controls as cloud changes', () => {
    expect(
      cloudConfig({
        buffer_kb: 2048,
        log_severity: 5,
        privacy_addresses: true,
        diagnostics_enabled: true,
        logs_enabled: false,
        sample_interval: 30,
      }),
    ).toEqual({ diagnostics_enabled: true, logs_enabled: false, sample_interval: 30 });
  });

  it('formats tooltip timestamps in the selected timezone', () => {
    const timestamp = Date.parse('2026-11-25T00:00:00Z');
    expect(axisTimeLabel(timestamp, 'Asia/Kolkata')).toContain('5:30:00');
    expect(axisTimeLabel(timestamp, 'UTC')).toContain('12:00:00');
  });

  it('shows independent cache/slab counters, preserving zero and unknown values', () => {
    const data = memoryCategories({ mem_free_kb: 0, cached_kb: 100, slab_kb: 50, sreclaimable_kb: 20, sunreclaim_kb: 30 } as Sample);
    expect(data.map((v) => v.bytes)).toEqual([0, 102400, 51200, 20480, 30720]);
    expect(memoryCategories(null).every((v) => v.bytes === null)).toBe(true);
    const merged = memoryCategories({ detail: { meminfo: { cached_kb: 7 } } });
    expect(merged.find((v) => v.key === 'cached_kb')?.bytes).toBe(7168);
  });
});

describe('telemetry presentation helpers', () => {
  it('formats durations, relative ages, Wi-Fi bands, and service checks', () => {
    const base = Date.parse('2026-11-25T12:00:00Z');
    expect(relativeAge('2026-11-25T11:59:55Z', base)).toBe('just now');
    expect(relativeAge('2026-11-25T11:55:00Z', base)).toBe('5m ago');
    expect(durationShort(90)).toBe('1m 30s');
    expect(durationShort(3600)).toBe('1h');
    expect(wifiBand(2437)).toBe('2.4 GHz');
    expect(wifiBand(5180)).toBe('5 GHz');
    expect(wifiBand(6115)).toBe('6 GHz');
    expect(serviceCheckLabel('procd_status_success')).toBe('Active (procd)');
    expect(ruleCategoryLabel('oom:boot-1')).toBe('Kernel OOM');
    expect(ruleCategoryLabel('reachability:ipv4')).toBe('Reachability');
    expect(ALERT_METRICS.mem_available_kb.defaultOperator).toBe('lt');
    expect(toLocalDateTimeInput('2026-11-25T00:00:00Z','UTC')).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);
    expect(sentenceCase('sample_interval')).toBe('Sample interval');
    expect(vmstatLabel('pgmajfault')).toBe('Major page faults');
    expect(vmstatLabel('oom_kill')).toBe('OOM kills');
  });
});

it('labels boundary-inclusive and legacy window volumes approximate', () => {
  const complete = { rx_bytes_delta: 7, tx_bytes_delta: 0, traffic_window_exact: true } as Sample;
  expect(sumWindowTraffic([complete])).toEqual({ rx: 7, tx: 0, total: 7, approximate: false });
  expect(sumWindowTraffic([complete, { ...complete, traffic_window_exact: false }]))
    .toEqual({ rx: 14, tx: 0, total: 14, approximate: true });
  expect(sumWindowTraffic([{ ...complete, traffic_window_exact: undefined }])?.approximate).toBe(true);
});

it('distinguishes positive sub-kilobit speeds from zero', () => {
  expect(formatMbps(0)).toBe('0 Mbps');
  expect(formatMbps(0.0003)).toBe('<1 Kbps');
});


describe('router freshness across adaptive sampling and configured uploads',()=>{
  const reading=(cadence:Record<string,unknown>)=>({detail:{cadence},cpu_pct:null,mem_available_kb:null,temp_c:null,rx_bytes_delta:null,tx_bytes_delta:null,elapsed_s:null});
  it('never flags a quiet adaptive agent before its reported sample cadence',()=>{
    expect(freshnessCadence({upload_interval:60,sample_interval:100},reading({upload_s:60,sample_s:300}))).toEqual({upload:60,sampleSeconds:300,deadlineMs:900000,reported:true});
  });
  it('uses configured upload conservatively when no report exists',()=>{
    expect(freshnessCadence({upload_interval:900,sample_interval:10},null).deadlineMs).toBe(2700000);
  });
  it('ignores malformed reports and uses the last real cadence rather than a selected historical value',()=>{
    expect(freshnessCadence({upload_interval:15,sample_interval:10},reading({upload_s:100,sample_s:10})).deadlineMs).toBe(300000);
    expect(freshnessCadence({upload_interval:60,sample_interval:100},reading({upload_s:'1',sample_s:-1})).deadlineMs).toBe(900000);
  });
});

it('follows the router timezone by default and permits an independent override',()=>{
  const sample={detail:{router_timezone:'Asia/Kolkata'}};
  expect(routerTimezone(sample)).toBe('Asia/Kolkata');
  expect(resolveTimezone('router',routerTimezone(sample))).toBe('Asia/Kolkata');
  expect(resolveTimezone('America/New_York',routerTimezone(sample))).toBe('America/New_York');
  expect(resolveTimezone('router',routerTimezone({detail:{router_timezone:'bad zone'}}))).toBe('UTC');
  expect(timezoneOptions('Asia/Kolkata')).toContain('Asia/Kolkata');
});


it('converts the chosen timezone wall time to UTC and rejects DST gaps/overlaps',()=>{
 expect(toLocalDateTimeInput('2026-11-25T00:00:00Z','Asia/Kolkata')).toBe('2026-11-25T05:30');
 expect(fromLocalDateTimeInput('2026-11-25T05:30','Asia/Kolkata')).toBe('2026-11-25T00:00:00.000Z');
 expect(fromLocalDateTimeInput('2026-03-08T02:30','America/New_York')).toBeNull();
 expect(fromLocalDateTimeInput('2026-11-01T01:30','America/New_York')).toBeNull();
 expect(fromLocalDateTimeInput('2026-11-01T03:30','America/New_York')).toBe('2026-11-01T08:30:00.000Z');
});

it('keeps exactly a 48-hour window and replaces overlapping server-rounded tail buckets',()=>{
 const range=nowRange(48);
 expect(Date.parse(range.to)-Date.parse(range.from)).toBe(48*3600000);
 const row=(bucket:string,cpu_pct:number)=>({bucket,cpu_pct,mem_available_kb:null,temp_c:null,rx_bytes_delta:null,tx_bytes_delta:null,elapsed_s:null});
 const a=row('2026-11-29T00:00:00Z',1),b=row('2026-11-29T00:15:00Z',2),c=row('2026-11-29T00:15:00Z',3);
 const merged=mergeHistoryTail([a,b],[c,c],Date.parse(a.bucket),Date.parse('2026-11-29T00:17:00Z'));
 expect(merged).toEqual([a,c]);
});


it('matches history resolution at exact calendar-span boundaries',()=>{
 const now=Date.parse('2026-11-29T12:00:00Z'),day=86400000;
 expect(historyResolution(now-2*day,now,now)).toBe(60);
 expect(historyResolution(now-2*day-1,now,now)).toBe(900);
 expect(historyResolution(now-14*day,now,now)).toBe(900);
 expect(historyResolution(now-14*day-1,now,now)).toBe(3600);
 expect(historyResolution(now-366*day,now,now)).toBe(86400);
});

it('does not advance summary refresh buckets on each ordinary telemetry tick',()=>{
 expect(summaryRefreshBucket(120000)).toBe(summaryRefreshBucket(150000));
 expect(summaryRefreshBucket(120000)).toBe(summaryRefreshBucket(239999));
 expect(summaryRefreshBucket(240000)).not.toBe(summaryRefreshBucket(120000));
});

it('uses newer valid live sample timestamps without hiding a later heartbeat',()=>{
 const device={id:'a',name:'Router',model:null,config:{},revoked_at:null,last_seen_at:'2026-11-29T12:00:00Z'};
 const sample={received_at:'2026-11-29T12:00:30Z',cpu_pct:null,mem_available_kb:null,temp_c:null,rx_bytes_delta:null,tx_bytes_delta:null,elapsed_s:null};
 expect(latestSeen(device,sample)).toBe(sample.received_at);
 expect(latestSeen({...device,last_seen_at:'2026-11-29T12:01:00Z'},sample)).toBe('2026-11-29T12:01:00Z');
 expect(latestSeen(device,{...sample,received_at:'bad'})).toBe(device.last_seen_at);
 expect(latestSeen(null,null)).toBeNull();
});

it('retains observed historical volume with unknown counts without inventing missing traffic',()=>{
 const row={sample_count:10,rx_delta_count:null,tx_delta_count:null,rx_bytes_delta:1234,tx_bytes_delta:null,traffic_window_exact:false} as Sample;
 expect(sumWindowTraffic([row])).toEqual({rx:1234,tx:null,total:null,approximate:true,partial:true});
});

it('keeps missing dates in a calendar across month and daylight-saving boundaries',()=>{
 expect(dailyCalendarDays('2026-10-31','2026-11-03')).toEqual(['2026-10-31','2026-11-01','2026-11-02','2026-11-03']);
 expect(dailyCalendarDays('2026-11-03','2026-11-03')).toEqual(['2026-11-03']);
 expect(dailyCalendarDays('bad','2026-11-03')).toEqual([]);
 expect(dailyCalendarDays('2026-11-03','2026-10-31')).toEqual([]);
 expect(dailyCalendarDays('2024-01-01','2026-11-03')).toEqual([]);
});

describe('historical gauge summaries',()=>{
  const point=(v:Partial<Sample>):Sample=>({cpu_pct:null,mem_available_kb:null,temp_c:null,rx_bytes_delta:null,tx_bytes_delta:null,elapsed_s:null,...v});
  it('weights only valid observations and retains underlying extrema',()=>{
    const history=[point({cpu_pct:10,cpu_count:6,cpu_min:0,cpu_max:20,sample_count:6}),
      point({cpu_pct:100,cpu_count:1,cpu_min:100,cpu_max:100,sample_count:3}),point({cpu_pct:null,cpu_count:0,sample_count:4})];
    expect(summarizeGauge(history,'cpu_pct')).toEqual({min:0,max:100,avg:160/7,latest:100,points:2,observationCount:7,extremaExact:true});
    expect(summarizeGauge(history,'temp_c')).toBeNull();
  });
  it('does not infer unavailable memory extrema or counts',()=>{
    const a=point({mem_available_kb:20,sample_count:5}),b=point({mem_available_kb:80,mem_available_count:2,mem_available_min:60,mem_available_max:100,sample_count:3});
    expect(summarizeGauge([a,b],'mem_available_kb')).toEqual({min:20,max:100,avg:50,latest:80,points:2,observationCount:null,extremaExact:false});
  });
  it('uses raw single observations including zero',()=>{
    expect(summarizeGauge([point({temp_c:0,sample_count:1}),point({temp_c:20,sample_count:1})],'temp_c')).toEqual({min:0,max:20,avg:10,latest:20,points:2,observationCount:2,extremaExact:true});
  });
});

describe('raw CPU interval statistics',()=>{
  const point=(cpu_pct:number|null,cpu_window_s:number|null,sample_count=1):Sample=>({cpu_pct,cpu_window_s,sample_count,elapsed_s:999,mem_available_kb:null,temp_c:null,rx_bytes_delta:null,tx_bytes_delta:null});
  it('weights actual CPU durations, excluding unavailable CPU readings and preserving zero',()=>{
    expect(summarizeCpuIntervals([point(0,10),point(90,30),point(null,null)])).toEqual({avg:67.5,duration:40});
  });
  it('refuses missing, implausible or aggregate durations rather than inferring timing',()=>{
    for(const p of [point(10,null),point(10,0),point(10,3601),point(10,20,2),point(101,10)])
      expect(summarizeCpuIntervals([point(50,10),p])).toBeNull();
    expect(summarizeCpuIntervals([point(null,null)])).toBeNull();
  });
});

it('combines complete interval-weighted rollups without using bucket means',()=>{
 const base={cpu_pct:45,mem_available_kb:null,temp_c:null,rx_bytes_delta:null,tx_bytes_delta:null,elapsed_s:null};
 const a={...base,sample_count:2,cpu_count:2,cpu_window_s:40,cpu_interval_avg:67.5};
 const b={...base,cpu_pct:10,sample_count:1,cpu_count:1,cpu_window_s:20,cpu_interval_avg:10};
 expect(summarizeCpuIntervals([a,b])).toEqual({avg:2900/60,duration:60});
 expect(summarizeCpuIntervals([a,{...b,cpu_window_s:null}])).toBeNull();
});


it('routes incident investigations to retained evidence without inventing a cause or future readings',()=>{
 const now=Date.parse('2026-11-29T12:00:00Z'),event='2026-11-29T11:50:00Z';
 expect(incidentEvidence('oom:boot',event,now)).toEqual({page:'Memory',section:'Available memory',range:{from:'2026-11-29T10:20:00.000Z',to:'2026-11-29T12:00:00.000Z',live:false,hours:0}});
 expect(incidentEvidence('reachability:dns',event,now)?.page).toBe('Internet & ISP');
 expect(incidentEvidence('opaque-threshold-id',event,now)?.page).toBe('Logs');
 expect(incidentEvidence('offline','bad date',now)).toBeNull();
 expect(incidentEvidence('offline','2026-11-30T00:00:00Z',now)).toBeNull();
});

it('never substitutes receipt time for the effective observation and detects previous boots',()=>{
 const now=Date.parse('2026-11-30T10:00:00Z');
 const router={id:'d',name:'router',model:null,last_seen_at:new Date(now).toISOString(),last_boot_id:'boot-current',revoked_at:null,config:{}};
 const base:Sample={boot_id:'boot-current',received_at:new Date(now).toISOString(),cpu_pct:50,mem_available_kb:null,temp_c:null,rx_bytes_delta:null,tx_bytes_delta:null,elapsed_s:10};
 expect(observationStamp(base)).toBeNull();
 expect(observationStale(router,base,120000,now)).toBe(true);
 const delayed={...base,effective_at:new Date(now-300000).toISOString()};
 expect(observationStamp(delayed)).toBe(delayed.effective_at);
 expect(observationStale(router,delayed,120000,now)).toBe(true);
 const fresh={...base,effective_at:new Date(now-10000).toISOString()};
 expect(observationStale(router,fresh,120000,now)).toBe(false);
 expect(observationStale({...router,last_boot_id:'boot-next'},fresh,120000,now)).toBe(true);
 expect(observationStale(router,{...base,effective_at:new Date(now+360000).toISOString()},120000,now)).toBe(true);
});
