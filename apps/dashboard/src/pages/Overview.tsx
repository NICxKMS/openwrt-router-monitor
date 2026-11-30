import { ShieldAlert, Cpu, Database, ArrowDownUp, Timer, ArrowUpRight, Wifi as WifiIcon, Globe, ChevronDown, Activity, ShieldCheck, Server, CalendarDays, CircleAlert } from 'lucide-react';
import { useMemo, useState } from 'react';
import { useMonitor, useQuery } from '../lib/data';
import { useBillingSummary } from '../lib/billing';
import { db, ownerApi } from '../lib/client';
import { bytes, date, fmt, formatMbps, mib, num, object, probeState, rate, relativeAge, rows, ruleCategoryLabel, sentenceCase, sumWindowTraffic, uptime } from '../lib/model';
import { Button, Card, Empty, QueryState } from '../components/ui/primitives';
import { Fields, HistoryChart, Interfaces, ProgressBar } from '../components/Shared';
import { ActionButton } from '../components/Actions';
import { IncidentEvidence } from '../components/IncidentEvidence';
import { MetricTile, SectionHeading, sectionHref } from '../components/Workspace';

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

export function Overview() {
  const { latest, device, history, openAlerts, refreshAlerts, zone, alertsAvailable, range } = useMonitor();
  const [detailsOpen,setDetailsOpen]=useState(false);
  const [trend,setTrend]=useState<"speed"|"cpu"|"memory"|"thermal"|"all">("speed");
  const memTotal = num(latest?.mem_total_kb);
  const memAvail = num(latest?.mem_available_kb);
  const memPct = memTotal && memAvail !== null ? ((memTotal - memAvail) / memTotal) * 100 : null;
  const cpuPct = num(latest?.cpu_pct);
  const tempC = num(latest?.temp_c);
  const rxMbps = rate(latest?.rx_bytes_delta, latest?.elapsed_s);
  const txMbps = rate(latest?.tx_bytes_delta, latest?.elapsed_s);
  const detail = object(latest?.detail);
  const coreCount = Object.keys(object(object(detail.cpu).cores)).length;
  const retainedTemp = useMemo(()=>history.some(s=>num(s.temp_c)!==null),[history]);
  const hasTempHistory=tempC!==null||retainedTemp;
  const criticalAlerts = openAlerts.some((a) => a.severity === 'critical');
  const warningAlerts=openAlerts.some(a=>a.severity==='warning');
  const [showAllAlerts,setShowAllAlerts]=useState(false);
  const priorityAlerts=useMemo(()=>[...openAlerts].sort((a,b)=>({critical:0,warning:1,info:2}[a.severity as 'critical'|'warning'|'info']??3)-({critical:0,warning:1,info:2}[b.severity as 'critical'|'warning'|'info']??3)||Number(!!a.acknowledged_at)-Number(!!b.acknowledged_at)||Date.parse(b.opened_at)-Date.parse(a.opened_at)),[openAlerts]);
  const windowTraffic = useMemo(()=>sumWindowTraffic(history),[history]);

  return (
    <>
      {alertsAvailable===false&&openAlerts.length===0&&<div className="notice warn" role="status">Alert status unavailable. The current open-alert count has not been confirmed. <a href="#Alerts">View alerts</a></div>}
      {openAlerts.length > 0 && (
        <div className={`alert-strip ${criticalAlerts?'':warningAlerts?'warn':'informational'}`} role="region" aria-label="Active alerts">
          <div className="alert-strip-head">
            <span className="alert-strip-title">
              <ShieldAlert size={16} />
              {openAlerts.length} open {openAlerts.length === 1 ? 'alert' : 'alerts'} on this router{!range.live?' · current incidents':''}{alertsAvailable===false?' · last known list':''}
            </span>
            <a className="button sm" href="#Alerts">
              Manage alerts
            </a>
          </div>
          <div className="alert-strip-items">
            {priorityAlerts.slice(0,showAllAlerts?3:1).map((a) => (
              <div className="alert-strip-item" key={a.id}>
                <div>
                  <span className={`badge ${a.severity === 'critical' ? 'bad' : a.severity === 'warning' ? 'warn' : 'info'}`}>
                    {sentenceCase(a.severity)}
                  </span>{' '}
                  <span className="badge">{ruleCategoryLabel(a.rule_key)}</span>{' '}
                  <span>{a.message}</span>{' '}
                  <span className="muted small">· {relativeAge(a.opened_at)} ({date(a.opened_at, zone)})</span>
                </div>
                <div className="incident-actions"><IncidentEvidence ruleKey={a.rule_key} openedAt={a.opened_at}/>
                {!a.acknowledged_at && (
                  <ActionButton
                    variant="outline"
                    className="sm"
                    actionKey={`ack:${a.id}`}
                    pendingLabel="Acknowledging…"
                    successMessage="Alert acknowledged. The condition remains open until it recovers."
                    onAction={async (action) => {
                      await ownerApi(`/api/v1/alerts/${a.id}/ack`, undefined, 'POST', action.signal);
                      action.signal.throwIfAborted();
                      refreshAlerts();
                    }}
                  >
                    Acknowledge
                  </ActionButton>
                )}
                </div>
              </div>
            ))}
          </div>
          {openAlerts.length>1&&<div className="alert-extra"><Button className="sm" variant="ghost" onClick={()=>setShowAllAlerts(v=>!v)} aria-expanded={showAllAlerts}>{showAllAlerts?"Show only highest priority":`Show ${Math.min(2,openAlerts.length-1)} more alerts`}</Button>{openAlerts.length>3&&<a className="health-link" href="#Alerts">View all {openAlerts.length} open alerts <ArrowUpRight size={15}/></a>}</div>}
        </div>
      )}

      {device && (Number(device.dropped_samples || 0) > 0 || Number(device.dropped_logs || 0) > 0 || device.storage_degraded_at) && (
        <div className="notice warn" role="status">
          <strong>Telemetry notice:</strong>{' '}
          {device.storage_degraded_at
            ? `Last recorded cloud storage guard activation (${date(device.storage_degraded_at, zone, true)}); detail and logs may have been skipped. ${device.storage_mode==='normal'?'Last evaluated upload was normal.':device.storage_mode==='blocked'?'Last evaluated upload was blocked.':device.storage_mode==='degraded'?'Last evaluated upload omitted detail and logs.':'Latest storage mode unknown.'}`
            : `Cumulative drops recorded: ${Number(device.dropped_samples || 0)} router queue items (samples or log groups), ${Number(device.dropped_logs || 0)} cloud log groups.`}
        </div>
      )}

      {range.live&&detail.cache_limited===true&&<div className="notice warn" role="status">The bounded latest-detail cache has evicted older collector groups during this boot. Missing detail does not mean zero; wait for the next eligible observation or select historical data.</div>}
      <SectionHeading title={range.live?"Router vitals":"Historical vitals"} description={range.live?undefined:"Last retained observation in the selected window."} />
      <div className="metric-grid">
        <MetricTile icon={Cpu} label="Processor" value={fmt(cpuPct, '%')} detail={`Load 1m: ${fmt(latest?.load1, '', 2)}${coreCount ? ` · ${coreCount} cores` : ''}`}
          tone={cpuTone(cpuPct)} progress={cpuPct} destination="CPU & system" linkLabel="Inspect processor" />
        <MetricTile icon={Database} label="Memory in use" value={fmt(memPct, '%')} detail={memAvail!==null?`${mib(memAvail)} available${memTotal?` / ${mib(memTotal)}`:''}`:'Not reported'}
          tone={memTone(memPct)==='default'?'neutral':memTone(memPct) as 'warn'|'bad'} progress={memPct} destination="Memory" linkLabel="Inspect memory" />
        <MetricTile icon={ArrowDownUp} label="Internet throughput" value={rxMbps!==null?`↓ ${formatMbps(rxMbps)}`:'—'} detail={txMbps!==null?`↑ ${formatMbps(txMbps)}`:'Designated WAN uplinks'}
          tone="accent" destination="Network" linkLabel="Inspect bandwidth & billing" />
        <MetricTile icon={Timer} label="Uptime" value={uptime(latest?.uptime_s)} detail={tempC!==null?`${fmt(tempC,' °C')} · Thermal sensor`:'Temperature not reported'}
          tone={tempTone(tempC)==='default'?'neutral':tempTone(tempC) as 'warn'|'bad'} destination="CPU & system" linkLabel="Inspect system" />
      </div>
      <div className="overview-tasks">
        <BillingPreview />
        <HealthPanel />
      </div>
      <nav className="overview-actions" aria-label="Common router tasks">
        <a href={sectionHref('Network','Daily internet usage')}><CalendarDays size={18} aria-hidden="true"/><span>Daily usage</span><ArrowUpRight size={14} aria-hidden="true"/></a>
        <a href={sectionHref('Memory',Object.keys(object(detail.process_accounting)).length?'Service and process memory':'Top processes (RSS)')}><Database size={18} aria-hidden="true"/><span>Memory & processes</span><ArrowUpRight size={14} aria-hidden="true"/></a>
        <a href={sectionHref('Internet & ISP','Internet reachability')}><Globe size={18} aria-hidden="true"/><span>Connection problems</span><ArrowUpRight size={14} aria-hidden="true"/></a>
        <a href="#Logs"><CircleAlert size={18} aria-hidden="true"/><span>System logs</span><ArrowUpRight size={14} aria-hidden="true"/></a>
      </nav>
      <SectionHeading title="Performance history" description="Choose the measurement to inspect, or compare all synchronized trends." />
      <div className="trend-controls" role="group" aria-label="Overview performance metric">
        {([['speed','Internet speed'],['cpu','Processor'],['memory','Memory'],['thermal','Temperature'],['all','All trends']] as const).map(([key,label])=>
          <Button key={key} variant={trend===key?'default':'outline'} aria-pressed={trend===key} onClick={()=>setTrend(key)}>{label}</Button>)}
      </div>
      <div className={trend==='all'?'trend-grid':'trend-single'}>
        {(trend==='speed'||trend==='all')&&<HistoryChart metric="network_mbps" title="Internet speed" unit=" Mbps" height={280} />}
        {(trend==='cpu'||trend==='all')&&<HistoryChart metric="cpu_pct" title="Processor utilization" height={280} />}
        {(trend==='memory'||trend==='all')&&<HistoryChart metric="mem_available_mib" title="Available memory" unit=" MiB" height={280} allowMemoryToggle />}
        {(trend==='thermal'||trend==='all')&&(hasTempHistory?<HistoryChart metric="temp_c" title="Thermal sensor" unit=" °C" height={280}/>:<Card title="Thermal sensor" description="Primary thermal zone reported by the router."><Empty title="No thermal readings">This device or snapshot did not report a valid temperature sensor.</Empty></Card>)}
      </div>
      <div>
        <Card title="Window traffic" description="Observed Internet traffic for the selected chart window.">
          <div className="window-usage-main"><span className="eyebrow">Combined observed traffic</span><strong>{bytes(windowTraffic?.total)}</strong><p className="muted small">{windowTraffic?.partial?'Incomplete historical data':windowTraffic?.approximate?'Approximate observed volume':'Selected window only'}</p></div>
          <div className="billing-breakdown"><div><span>Downloaded</span><strong>{bytes(windowTraffic?.rx)}</strong></div><div><span>Uploaded</span><strong>{bytes(windowTraffic?.tx)}</strong></div></div>
          <a className="health-link" href={sectionHref('Network','Billing cycle')}>Inspect billing and daily usage <ArrowUpRight size={15}/></a>
        </Card>
      </div>

      <details className="overview-details" open={detailsOpen} onToggle={e=>setDetailsOpen(e.currentTarget.open)}>
        <summary><Server size={17} aria-hidden="true"/> Extended router information <ChevronDown size={16} aria-hidden="true"/></summary>
        {detailsOpen&&<div className="overview-details-body">
          <QuickHealthSummary />
      <div className="two-col">
        <Card title="Observation quality" description="Clock source, sample interval, and boot session metadata.">
          <dl className="fields">
            <div>
              <dt>Temperature</dt>
              <dd className="mono">{fmt(tempC, ' °C')}</dd>
            </div>
            <div>
              <dt>Sample interval</dt>
              <dd className="mono">{fmt(latest?.elapsed_s, ' s', 2)}</dd>
            </div>
            {object(detail.cadence).sample_s !== undefined && (
              <div>
                <dt>Effective cadence</dt>
                <dd className="mono small">
                  {String(object(detail.cadence).sample_s)}s sample, {String(object(detail.cadence).connectivity_s ?? '—')}s probes,{' '}
                  {String(object(detail.cadence).detail_s ?? '—')}s detail
                </dd>
              </div>
            )}
            <div>
              <dt>Boot session</dt>
              <dd>
                <code>{String(object(latest).boot_id ?? '—')}</code>
              </dd>
            </div>
            <div>
              <dt>Clock source</dt>
              <dd>
                <span className={`badge ${latest?.observed_at ? 'good' : 'warn'}`}>
                  {latest?.observed_at ? 'Router NTP synced' : 'Server receipt only'}
                </span>
              </dd>
            </div>
          </dl>
        </Card>
        <Identity />
      </div>

      <Interfaces />
        </div>}
      </details>
    </>
  );
}

