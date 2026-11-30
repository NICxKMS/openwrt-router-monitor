import { useMemo, useState } from 'react';
import { bytes, mib, num, object, rows, type Row } from '../lib/model';
import { CollectorLag, DataTable } from './Shared';
import { Card, Empty } from './ui/primitives';
import { DisclosureLabel, LocalSearch } from './Workspace';

export function ProcessGroups({ detail }: { detail: Row }) {
  const accounting = object(detail.process_accounting);
  const groups = useMemo(()=>rows(detail.process_groups),[detail.process_groups]);
  const [search, setSearch] = useState('');
  const [sort, setSort] = useState<'rss'|'pss'|'name'>('rss');
  const visibleGroups = useMemo(()=>{
    const query=search.trim().toLowerCase();
    return groups.filter(g=>!query||[g.name,g.package,...rows(g.members).map(m=>m.name)].some(v=>String(v??'').toLowerCase().includes(query)))
      .sort((a,b)=>sort==='name'?String(a.name).localeCompare(String(b.name)):(num(b[sort+'_kb'])??-1)-(num(a[sort+'_kb'])??-1));
  },[groups,search,sort]);
  const dependencies=useMemo(()=>rows(detail.package_dependencies),[detail.package_dependencies]);
  const scanned = num(accounting.scanned);
  const measured = num(accounting.pss_measured);
  const total = num(accounting.measured_pss_kb);
  const complete = scanned !== null && scanned === measured && num(accounting.omitted) === 0;
  if (!Object.keys(accounting).length) return null;
  return <Card title="Service and process memory" description="Each scanned task belongs to one group. Service roots come from procd; other tasks use process ancestry. APK ownership refers to the service init script, not a dependency-memory claim." action={<CollectorLag uptimeKey="processes_uptime_s" label="Services" />}>
    <div className="process-summary"><div><span>Scanned processes</span><strong>{scanned??'—'}</strong></div><div><span>PSS measured</span><strong>{measured??'—'}</strong></div><div><span>Outside scan limit</span><strong>{num(accounting.omitted)??'—'}</strong></div></div>
    <p><strong>{total === null ? 'PSS unavailable' : bytes(total * 1024)}</strong> {complete ? 'proportional resident memory of scanned userspace processes' : 'measured proportional memory only (partial)'}. Summed RSS: {mib(num(accounting.rss_kb))}; shared pages can be counted more than once in RSS.</p>
    {typeof accounting.reason === 'string' && <p className="notice">{accounting.reason}</p>}
    {groups.length>0 && <div className="process-controls"><LocalSearch value={search} onChange={setSearch} label="Search services and processes" placeholder="Search service, package or process…"/><label>Sort by<select value={sort} onChange={e=>setSort(e.target.value as typeof sort)}><option value="rss">RSS memory</option><option value="pss">Measured PSS</option><option value="name">Service name</option></select></label></div>}
    {visibleGroups.length ? <div className="process-list">
      {visibleGroups.map(g=><ProcessGroup key={JSON.stringify([g.kind,g.name])} group={g} groups={groups} dependencies={dependencies}/>)}
      {(num(detail.process_group_omitted_count) ?? 0) > 0 && <p className="small muted">{String(detail.process_group_omitted_count)} other processes included in scanned totals; {mib(num(detail.process_group_omitted_rss_kb))} RSS, {mib(num(detail.process_group_omitted_pss_kb))} measured PSS.</p>}
    </div> : <Empty title={groups.length&&search?"No matching services":"No service memory snapshot"}>{groups.length&&search?"Try a different search or clear the filter.":undefined}</Empty>}
    <p className="small muted">USS estimates private resident memory from private clean and dirty pages (excluding separately reported huge pages). PSS apportions shared libraries and mappings across their users. Kernel, firmware and unmapped cache are not included. Independently running package dependencies are shown separately; they must not be charged twice. Package relationships are structural snapshots, published on change or periodically; they may be older than the process measurements.</p>
  </Card>;
}

// Native disclosure stays keyboard accessible. Unmounted member tables do
// not allocate DOM rows or ResizeObservers while their group is collapsed.
const memberColumns=[
  {key:'name',label:'Process'}, {key:'pid',label:'PID'}, {key:'ppid',label:'Parent PID'},
  {key:'pss_kb',label:'PSS',render:(v:unknown)=>mib(num(v))},
  {key:'uss_kb',label:'Private (USS est.)',render:(v:unknown)=>mib(num(v))},
  {key:'rss_kb',label:'RSS',render:(v:unknown)=>mib(num(v))},
];

function ProcessGroup({group:g,groups,dependencies}:{group:Row;groups:Row[];dependencies:Row[]}){
  const [expanded,setExpanded]=useState(false);
  const count=num(g.count)??0;
  const pssCount=num(g.pss_count)??0;
  return <details className="process-group" open={expanded} onToggle={e=>setExpanded(e.currentTarget.open)}>
    <summary><DisclosureLabel><span className="process-name"><strong>{String(g.name)}</strong><small>{count} {count===1?'process':'processes'} · {g.kind==='service'?'Service':'Process tree'}</small></span><span className="process-measure"><strong>{mib(num(g.rss_kb))}</strong><small>RSS</small></span><span className="process-measure"><strong>{pssCount>0?mib(num(g.pss_kb)):'—'}</strong><small>{pssCount>0&&pssCount!==count?'Partial PSS':'PSS'}</small></span></DisclosureLabel></summary>
    {expanded&&<ProcessGroupBody group={g} groups={groups} dependencies={dependencies}/>}
  </details>;
}

function ProcessGroupBody({group:g,groups,dependencies}:{group:Row;groups:Row[];dependencies:Row[]}){
  const count=num(g.count)??0;
  const children=useMemo(()=>rows(g.members).map(member=>({...member,id:String(member.pid)})),[g.members]);
  const relationship=dependencies.find(d=>d.package===g.package);
  const linked=Array.isArray(relationship?.running_dependencies)?relationship.running_dependencies:[];
  const related=groups.filter(row=>row!==g&&typeof row.package==='string'&&linked.includes(row.package));
  const relatedPss=[g,...related].every(row=>num(row.pss_kb)!==null&&num(row.pss_count)===num(row.count))
    ? [g,...related].reduce((sum,row)=>sum+(num(row.pss_kb)??0),0):null;
  return <>
    <p className="small muted">{g.kind==='service'?'procd service':'Process ancestry'} · {typeof g.package==='string'? 'Package: '+g.package:'Package ownership unavailable'}</p>
    {relationship&&<div className="small muted">
      {related.length>0?<>Running package dependencies: {related.map(row=>String(row.name)).join(', ')}. Combined measured PSS: {mib(relatedPss)}. This inclusive view overlaps other service groups; do not sum it.</>:'No separately measured running dependency service found.'}
      {Boolean(relationship.limited)||Number(relationship.unresolved_references)>0?' Dependency graph is partial (virtual or bounded entries).':''}
    </div>}
    {children.length>0&&<DataTable data={children} columns={memberColumns}/>}
    {children.length<count&&<p className="small muted">{count-children.length} additional processes included in the group total but not individually transmitted.</p>}
  </>;
}
