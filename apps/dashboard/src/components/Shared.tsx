import { lazy, Suspense, useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { Download } from 'lucide-react';
import { useMonitor } from '../lib/data';
import {
  bucketCadenceLabel,
  bytes,
  date,
  download,
  fmt,
  formatMbps,
  mib,
  num,
  object,
  rate,
  relativeAge,
  rows,
  sentenceCase,
  sumWindowTraffic,
  summarizeGauge,
  summarizeCpuIntervals,
  trafficDelta,
  observedTrafficDelta,
  observationStamp,
  type Row,
  type Sample,
} from '../lib/model';
import { Button, Card, Empty } from './ui/primitives';
import { ActionButton } from './Actions';
import type { ChartMode, CompareData } from './Chart';

const Chart = lazy(() => import('./Chart'));
const VolumeChart = lazy(() => import('./ChartBars'));
const NO_SAMPLES:Sample[]=[];

export function Export({ data, name = 'observations', loadData }: { data: unknown[]; name?: string; loadData?: (signal:AbortSignal)=>Promise<Row[]> }) {
  const prepare=async(signal:AbortSignal,type:'csv'|'json')=>{
    const records=loadData?await loadData(signal):data as Row[];
    signal.throwIfAborted();download(records,name,type);
  };
  return (
    <div className="button-group">
      <ActionButton
        disabled={!data.length}
        aria-label={`Export CSV: ${name.replaceAll('-',' ')}`}
        pendingLabel="Preparing CSV…"
        successMessage="CSV file prepared and handed to your browser. Check its downloads; completion is not tracked."
        onAction={({signal}) => prepare(signal,'csv')}
      >
        <Download size={14} /> CSV
      </ActionButton>
      <ActionButton
        disabled={!data.length}
        aria-label={`Export JSON: ${name.replaceAll('-',' ')}`}
        pendingLabel="Preparing JSON…"
        successMessage="JSON file prepared and handed to your browser. Check its downloads; completion is not tracked."
        onAction={({signal}) => prepare(signal,'json')}
      >
        JSON
      </ActionButton>
    </div>
  );
}

function summarizeValues(values: (number | null)[]) {
  let min=Infinity,max=-Infinity,sum=0,count=0,latest:number|null=null;
  for(const v of values){if(typeof v!=='number'||!Number.isFinite(v))continue;min=Math.min(min,v);max=Math.max(max,v);sum+=v;count++;latest=v;}
  return count?{min,max,avg:sum/count,latest,count}:null;
}

export function HistoryChart({
  metric,
  title,
  unit = '%',
  description,
  height,
  allowMemoryToggle = false,
}: {
  metric: ChartMode | keyof Sample;
  title: string;
  unit?: string;
  description?: string;
  height?: number;
  allowMemoryToggle?: boolean;
}) {
  const { history, latest } = useMonitor();
  const [memMode, setMemMode] = useState<'mem_available_mib' | 'mem_used_pct'>('mem_available_mib');
  const memTotalKb = num(latest?.mem_total_kb);
  const hasMemoryTotal = memTotalKb !== null && memTotalKb > 0;

  const activeMetric: ChartMode | keyof Sample =
    allowMemoryToggle && hasMemoryTotal
      ? memMode
      : metric === 'mem_available_kb'
        ? 'mem_available_mib'
        : metric;

  const cpuIntervals = useMemo(()=>activeMetric==='cpu_pct' ? summarizeCpuIntervals(history) : null,[history,activeMetric]);
  const cadence = useMemo(()=>bucketCadenceLabel(history),[history]);
  const trafficTotals = useMemo(()=>activeMetric === 'network_mbps' || activeMetric === 'network_mib' ? sumWindowTraffic(history) : null,[history,activeMetric]);

  const summaryContent=useMemo(()=>{
  let summaryContent: ReactNode = null;
  if (history.length) {
    if (activeMetric === 'cpu_pct' || activeMetric === 'mem_available_mib' || activeMetric === 'mem_used_pct' || activeMetric === 'temp_c') {
      const gauge = activeMetric === 'cpu_pct' ? 'cpu_pct' : activeMetric === 'temp_c' ? 'temp_c' : 'mem_available_kb';
      const s = summarizeGauge(history,gauge);
      const used = activeMetric === 'mem_used_pct' && hasMemoryTotal;
      const transform = (value:number) => used ? ((memTotalKb! - value) / memTotalKb!) * 100 : activeMetric === 'mem_available_mib' ? value/1024 : value;
      const suffix = activeMetric === 'mem_available_mib' ? ' MiB' : activeMetric === 'temp_c' ? ' °C' : '%';
      if (s && (activeMetric !== 'mem_used_pct' || hasMemoryTotal)) {
        summaryContent = (
          <>
            <span>{s.extremaExact?'Min':'Reported min'} <strong>{fmt(transform(used?s.max:s.min),suffix)}</strong></span>
            <span>{s.observationCount!==null?'Sample avg':'Point avg'} <strong>{fmt(transform(s.avg),suffix)}</strong></span>
            {cpuIntervals && <span>Interval-weighted avg <strong>{fmt(cpuIntervals.avg,'%')}</strong></span>}
            <span>{s.extremaExact?'Max':'Reported max'} <strong>{fmt(transform(used?s.min:s.max),suffix)}</strong></span>
            <span>Latest valid point <strong>{fmt(transform(s.latest),suffix)}</strong></span>
            {s.observationCount!==null && <span>{s.observationCount.toLocaleString()} valid samples</span>}
          </>
        );
      }
    } else if (activeMetric === 'network_mbps') {
      const rx = summarizeValues(history.map((d) => rate(trafficDelta(d, 'rx'), d.elapsed_s)));
      const tx = summarizeValues(history.map((d) => rate(trafficDelta(d, 'tx'), d.elapsed_s)));
      if (rx || tx) {
        summaryContent = (
          <>
            {rx && (
              <>
                <span>Interval mean ↓ <strong>{formatMbps(rx.avg)}</strong></span>
                <span>Peak ↓ <strong>{formatMbps(rx.max)}</strong></span>
                {rx.latest !== null && <span>Latest ↓ <strong>{formatMbps(rx.latest)}</strong></span>}
              </>
            )}
            {tx && (
              <>
                <span>Interval mean ↑ <strong>{formatMbps(tx.avg)}</strong></span>
                <span>Peak ↑ <strong>{formatMbps(tx.max)}</strong></span>
                {tx.latest !== null && <span>Latest ↑ <strong>{formatMbps(tx.latest)}</strong></span>}
              </>
            )}
            {trafficTotals && (
              <span>{trafficTotals.approximate ? 'Approximate window volume' : 'Window volume'} <strong>{bytes(trafficTotals.total)}</strong>{(trafficTotals.total === null || trafficTotals.partial) && ' (incomplete observed data)'}</span>
            )}
          </>
        );
      }
    } else if (activeMetric === 'network_mib' && trafficTotals) {
      summaryContent = (
        <>
          <span>{trafficTotals.approximate ? 'Approx. downloaded (↓)' : 'Downloaded (↓)'} <strong>{bytes(trafficTotals.rx)}</strong></span>
          <span>{trafficTotals.approximate ? 'Approx. uploaded (↑)' : 'Uploaded (↑)'} <strong>{bytes(trafficTotals.tx)}</strong></span>
          <span>{trafficTotals.approximate ? 'Approximate combined total' : 'Combined total'} <strong>{bytes(trafficTotals.total)}</strong>{(trafficTotals.total === null || trafficTotals.partial) && ' (incomplete observed data)'}</span>
          {cadence && <span>Resolution <strong>{cadence}</strong></span>}
        </>
      );
    }
  }

  return summaryContent;
  },[history,activeMetric,memTotalKb,trafficTotals,cadence,cpuIntervals]);

  const hasValues = useMemo(()=>history.some(d => {
    if (activeMetric === 'network_mbps') return rate(trafficDelta(d,'rx'),d.elapsed_s)!==null || rate(trafficDelta(d,'tx'),d.elapsed_s)!==null;
    if (activeMetric === 'network_mib') return observedTrafficDelta(d,'rx')!==null || observedTrafficDelta(d,'tx')!==null;
    if (activeMetric === 'mem_used_pct') return hasMemoryTotal && num(d.mem_available_kb)!==null;
    if (activeMetric === 'mem_available_mib') return num(d.mem_available_kb)!==null;
    if (activeMetric==='rx_mbps') return rate(trafficDelta(d,'rx'),d.elapsed_s)!==null;
    return num(d[activeMetric as keyof Sample])!==null;
  }),[history,activeMetric]);
  const controls = (
    <div className="chart-actions">
      {allowMemoryToggle && hasMemoryTotal ? (
        <div className="segmented compact-seg" role="group" aria-label="Memory unit">
          <button type="button" aria-pressed={memMode === 'mem_available_mib'} onClick={() => setMemMode('mem_available_mib')}>
            Avail MiB
          </button>
          <button type="button" aria-pressed={memMode === 'mem_used_pct'} onClick={() => setMemMode('mem_used_pct')}>
            Used %
          </button>
        </div>
      ) : null}
      <Export data={history} name={title.toLowerCase().replaceAll(/\s+/g, '-')} />
    </div>
  );

  const defaultDesc =
    activeMetric === 'network_mbps'
      ? 'Transfer speed in Mbps. The interval mean gives each reported interval equal weight. Peak is the highest reported interval rate.'
      : activeMetric === 'network_mib'
        ? 'Bytes transferred in each interval bucket. Bars show volume consumed, not speed.'
        : 'Observed history. Use the range slider to zoom; gaps mark missing intervals.';

  const Renderer = activeMetric === 'network_mib' || activeMetric === 'daily_traffic' ? VolumeChart : Chart;
  return (
    <Card title={title} description={description || defaultDesc} action={controls}>
      {summaryContent && (
        <div className="chart-summary" aria-label="Window summary">
          {summaryContent}
        </div>
      )}
      {summaryContent && ['cpu_pct','mem_available_mib','mem_used_pct','temp_c'].includes(activeMetric) && <p className="small muted">Sample average weights valid observations equally, not time. Point average is used if observation counts are unavailable. Latest valid point excludes missing readings and may be a bucket average; rollup summaries describe returned buckets.{activeMetric==='mem_used_pct'?' Used percentage estimates use the displayed total RAM.':''}</p>}
      {cpuIntervals && <p className="small muted">Interval-weighted CPU average uses reported CPU durations, not network intervals. Summed duration is {fmt(cpuIntervals.duration,' s',1)}; gaps and overlaps are not resolved, and intervals may cross the selected range boundary.</p>}
      {hasValues ? (
        <Suspense fallback={<div className="loading" role="status">Loading chart…</div>}>
          <Renderer
            data={history}
            metric={activeMetric}
            label={title}
            unit={unit}
            memTotalKb={memTotalKb}
            height={height}
          />
        </Suspense>
      ) : (
        <Empty title={history.length?"No valid measurements in this window":"No history in this window"}>{history.length?"Observations exist, but this metric is unavailable for the selected interval.":"Try a wider time range, or check that the agent is sending observations."}</Empty>
      )}
    </Card>
  );
}

export function DailyTrafficChart({ rows: dailyRows, billingTimezone, imported=false, fromDay, throughDay }: { rows: Row[]; billingTimezone: string; imported?:boolean; fromDay?:string; throughDay?:string }) {
  return (
    <Suspense fallback={<div className="loading" role="status">Loading chart…</div>}>
      <VolumeChart data={NO_SAMPLES} dailyRows={dailyRows} dailyFrom={fromDay} dailyThrough={throughDay} billingTimezone={billingTimezone} metric="daily_traffic" label={imported?"Imported UTC daily consumption":"Daily internet consumption"} height={220} group={imported?"imported-daily":"daily"} />
    </Suspense>
  );
}

export function ComparisonChart({ compare, title }: { compare: CompareData; title: string }) {
  return (
    <Suspense fallback={<div className="loading" role="status">Loading comparison chart…</div>}>
      <Chart data={compare.baseline} metric={compare.metric} label={title} compare={compare} height={260} />
    </Suspense>
  );
}

export function Stat({
  label,
  value,
  sub,
  accent,
  tone = 'default',
}: {
  label: string;
  value: ReactNode;
  sub?: ReactNode;
  accent?: boolean;
  tone?: 'default' | 'accent' | 'good' | 'warn' | 'bad';
}) {
  const effectiveTone = accent && tone === 'default' ? 'accent' : tone;
  return (
    <div className={`stat ${effectiveTone !== 'default' ? effectiveTone : ''}`}>
      <span className="eyebrow">{label}</span>
      <strong>{value}</strong>
      <span className="muted small">{sub || 'Unsupported values appear as —'}</span>
    </div>
  );
}

export function Fields({ value }: { value: unknown }) {
  if (Array.isArray(value)) {
    const data = rows(value);
    if (!data.length) return <Empty title="No entries reported" />;
    const keys = Array.from(new Set(data.flatMap(Object.keys)));
    return (
      <DataTable
        data={data}
        columns={keys.map((key) => ({
          key,
          label: sentenceCase(key),
          render: (v: unknown) =>
            v && typeof v === 'object' ? (
              <details>
                <summary>View details</summary>
                <Fields value={v} />
              </details>
            ) : v == null ? (
              '—'
            ) : (
              String(v)
            ),
        }))}
      />
    );
  }
  const entries = Object.entries(object(value));
  return entries.length ? (
    <dl className="fields">
      {entries.map(([k, v]) => (
        <div key={k}>
          <dt>{sentenceCase(k)}</dt>
          <dd>
            {v && typeof v === 'object' ? (
              <details open={Array.isArray(v) ? v.length < 5 : Object.keys(object(v)).length <= 8}>
                <summary>{Array.isArray(v) ? `${v.length} entries` : 'View details'}</summary>
                <Fields value={v} />
              </details>
            ) : typeof v === 'number' ? (
              fmt(v, '', 3)
            ) : v === null ? (
              'Unknown'
            ) : (
              String(v)
            )}
          </dd>
        </div>
      ))}
    </dl>
  ) : (
    <Empty title="Not reported">This capability may be unavailable or its collection may be disabled on this router.</Empty>
  );
}

export function DetailCard({ title, keys, note }: { title: string; keys: string[]; note?: string }) {
  const { latest } = useMonitor();
  const detail = object(latest?.detail);
  const value = keys.map((k) => k.split('.').reduce<unknown>((v, part) => object(v)[part], detail)).find((v) => v !== undefined);
  return (
    <Card title={title} description={note}>
      <Fields value={value} />
    </Card>
  );
}

export function DataTable({
  data,
  columns,
  mobileCards = false,
  pageSize,
  tableLabel,
}: {
  data: Row[];
  tableLabel?:string;
  pageSize?:number;
  mobileCards?: boolean;
  columns: { key: string; label: string; render?: (value: unknown, row: Row) => ReactNode }[];
}) {
  const wrapper=useRef<HTMLDivElement>(null);
  const [scrollable,setScrollable]=useState(false);
  const [inferredName,setRegionName]=useState('Observations');
  const regionName=tableLabel??inferredName;
  const [page,setPage]=useState(0);
  const size=pageSize&&pageSize>0?pageSize:Math.max(1,data.length);
  const pageCount=Math.max(1,Math.ceil(data.length/size));
  const currentPage=Math.min(page,pageCount-1);
  const start=currentPage*size;
  const visibleRows=pageSize?data.slice(start,start+size):data;
  useEffect(()=>{if(page!==currentPage)setPage(currentPage);},[page,currentPage]);
  useEffect(()=>{
    const node=wrapper.current;if(!node)return;
    const update=()=>{setScrollable(node.scrollWidth>node.clientWidth+1);setRegionName(node.closest('section')?.querySelector('h2')?.textContent||'Observations');};
    update();
    const observer=typeof ResizeObserver==='undefined'?null:new ResizeObserver(update);
    observer?.observe(node);if(node.firstElementChild)observer?.observe(node.firstElementChild);
    return ()=>observer?.disconnect();
  },[mobileCards]);
  const seen = new Map<string,number>();
  const keyFor=(row:Row,index:number)=>{const base=String(row.id??row.client_id??row.pid??(row.day!=null?JSON.stringify([row.day,row.interface_name,row.role]):row.bucket!=null?JSON.stringify([row.bucket,row.boot_id,row.seq]):row.name??index));const n=seen.get(base)??0;seen.set(base,n+1);return JSON.stringify([base,n]);};
  return (
    <>
    <div className={`table-wrap${mobileCards?' mobile-card-table':''}`} ref={wrapper} tabIndex={scrollable?0:undefined} role={scrollable?"region":undefined} aria-label={scrollable?regionName+" table, scroll horizontally for more columns":undefined}>
      <table role="table" aria-label={regionName}>
        <thead role="rowgroup">
          <tr role="row">
            {columns.map((c) => (
              <th key={c.key} scope="col" role="columnheader">
                {c.label}
              </th>
            ))}
          </tr>
        </thead>
        <tbody role="rowgroup">
          {visibleRows.map((row, i) => (
            <tr role="row" key={keyFor(row,i)}>
              {columns.map((c) => (
                <td key={c.key} role="cell" data-label={c.label}><div className="cell-value">
                  {c.render
                    ? c.render(row[c.key], row)
                    : row[c.key] == null
                      ? '—'
                      : typeof row[c.key] === 'object'
                        ? JSON.stringify(row[c.key])
                        : String(row[c.key])}
                </div></td>
              ))}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
    {pageCount>1&&<div className="pagination local-pagination" role="group" aria-label={regionName+' table pages'}>
      <span className="small muted" aria-live="polite">Rows {start+1}–{Math.min(start+size,data.length)} of {data.length}</span>
      <Button className="sm" disabled={currentPage===0} onClick={()=>setPage(currentPage-1)} aria-label={'Previous page: '+regionName}>Previous</Button>
      <Button className="sm" disabled={currentPage>=pageCount-1} onClick={()=>setPage(currentPage+1)} aria-label={'Next page: '+regionName}>Next</Button>
    </div>}
    </>
  );
}

export function Interfaces({ wanOnly = false }: { wanOnly?: boolean }) {
  const { latest, range } = useMonitor();
  const allRows = rows(latest?.interfaces);
  const filtered = wanOnly ? allRows.filter((i) => i.role === 'wan' || i.role === 'usbwan') : allRows;
  const data = [...filtered].sort((a, b) => {
    const rank = (role: unknown) => (role === 'wan' ? 0 : role === 'usbwan' ? 1 : role === 'lan' ? 2 : 3);
    return rank(a.role) - rank(b.role);
  });

  return (
    <Card
      title={wanOnly ? 'WAN uplink interfaces' : 'Network interfaces'}
      description={
        wanOnly
          ? 'Designated internet uplinks only. Session byte counters reflect kernel totals since boot or interface reset.'
          : 'WAN uplinks drive Internet speed and consumption totals. LAN is tracked separately; session counters reflect totals since boot or reset.'
      }
    >
      {data.length ? (
        <DataTable
          data={data}
          columns={[
            { key: 'name', label: 'Interface', render: (v) => <code>{String(v ?? '—')}</code> },
            {
              key: 'role',
              label: 'Role',
              render: (v) => {
                const r = String(v ?? 'other');
                const label = r === 'wan' ? 'Ethernet WAN' : r === 'usbwan' ? 'USB WAN' : r === 'lan' ? 'LAN (excluded)' : r;
                return <span className={`badge ${r === 'wan' || r === 'usbwan' ? 'good' : ''}`}>{label}</span>;
              },
            },
            {
              key: 'rx_delta',
              label: 'Rx speed',
              render: (v, row) => <span className="mono" style={{ whiteSpace: 'nowrap' }}>{formatMbps(rate(v, row.elapsed_s))}</span>,
            },
            {
              key: 'tx_delta',
              label: 'Tx speed',
              render: (v, row) => <span className="mono" style={{ whiteSpace: 'nowrap' }}>{formatMbps(rate(v, row.elapsed_s))}</span>,
            },
            {
              key: 'rx_bytes',
              label: 'Session Rx (boot)',
              render: (v) => <span className="mono" style={{ whiteSpace: 'nowrap' }}>{bytes(v)}</span>,
            },
            {
              key: 'tx_bytes',
              label: 'Session Tx (boot)',
              render: (v) => <span className="mono" style={{ whiteSpace: 'nowrap' }}>{bytes(v)}</span>,
            },
            {
              key: 'reset',
              label: 'Counter state',
              render: (v) => <span className={`badge ${v ? 'warn' : ''}`}>{v ? 'Reset' : 'Continuous'}</span>,
            },
          ]}
        />
      ) : wanOnly && allRows.length > 0 ? (
        <Empty title="No WAN uplink counters reported">This observation contains counters for other interfaces.</Empty>
      ) : (
        <Empty title="No interface counters reported">
          {range.live
            ? 'Data will appear after this router sends its first observation.'
            : 'No per-interface breakdown was stored for this historical observation.'}
        </Empty>
      )}
    </Card>
  );
}

export function ObservationTime() {
  const { latest, zone, range } = useMonitor();
  const stamp=observationStamp(latest);
  const age=relativeAge(stamp);
  const estimated=Boolean(stamp&&Date.parse(stamp)!==Date.parse(latest?.observed_at??""));
  const receipt=latest?.received_at;
  const label=range.live?'Last observation':'Historical snapshot';
  return (
    <span className="obs-time">
      {estimated&&<span className="badge warn" title="Effective time was estimated from the boot uptime origin, not a verified router wall clock.">Est. clock</span>}
      <span className="muted small observation-full">
        {label} {stamp?date(stamp,zone,true):'time unavailable'}
        {stamp&&age!=='—'&&range.live?` (${age})`:''}
        {!stamp&&receipt?` · received ${date(receipt,zone,true)}`:''}
      </span>
      <span className="muted small observation-compact" title={stamp?date(stamp,zone,true):receipt?`Receipt only: ${date(receipt,zone,true)}`:'Observation time unavailable'}>{label} {stamp?(range.live?age:date(stamp,zone,true)):'time unavailable'}</span>
    </span>
  );
}

export function CollectorLag({ uptimeKey, label }: { uptimeKey: string; label: string }) {
  const { latest } = useMonitor();
  const detail = object(latest?.detail);
  const collectorUptime = num(detail[uptimeKey]);
  const sampleUptime = num(latest?.uptime_s);
  if (collectorUptime === null || sampleUptime === null) return null;
  const lagS = Math.max(0, Math.round(sampleUptime - collectorUptime));
  return (
    <span className="badge" title={`${label} collector ran ${lagS}s before the latest core sample`}>
      {lagS <= 5 ? 'Fresh snapshot' : `Sampled ${lagS}s earlier`}
    </span>
  );
}

export function ProgressBar({
  percent,
  label,
  tone,
  valueLabel,
}: {
  percent: number | null;
  label?: string;
  tone?: 'good' | 'warn' | 'bad' | 'accent';
  valueLabel?: string;
}) {
  if (percent === null || !Number.isFinite(percent)) return <span className="muted">—</span>;
  const clamped = Math.max(0, Math.min(100, percent));
  const resolved = tone || (clamped >= 90 ? 'bad' : clamped >= 75 ? 'warn' : 'accent');
  return (
    <div className={`meter ${resolved}`} aria-label={label}>
      <div className="meter-track">
        <div className="meter-fill" style={{ width: clamped > 0 ? `max(3px, ${clamped}%)` : '0%' }} />
      </div>
      <span>{valueLabel ?? fmt(clamped, '%')}</span>
    </div>
  );
}

export function MemorySummaryStrip({ sample }: { sample: Sample | null }) {
  const total = num(sample?.mem_total_kb);
  const avail = num(sample?.mem_available_kb);
  if (!total || avail === null) return null;
  const usedPct = Math.max(0, Math.min(100, ((total - avail) / total) * 100));
  return (
    <div className="mem-bar-wrap">
      <div className="mem-bar-head">
        <span className="small muted">
          Used <strong>{mib(total - avail)}</strong> ({fmt(usedPct, '%')})
        </span>
        <span className="small muted">
          Available <strong>{mib(avail)}</strong> of {mib(total)}
        </span>
      </div>
      <div className="mem-bar-track" role="img" aria-label={`Memory usage ${fmt(usedPct, '%')}`}>
        <div
          className={`mem-bar-used ${usedPct >= 90 ? 'bad' : usedPct >= 80 ? 'warn' : ''}`}
          style={{ width: `${usedPct}%` }}
        />
      </div>
    </div>
  );
}
