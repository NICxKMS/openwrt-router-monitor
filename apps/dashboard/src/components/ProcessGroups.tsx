import { useMemo, useState } from 'react';
import { bytes, mib, num, object, rows, type Row } from '../lib/model';
import { CollectorLag, DataTable } from './Shared';
import { Card, Empty } from './ui/primitives';
import { DisclosureLabel, LocalSearch } from './Workspace';

export function ProcessGroups({ detail }: { detail: Row }) {
  const accounting = object(detail.process_accounting);
  const groups = useMemo(()=>rows(detail.process_groups),[detail.process_groups]);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<'auto'|'rss'|'pss'|'name'>('auto');
  const [expanded,setExpanded]=useState<Set<string>>(()=>new Set());
  const comparablePss=groups.length>0&&groups.every(g=>{const count=num(g.count),pss=num(g.pss_kb);return count!==null&&count>0&&num(g.pss_count)===count&&pss!==null&&pss>=0;});
  const sortBy=sort==='auto'?(comparablePss?'pss':'rss'):sort;
  const visibleGroups = useMemo(()=>{
    const query=search.trim().toLowerCase();
    return groups.filter(g=>!query||[g.name,g.package,...rows(g.members).map(m=>m.name)].some(v=>String(v??'').toLowerCase().includes(query)))
      .sort((a,b)=>sortBy==='name'?String(a.name).localeCompare(String(b.name)):(num(b[sortBy+'_kb'])??-1)-(num(a[sortBy+'_kb'])??-1)||String(a.name).localeCompare(String(b.name)));
  },[groups,search,sortBy]);
  const dependencies=useMemo(()=>rows(detail.package_dependencies),[detail.package_dependencies]);
  const scanned = num(accounting.scanned);
  const measured = num(accounting.pss_measured);
  const total = num(accounting.measured_pss_kb);
  const complete = scanned !== null && scanned === measured && num(accounting.omitted) === 0;
  if (!Object.keys(accounting).length) return null;
  return <Card title="Service and process memory" description="See which running services and process trees account for resident RAM. Expand a row to inspect its members." action={<CollectorLag uptimeKey="processes_uptime_s" label="Services" />}>
    <div className="process-summary"><div><span>Scanned processes</span><strong>{scanned??'—'}</strong></div><div><span>PSS measured</span><strong>{measured??'—'}</strong></div><div><span>Outside scan limit</span><strong>{num(accounting.omitted)??'—'}</strong></div></div>
    <p><strong>{total === null ? 'PSS unavailable' : bytes(total * 1024)}</strong> {complete ? 'proportional resident memory of scanned userspace processes' : 'measured proportional memory only (partial)'}. Summed RSS: {mib(num(accounting.rss_kb))}; shared pages can be counted more than once in RSS.</p>
    {typeof accounting.reason === 'string' && <p className="notice">{accounting.reason}</p>}
    {groups.length>0 && <div className="process-controls"><LocalSearch value={search} onChange={setSearch} label="Search services and processes" placeholder="Search service, package or process…"/><label>Sort by<select value={sort} onChange={e=>setSort(e.target.value as typeof sort)}><option value="auto">Auto ({comparablePss?"PSS":"RSS"})</option><option value="rss">RSS memory</option><option value="pss">Measured PSS</option><option value="name">Service name</option></select></label></div>}
    {groups.length>0&&<p className="small muted process-rank-note">{visibleGroups.length} of {groups.length} reported groups · {sortBy==='pss'?(comparablePss?'Ranked by proportional RAM across reported groups.':'Ranked by measured proportional RAM; partial measurements may understate usage.'):sortBy==='rss'?'Ranked by resident RAM; shared pages may be counted more than once.':'Sorted by name.'}</p>}
    {visibleGroups.length ? <div className="process-list">
      {visibleGroups.map((g) => {
        const groupId=String(g.kind)+":"+String(g.name);
        const isOpen=expanded.has(groupId);
        const children = isOpen?rows(g.members):[];
        const count = num(g.count) ?? 0;
        const pssCount = num(g.pss_count) ?? 0;
        const relationship=isOpen?dependencies.find(d=>d.package===g.package):undefined;
        const linked=Array.isArray(relationship?.running_dependencies)?relationship.running_dependencies:[];
        const related=linked.length?groups.filter(row=>row!==g&&typeof row.package==='string'&&linked.includes(row.package)):[];
        const relatedPss=[g,...related].every(row=>num(row.pss_kb)!==null&&num(row.pss_count)===num(row.count))
          ? [g,...related].reduce((sum,row)=>sum+(num(row.pss_kb)??0),0):null;
        return <details key={groupId} className="process-group" open={isOpen} onToggle={e=>{const open=e.currentTarget.open;setExpanded(old=>{if(old.has(groupId)===open)return old;const next=new Set(old);if(open)next.add(groupId);else next.delete(groupId);return next;});}}>
          <summary><DisclosureLabel><span className="process-name"><strong>{String(g.name)}</strong><small>{count} {count===1?'process':'processes'} · {g.kind==='service'?'Service':'Process tree'}</small></span><span className="process-measure"><strong>{mib(num(g.rss_kb))}</strong><small>RSS</small></span><span className="process-measure"><strong>{pssCount>0?mib(num(g.pss_kb)):'—'}</strong><small>{pssCount>0&&pssCount!==count?'Partial PSS':'PSS'}</small></span></DisclosureLabel></summary>
          {isOpen&&<>
          <p className="small muted">{g.kind === 'service' ? 'procd service' : 'Process ancestry'} · {typeof g.package === 'string' ? `Package: ${g.package}` : 'Package ownership unavailable'}</p>
          {relationship && <div className="small muted">
            {related.length>0 ? <>Running package dependencies: {related.map(row=>String(row.name)).join(', ')}. Combined measured PSS: {mib(relatedPss)}. This inclusive view overlaps other service groups; do not sum it.</> : 'No separately measured running dependency service found.'}
            {Boolean(relationship.limited)||Number(relationship.unresolved_references)>0 ? ' Dependency graph is partial (virtual or bounded entries).' : ''}
          </div>}
          {children.length > 0 && <DataTable data={children.map(member=>({...member,id:String(member.pid)}))} columns={[
            {key:'name',label:'Process'}, {key:'pid',label:'PID'}, {key:'ppid',label:'Parent PID'},
            {key:'pss_kb',label:'PSS',render:v=>mib(num(v))}, {key:'uss_kb',label:'Private (USS est.)',render:v=>mib(num(v))}, {key:'rss_kb',label:'RSS',render:v=>mib(num(v))},
          ]}/>}
          {children.length < count && <p className="small muted">{count - children.length} additional processes included in the group total but not individually transmitted.</p>}
          </>}
        </details>;
      })}
      {(num(detail.process_group_omitted_count) ?? 0) > 0 && <p className="small muted">{String(detail.process_group_omitted_count)} other processes included in scanned totals; {mib(num(detail.process_group_omitted_rss_kb))} RSS, {mib(num(detail.process_group_omitted_pss_kb))} measured PSS.</p>}
    </div> : <Empty title={groups.length&&search?"No matching services":"No service memory snapshot"}>{groups.length&&search?"Try a different search or clear the filter.":undefined}</Empty>}
    <details className="inline-evidence"><summary>How service memory is measured</summary><p className="small muted">Each scanned task belongs to one group. Service roots come from procd; other tasks use process ancestry. APK ownership refers to the service init script. USS estimates private resident memory from private clean and dirty pages (excluding separately reported huge pages). PSS apportions shared libraries and mappings across their users. Kernel, firmware and unmapped cache are not included. Independently running package dependencies are shown separately; they must not be charged twice.</p></details>
  </Card>;
}
