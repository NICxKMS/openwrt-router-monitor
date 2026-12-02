import { useMemo, useState } from 'react';
import { bytes, fmt, mib, num, object, rows, type Row } from '../lib/model';
import { CollectorLag, DataTable } from './Shared';
import { Card, Empty } from './ui/primitives';
import { LocalSearch } from './Workspace';

type Sort = 'cpu' | 'memory' | 'pss' | 'name' | 'auto';
function completePss(group: Row | undefined) {
  const count = num(group?.count), measured = num(group?.pss_count);
  return count !== null && count > 0 && measured === count ? num(group?.pss_kb) : null;
}
function chargedMemory(row: Row) {
  return row.memory_state === 'active' ? num(row.memory_bytes) : null;
}
function memoryState(value: unknown) {
  switch (value) {
    case 'active': return 'Observed instances accounted';
    case 'partial': return 'Partial controller coverage';
    case 'inactive': return 'Controller inactive';
    default: return 'Not verified';
  }
}

export function ServiceResources({ detail, focus }: { detail: Row; focus: 'cpu' | 'memory' }) {
  const report = object(detail.service_resources);
  const [query, setQuery] = useState('');
  const [sort, setSort] = useState<Sort>(focus === 'memory' ? 'auto' : 'cpu');
  const effectiveSort = sort === 'auto' ? (rows(report.rows).some(r => chargedMemory(r) !== null) ? 'memory' : 'pss') : sort;
  const data = useMemo(() => {
    const groups = new Map(rows(detail.process_groups).filter(g => g.kind === 'service').map(g => [String(g.name), g]));
    return rows(report.rows).map(row => {
      const group = groups.get(String(row.name));
      return { ...row, pss_kb: completePss(group), partial_pss_kb: num(group?.pss_kb), pss_count: num(group?.pss_count), process_count: num(group?.count) } as Row;
    }).filter(row => String(row.name).toLowerCase().includes(query.trim().toLowerCase()))
      .sort((a, b) => {
        const score = (r: Row) => effectiveSort === 'cpu' ? num(r.cpu_pct) : effectiveSort === 'pss' ? num(r.pss_kb) : chargedMemory(r);
        return (effectiveSort === 'name' ? 0 : (score(b) ?? -1) - (score(a) ?? -1)) || String(a.name).localeCompare(String(b.name));
      });
  }, [detail.process_groups, report.rows, query, effectiveSort]);
  if (!Object.keys(report).length) return null;
  const reported = num(report.reported_services), mapped = num(report.discovered_services), omitted = num(report.omitted_or_unverified);
  return <Card title="Native service resources" description="CPU and charged memory for native procd service parents, including their descendants. Process PSS is a separate measurement, not an additional memory charge." action={<CollectorLag uptimeKey="service_resources_uptime_s" label="Service cgroups" />}>
    {reported !== null && mapped !== null && <p className="small muted">{reported} of {mapped} mapped services reported.{omitted !== null && omitted > 0 ? ` ${omitted} outside the reporting limit or not verified.` : ''}{report.mapping_limit_reached === true ? ' The PID mapping was bounded.' : ''}</p>}
    {rows(report.rows).length > 0 ? <>
      <div className="process-controls">
        <LocalSearch value={query} onChange={setQuery} label="Search native services" placeholder="Search service…" />
        <label>Sort by<select value={sort} onChange={e => setSort(e.target.value as Sort)}><option value="auto">Automatic memory ranking</option><option value="cpu">Whole-router CPU</option><option value="memory">Verified charged RAM</option><option value="pss">PSS of scanned group</option><option value="name">Service name</option></select></label>
      </div>
      {sort === 'auto' && <p className="small muted">Ranked by {effectiveSort === 'memory' ? 'verified charged RAM' : 'PSS of scanned groups (no verified charges)'}. Incomplete values are not ranked as full totals.</p>}
      {data.length ? <DataTable mobileCards data={data} columns={[
        { key: 'name', label: 'Service' },
        { key: 'cpu_pct', label: 'Router CPU', render: (v, row) => <><strong>{fmt(v, '%', 1)}</strong>{num(row.core_equivalent_pct) !== null && <small className="muted"> · {fmt(row.core_equivalent_pct, '%', 1)} of one core</small>}</> },
        { key: 'memory_bytes', label: 'Cgroup RAM', render: (v, row) => <><strong>{num(v) === null ? '—' : bytes(num(v))}</strong><small className="muted"> · {memoryState(row.memory_state)}</small></> },
        { key: 'pss_kb', label: 'Process PSS', render: (v, row) => num(v) !== null ? mib(num(v)) : num(row.partial_pss_kb) !== null ? `${mib(num(row.partial_pss_kb))} (partial)` : '—' },
        { key: 'details', label: 'Accounting detail', render: (_v, row) => <details><summary>Inspect</summary><dl className="small">
          <dt>CPU interval</dt><dd>{fmt(row.window_s, ' s', 1)}</dd>
          <dt>Observed instances with memory readings</dt><dd>{String(row.memory_instances ?? '—')} / {String(row.verified_instances ?? '—')}</dd>
          <dt>Charged peak / swap</dt><dd>{bytes(num(row.peak_bytes))} / {bytes(num(row.swap_bytes))}</dd>
          <dt>Anonymous / file cache / kernel</dt><dd>{bytes(num(row.anon_bytes))} / {bytes(num(row.file_bytes))} / {bytes(num(row.kernel_bytes))}</dd>
          <dt>Slab (overlaps kernel)</dt><dd>{bytes(num(row.slab_bytes))}</dd>
          <dt>Cgroup OOM / OOM kills (lifetime)</dt><dd>{String(row.oom ?? '—')} / {String(row.oom_kill ?? '—')}</dd>
        </dl></details> },
      ]} /> : <Empty title="No matching services">Change the search to show the reported services.</Empty>}
      <p className="small muted">Cgroup CPU measures consumed CPU time over the reported interval. 100% of one core corresponds to 25% of a four-core router when all four cores are online. Charged RAM may include file cache and kernel memory. Partial charges are not used to rank verified memory. Process PSS covers scanned tasks, not necessarily the complete service. It comes from a separate, bounded process scan and may be partial or sampled at a different time. Do not sum these columns.</p>
    </> : <Empty title="Native service accounting unavailable">No verified service parent counters were reported in this collection. Existing process measurements remain available below when supported.</Empty>}
  </Card>;
}

