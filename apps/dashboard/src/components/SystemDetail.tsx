import { bytes, fmt, mib, num, object, rows, sentenceCase, type Row } from '../lib/model';
import { CollectorLag, DataTable } from './Shared';
import { Card, Empty } from './ui/primitives';
import { DiagnosticDisclosure } from './Workspace';

const cpuStates = [
  ['user', 'User'], ['nice', 'Low priority'], ['system', 'Kernel'], ['idle', 'Idle'],
  ['iowait', 'I/O wait'], ['irq', 'Hardware IRQ'], ['softirq', 'Software IRQ'],
  ['steal', 'Steal'], ['guest', 'Guest'], ['guest_nice', 'Low-priority guest'],
];

export function CpuBreakdown({ detail }: { detail: Row }) {
  const cpu = object(detail.cpu);
  const modes = object(cpu.modes);
  const cores = Object.entries(object(cpu.core_modes));
  const scheduler = object(cpu.scheduler);
  const frequencies = rows(detail.cpu_frequency);
  const softirq = object(detail.cpu_softirq);
  const tasks = rows(detail.processes_cpu);
  const hardware = object(detail.hardware);
  const irqCpuIds = Array.isArray(hardware.irq_cpu_ids) ? hardware.irq_cpu_ids : [];

  if (!Object.keys(modes).length && !cores.length && !Object.keys(scheduler).length && !tasks.length && !frequencies.length && !Object.keys(softirq).length && !rows(object(detail.hardware).irq_rows).length) return null;
  return (
    <>
        <Card title="Top tasks by CPU" description="Share of total machine CPU between process samples. Short-lived tasks may finish between samples." action={<CollectorLag uptimeKey="processes_uptime_s" label="Tasks" />}>
          {tasks.length ? <DataTable data={tasks.map((task) => ({ ...task, id: String(task.pid) }))} columns={[
            { key: 'name', label: 'Task' },
            { key: 'pid', label: 'PID' },
            { key: 'cpu_pct', label: 'CPU', render: (value) => fmt(value, '%', 1) },
          ]} /> : <Empty title="No task CPU interval yet" />}
        </Card>
      <DiagnosticDisclosure title="Advanced CPU diagnostics" description="CPU states, scheduler counters, IRQ distribution and frequency policies.">
      <Card title="CPU time by state" description={num(cpu.window_s)!==null?`Share of CPU ticks over ${fmt(cpu.window_s,' s',1)}. I/O wait and idle are excluded from utilization; guest time is split out of user and nice.`:'Share of CPU ticks between observations; exact interval unknown.'}>
        {Object.keys(modes).length || cores.length ? (
          <DataTable
            data={cpuStates.map(([key, state], index) => ({
              state, total: modes[key],
              ...Object.fromEntries(cores.map(([core, values]) => [core, Array.isArray(values) ? values[index] : undefined])),
            }))}
            columns={[
              { key: 'state', label: 'State' },
              { key: 'total', label: 'All cores', render: (value) => fmt(value, '%', 1) },
              ...cores.map(([key]) => ({
                key, label: key.toUpperCase(), render: (value: unknown) => fmt(value, '%', 1),
              })),
            ]}
          />
        ) : <Empty title="Waiting for a second CPU sample" />}
      </Card>
        <Card title="Scheduler and interrupts" description="Runnable and blocked tasks are current counts. Other counters accumulate since boot.">
          <DataTable data={[
            ...[
              ['procs_running', 'Runnable tasks'], ['procs_blocked', 'Tasks blocked on I/O'],
              ['ctxt', 'Context switches'], ['intr', 'Hardware interrupts'],
              ['softirq', 'Software interrupts'], ['processes', 'Tasks created'],
            ].filter(([key]) => scheduler[key] != null).map(([key, label]) => ({ label, count: scheduler[key] })),
            ...Object.entries(softirq).map(([label, count]) => ({ label, count })),
          ]} columns={[{ key: 'label', label: 'Counter' }, { key: 'count', label: 'Count' }]} />
        </Card>
      {rows(object(detail.hardware).irq_rows).length>0 && <Card title="Network interrupt distribution" description="Allowlisted Qualcomm/network IRQ events, not CPU time. Counts since boot; changes over the observed interval." action={<CollectorLag uptimeKey="hardware_uptime_s" label="IRQ" />}>
        <p className="small muted">{irqCpuIds.length ? irqCpuIds.map(id=>`CPU ${id}`).join(' / ') : 'CPU ordering not reported'} · {num(hardware.irq_window_s)!==null ? fmt(hardware.irq_window_s,' s',1) : 'Interval unavailable'}{Number(hardware.irq_invalid)>0 || Number(hardware.irq_omitted)>0 ? ' · Some rows omitted or invalid' : ''}</p>
        <DataTable data={rows(object(detail.hardware).irq_rows).map(r=>({...r,id:String(r.irq)}))} columns={[
          {key:'irq',label:'IRQ'},{key:'action',label:'Action'},
          {key:'counts',label:'Per-core counts',render:v=>Array.isArray(v)?v.join(' / '):'—'},
          {key:'delta',label:'Per-core interval changes',render:v=>Array.isArray(v)?v.map(n=>num(hardware.irq_window_s)!==null?n??'—':'—').join(' / '):'—'},
        ]}/>
      </Card>}
      {frequencies.length > 0 && <Card title="CPU frequency" action={<CollectorLag uptimeKey="detail_uptime_s" label="Frequency" />}>
        <DataTable data={frequencies} columns={[
          { key: 'policy', label: 'Policy' },
          ...[['cur', 'Reported'], ['min', 'Minimum'], ['max', 'Maximum']].map(([field, label]) => ({
            key: `scaling_${field}_freq`, label,
            render: (value: unknown) => { const khz = num(value); return khz === null ? '—' : fmt(khz / 1000, ' MHz', 0); },
          })),
        ]} />
      </Card>}
      </DiagnosticDisclosure>
    </>
  );
}