function BillingPreview(){
  const {query,cycleBytes,quotaGb,quotaPct,quotaEstimated,cycleStartStr,cycleEndStr,timezone,currentTotals}=useBillingSummary();
  return <Card title="Internet usage this cycle" className="billing-preview" description={import.meta.env.VITE_MONITOR_CHANNEL==='beta'?'Billing cycle at recorded preview cutoff':'Current billing cycle · independent of the selected history window'}>
    <QueryState {...query} empty={cycleBytes===null&&!currentTotals} emptyTitle="No billing usage yet" emptyMessage="Usage appears after WAN observations are collected.">
      <div className="billing-preview-number">{fmt(cycleBytes===null?null:cycleBytes/1e9,' GB',2)} <small>{quotaGb>0?'of '+quotaGb+' GB':'observed'}</small></div>
      {quotaPct!==null&&<ProgressBar percent={quotaPct} label="Current billing quota used" valueLabel={fmt(quotaPct,'%')}/>}
      <div className="billing-preview-split"><div><small>Downloaded</small><strong>{fmt(currentTotals?.rx==null?null:currentTotals.rx/1e9,' GB',2)}</strong></div><div><small>Uploaded</small><strong>{fmt(currentTotals?.tx==null?null:currentTotals.tx/1e9,' GB',2)}</strong></div></div>
      <p className="small muted">{cycleStartStr} → {cycleEndStr} (end exclusive) · {timezone}</p>
      {quotaEstimated&&<p className="small muted">Estimated from retained observations; incomplete or imported historical coverage.</p>}
    </QueryState>
    <a className="health-link" href={sectionHref('Network','Billing cycle')}>View quota and billing breakdown <ArrowUpRight size={15}/></a>
  </Card>;
}