export function MonitorResources({detail}:{detail:Row}){
  const report=object(detail.service_resources);
  if(report.agent_membership_verified===undefined)return null;
  const row=report.agent_membership_verified===true?rows(report.rows).find(r=>r.name==='nicx-telemetry'):undefined;
  return <Card title="Monitoring service overhead" description="Native service cgroup accounting, including collectors and upload subprocesses charged to the service. No separate process scan." action={<CollectorLag uptimeKey="service_resources_uptime_s" label="Monitor service"/>}>
    {row?<><dl className="fields">
      <div><dt>Whole-router CPU share</dt><dd>{fmt(row.cpu_pct,'%',2)}</dd></div>
      <div><dt>CPU observation interval</dt><dd>{fmt(row.window_s,' s',1)}</dd></div>
      <div><dt>Charged service RAM</dt><dd>{row.memory_state==='active'?bytes(num(row.memory_bytes)):'—'}</dd></div>
      <div><dt>Memory coverage</dt><dd>{memoryState(row.memory_state)}</dd></div>
    </dl><p className="small muted">Charges include descendants and may include kernel memory and file cache. Partial memory charges are not presented as a complete service total.</p></>:<Empty title="Monitor service accounting unavailable">The agent's own procd cgroup membership or counters could not be verified.</Empty>}
  </Card>;
}

export function CollectorHealth({detail}:{detail:Row}){
  const health=object(detail.monitor_health);
  if(!Object.keys(health).length)return null;
  const workers=rows(health.workers);
  const labels:Record<string,string>={detail:'System detail',process:'Service and process scan',wifi:'Wireless',probe:'Connectivity probes',qdisc:'Queue disciplines'};
  return <Card title="Collector health" description="Worker activity at the last health observation and session totals. Elapsed time includes command waits, not CPU usage." action={<CollectorLag uptimeKey="monitor_health_uptime_s" label="Collector health"/>}>
    <dl className="fields">
      <div><dt>Attempted request bodies</dt><dd>{bytes(num(health.attempted_body_bytes))}</dd></div>
      <div><dt>Acknowledged request bodies</dt><dd>{bytes(num(health.acknowledged_body_bytes))}</dd></div>
      {num(health.acknowledged_body_bytes_saved)!==null&&<div><dt>Acknowledged compression savings</dt><dd>{bytes(num(health.acknowledged_body_bytes_saved))}</dd></div>}
      <div><dt>Successful / failed uploads</dt><dd>{fmt(health.successful_uploads,'',0)} / {fmt(health.failed_uploads,'',0)}</dd></div>
    </dl>
    {workers.length?<DataTable mobileCards data={workers} columns={[
      {key:'name',label:'Worker',render:v=>labels[String(v)]??String(v)},
      {key:'state',label:'Observed state',render:v=>(({running:'Running',due:'Due',waiting:'Waiting',unknown:'Unknown'} as Record<string,string>)[String(v)]??'Unknown')},
      {key:'launched',label:'Started'},
      {key:'completed',label:'Completed runs'},
      {key:'unrecorded_runs',label:'Unrecorded completions'},
      {key:'age',label:'Last completion age',render:(_v,r)=>{const end=num(r.finished_uptime_s),at=num(detail.monitor_health_uptime_s);return fmt(end!==null&&at!==null&&at>=end?at-end:null,' s',1);}},
      {key:'exit_failures',label:'Nonzero exits'},
      {key:'duration',label:'Last elapsed',render:(_v,r)=>{const a=num(r.started_uptime_s),b=num(r.finished_uptime_s);return fmt(a!==null&&b!==null&&b>=a?b-a:null,' s',2);}},
      {key:'exit_code',label:'Last exit'}
    ]}/>:<Empty title="No worker observations yet"/>}
    <p className="small muted">Session counters reset when the agent restarts. Unrecorded completions may indicate interruption or failed publication, not a known exit code. State and completion age refer to the health snapshot, not live polling. A successful worker exit can still contain unavailable measurements. Body sizes include retries when attempted, but exclude headers, TLS, response traffic and other network overhead; they are not measured wire usage.</p>
  </Card>;
}

const labels: Record<string, string> = {
  pss: 'Process proportional memory (PSS)',
  psi: 'CPU pressure interface',
  slab: 'Slab allocator statistics',
  allocation_profiling: 'Kernel allocation profiling',
  task_delay: 'Task delay accounting',
  scheduler_stats: 'Scheduler statistics',
  service_memory: 'Service memory controller',
};
const states: Record<string, string> = {
  active: 'Available / active', inactive: 'Inactive', interface_exposed: 'Interface exposed',
  interface_unavailable: 'Interface unavailable', not_compiled: 'Not compiled',
  permission_unavailable: 'Permission unavailable', temporarily_unavailable: 'Read failed', unknown: 'Unknown',
};
export function KernelCapabilityDetails({ detail }: { detail: Row }) {
  const caps = object(detail.kernel_capabilities);
  if (!Object.keys(caps).length) return null;
  return <details className="small">
    <summary>Kernel accounting capabilities</summary>
    <p className="muted">Compiled support and observed runtime state are independent. Interface exposure does not prove that every service or field can be measured.</p>
    <CollectorLag uptimeKey="kernel_capabilities_uptime_s" label="Capability report" />
    <DataTable mobileCards data={Object.entries(caps).map(([key, v]) => ({ name: labels[key] ?? key, ...object(v) }))} columns={[
      { key: 'name', label: 'Capability' },
      { key: 'compiled', label: 'Kernel config', render: v => v === 'y' ? 'Built in' : v === 'm' ? 'Module' : v === 'n' ? 'Disabled' : 'Unknown' },
      { key: 'state', label: 'Runtime', render: v => states[String(v)] ?? 'Unknown' },
    ]} />
    <p className="muted">Optional accounting is administrator-controlled. The monitor never enables controllers, changes diagnostic sysctls, or modifies boot parameters.</p>
  </details>;
}
