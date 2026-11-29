import { ShieldAlert, Cpu, Database, ArrowDownUp, Timer, ArrowUpRight, Wifi as WifiIcon, Globe } from 'lucide-react';
import { useMonitor, useQuery } from '../lib/data';
import { db, ownerApi } from '../lib/client';
import { bytes, date, fmt, formatMbps, mib, num, object, rate, relativeAge, rows, ruleCategoryLabel, sentenceCase, sumWindowTraffic, uptime } from '../lib/model';
import { Card, Empty, QueryState } from '../components/ui/primitives';
import { Fields, HistoryChart, Interfaces } from '../components/Shared';
import { ActionButton } from '../components/Actions';
import { MetricTile, SectionHeading } from '../components/Workspace';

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
  const { latest, device, history, openAlerts, refreshAlerts, zone, alertsAvailable } = useMonitor();
  const memTotal = num(latest?.mem_total_kb);
  const memAvail = num(latest?.mem_available_kb);
  const memPct = memTotal && memAvail !== null ? ((memTotal - memAvail) / memTotal) * 100 : null;
  const cpuPct = num(latest?.cpu_pct);
  const tempC = num(latest?.temp_c);
  const rxMbps = rate(latest?.rx_bytes_delta, latest?.elapsed_s);
  const txMbps = rate(latest?.tx_bytes_delta, latest?.elapsed_s);
  const detail = object(latest?.detail);
  const coreCount = Object.keys(object(object(detail.cpu).cores)).length;
  const hasTempHistory = tempC !== null || history.some((s) => num(s.temp_c) !== null);
  const criticalAlerts = openAlerts.some((a) => a.severity === 'critical');
  const windowTraffic = sumWindowTraffic(history);

  return (
    <>
      {alertsAvailable===false&&openAlerts.length===0&&<div className="notice warn" role="status">Alert status unavailable. The current open-alert count has not been confirmed. <a href="#Alerts">View alerts</a></div>}
      {openAlerts.length > 0 && (
        <div className={`alert-strip ${criticalAlerts ? '' : 'warn'}`} role="region" aria-label="Active alerts">
          <div className="alert-strip-head">
            <span className="alert-strip-title">
              <ShieldAlert size={16} />
              {openAlerts.length} open {openAlerts.length === 1 ? 'alert' : 'alerts'} on this router{alertsAvailable===false?' · last known list':''}
            </span>
            <a className="button sm" href="#Alerts">
              Manage alerts
            </a>
          </div>
          <div className="alert-strip-items">
            {openAlerts.slice(0, 3).map((a) => (
              <div className="alert-strip-item" key={a.id}>
                <div>
                  <span className={`badge ${a.severity === 'critical' ? 'bad' : a.severity === 'warning' ? 'warn' : 'info'}`}>
                    {sentenceCase(a.severity)}
                  </span>{' '}
                  <span className="badge">{ruleCategoryLabel(a.rule_key)}</span>{' '}
                  <span>{a.message}</span>{' '}
                  <span className="muted small">· {relativeAge(a.opened_at)} ({date(a.opened_at, zone)})</span>
                </div>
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
            ))}
          </div>
        </div>
      )}

      {device && (Number(device.dropped_samples || 0) > 0 || Number(device.dropped_logs || 0) > 0 || device.storage_degraded_at) && (
        <div className="notice warn" role="status">
          <strong>Telemetry notice:</strong>{' '}
          {device.storage_degraded_at
            ? `Cloud storage budget guard activated (${date(device.storage_degraded_at, zone, true)}); low-priority detail and logs may be skipped.`
            : `Cumulative router/cloud drops recorded: ${Number(device.dropped_samples || 0)} samples, ${Number(device.dropped_logs || 0)} logs.`}
        </div>
      )}

      <SectionHeading title="At a glance" description="The selected router's latest observation, with direct access to detailed diagnostics." />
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
      <div className="overview-context">
        <div><span className="eyebrow">Selected window traffic</span><strong>{windowTraffic ? bytes(windowTraffic.total) : '—'}</strong><p>{windowTraffic?.approximate?'Approximate observed volume':'Observed uplink volume'}</p></div>
        <a href="#Network"><ArrowDownUp size={18}/><span><strong>Monthly billing</strong><small>Current and previous cycles</small></span><ArrowUpRight size={15}/></a>
        <a href="#Wi-Fi"><WifiIcon size={18}/><span><strong>Connected devices</strong><small>Wireless stations and signals</small></span><ArrowUpRight size={15}/></a>
        <a href="#Internet%20%26%20ISP"><Globe size={18}/><span><strong>Internet health</strong><small>DNS and reachability</small></span><ArrowUpRight size={15}/></a>
      </div>
      <SectionHeading title="Performance trends" description="History for the shared time window. Gaps represent unavailable observations." />
      <div className="two-col">
        <HistoryChart metric="cpu_pct" title="Processor utilization" height={240} />
        <HistoryChart metric="mem_available_mib" title="Available memory" unit=" MiB" height={240} allowMemoryToggle />
      </div>

      <div className="two-col">
        <HistoryChart metric="network_mbps" title="Internet speed" unit=" Mbps" height={240} />
        {hasTempHistory ? (
          <HistoryChart metric="temp_c" title="Thermal sensor" unit=" °C" height={240} />
        ) : (
          <Card title="Thermal sensor" description="Primary thermal zone reported by the router.">
            <Empty title="No thermal readings">This device or snapshot did not report a valid temperature sensor.</Empty>
          </Card>
        )}
      </div>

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
    </>
  );
}

function QuickHealthSummary() {
  const { latest } = useMonitor();
  const detail = object(latest?.detail);
  const connectivity = object(detail.connectivity);
  const services = object(detail.services);
  const wifi = object(detail.wifi);
  const radios = rows(wifi.radios);
  const totalStations = radios.every(r=>num(r.stations)!==null)?radios.reduce((sum,r)=>sum+(num(r.stations)??0),0):null;
  const probeKeys = ['ipv4', 'ipv6', 'gateway', 'dns'].filter((k) => connectivity[k]);
  const serviceEntries = Object.entries(services);

  if (!probeKeys.length && !serviceEntries.length && !radios.length) return null;

  return (
    <div className="two-col">
      <Card title="Reachability & wireless summary" description="Quick snapshot from the latest extended collectors.">
        <div className="stack">
          {probeKeys.length > 0 ? (
            <div className="probe-grid">
              {probeKeys.map((key) => {
                const probe = object(connectivity[key]);
                return (
                  <div className="kv-box" key={key}>
                    <span>{key === 'dns' ? 'DNS' : key === 'gateway' ? 'Gateway' : key.toUpperCase()}</span>
                    <strong>{fmt(probe.latency_ms, ' ms')}</strong>
                    <span className={`badge ${probe.reachable === true ? 'good' : probe.reachable === false ? 'bad' : ''}`} style={{ marginTop: 6 }}>
                      {probe.reachable === true ? 'Reachable' : probe.reachable === false ? 'Unreachable' : 'Unknown'}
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
        .order('first_seen_at', { ascending: false })
        .limit(1),
    [device?.id, latest?.boot_id],
  );
  return (
    <Card title="System identity" description="Reported hardware and firmware inventory from the most recent boot.">
      <QueryState {...q} empty={!q.data?.length}>
        <Fields value={q.data?.[0]?.inventory} />
      </QueryState>
    </Card>
  );
}

