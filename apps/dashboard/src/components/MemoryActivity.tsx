import { bytes, fmt, mib, num, object, rows, vmstatLabel, type Row } from '../lib/model';
import { DataTable } from './Shared';
import { Card, Empty } from './ui/primitives';
import { useMonitor } from '../lib/data';

const eventLabels: Record<string,string> = {
  pgscan_direct:'Direct reclaim pages scanned', pgsteal_direct:'Direct reclaim pages freed',
  pgscan_kswapd:'Background reclaim pages scanned', pgsteal_kswapd:'Background reclaim pages freed',
  pgscan_proactive:'Proactive reclaim pages scanned', pgsteal_proactive:'Proactive reclaim pages freed',
  compact_stall:'Compaction stalls', compact_fail:'Failed compactions', compact_success:'Successful compactions',
  workingset_refault_anon:'Anonymous working-set refaults', workingset_refault_file:'File working-set refaults',
};
const priority=['oom_kill','pgmajfault','pgscan_direct','pgsteal_direct','pswpin','pswpout','compact_stall','compact_fail'];
function eventLabel(name: unknown) {
  const key=String(name);
  return eventLabels[key] ?? (key.startsWith('allocstall_') ? 'Allocation stalls · '+key.slice(11) : vmstatLabel(key));
}
function signedMemory(value: unknown) {
  const n=num(value);
  return n===null?'—':(n>0?'+':'')+mib(n,2);
}
function ratio(value:unknown) {
  const n=num(value);
  return n===null?'—':fmt(n,'×',2);
}
export function MemoryActivity({ detail }: { detail:Row }) {
  const { latest }=useMonitor();
  const activity=object(detail.memory_activity);
  if(!Object.keys(activity).length)return null;
  const vm=rows(activity.vm);
  const psi=rows(activity.psi);
  const slab=object(activity.slab), swap=object(activity.swap);
  const zram=rows(activity.zram);
  const window=num(activity.window_s), stamp=num(activity.uptime_s), latestUptime=num(latest?.uptime_s);
  const age=stamp!==null&&latestUptime!==null&&latestUptime>=stamp?latestUptime-stamp:null;
  const total=num(swap.total_kb), free=num(swap.free_kb);
  const used=total!==null&&free!==null&&total>=free?total-free:null;
  const compare=(a:Row,b:Row)=>{
    const rank=(r:Row)=>{const n=priority.indexOf(String(r.name));return n<0?priority.length:n;};
    return rank(a)-rank(b)||String(a.name).localeCompare(String(b.name));
  };
  const primaryVm=vm.filter(r=>priority.includes(String(r.name)));
  return <>
    <Card title="Recent memory activity" description="Actual elapsed time between lightweight observations, normally collected every 30 seconds while ordinary sampling permits. Missing or reset counters have no interval result.">
      <p className="small muted">{window===null?'No comparable previous observation.':`Measurement window: ${fmt(window,' s',1)}.`} {age===null?'Observation age unavailable.':`Collected ${fmt(age,' s',1)} before the displayed sample.`}</p>
      {activity.reason ? <Empty title="Memory activity unavailable">The collector timed out or could not read supported interfaces. Older detailed snapshots remain separate.</Empty> : <>
        <div className="two-col">
          <div>
            <h3>Memory pressure</h3>
            {psi.some(r=>r.resource==='memory') ? <DataTable mobileCards data={psi.filter(r=>r.resource==='memory')} columns={[
              {key:'scope',label:'Stall scope',render:v=>v==='full'?'All non-idle tasks stalled':'At least one task stalled'},
              {key:'interval_pct',label:'Observed interval',render:v=>fmt(v,'%',2)},
              {key:'avg10',label:'Kernel 10s avg',render:v=>fmt(v,'%',2)},
              {key:'avg60',label:'Kernel 60s avg',render:v=>fmt(v,'%',2)},
            ]}/> : <Empty title="Memory PSI not reported">The interface may be inactive or unavailable on this kernel.</Empty>}
          </div>
          <div>
            <h3>Slab and swap</h3>
            <DataTable mobileCards data={[
              {name:'Unreclaimable slab',current:slab.unreclaimable_kb,change:slab.unreclaimable_delta_kb},
              {name:'Reclaimable slab',current:slab.reclaimable_kb,change:slab.reclaimable_delta_kb},
              {name:'Logical swap used',current:used,change:null},
            ]} columns={[{key:'name',label:'Memory'},{key:'current',label:'Current',render:v=>mib(num(v))},{key:'change',label:'Net change',render:signedMemory}]}/>
            <p className="small muted">Net slab growth is a gauge difference, not an allocation rate or proof of a leak. Logical swap is not physical ZRAM usage.</p>
          </div>
        </div>
        <h3>Reclaim, faults and swap activity</h3>
        {primaryVm.length ? <DataTable mobileCards data={primaryVm.sort(compare)} columns={[
          {key:'name',label:'Counter',render:eventLabel},
          {key:'delta',label:'Events / pages in window',render:v=>fmt(v,'',0)},
          {key:'per_s',label:'Per second',render:v=>fmt(v,'',2)},
        ]}/> : <Empty title="Key VM counters unavailable">Other reported counters, if any, are listed below.</Empty>}
        {vm.length>0&&<details className="small">
          <summary>All reported VM counters and lifetime totals</summary>
          <DataTable mobileCards data={[...vm].sort(compare)} columns={[
            {key:'name',label:'Counter',render:eventLabel},
            {key:'delta',label:'Window change',render:v=>fmt(v,'',0)},
            {key:'per_s',label:'Per second',render:v=>fmt(v,'',2)},
            {key:'total',label:'Since boot',render:v=>num(v)===null?'—':Number(v).toLocaleString()},
          ]}/>
          <p className="muted">Reclaim and swap counters count pages; faults, stalls and OOM count events. Counter families can overlap and must not be summed indiscriminately.</p>
        </details>}
      </>}
    </Card>
    {zram.length>0&&<Card title="ZRAM efficiency" description="Logical contents, compressed data and actual allocated RAM are distinct. Effective ratio includes allocator overhead.">
      <DataTable mobileCards data={zram} columns={[
        {key:'name',label:'Device'},
        {key:'original_bytes',label:'Logical data',render:bytes},
        {key:'allocated_bytes',label:'Physical RAM',render:bytes},
        {key:'effective_ratio',label:'Effective ratio',render:ratio},
        {key:'details',label:'Device detail',render:(_v,r)=><details><summary>Inspect</summary><dl className="small">
          <dt>Compressed data</dt><dd>{bytes(r.compressed_bytes)}</dd>
          <dt>Raw compression ratio</dt><dd>{ratio(r.compression_ratio)}</dd>
          <dt>Peak allocated RAM</dt><dd>{bytes(r.peak_bytes)}</dd>
          <dt>Memory limit</dt><dd>{num(r.limit_bytes)===0?'Unlimited':bytes(r.limit_bytes)}</dd>
          <dt>Same-filled / incompressible pages</dt><dd>{fmt(r.same_pages,'',0)} / {fmt(r.huge_pages,'',0)}</dd>
          <dt>Compacted pages</dt><dd>{fmt(r.pages_compacted,'',0)}</dd>
          <dt>Failed reads / writes / invalid I/O</dt><dd>{fmt(r.failed_reads,'',0)} / {fmt(r.failed_writes,'',0)} / {fmt(r.invalid_io,'',0)}</dd>
        </dl></details>},
      ]}/>
      <p className="small muted">Device counters are reported as read, not lifetime deltas across device resets. A zero limit means no configured limit.</p>
    </Card>}
  </>;
}
