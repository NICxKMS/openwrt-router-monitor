import { useMemo, useState } from 'react';
import { Info } from 'lucide-react';
import { useMonitor, useQuery } from '../lib/data';
import { db } from '../lib/client';
import { useBillingSummary } from '../lib/billing';
import {
  bytes,
  dailyCalendarDays,
  dailyUsageSummary,
  probeState,
  capabilityLabel,
  date,
  fmt,
  formatMbps,
  memoryCategories,
  mib,
  num,
  object,
  rate,
  summaryRefreshBucket,
  rows,
  serviceCheckLabel,
  sumTrafficBytes,
  sumWindowTraffic,
  timeRangeKey,
  vmstatLabel,
  wifiBand,
  type Row,
} from '../lib/model';
import { Card, Empty, Notice, QueryState } from '../components/ui/primitives';
import {
  CollectorLag,
  DailyTrafficChart,
  Export,
  DataTable,
  DetailCard,
  HistoryChart,
  Interfaces,
  MemorySummaryStrip,
  ProgressBar,
  Stat,
} from '../components/Shared';
import { CpuBreakdown, MemoryBreakdown } from '../components/SystemDetail';
import { ProcessGroups } from '../components/ProcessGroups';
import { DiagnosticDisclosure, LocalSearch, SectionHeading, sectionHref } from '../components/Workspace';

function cpuTone(v: number | null): 'accent' | 'warn' | 'bad' {
  if (v === null) return 'accent';
  if (v >= 90) return 'bad';
  if (v >= 75) return 'warn';
  return 'accent';
}

function memTone(pct: number | null): 'default' | 'warn' | 'bad' {
  if (pct === null) return 'default';
  if (pct >= 92) return 'bad';
  if (pct >= 80) return 'warn';
  return 'default';
}

function tempTone(t: number | null): 'default' | 'warn' | 'bad' {
  if (t === null) return 'default';
  if (t >= 85) return 'bad';
  if (t >= 75) return 'warn';
  return 'default';
}