function HealthPanel() {
  const {latest,openAlerts,alertsAvailable,range}=useMonitor();
  const detail=object(latest?.detail);
  const connectivity=object(detail.connectivity);
  const radios=rows(object(detail.wifi).radios);
  const stations=object(detail.wifi).interfaces_complete!==false&&radios.length&&radios.every(r=>{const n=num(r.stations);return n!==null&&Number.isSafeInteger(n)&&n>=0;})?radios.reduce((sum,r)=>sum+(num(r.stations)??0),0):null;
  const allServices=Object.values(object(detail.services));
  const services=allServices.filter(v=>typeof v==='boolean');
  const stopped=services.filter(v=>v===false).length;
  const unknownServices=allServices.length-services.length;
  const healthRows=[
    {label:'IPv4 connectivity',icon:Globe,probe:object(connectivity.ipv4)},
    {label:'IPv6 connectivity',icon:Globe,probe:object(connectivity.ipv6)},
    {label:'DNS resolver',icon:ShieldCheck,probe:object(connectivity.dns)},
    {label:'Gateway',icon:Activity,probe:object(connectivity.gateway)},
  ];
  return <Card className="overview-health" title="Network health" description={range.live?"Latest reported checks":"Checks from the selected historical observation"}>
    <div className="health-list">
      {healthRows.map(({label,icon:Icon,probe})=><div className="health-row" key={label}>
        <span className="health-symbol"><Icon size={16} aria-hidden="true"/></span>
        <span><strong>{label}</strong><small>{probeState(probe)==='reachable'?'Reachable':probeState(probe)==='failed'?'Failed':'Unavailable'}</small></span>
        <span className={probeState(probe)==='reachable'?'good':probeState(probe)==='failed'?'bad':'unknown'}>{fmt(probeState(probe)==='reachable'?probe.latency_ms:null,' ms')}</span>
      </div>)}
      <div className="health-row"><span className="health-symbol"><WifiIcon size={16} aria-hidden="true"/></span><span><strong>Wireless clients</strong><small>{radios.length?radios.length+' reported radios':'Radio data unavailable'}</small></span><span>{stations??'—'}</span></div>
      <div className="health-row"><span className="health-symbol"><Server size={16} aria-hidden="true"/></span><span><strong>Service checks</strong><small>{allServices.length?services.length+' known checks'+(unknownServices?' · '+unknownServices+' unknown':''):'Not reported'}</small></span><span className={stopped?'bad':services.length&&!unknownServices?'good':'unknown'}>{stopped?stopped+' stopped':services.length?unknownServices?'Known running':'All running':'—'}</span></div>
      <div className="health-row"><span className="health-symbol"><ShieldAlert size={16} aria-hidden="true"/></span><span><strong>Open alerts</strong><small>{alertsAvailable?range.live?'Current alert state':'Current alerts, not historical':'State unavailable'}</small></span><span className={openAlerts.length?'bad':'unknown'}>{alertsAvailable?openAlerts.length:'—'}</span></div>
    </div>
    <div className="health-footer"><a className="health-link" href={sectionHref('Internet & ISP','Internet reachability')}>Connectivity details <ArrowUpRight size={15}/></a><a className="health-link" href="#Wi-Fi">Wi-Fi details <ArrowUpRight size={15}/></a></div>
  </Card>;
}