const accountingLabels: Record<string, string> = {
  total: 'Linux-managed RAM',
  free: 'Free pages',
  available: 'Available (overlapping estimate)',
  anonymous: 'Anonymous process pages',
  shared_and_tmpfs: 'Shared memory and tmpfs',
  file_cache: 'File cache excluding shared memory',
  block_buffers: 'Block buffers',
  slab: 'Slab caches',
  other_reclaimable_kernel: 'Other reclaimable kernel memory',
  kernel_stacks: 'Kernel stacks',
  shadow_call_stacks: 'Shadow call stacks',
  page_tables: 'Page tables',
  secondary_page_tables: 'Secondary page tables',
  per_cpu: 'Per-CPU memory',
  hugetlb: 'Reserved huge pages',
  measured_categories: 'Sum of measured categories',
  counter_difference: 'Unattributed / counter difference',
};

export function MemoryBreakdown({ memory }: { memory: Row }) {
  const accounting = object(memory.accounting_kb);
  const kernel = object(memory.kernel_kb);
  const dtRam = num(memory.dt_ram_bytes);
  const managed = num(accounting.total);
  const reservations = rows(memory.reservations);
  const zones = rows(memory.zones);
  const buddy = rows(memory.free_blocks);
  const slab = rows(memory.slab);
  const allocations = rows(memory.allocinfo);
  const zram = rows(memory.zram);
  const swap = object(memory.swap);
  const sockets = object(memory.sockets);
  const socketTotal = num(sockets.used ?? object(sockets.sockets).used);
  const socketRows: Row[] = Object.entries(sockets).flatMap(([name, entry]) => (
    name === 'used' || name === 'sockets' ? [] : [{ name: sentenceCase(name), ...object(entry) }]
  ));
  if (socketTotal !== null) socketRows.unshift({ name: 'All sockets', used: socketTotal });

  if (!Object.keys(accounting).length) return <Card title="Linux RAM accounting"><Empty title="Detailed accounting not reported">Wait for the detailed memory collector, or update the router agent to a supported release.</Empty></Card>;
  const measured=num(accounting.measured_categories), difference=num(accounting.counter_difference);
  const categoryKeys=['free','anonymous','shared_and_tmpfs','file_cache','block_buffers','slab','other_reclaimable_kernel','kernel_stacks','shadow_call_stacks','page_tables','secondary_page_tables','per_cpu','hugetlb'];
  const missingCategories=categoryKeys.filter(k=>num(accounting[k])===null);
  const groups=[
    {label:'Free pages',keys:['free'],color:'free'},
    {label:'Anonymous userspace',keys:['anonymous'],color:'anonymous'},
    {label:'Shared memory & tmpfs',keys:['shared_and_tmpfs'],color:'shared'},
    {label:'File cache & buffers',keys:['file_cache','block_buffers'],color:'cache'},
    {label:'Kernel & slab',keys:categoryKeys.slice(5),color:'kernel'},
  ].map(g=>({...g,value:g.keys.reduce((sum,k)=>sum+(num(accounting[k])??0),0)}));
  const partition=managed!==null&&managed>0&&measured!==null&&difference!==null&&difference>=0&&
    categoryKeys.every(k=>num(accounting[k])===null||Number(accounting[k])>=0)&&Math.abs(groups.reduce((n,g)=>n+g.value,0)-measured)<1&&Math.abs(measured+difference-managed)<1;
  const segments=[...groups,{label:'Unattributed',value:difference??0,color:'unattributed'}];
  return (
    <>
      <Card title="Linux RAM accounting" description="The counter difference is unattributed Linux-managed RAM, not automatically driver memory. Available is an overlapping reclaimability estimate; do not add it to measured categories. Negative differences can occur from overlapping or changing counters." action={<CollectorLag uptimeKey="detail_uptime_s" label="RAM accounting" />}>
          <div className="accounting-totals"><div><span>Linux-managed</span><strong>{mib(managed)}</strong></div><div><span>Accounted categories</span><strong>{mib(measured)}</strong></div><div><span>Unattributed difference</span><strong>{mib(difference)}</strong></div></div>
          {partition ? <div className="ram-composition">
            <div className="ram-stack" role="img" aria-label="Linux-managed memory accounting categories">{segments.filter(g=>g.value>0).map(g=><div key={g.color} className={'ram-segment '+g.color} style={{width:(g.value/managed!*100)+'%'}} title={g.label+': '+mib(g.value)}/>)}</div>
            <div className="ram-legend">{segments.filter(g=>g.value>0).map(g=><div key={g.color}><i className={'ram-segment '+g.color} aria-hidden="true"/><span>{g.label}</span><strong>{mib(g.value)}</strong></div>)}</div>
          </div> : <p className="notice warn">A complete nonnegative partition is not available. Individual reported counters remain below; no proportional allocation is invented.</p>}
          {missingCategories.length>0&&<p className="small muted">Not reported: {missingCategories.map(k=>accountingLabels[k]).join(', ')}. These counters are not assumed to be zero; unmeasured RAM may also appear in the counter difference when that difference is reported.</p>}
          <details className="inline-evidence"><summary>Show individual RAM counters</summary><DataTable data={Object.entries(accountingLabels).map(([key,label])=>({label,value:accounting[key]}))} columns={[{ key: 'label', label: 'Category' }, { key: 'value', label: 'Memory', render: (v) => { const kb = num(v); return kb===null?'Not reported':bytes(kb*1024); } }]} /></details>
        </Card>
      <DiagnosticDisclosure title="Advanced RAM diagnostics" description="Firmware reservations, allocator internals, slab, swap and sockets.">
      <div className="two-col">
        <Card title="Firmware memory reservations" description="Regions declared in the running device tree. Reusable regions can also appear in Linux RAM counters.">
          {dtRam !== null && (
            <div className="physical-summary"><div><span>Device-tree RAM</span><strong>{bytes(dtRam)}</strong></div>{managed!==null&&<div><span>Difference from Linux-managed</span><strong>{bytes(dtRam-managed*1024)}</strong></div>}</div>
          )}
          {reservations.length ? <DataTable data={reservations.map((region, index) => ({ ...region, id: region.id ?? `reservation-${index}` }))} columns={[
            { key: 'name', label: 'Region' },
            { key: 'bytes', label: 'Size', render: bytes },
            { key: 'no_map', label: 'Mapping', render: (value, row) => row.reusable ? 'Reusable' : value ? 'Excluded from linear map' : 'Reserved' },
          ]} /> : <Empty title="No named reservations reported" />}
        </Card>
        <Card title="Kernel memory counters" description="These counters overlap other memory views.">
          <DataTable data={Object.entries(kernel).map(([counter, value]) => ({ counter, value }))} columns={[
            { key: 'counter', label: 'Counter' }, { key: 'value', label: 'Memory', render: (v) => { const kb = num(v); return bytes(kb === null ? null : kb * 1024); } },
          ]} />
        </Card>
      </div>
      <Card title="Free page blocks" description={`Counts by block order, starting at order 0. Base page size ${num(memory.page_kb) ?? 'unknown'} KiB.`}>
          {zones.length ? <DataTable data={zones.map((zone) => ({ ...zone, ...buddy.find((row) => row.zone === zone.zone) }))} columns={[
            { key: 'zone', label: 'Zone' }, { key: 'present', label: 'Present pages' }, { key: 'managed', label: 'Managed pages' },
            { key: 'free', label: 'Free pages' }, { key: 'min', label: 'Minimum' }, { key: 'low', label: 'Low' }, { key: 'high', label: 'High' },
            { key: 'blocks_by_order', label: 'Free blocks by order', render: (v) => Array.isArray(v) ? v.join(' / ') : '—' },
          ]} /> : <Empty title="Page-zone counters unavailable" />}
        </Card>
      <div className="two-col">
        <Card title="Largest slab caches" description="Backing pages include capacity that is currently unused.">
          {slab.length ? <DataTable data={slab} columns={[
            { key: 'name', label: 'Cache' }, { key: 'allocated_bytes', label: 'Backing RAM', render: bytes },
            { key: 'active_object_bytes', label: 'Live objects', render: bytes },
          ]} /> : <Empty title="Slab cache sizes unavailable" />}
        </Card>
        <Card title="Largest kernel allocation sites" description="Largest accurately tracked allocations by source line. Allocation-site and slab totals can overlap.">
          {allocations.length ? <DataTable data={allocations} columns={[
            { key: 'name', label: 'Source line', render: (value) => <code style={{ overflowWrap: 'anywhere' }}>{String(value)}</code> },
            { key: 'allocated_bytes', label: 'Live allocation', render: bytes },
            { key: 'allocations', label: 'Count' },
          ]} /> : <Empty title="No allocation sites reported" />}
        </Card>
      </div>
      <div className="two-col">
        <Card title="Swap and compressed RAM" description={`Swap capacity ${mib(num(swap.total_kb))}. Free swap ${mib(num(swap.free_kb))}.`}>
          {zram.length ? <DataTable data={zram} columns={[
            { key: 'name', label: 'Device' }, { key: 'original_bytes', label: 'Original data', render: bytes },
            { key: 'compressed_bytes', label: 'Compressed data', render: bytes },
            { key: 'allocated_bytes', label: 'Actual RAM', render: bytes },
            { key: 'peak_bytes', label: 'Peak RAM', render: bytes },
          ]} /> : <Empty title="No zram device reported" />}
        </Card>
        <Card title="Network socket memory" description="TCP and UDP memory counters are in pages. Fragment memory is in bytes.">
          <DataTable data={socketRows} columns={[
            { key: 'name', label: 'Socket class' }, { key: 'inuse', label: 'In use' }, { key: 'used', label: 'Sockets' },
            { key: 'mem', label: 'Pages' }, { key: 'memory', label: 'Fragment memory', render: bytes },
          ]} />
        </Card>
      </div>
      </DiagnosticDisclosure>
    </>
  );
}
