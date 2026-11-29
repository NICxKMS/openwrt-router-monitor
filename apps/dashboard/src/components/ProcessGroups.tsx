import { bytes, mib, num, object, rows, type Row } from '../lib/model';
import { CollectorLag, DataTable } from './Shared';
import { Card, Empty } from './ui/primitives';

export function ProcessGroups({ detail }: { detail: Row }) {
  const accounting = object(detail.process_accounting);
  const groups = rows(detail.process_groups);
  const scanned = num(accounting.scanned);
  const measured = num(accounting.pss_measured);
  const total = num(accounting.measured_pss_kb);
  const complete = scanned !== null && scanned === measured && num(accounting.omitted) === 0;
  if (!Object.keys(accounting).length) return null;
  return <Card title="Service and process memory" description="Each scanned task belongs to one group. Service roots come from procd; other tasks use process ancestry. APK ownership refers to the service init script, not a dependency-memory claim." action={<CollectorLag uptimeKey="processes_uptime_s" label="Services" />}>
    <p>{scanned ?? '—'} processes scanned · {measured ?? '—'} with PSS · {num(accounting.omitted) ?? '—'} outside scan limit.</p>
    <p><strong>{total === null ? 'PSS unavailable' : bytes(total * 1024)}</strong> {complete ? 'proportional resident memory of scanned userspace processes' : 'measured proportional memory only (partial)'}. Summed RSS: {mib(num(accounting.rss_kb))}; shared pages can be counted more than once in RSS.</p>
    {typeof accounting.reason === 'string' && <p className="notice">{accounting.reason}</p>}
    {groups.length ? <div className="stack">
      {groups.map((g) => {
        const children = rows(g.members);
        const count = num(g.count) ?? 0;
        const pssCount = num(g.pss_count) ?? 0;
        return <details key={String(g.kind) + ':' + String(g.name)} className="panel">
          <summary><strong>{String(g.name)}</strong> · {count} {count === 1 ? 'process' : 'processes'} · {pssCount > 0 ? `${mib(num(g.pss_kb))} ${pssCount === count ? 'PSS' : 'partial PSS'}` : 'PSS unavailable'} · {mib(num(g.rss_kb))} RSS</summary>
          <p className="small muted">{g.kind === 'service' ? 'procd service' : 'Process ancestry'} · {typeof g.package === 'string' ? `Package: ${g.package}` : 'Package ownership unavailable'}</p>
          {children.length > 0 && <DataTable data={children} columns={[
            {key:'name',label:'Process'}, {key:'pid',label:'PID'}, {key:'ppid',label:'Parent PID'},
            {key:'pss_kb',label:'PSS',render:v=>mib(num(v))}, {key:'rss_kb',label:'RSS',render:v=>mib(num(v))},
          ]}/>}
          {children.length < count && <p className="small muted">{count - children.length} additional processes included in the group total but not individually transmitted.</p>}
        </details>;
      })}
      {(num(detail.process_group_omitted_count) ?? 0) > 0 && <p className="small muted">{String(detail.process_group_omitted_count)} other processes included in scanned totals; {mib(num(detail.process_group_omitted_rss_kb))} RSS, {mib(num(detail.process_group_omitted_pss_kb))} measured PSS.</p>}
    </div> : <Empty title="No service memory snapshot"/>}
    <p className="small muted">PSS apportions shared libraries and mappings across their users. Kernel, firmware and unmapped cache are not included. Independently running package dependencies are shown separately; they must not be charged twice.</p>
  </Card>;
}