function QuickHealthSummary() {
  const { latest } = useMonitor();
  const detail = object(latest?.detail);
  const connectivity = object(detail.connectivity);
  const services = object(detail.services);
  const wifi = object(detail.wifi);
  const radios = rows(wifi.radios);
  const totalStations = wifi.interfaces_complete!==false&&radios.length&&radios.every(r=>{const n=num(r.stations);return n!==null&&Number.isSafeInteger(n)&&n>=0;})?radios.reduce((sum,r)=>sum+(num(r.stations)??0),0):null;
  const probeKeys = ['ipv4', 'ipv6', 'gateway', 'dns'].filter((k) => connectivity[k]);
  const serviceEntries = Object.entries(services);

  if (!probeKeys.length && !serviceEntries.length && !radios.length) return null;

  return (
    <div className="two-col">
      <Card title="Reachability & wireless summary" description="Extended collectors from the selected observation.">
        <div className="stack">
          {probeKeys.length > 0 ? (
            <div className="probe-grid">
              {probeKeys.map((key) => {
                const probe = object(connectivity[key]);
                return (
                  <div className="kv-box" key={key}>
                    <span>{key === 'dns' ? 'DNS' : key === 'gateway' ? 'Gateway' : key.toUpperCase()}</span>
                    <strong>{fmt(probeState(probe)==='reachable'?probe.latency_ms:null, ' ms')}</strong>
                    <span className={`badge ${probeState(probe)==='reachable'?'good':probeState(probe)==='failed'?'bad':''}`} style={{ marginTop: 6 }}>
                      {probeState(probe)==='reachable'?'Reachable':probeState(probe)==='failed'?'Failed':'Unavailable'}
                    </span>
                  </div>
                );
              })}
            </div>
          ) : (
            <p className="muted small">Connectivity probes are not enabled or haven't reported in this boot.</p>
          )}
          {radios.length > 0 && (
            <div className="small muted">
              Wi-Fi: <strong>{radios.length}</strong> {radios.length === 1 ? 'radio' : 'radios'} active,{' '}
              <strong>{totalStations??'—'}</strong> associated {totalStations === 1 ? 'station' : 'stations'}.{' '}
              <a href="#Wi-Fi" style={{ color: 'var(--accent)', fontWeight: 500 }}>
                Open Wi-Fi details
              </a>
            </div>
          )}
        </div>
      </Card>

      <Card title="Service health" description="Status of core OpenWrt daemons and policy checks.">
        {serviceEntries.length > 0 ? (
          <div className="service-grid">
            {serviceEntries.map(([name, val]) => (
              <div className="service-tile" key={name}>
                <span>{name}</span>
                <span className={`badge ${val === true ? 'good' : val === false ? 'bad' : ''}`}>
                  {val === true ? 'Running' : val === false ? 'Stopped' : 'Unknown'}
                </span>
              </div>
            ))}
          </div>
        ) : (
          <Empty title="No service checks reported" />
        )}
      </Card>
    </div>
  );
}

function Identity() {
  const { device, latest } = useMonitor();
  const q = useQuery(
    () =>
      db!
        .from('boot_sessions')
        .select('inventory,boot_id,first_seen_at')
        .eq('device_id', device!.id)
        .eq('boot_id', latest?.boot_id??'00000000-0000-0000-0000-000000000000')
        .order('first_seen_at', { ascending: false })
        .limit(1),
    [device?.id, latest?.boot_id],
  );
  return (
    <Card title="System identity" description="Reported hardware and firmware inventory from the selected observation’s boot.">
      <QueryState {...q} empty={!q.data?.length}>
        <Fields value={q.data?.[0]?.inventory} />
      </QueryState>
    </Card>
  );
}