export function CPU() {
  const { latest } = useMonitor();
  const detail = object(latest?.detail);
  const thermal = rows(detail.thermal);
  const storage = object(detail.storage);
  const firewall = object(detail.firewall);
  const capabilities = object(detail.capabilities);
  const serviceChecks = object(detail.service_checks);
  const cpuPct = num(latest?.cpu_pct);
  const conntrackCount = num(firewall.conntrack_count);
  const conntrackMax = num(firewall.conntrack_max);
  const conntrackPct = conntrackCount !== null && conntrackMax && conntrackMax > 0 ? (conntrackCount / conntrackMax) * 100 : null;
  const maxThermal = thermal.reduce<number | null>((best, t) => {
    const val = num(t.temp_c);
    return val === null ? best : best === null ? val : Math.max(best, val);
  }, num(latest?.temp_c));

  return (
    <>
      <div className="stats">
        <Stat label="Processor" value={fmt(cpuPct, '%')} sub={`1m Load: ${fmt(latest?.load1, '', 2)}`} tone={cpuTone(cpuPct)} />
        <Stat
          label="CPU cores"
          value={Object.keys(object(object(detail.cpu).cores)).length || '—'}
          sub="Reported core readings"
        />
        <Stat label="Hottest sensor" value={fmt(maxThermal, ' °C')} sub={thermal.length?`${thermal.length} reported zones`:maxThermal!==null?'Primary sensor':'Not reported'} tone={tempTone(maxThermal)} />
        <Stat
          label="Conntrack table"
          value={conntrackPct !== null ? fmt(conntrackPct, '%') : '—'}
          sub={conntrackCount !== null && conntrackMax ? `${conntrackCount.toLocaleString()} / ${conntrackMax.toLocaleString()}` : 'Not reported'}
        />
      </div>

      <HistoryChart metric="cpu_pct" title="Processor utilization" />

      <SectionHeading title="Core activity & scheduling" description="Inspect processor balance, interrupts and task activity."/>
      <PerCore />
      <CpuBreakdown detail={detail} />
      <a className="diagnostic-crosslink" href={sectionHref('Memory',Object.keys(object(detail.process_accounting)).length?'Service and process memory':'Top processes (RSS)')}>Looking for RAM-heavy processes? <strong>Open Memory →</strong></a>
      <SectionHeading title="Hardware & system health" description="Temperature, storage, connection tracking and capabilities."/>

      <div className="two-col">
        <Card
          title="Thermal zones"
          description="Measured sensor temperatures across SoC and radio thermal zones."
          action={<CollectorLag uptimeKey="detail_uptime_s" label="Thermal" />}
        >
          {thermal.length ? (
            <div className="tile-list">
              {thermal.map((z, idx) => {
                const temp = num(z.temp_c);
                return (
                  <div className="tile-row" key={String(z.name || idx)}>
                    <div className="tile-row-top">
                      <code>{String(z.name || `zone_${idx}`)}</code>
                      <span className={`badge ${temp !== null && temp >= 85 ? 'bad' : temp !== null && temp >= 75 ? 'warn' : ''}`}>
                        {fmt(temp, ' °C')}
                      </span>
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            <Empty title="No thermal zones reported" />
          )}
        </Card>

        <Card
          title="Filesystem capacity"
          description="Flash overlay and RAM tmpfs mount utilization."
          action={<CollectorLag uptimeKey="detail_uptime_s" label="Storage" />}
        >
          {Object.keys(storage).length ? (
            <div className="tile-list">
              {Object.entries(storage).map(([mount, raw]) => {
                const fs = object(raw);
                const total = num(fs.total_kb);
                const used = num(fs.used_kb);
                const avail = num(fs.available_kb);
                const pct = total && used !== null ? (used / total) * 100 : null;
                return (
                  <div className="tile-row" key={mount}>
                    <div className="tile-row-top">
                      <strong>/{mount}</strong>
                      <span className="small muted mono">
                        {used !== null ? mib(used) : '—'} used · {avail !== null ? mib(avail) : '—'} free of {total !== null ? mib(total) : '—'}
                      </span>
                    </div>
                    <ProgressBar percent={pct} label={`/${mount} usage`} />
                  </div>
                );
              })}
            </div>
          ) : (
            <Empty title="No filesystem counters reported" />
          )}
        </Card>
      </div>

      <div className="two-col">
        <Card
          title="Firewall & connection tracking"
          description="Netfilter conntrack table utilization and configured flow offloading flags."
          action={<CollectorLag uptimeKey="detail_uptime_s" label="Firewall" />}
        >
          {Object.keys(firewall).length ? (
            <div className="stack">
              <div>
                <div className="tile-row-top" style={{ marginBottom: 8 }}>
                  <span className="small muted">Active conntrack entries</span>
                  <span className="mono small">
                    {conntrackCount !== null ? conntrackCount.toLocaleString() : '—'} /{' '}
                    {conntrackMax !== null ? conntrackMax.toLocaleString() : '—'}
                  </span>
                </div>
                <ProgressBar percent={conntrackPct} label="Conntrack table utilization" />
              </div>
              <div className="service-grid">
                {(
                  [
                    ['flow_offloading', 'Software offload'],
                    ['flow_offloading_hw', 'Hardware offload'],
                  ] as const
                ).map(([flagKey, flagLabel]) => {
                  const val = firewall[flagKey];
                  const label = val === true ? 'Enabled' : val === false ? 'Disabled' : 'Unknown';
                  return (
                    <div className="service-tile" key={flagKey}>
                      <span>{flagLabel}</span>
                      <span className={`badge ${val === true ? 'good' : ''}`}>{label}</span>
                    </div>
                  );
                })}
                {typeof serviceChecks.firewall === 'string' && (
                  <div className="service-tile">
                    <span>fw4 table check</span>
                    <span className="badge info">{serviceCheckLabel(serviceChecks.firewall)}</span>
                  </div>
                )}
              </div>
              <p className="small muted">
                Configured flow-offload flags reflect UCI policy; they do not guarantee every flow is hardware-accelerated.
              </p>
            </div>
          ) : (
            <Empty title="Firewall telemetry not reported" />
          )}
        </Card>

        <Card title="Collector capabilities" description="Explicit feature availability reported by this router agent.">
          {Object.keys(capabilities).length ? (
            <div className="tile-list">
              {Object.entries(capabilities).map(([key, val]) => {
                const text = String(val ?? 'unknown');
                const ok = text === 'available';
                return (
                  <div className="tile-row" key={key}>
                    <div className="tile-row-top">
                      <strong>{capabilityLabel(key)}</strong>
                      <span className={`badge ${ok ? 'good' : ''}`}>{ok ? 'Available' : 'Unavailable / Disabled'}</span>
                    </div>
                    {!ok && <span className="small muted">{text}</span>}
                  </div>
                );
              })}
            </div>
          ) : (
            <Empty title="No capability manifest reported" />
          )}
        </Card>
      </div>
    </>
  );
}

export function Memory() {
  const { latest } = useMonitor();
  const detail = object(latest?.detail);
  const memDetail = object(detail.memory);
  const vmstat = object(memDetail.vmstat);
  const psi = object(memDetail.psi);
  const totalKb = num(latest?.mem_total_kb);
  const availKb = num(latest?.mem_available_kb);
  const usedPct = totalKb && availKb !== null ? ((totalKb - availKb) / totalKb) * 100 : null;
  const memInfo = object(detail.meminfo);
  const cachedKb = num(memInfo.cached_kb) ?? num(latest?.cached_kb);
  const sreclaimKb = num(memInfo.sreclaimable_kb) ?? num(latest?.sreclaimable_kb);
  const reclaimableTotal =
    cachedKb !== null && sreclaimKb !== null ? (cachedKb + sreclaimKb) * 1024 : null;
  const oomKills = num(vmstat.oom_kill);

  const categories = memoryCategories(latest);

  return (
    <>
      <div className="stats">
        <Stat label="Total RAM" value={mib(totalKb)} sub="Kernel usable RAM" />
        <Stat label="Memory in use" value={fmt(usedPct, '%')} sub={totalKb && availKb !== null ? mib(totalKb - availKb) : 'Unavailable'} tone={memTone(usedPct)} />
        <Stat label="Available RAM" value={mib(availKb)} sub="Includes memory kernel can reclaim" />
        <Stat
          label="OOM kills since boot"
          value={oomKills !== null ? fmt(oomKills,'',0) : '—'}
          sub={oomKills===null?'Counter not reported':oomKills>0?'Historical memory exhaustion events':'No kills reported in this boot'}
          tone={oomKills !== null && oomKills > 0 ? 'bad' : 'default'}
        />
      </div>

      <MemorySummaryStrip sample={latest} />
      <div className="memory-explanation"><Info size={17} aria-hidden="true"/><div><strong>Available memory is the useful headroom.</strong><p>Linux uses spare RAM for caches. High used memory alone does not prove memory pressure.{reclaimableTotal!==null?` Reported cache plus reclaimable slab: ${bytes(reclaimableTotal)} (overlapping counters, not guaranteed reclaimable headroom).`:''} OOM kills are cumulative since boot, not necessarily new incidents.</p></div></div>

      <HistoryChart metric="mem_available_mib" title="Available memory" unit=" MiB" allowMemoryToggle />

      <SectionHeading title="What is using RAM?" description="Inspect services first; expand individual groups for their subprocesses and dependency relationships."/>
      <Processes />

      <SectionHeading title="Memory accounting" description="Where Linux-managed RAM is allocated, and evidence of pressure."/>
      <MemoryBreakdown memory={memDetail} />

      <DiagnosticDisclosure title="Kernel counters and pressure details" description="Overlapping memory counters, PSI, VM events and optional allocation snapshots.">
      <div className="two-col">
        <Card
          title="Kernel memory categories"
          description="Cache includes shared memory and tmpfs. Total slab includes reclaimable and unreclaimable parts; do not sum rows."
        >
          <DataTable
            data={categories}
            columns={[
              { key: 'name', label: 'Category' },
              { key: 'bytes', label: 'Memory', render: bytes },
              {
                key: 'pct',
                label: 'Share of RAM',
                render: (_v, row) => {
                  const b = num(row.bytes);
                  const pct = totalKb && b !== null ? (b / (totalKb * 1024)) * 100 : null;
                  return <ProgressBar percent={pct} label={`${String(row.name)} share`} />;
                },
              },
            ]}
          />
        </Card>

        <Card
          title="Memory pressure & VM counters"
          description="Pressure-stall counters and virtual-memory totals sampled at detail cadence."
          action={<CollectorLag uptimeKey="detail_uptime_s" label="Memory detail" />}
        >
          {Object.keys(vmstat).length || Object.keys(psi).length ? (
            <div className="stack">
              {Object.keys(vmstat).length > 0 && (
                <div>
                  <h3 style={{ marginBottom: 10 }}>Cumulative kernel VM counters</h3>
                  <div className="kv-grid">
                    {Object.entries(vmstat).map(([k, v]) => (
                      <div className="kv-box" key={k}>
                        <span>{vmstatLabel(k)}</span>
                        <strong style={k === 'oom_kill' && Number(v) > 0 ? { color: 'var(--red)' } : undefined}>
                          {num(v) !== null ? Number(v).toLocaleString() : String(v)}
                        </strong>
                        <code className="small muted">{k}</code>
                      </div>
                    ))}
                  </div>
                </div>
              )}
              {Object.keys(psi).length > 0 ? (
                <div>
                  <h3 style={{ marginBottom: 10 }}>Linux PSI (Pressure Stall Information)</h3>
                  <DataTable
                    data={Object.entries(psi).flatMap(([resource, raw]) =>
                      Object.entries(object(raw)).map(([scope, stats]) => ({
                        resource: `${resource.toUpperCase()} (${scope})`,
                        avg10: num(object(stats).avg10),
                        avg60: num(object(stats).avg60),
                        avg300: num(object(stats).avg300),
                        total: object(stats).total,
                      })),
                    )}
                    columns={[
                      { key: 'resource', label: 'Resource' },
                      { key: 'avg10', label: '10s avg', render: (v) => fmt(v, '%', 2) },
                      { key: 'avg60', label: '60s avg', render: (v) => fmt(v, '%', 2) },
                      { key: 'avg300', label: '300s avg', render: (v) => fmt(v, '%', 2) },
                    ]}
                  />
                </div>
              ) : (
                <p className="small muted">PSI (/proc/pressure) is not exposed by this kernel.</p>
              )}
            </div>
          ) : (
            <Empty title="Not reported">VM and PSI counters may be waiting for the next detail interval or disabled.</Empty>
          )}
        </Card>
      </div>

      {(detail.slab !== undefined || detail.vmalloc !== undefined) && (
        <DetailCard
          title="Slab and virtual allocations"
          keys={['slab', 'vmalloc']}
          note="Sparse optional diagnostics. Counters can overlap; do not sum unrelated kernel views."
        />
      )}
      </DiagnosticDisclosure>
    </>
  );
}

async function readDailyTraffic(deviceId: string, fromDay: string, throughDay: string, signal:AbortSignal) {
  const pageSize=1000,daily:Row[]=[];
  // Bound calendar windows independently of the exact instant range.
  const dayMs=86400000;
  const first=Date.parse(fromDay+'T00:00:00Z');
  for(let end=Date.parse(throughDay+'T00:00:00Z');end>=first;){
    const start=Math.max(first,end-199*dayMs);
    for(let offset=0;;offset+=pageSize){
      signal.throwIfAborted();
      const request=db!.rpc('billing_daily',{p_device_id:deviceId,p_from:new Date(start).toISOString().slice(0,10),p_through:new Date(end).toISOString().slice(0,10)})
        .order('day',{ascending:false}).order('interface_name').order('role').range(offset,offset+pageSize-1);
      const {data,error}=await (typeof request.abortSignal==='function'?request.abortSignal(signal):request);
      signal.throwIfAborted();
      if(error)return {data:null,error};
      daily.push(...data);
      if(data.length<pageSize)break;
    }
    end=start-dayMs;
  }
  return {data:daily,error:null};
}

export function Network() {
  const { device, range, latest, history, refreshAt } = useMonitor();
  const [dailyView,setDailyView]=useState<'days'|'interfaces'>('days');
  const [dailyScope,setDailyScope]=useState(()=>!range.live&&location.hash==='#Network/Daily%20internet%20usage'?'selected':'30');
  const {query:cycleQuery,billing,currentBilling,currentTotals,previousTotals,cycleBytes,quotaPct,quotaEstimated,quotaGb,timezone:billingTimezone,cycleStartStr,cycleEndStr}=useBillingSummary();
  const dayFormatter=useMemo(()=>new Intl.DateTimeFormat('en-CA',{timeZone:billingTimezone,year:'numeric',month:'2-digit',day:'2-digit'}),[billingTimezone]);
  const localDay=(value:string|number)=> {
    const parts=dayFormatter.formatToParts(new Date(value));
    return ['year','month','day'].map(key=>parts.find(p=>p.type===key)?.value).join('-');
  };
  const asOfDay=localDay(refreshAt);
  const throughDay=dailyScope==='selected'?localDay(Date.parse(range.to)-1):asOfDay;
  // Calendar arithmetic on date labels, not 24-hour local instants (DST safe).
  const fromDay=dailyScope==='selected'?localDay(range.from):new Date(Date.parse(throughDay+'T00:00:00Z')-(Number(dailyScope)-1)*86400000).toISOString().slice(0,10);
  const summaryBucket=summaryRefreshBucket(refreshAt);
  const q = useQuery(
    (signal) => readDailyTraffic(device!.id, fromDay, throughDay,signal),
    [device?.id, dailyScope,billingTimezone,fromDay,throughDay],
    [dailyScope!=='selected'||range.live ? summaryBucket : 0],
  );

  const rxMbps = rate(latest?.rx_bytes_delta, latest?.elapsed_s);
  const txMbps = rate(latest?.tx_bytes_delta, latest?.elapsed_s);
  const windowTraffic = useMemo(()=>sumWindowTraffic(history),[history]);
  const interfaces = rows(latest?.interfaces);
  const uplinks = interfaces.filter((i) => i.role === 'wan' || i.role === 'usbwan');

  const dailyRows = useMemo(()=>[...((q.data||[]) as Row[])].sort((a,b)=>String(b.day).localeCompare(String(a.day))||String(a.interface_name).localeCompare(String(b.interface_name))||String(a.role).localeCompare(String(b.role))),[q.data]);
  const importedQuery=useQuery(async(signal)=>{
    const pageSize=500, result:Row[]=[];
    for(let offset=0;;offset+=pageSize){
      signal.throwIfAborted();
      const request=db!.from('bandwidth_history_days').select('day,interface_name,role,rx_bytes,tx_bytes,coverage_s,cutover_at')
        .eq('device_id',device!.id).order('day',{ascending:false}).order('interface_name').order('role').range(offset,offset+pageSize-1);
      const {data,error}=await (typeof request.abortSignal==='function'?request.abortSignal(signal):request);
      if(error)return {data:null,error};
      result.push(...(data||[]));
      if(!data||data.length<pageSize)return {data:result,error:null};
    }
  },[device?.id]);
  const importedRows=(importedQuery.data||[]) as Row[];
  const dailyTotals=useMemo(()=>dailyUsageSummary(dailyRows),[dailyRows]);
  const observedDays=new Set(dailyTotals.map(row=>String(row.day)));
  const observedTotal=sumTrafficBytes(dailyTotals.map(row=>({rx_bytes_delta:num(row.rx_bytes),tx_bytes_delta:num(row.tx_bytes)})));
  const highestDay=dailyTotals.reduce<Row|null>((best,row)=>num(row.total)!==null&&(!best||Number(row.total)>Number(best.total))?row:best,null);
  const missingDays=dailyCalendarDays(fromDay,throughDay).filter(day=>!observedDays.has(day)).length;
  const displayedDay=throughDay<asOfDay?throughDay:asOfDay;
  const displayedDayTraffic = sumTrafficBytes(dailyRows.filter((row) => row.day === displayedDay).map((row) => ({
    rx_bytes_delta: num(row.rx_bytes),
    tx_bytes_delta: num(row.tx_bytes),
  })));

  return (
    <>
      <div className="stats">
        <Stat label="Download speed (Rx)" value={formatMbps(rxMbps)} sub={uplinks.length ? uplinks.map((u) => String(u.name)).join(', ') : 'Designated WAN uplinks'} />
        <Stat label="Upload speed (Tx)" value={formatMbps(txMbps)} sub={latest?.elapsed_s ? `Over ${fmt(latest.elapsed_s, ' s', 1)} interval` : 'Designated WAN uplinks'} />
        <Stat
          label={windowTraffic?.partial ? "Observed partial window usage" : windowTraffic?.approximate ? "Approx. consumed in window" : "Consumed in window"}
          value={windowTraffic ? bytes(windowTraffic.total) : '—'}
          sub={windowTraffic ? `↓ ${bytes(windowTraffic.rx)} · ↑ ${bytes(windowTraffic.tx)}${windowTraffic.total === null || windowTraffic.partial ? ' · incomplete observed data' : ''}` : 'No WAN deltas in window'}
        />
        {quotaGb > 0 ? (
          <Stat
            label="Billing cycle consumed"
            value={cycleBytes !== null ? fmt(cycleBytes / 1e9, ' GB', 2) : '—'}
            sub={cycleBytes !== null ? `${quotaEstimated?'Estimated ':''}${fmt(Math.max(0, quotaGb - cycleBytes / 1e9), ' GB', 2)} left of ${quotaGb} GB` : `Since ${cycleStartStr}`}
            tone={quotaPct !== null && quotaPct >= 95 ? 'bad' : quotaPct !== null && quotaPct >= 80 ? 'warn' : 'default'}
          />
        ) : (
          <Stat
            label={displayedDay===asOfDay?"Today consumed":"Selected day consumed"}
            value={bytes(displayedDayTraffic?.total)}
            sub={displayedDayTraffic ? `${displayedDay===asOfDay?'':displayedDay+' · '}↓ ${bytes(displayedDayTraffic.rx)} · ↑ ${bytes(displayedDayTraffic.tx)}${displayedDayTraffic.total === null ? ' · incomplete data' : ''}` : `No usage observations for ${displayedDay}`}
          />
        )}
      </div>

      <Card anchor="Billing cycle" className="billing-card" title={quotaGb > 0 ? "Monthly internet quota" : "Monthly internet usage"}
        description={`Billing cycle ${cycleStartStr} → ${cycleEndStr} (end exclusive), ${billingTimezone}. Decimal GB matches ISP quota units.`}>
        <div className="billing-total">
          <strong>{fmt(cycleBytes === null ? null : cycleBytes / 1e9, ' GB', 2)}{quotaGb > 0 ? ` used of ${quotaGb} GB` : ' observed in this cycle'}</strong>
          <span className="small muted">Current billing cycle, independent of history selection · refreshes about every two minutes in live view; observed counters, not ISP billing meter</span>
        </div>
        {cycleQuery.refreshError && <p className="notice danger" role="alert">{cycleQuery.refreshError}</p>}
        {cycleQuery.loading ? <p className="small muted" role="status">Loading billing-cycle quota usage…</p>
          : cycleQuery.error ? <p className="notice danger" role="alert">{cycleQuery.error}</p>
          : currentTotals ? <>
            {quotaPct !== null && <ProgressBar percent={quotaPct} label="Monthly quota utilization" />}
            <div className="billing-breakdown">
              <div><span>Downloaded</span><strong>{fmt(currentTotals.rx===null?null:currentTotals.rx/1e9,' GB',2)}</strong></div>
              <div><span>Uploaded</span><strong>{fmt(currentTotals.tx===null?null:currentTotals.tx/1e9,' GB',2)}</strong></div>
              <div><span>{quotaGb>0?(quotaEstimated?'Estimated remaining allowance':'Remaining allowance'):'Plan allowance'}</span><strong>{quotaGb>0?fmt(cycleBytes===null?null:Math.max(0,quotaGb-cycleBytes/1e9),' GB',2):'Unlimited / unset'}</strong></div>
            </div>
            {quotaEstimated&&<p className="small muted">Estimated usage · incomplete observations or uncertain historical allocation may affect these totals.</p>}
            <details className="inline-evidence"><summary>Uplink accounting and coverage</summary><DataTable data={currentBilling} columns={[
              {key:'role',label:'Uplink',render:v=>v==='usbwan'?'USB WAN':'WAN'},
              {key:'rx_bytes',label:'Download (GB)',render:v=>fmt(num(v)===null?null:Number(v)/1e9,' GB',2)},{key:'tx_bytes',label:'Upload (GB)',render:v=>fmt(num(v)===null?null:Number(v)/1e9,' GB',2)},
              {key:'coverage_s',label:'Ledger hours',render:v=>fmt(num(v)===null?null:Number(v)/3600,' h',1)},
              {key:'first_bucket',label:'First observed bucket',render:v=>date(v,billingTimezone,true)},
            ]}/>
            <p className="small muted">Missing observations, counter resets, delayed clocks, or proportional allocation across bucket boundaries may understate or approximate totals. {currentTotals.uncertain} uncertain bucket contributions. Recovered historical buckets and other incomplete observations are marked uncertain.</p></details>
            {currentTotals.importedDays>0&&<p className="notice">Includes a reconciled adjustment from {currentTotals.importedDays} imported UTC interface-day records. Already recovered quarter-hour usage is subtracted once. Daily local-time totals and archived UTC totals below overlap; do not add them.</p>}
            {currentTotals.unallocatedDays>0&&<p className="notice warn">{currentTotals.unallocatedDays} imported interface-day records cannot be fully assigned to this billing cycle; totals may be incomplete.</p>}
          </> : <Empty title="No billing-cycle observations">Totals begin when the new bandwidth ledger receives telemetry.</Empty>}
        {previousTotals && <div className="previous-billing"><div><span>Previous billing cycle</span><strong>{fmt(previousTotals.total===null?null:previousTotals.total/1e9,' GB',2)}</strong></div><span className="small muted">{String(billing.previous_start??'—')} → {cycleStartStr} (end exclusive){previousTotals.unallocatedDays>0?' · Imported boundary data could not be allocated':''}{previousTotals.importedDays>0?' · Includes reconciled imports':''}</span></div>}
      </Card>

      <Card
        title="Daily internet usage"
        description={`Local calendar days in ${billingTimezone}. Independent of the short live chart range; only observed quarter-hour data is included. Missing coverage can understate totals.`}
        action={<div className="row"><label className="small">Daily range <select aria-label="Daily usage range" value={dailyScope} onChange={e=>setDailyScope(e.target.value)}><option value="7">Last 7 days</option><option value="30">Last 30 days</option><option value="90">Last 90 days</option><option value="selected">Chart range</option></select></label><Export data={q.isCurrent&&!q.loading&&!q.error?dailyRows:[]} name="daily-internet-usage"/></div>}
      >
        <QueryState
          {...q}
          empty={!dailyRows.length}
          emptyTitle="No daily traffic totals"
          emptyMessage="Daily WAN byte totals appear after the router uploads observations in this range."
        >
          <div className="stack">
            <div className="daily-insights">
              <div><span>Observed days</span><strong>{dailyTotals.length} / {dailyCalendarDays(fromDay,throughDay).length}</strong></div>
              <div><span>Observed volume</span><strong>{bytes(observedTotal?.total)}</strong></div>
              <div><span>Highest recorded day</span><strong>{bytes(highestDay?.total)}</strong><small>{String(highestDay?.day??'No complete byte pair')}</small></div>
            </div>
            <DailyTrafficChart rows={dailyRows} billingTimezone={billingTimezone} fromDay={fromDay} throughDay={throughDay} />
            {missingDays>0&&<p className="small muted">{missingDays} calendar {missingDays===1?'day has':'days have'} no quarter-hour ledger observations. Blank dates are not zero usage. {importedRows.length>0?'See imported UTC daily usage below for earlier records.':''}</p>}
            <div className="daily-table-heading"><strong>Daily records</strong><label>Table view <select aria-label="Daily table view" value={dailyView} onChange={e=>setDailyView(e.target.value as typeof dailyView)}><option value="days">Combined by day</option><option value="interfaces">Per interface</option></select></label></div>
            <p className="small muted">Combined totals use only recorded WAN counters; missing interfaces or intervals may understate usage. CSV and JSON retain original interface records.</p>
            {dailyView==='days'?<DataTable key={device?.id+":"+fromDay+":"+throughDay+":days"} data={dailyTotals} pageSize={14} mobileCards tableLabel="Combined daily usage" columns={[
              {key:'day',label:'Billing date'},{key:'total',label:'Observed total',render:bytes},{key:'rx_bytes',label:'Downloaded',render:bytes},{key:'tx_bytes',label:'Uploaded',render:bytes},{key:'records',label:'Interface records'},
            ]}/>:<DataTable
              key={device?.id+":"+fromDay+":"+throughDay}
              pageSize={14}
              tableLabel="Daily internet usage"
              data={dailyRows}
              columns={[
                { key: 'day', label: 'Billing date', render: (v) => <code style={{ whiteSpace: 'nowrap' }}>{String(v ?? '—')}</code> },
                { key: 'interface_name', label: 'Interface', render: (v) => <code>{String(v ?? '—')}</code> },
                {
                  key: 'role',
                  label: 'Uplink',
                  render: (v) => <span className="badge">{v === 'usbwan' ? 'USB WAN' : 'Ethernet WAN'}</span>,
                },
                { key: 'rx_bytes', label: 'Downloaded', render: (v) => <span className="mono">{bytes(v)}</span> },
                { key: 'tx_bytes', label: 'Uploaded', render: (v) => <span className="mono">{bytes(v)}</span> },
                {
                  key: 'total',
                  label: 'Total',
                  render: (_v, row) => (
                    <span className="mono">
                      {num(row.rx_bytes)!==null&&num(row.tx_bytes)!==null ? bytes(Number(row.rx_bytes)+Number(row.tx_bytes)) : '—'}
                    </span>
                  ),
                },
                {
                  key: 'coverage_s',
                  label: 'Observed hours',
                  render: (v) => {
                    const sec = num(v);
                    const hrs = sec !== null ? sec / 3600 : null;
                    return (
                      <span className="mono">
                        {hrs !== null ? `${fmt(hrs, ' h')}` : '—'}
                      </span>
                    );
                  },
                },
              ]}
            />}
          </div>
        </QueryState>
      </Card>

      {(importedQuery.loading||importedQuery.error||importedQuery.refreshError||importedRows.length>0)&&<Card title="Imported daily usage (UTC)" description="Original pre-cutover day-precision records. These overlap the recovered local-time ledger and must not be added to it. The cutover day is partial; local midnight allocation cannot be reconstructed for expired raw history." action={<Export data={importedQuery.isCurrent&&!importedQuery.loading&&!importedQuery.error?importedRows:[]} name="imported-utc-usage"/>}>
        <QueryState {...importedQuery} empty={!importedRows.length} emptyTitle="No imported records">
          <DailyTrafficChart rows={importedRows} billingTimezone="UTC" imported/>
          <DataTable data={importedRows} pageSize={14} tableLabel="Imported daily usage (UTC)" columns={[
            {key:'day',label:'Original UTC date'},{key:'interface_name',label:'Interface'},{key:'role',label:'Uplink'},
            {key:'rx_bytes',label:'Downloaded',render:bytes},{key:'tx_bytes',label:'Uploaded',render:bytes},
            {key:'total',label:'Observed total',render:(_v,row)=>num(row.rx_bytes)!==null&&num(row.tx_bytes)!==null?bytes(Number(row.rx_bytes)+Number(row.tx_bytes)):'—'},
            {key:'coverage_s',label:'Observed hours',render:v=>fmt(num(v)===null?null:Number(v)/3600,' h',1)},
          ]}/>
        </QueryState>
      </Card>}
      <div className="two-col">
        <HistoryChart metric="network_mbps" title="Internet speed (Rx & Tx)" unit=" Mbps" />
        <HistoryChart metric="network_mib" title="Data consumed per interval" unit=" MiB" />
      </div>

      <DiagnosticDisclosure title="Advanced network diagnostics" description="Queue disciplines and per-interface counters.">
      <Card title="SQM and queue disciplines" description="Read-only CAKE/fq_codel counters since qdisc creation. These include non-WAN queues if present." action={<CollectorLag uptimeKey="hardware_uptime_s" label="SQM" />}>
        {rows(object(latest?.detail).qdiscs).length ? <DataTable data={rows(object(latest?.detail).qdiscs).map(r=>({...r,id:String(r.interface)+':'+String(r.handle)}))} columns={[
          {key:'interface',label:'Interface'},{key:'kind',label:'Qdisc'},{key:'bytes',label:'Bytes',render:bytes},
          {key:'packets',label:'Packets'},{key:'drops',label:'Drops'},{key:'overlimits',label:'Overlimits'},{key:'requeues',label:'Requeues'},
        ]}/> : <Empty title="No supported queue counters" >tc may be unavailable, or no CAKE/fq_codel queue was observed.</Empty>}
      </Card>
      <Interfaces />
      </DiagnosticDisclosure>
    </>
  );
}

export function WiFi() {
  const { latest, device } = useMonitor();
  const detail = object(latest?.detail);
  const wifi = object(detail.wifi);
  const radios = rows(wifi.radios);
  const capabilities = object(detail.capabilities);

  const clientNamesQuery = useQuery(
    () => db!.from('client_names').select('device_id,client_id,name').eq('device_id', device!.id).order('client_id').limit(200),
    [device?.id],
  );
  const nameByClientId = new Map<string, string>(
    (clientNamesQuery.data || []).map((row: Row) => [String(row.client_id), String(row.name)]),
  );

  // Current agent reports associated stations under wifi.radios[*].clients.
  const stationRows: Row[] = radios.flatMap((radio, idx) =>
    rows(radio.clients).map((client) => ({
      ...client,
      radio: String(radio.name || `Radio ${idx + 1}`),
      band: wifiBand(num(object(radio.survey).frequency) ?? num(radio.frequency)),
    })),
  );
  const allStations = stationRows;

  const [stationSearch,setStationSearch]=useState('');
  const [stationSort,setStationSort]=useState<'weak'|'strong'|'name'>('weak');
  const [stationBand,setStationBand]=useState('all');
  const stationName=(r:Row)=>nameByClientId.get(String(r.client_id))??String(r.client_id??'');
  const bands=[...new Set(allStations.map(r=>String(r.band||'Unknown band')))].sort();
  const filteredStations=allStations.filter(r=>(stationBand==='all'||stationBand===String(r.band||'Unknown band'))&&[stationName(r),r.client_id,r.radio,r.band].some(v=>String(v??'').toLowerCase().includes(stationSearch.trim().toLowerCase())))
    .sort((a,b)=>{
      if(stationSort==='name')return stationName(a).localeCompare(stationName(b));
      const x=num(a.signal_dbm),y=num(b.signal_dbm);
      if(x===null)return y===null?stationName(a).localeCompare(stationName(b)):1;
      if(y===null)return -1;
      return (stationSort==='weak'?x-y:y-x)||stationName(a).localeCompare(stationName(b));
    });
  const stationCounts = radios.map((radio) => num(radio.stations));
  const totalStations = stationCounts.length && stationCounts.every((count): count is number => count !== null && Number.isSafeInteger(count) && count >= 0)
    ? stationCounts.reduce((total, count) => total + count, 0)
    : null;
  const signals=allStations.map(r=>num(r.signal_dbm)).filter((v):v is number=>v!==null);
  const weakCount=signals.filter(v=>v< -78).length;
  const weakestSignal=signals.length?Math.min(...signals):null;

  return (
    <>
      <div className="stats">
        <Stat label="Active radios" value={radios.length || '—'} sub={wifi.available === false ? 'iw unavailable' : 'Monitored wireless interfaces'} />
        <Stat
          label="Associated stations"
          value={totalStations ?? '—'}
          sub={totalStations === null ? 'Requires a count from every radio' : 'Total across radios'}
        />
        <Stat label="Weakest reported signal" value={fmt(weakestSignal, ' dBm', 0)} sub={signals.length?`${weakCount} of ${signals.length} measured below −78 dBm`:'No client signal measurements'} tone={weakCount>0?'warn':'default'} />
        <Stat label="Regulatory domain" value={typeof wifi.country === 'string' ? wifi.country : '—'} sub="Reported by iw reg get" />
      </div>

      <Card
        title="Associated stations"
        description="Reported client snapshot, capped at 24 entries. Weak signals are shown first; missing signal is not a weak signal."
        action={
          <div className="chart-actions">
            <CollectorLag uptimeKey="wifi_uptime_s" label="Stations" />
            <a className="button sm" href="#Settings/clients">
              Manage client names
            </a>
          </div>
        }
      >
        {clientNamesQuery.error||clientNamesQuery.refreshError?<p className="notice warn">Friendly names could not be refreshed. Client identifiers remain available. <button className="button sm" onClick={clientNamesQuery.retry}>Retry names</button></p>:null}
        {allStations.length>0 && <div className="process-controls wifi-controls"><LocalSearch value={stationSearch} onChange={setStationSearch} label="Search connected devices" placeholder="Search client, radio or band…"/><label>Sort by<select value={stationSort} onChange={e=>setStationSort(e.target.value as typeof stationSort)}><option value="weak">Weakest first</option><option value="strong">Strongest first</option><option value="name">Client name</option></select></label><label>Band<select aria-label="Filter wireless band" value={stationBand} onChange={e=>setStationBand(e.target.value)}><option value="all">All bands</option>{stationBand!=='all'&&!bands.includes(stationBand)&&<option value={stationBand}>{stationBand} (not reported)</option>}{bands.map(b=><option key={b} value={b}>{b}</option>)}</select></label></div>}
        <p className="small muted">{filteredStations.length} of {allStations.length} reported client entries{totalStations!==null&&totalStations>allStations.length?` · ${totalStations-allStations.length} additional associations without individual records`:""}. Rates are negotiated PHY rates, not measured Internet speed. Byte and retry counters are cumulative association counters.</p>
        {filteredStations.length ? (
          <DataTable
            mobileCards
            data={filteredStations.map(r=>({...r,id:String(r.radio)+":"+String(r.client_id)}))}
            columns={[
              {
                key: 'client_id',
                label: 'Client',
                render: (v) => {
                  const id = String(v ?? '—');
                  const shortId = id.length > 24 ? `${id.slice(0, 22)}…` : id;
                  const friendly = nameByClientId.get(id);
                  return friendly ? (
                    <div style={{ minWidth: 145 }}>
                      <strong>{friendly}</strong>
                      <div className="small muted">
                        <code title={id}>{shortId}</code>
                      </div>
                    </div>
                  ) : (
                    <div style={{ minWidth: 120 }}>
                      <code title={id}>{shortId}</code>
                    </div>
                  );
                },
              },
              {
                key: 'radio',
                label: 'Radio',
                render: (v, row) => (
                  <span style={{ whiteSpace: 'nowrap' }}>
                    <code>{String(v ?? '—')}</code>
                    {row.band ? <span className="badge info" style={{ marginLeft: 6 }}>{String(row.band)}</span> : null}
                  </span>
                ),
              },
              {
                key: 'signal_dbm',
                label: 'Signal',
                render: (v) => {
                  const sig = num(v);
                  if (sig === null) return '—';
                  const tone = sig >= -65 ? 'good' : sig >= -78 ? 'warn' : 'bad';
                  return <span className={`badge ${tone}`}>{fmt(sig, ' dBm', 0)}</span>;
                },
              },
              {
                key: 'rates',
                label: 'PHY Rate (Rx / Tx)',
                render: (_v, row) => (
                  <span className="mono small" style={{ whiteSpace: 'nowrap' }}>
                    {fmt(row.rx_rate_mbps, ' Mbps', 0)} / {fmt(row.tx_rate_mbps, ' Mbps', 0)}
                  </span>
                ),
              },
              {
                key: 'retries',
                label: 'Tx retries / failed (total)',
                render: (_v, row) => {
                  const retries = num(row.tx_retries);
                  const failed = num(row.tx_failed);
                  return (
                    <span className="mono small" style={{ whiteSpace: 'nowrap' }}>
                      {retries !== null ? retries.toLocaleString() : '—'} / {failed !== null ? failed.toLocaleString() : '—'}
                    </span>
                  );
                },
              },
              { key: 'rx_bytes', label: 'Rx total', render: (v) => <span className="mono" style={{ whiteSpace: 'nowrap' }}>{bytes(v)}</span> },
              { key: 'tx_bytes', label: 'Tx total', render: (v) => <span className="mono" style={{ whiteSpace: 'nowrap' }}>{bytes(v)}</span> },
            ]}
          />
        ) : (
          <Empty title={allStations.length?"No matching clients":"No associated stations reported"}>
            {allStations.length?"Try a different search or band filter.":wifi.available === false
              ? 'Wireless counters unavailable (install iw on the router).'
              : 'No wireless clients were associated or the local privacy salt is absent.'}
          </Empty>
        )}
      </Card>

      <Radios />
      <DiagnosticDisclosure title="Wireless collector capabilities" description="Driver support, privacy and acceleration counter limitations.">
      <Card title="Wireless & acceleration capabilities" description="Driver-independent limits reported by the agent.">
        <div className="tile-list">
          {(['wifi', 'ppe', 'debugfs'] as const)
            .filter((k) => capabilities[k] !== undefined)
            .map((k) => {
              const val = String(capabilities[k]);
              const ok = val === 'available';
              return (
                <div className="tile-row" key={k}>
                  <div className="tile-row-top">
                    <strong>{capabilityLabel(k)}</strong>
                    <span className={`badge ${ok ? 'good' : ''}`}>{ok ? 'Available' : 'Unavailable'}</span>
                  </div>
                  {!ok && <span className="small muted">{val}</span>}
                </div>
              );
            })}
          {!['wifi', 'ppe', 'debugfs'].some((k) => capabilities[k] !== undefined) && (
            <Empty title="Not reported">Waiting for capability manifest from the router.</Empty>
          )}
        </div>
      </Card>
      <p className="small muted">Station details depend on driver support and the router’s privacy salt. Missing values mean unreported, not zero.</p>
      </DiagnosticDisclosure>
    </>
  );
}

export function Internet() {
  const { latest } = useMonitor();
  const connectivity = object(object(latest?.detail).connectivity);
  const probeEntries=(['gateway','ipv4','ipv6','dns'] as const).map(key=>({key,state:probeState(connectivity[key])}));
  const reachableCount=probeEntries.filter(p=>p.state==='reachable').length;
  const failedCount=probeEntries.filter(p=>p.state==='failed').length;
  const availableCount=reachableCount+failedCount;
  const gateway=probeState(connectivity.gateway),ipv4=probeState(connectivity.ipv4),ipv6=probeState(connectivity.ipv6),dns=probeState(connectivity.dns);
  const guidance=failedCount===0?(availableCount===4?'All four reported checks responded.':'No failed checks among available results; missing checks remain unknown.')
    :gateway==='failed'?'Start with the WAN gateway and local uplink. ICMP filtering is also possible.'
    :gateway==='reachable'&&(ipv4==='failed'||ipv6==='failed')?'The gateway responded but a public IP probe failed. Check upstream reachability and IP-family routing; this does not prove an ISP outage.'
    :dns==='failed'&&(ipv4==='reachable'||ipv6==='reachable')?'A public IP probe responded but DNS failed. Inspect resolver and upstream DNS settings.'
    :'One or more reported probes failed. Compare the individual results; the cause is not established.';
  const rxMbps = rate(latest?.rx_bytes_delta, latest?.elapsed_s);
  const txMbps = rate(latest?.tx_bytes_delta, latest?.elapsed_s);
  const uplinks = rows(latest?.interfaces).filter((i) => i.role === 'wan' || i.role === 'usbwan');

  return (
    <>
      <div className="stats">
        <Stat
          label="Probe health"
          value={availableCount?`${reachableCount} / ${availableCount}`:'—'}
          sub={`${failedCount} failed · ${4-availableCount} unavailable`}
          tone={failedCount?'warn':availableCount===4?'good':'default'}
        />
        <Stat
          label="WAN Download (Rx)"
          value={formatMbps(rxMbps)}
          sub={uplinks.length ? uplinks.map((u) => String(u.name)).join(', ') : 'Designated WAN uplinks'}
        />
        <Stat
          label="WAN Upload (Tx)"
          value={formatMbps(txMbps)}
          sub={latest?.elapsed_s ? `Over ${fmt(latest.elapsed_s, ' s', 1)} interval` : 'Designated WAN uplinks'}
        />
        <Stat
          label="Active WAN uplinks"
          value={uplinks.length || '—'}
          sub={uplinks.map((u) => String(u.name)).join(', ') || 'No WAN uplink detected'}
        />
      </div>

      <div className="memory-explanation"><Info size={17} aria-hidden="true"/><div><strong>Where to investigate</strong><p>{availableCount?guidance:'No usable probe results are reported. Enable optional probes on the router if needed.'}</p><p>These are router-side checks, not a speed test from this browser. <a href={sectionHref('DNS & adblock','DNS resolver health')}>DNS diagnostics</a> · <a href={sectionHref('Network','Billing cycle')}>Internet usage</a></p></div></div>

      <Connectivity />
      <HistoryChart metric="network_mbps" title="WAN link speed (Rx & Tx)" unit=" Mbps" />
      <Interfaces wanOnly />
    </>
  );
}

export function DNS() {
  const { latest } = useMonitor();
  const detail = object(latest?.detail);
  const services = object(detail.services);
  const serviceChecks = object(detail.service_checks);
  const dnsProbe = object(object(detail.connectivity).dns);
  const capabilities = object(detail.capabilities);
  const dnsState=probeState(dnsProbe);

  const adblockRunning = services['adblock-fast'];
  const adblockCheck = serviceChecks['adblock-fast'];

  return (
    <>
      <div className="stats">
        <Stat label="DNS probe latency" value={fmt(dnsState==='reachable'?num(dnsProbe.latency_ms):null,' ms')} sub={dnsState==='reachable'?'Reachable':dnsState==='failed'?'Failed':'Unavailable'} tone={dnsState==='failed'?'bad':'default'}/>
        <Stat label="DNS resolver" value={services.dnsmasq===true?'Running':services.dnsmasq===false?'Stopped':'—'} sub="dnsmasq service" tone={services.dnsmasq===false?'warn':'default'}/>
        <Stat label="Ad blocking" value={adblockRunning===true?'Running':adblockRunning===false?'Stopped':'—'} sub="Adblock Fast service" tone={adblockRunning===false?'warn':'default'}/>
        <Stat label="Reported services" value={Object.keys(services).length||'—'} sub="Service checks available"/>
      </div>
      <div className="two-col">
        <Card
          title="DNS resolver health"
          description="Resolver daemon state and optional example.com probe timing."
          action={<CollectorLag uptimeKey="connectivity_uptime_s" label="DNS probe" />}
        >
          <div className="stack">
            <div className="service-grid">
              {['dnsmasq', 'https-dns-proxy', 'odhcpd', ...(services.adguardhome !== undefined ? ['adguardhome'] : [])].map((svc) => {
                const state = services[svc];
                return (
                  <div className="service-tile" key={svc}>
                    <span>{svc}</span>
                    <span className={`badge ${state === true ? 'good' : state === false ? 'bad' : ''}`}>
                      {state === true ? 'Running' : state === false ? 'Stopped' : 'Unknown'}
                    </span>
                  </div>
                );
              })}
            </div>
            {Object.keys(dnsProbe).length > 0 ? (
              <div className="probe">
                <div className="radio-title">
                  <strong>DNS resolution probe</strong>
                  <span className={`badge ${dnsState==='reachable'?'good':dnsState==='failed'?'bad':''}`}>
                    {dnsState==='reachable'?'Reachable':dnsState==='failed'?'Failed':'Unavailable'}
                  </span>
                </div>
                <strong className="probe-latency">{fmt(dnsState==='reachable'?dnsProbe.latency_ms:null, ' ms')}</strong>
                <p className="muted small">Coarse nslookup timing (includes local resolver cache).</p>
              </div>
            ) : (
              <p className="small muted">Enable optional probes locally on the router to collect DNS resolution timing.</p>
            )}
          </div>
        </Card>

        <Card
          title="Ad blocking (AdBlock Fast)"
          description="Service status via procd data.status API. Package availability and active blocking are distinct."
          action={<CollectorLag uptimeKey="detail_uptime_s" label="Service check" />}
        >
          {adblockRunning !== undefined || adblockCheck !== undefined ? (
            <div className="stack">
              <div className="service-tile">
                <strong>adblock-fast</strong>
                <span className={`badge ${adblockRunning === true ? 'good' : adblockRunning === false ? 'bad' : 'warn'}`}>
                  {adblockRunning === true ? 'Active' : adblockRunning === false ? 'Stopped / Failed' : 'Unknown'}
                </span>
              </div>
              <dl className="fields">
                <div>
                  <dt>Procd status check</dt>
                  <dd>{serviceCheckLabel(adblockCheck)}</dd>
                </div>
                {capabilities.dns_counters !== undefined && (
                  <div>
                    <dt>Query counters</dt>
                    <dd className="muted">{String(capabilities.dns_counters)}</dd>
                  </div>
                )}
                {capabilities.dns_queries !== undefined && (
                  <div>
                    <dt>Domain history</dt>
                    <dd className="muted">{String(capabilities.dns_queries)}</dd>
                  </div>
                )}
              </dl>
            </div>
          ) : (
            <Empty title="AdBlock Fast status not reported" />
          )}
        </Card>
      </div>

      <Card title="All monitored router services" description="Init script and policy checks reported by the agent.">
        {Object.keys(services).length ? (
          <div className="service-grid">
            {Object.entries(services).map(([name, val]) => (
              <div className="service-tile" key={name}>
                <span>{name}</span>
                <span className={`badge ${val === true ? 'good' : val === false ? 'bad' : ''}`}>
                  {val === true ? 'Running' : val === false ? 'Stopped' : 'Unknown'}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <Empty title="Not reported">Service state appears after the detail collector completes.</Empty>
        )}
      </Card>

      <Notice>
        Blocked-query counts and domain logs are intentionally omitted for privacy and ABI stability. This dashboard never infers DNS queries from traffic.
      </Notice>
    </>
  );
}

function PerCore() {
  const { latest } = useMonitor();
  const cpu = object(object(latest?.detail).cpu);
  const cores = Object.entries(object(cpu.cores)).sort(([a], [b]) => a.localeCompare(b, undefined, { numeric: true }));
  return (
    <Card
      title="CPU cores"
      description="Utilization between detail snapshots, normally collected every 5 minutes."
      action={<CollectorLag uptimeKey="detail_uptime_s" label="Per-core CPU" />}
    >
      {cores.length ? (
        <div className="core-list">
          {cores.map(([name, value]) => {
            const val = num(value);
            const cls = val !== null && val >= 90 ? 'bad' : val !== null && val >= 75 ? 'warn' : '';
            return (
              <div className={`core-row ${cls}`} key={name}>
                <span>{name.toUpperCase()}</span>
                {val !== null ? <progress aria-label={`${name} utilization`} max="100" value={val} /> : <span className="muted">Unavailable</span>}
                <strong>{fmt(val, '%')}</strong>
              </div>
            );
          })}
        </div>
      ) : (
        <Empty title="Per-core readings unavailable" />
      )}
    </Card>
  );
}

function Processes() {
  const { latest } = useMonitor();
  const rawProcesses=object(latest?.detail).processes;
  const processes=useMemo(()=>[...rows(rawProcesses)].sort((a,b)=>(num(b.rss_kb)??-1)-(num(a.rss_kb)??-1)||String(a.name).localeCompare(String(b.name))),[rawProcesses]);
  const [detailed,setDetailed]=useState(false);
  const totalKb = num(latest?.mem_total_kb);
  return (<>
    <ProcessGroups detail={object(latest?.detail)} />
    <Card
      title="Top processes (RSS)"
      description="Largest reported processes by resident memory. PSS apportions shared pages. RSS totals may double count."
      action={<CollectorLag uptimeKey="processes_uptime_s" label="Processes" />}
    >
      {processes.length ? (
        <>
        <label className="check process-detail-toggle"><input type="checkbox" checked={detailed} onChange={e=>setDetailed(e.target.checked)}/> Show detailed PSS and swap columns</label>
        <DataTable
          data={processes}
          pageSize={12}
          tableLabel="Top processes (RSS)"
          columns={[
            { key: 'name', label: 'Process', render: (v) => <code>{String(v ?? '—')}</code> },
            { key: 'pid', label: 'PID', render: (v) => <span className="mono muted">{String(v ?? '—')}</span> },
            { key: 'rss_kb', label: 'Resident RAM', render: (v) => <span className="mono">{mib(num(v))}</span> },
            { key: 'pss_kb', label: 'Proportional RAM', render: (v) => mib(num(v)) },
            ...(detailed?[
              { key: 'pss_anon_kb', label: 'Anonymous PSS', render: (v:unknown) => mib(num(v)) },
              { key: 'pss_file_kb', label: 'File PSS', render: (v:unknown) => mib(num(v)) },
              { key: 'pss_shmem_kb', label: 'Shared memory PSS', render: (v:unknown) => mib(num(v)) },
              { key: 'swap_pss_kb', label: 'Swap PSS', render: (v:unknown) => mib(num(v)) },
            ]:[]),
            {
              key: 'share',
              label: '% of RAM',
              render: (_v, row) => {
                const rss = num(row.rss_kb);
                const pct = totalKb && rss !== null ? (rss / totalKb) * 100 : null;
                return <ProgressBar percent={pct} label={`${String(row.name)} RAM share`} />;
              },
            },
          ]}
        />
        </>
      ) : (
        <Empty title="No process snapshot" />
      )}
    </Card>
  </>);
}

function Radios() {
  const { latest } = useMonitor();
  const wifi = object(object(latest?.detail).wifi);
  const radios = rows(wifi.radios);
  return (
    <Card
      title="Radios and channel state"
      description="Survey counters depend on driver support. Channel busy time includes all observed radio activity."
      action={<CollectorLag uptimeKey="wifi_uptime_s" label="Wi-Fi survey" />}
    >
      {radios.length ? (
        <div className="radio-grid">
          {radios.map((radio, index) => {
            const survey = object(radio.survey);
            const freq = num(survey.frequency) ?? num(radio.frequency);
            const width = num(radio.width_mhz);
            const noise = num(survey.noise_dbm);
            const signal = num(radio.signal_avg_dbm);
            const snr = signal !== null && noise !== null ? signal - noise : null;
            const busy = num(survey.busy_ms) !== null && Number(survey.active_ms) > 0 ? (Number(survey.busy_ms) / Number(survey.active_ms)) * 100 : null;
            const band = wifiBand(freq);
            return (
              <div className="radio-tile" key={String(radio.name || index)}>
                <div className="radio-title">
                  <strong>{String(radio.name || 'Radio ' + (index + 1))}</strong>
                  <div className="button-group">
                    {band && <span className="badge info">{band}</span>}
                    <span className="badge">
                      {fmt(freq, ' MHz', 0)}
                      {width ? ` · ${width} MHz` : ''}
                    </span>
                  </div>
                </div>
                <div className="radio-measures">
                  <div>
                    <span className="muted small">Stations</span>
                    <strong>{fmt(radio.stations, '', 0)}</strong>
                  </div>
                  <div>
                    <span className="muted small">Avg signal</span>
                    <strong>{fmt(signal, ' dBm', 0)}</strong>
                  </div>
                  <div>
                    <span className="muted small">Channel busy</span>
                    <strong>{fmt(busy, '%')}</strong>
                  </div>
                </div>
                <div className="small muted">
                  Rx {bytes(radio.rx_bytes)} · Tx {bytes(radio.tx_bytes)}
                  {noise !== null ? ` · Noise ${fmt(noise, ' dBm', 0)}` : ''}
                  {snr !== null ? ` · SNR ${fmt(snr, ' dB', 0)}` : ''}
                </div>
              </div>
            );
          })}
        </div>
      ) : (
        <Empty title="No radio survey reported">
          {wifi.available === false
            ? 'The agent could not access supported wireless counters. Check driver support and the iw package.'
            : 'Waiting for a Wi-Fi observation.'}
        </Empty>
      )}
    </Card>
  );
}

function Connectivity() {
  const { latest } = useMonitor();
  const connectivity = object(object(latest?.detail).connectivity);
  const probeKeys = ['ipv4', 'ipv6', 'gateway', 'dns'];
  const presentKeys = probeKeys.filter((k) => connectivity[k]);
  return (
    <Card
      title="Internet reachability"
      description="Optional probes run on the router; timing includes local network and resolver conditions."
      action={<CollectorLag uptimeKey="connectivity_uptime_s" label="Probes" />}
    >
      {presentKeys.length ? (
        <>
          <div className="probe-grid">
            {probeKeys.map((key) => {
              const probe = object(connectivity[key]);
              const state=probeState(probe);
              const label = key === 'dns' ? 'DNS' : key === 'gateway' ? 'Gateway' : key.toUpperCase();
              return (
                <div className="probe" key={key}>
                  <div className="radio-title">
                    <strong>{label}</strong>
                    <span
                      className={`badge ${
                        state==='reachable'?'good':state==='failed'?'bad':''
                      }`}
                    >
                      {state==='reachable'?'Reachable':state==='failed'?'Failed':'Unavailable'}
                    </span>
                  </div>
                  <strong className="probe-latency">{fmt(state==='reachable'?probe.latency_ms:null, ' ms')}</strong>
                  <p className="muted small">
                    {key === 'dns'
                      ? 'Fixed public lookup (example.com)'
                      : `Loss ${fmt(probe.loss_pct, '%')} · spread ${fmt(probe.jitter_ms, ' ms')}`}
                  </p>
                </div>
              );
            })}
          </div>
          <p className="muted small probe-note">
            <Info size={13} style={{ verticalAlign: 'text-bottom', marginRight: 5 }} />
            {String(connectivity.interpretation || 'ICMP can be filtered; a failed probe does not establish an internet outage.')}
          </p>
        </>
      ) : (
        <Empty title="Connectivity probes unavailable">
          {String(connectivity.reason || 'Enable optional probes locally on the router to collect reachability and latency observations.')}
        </Empty>
      )}
    </Card>
  );
}
