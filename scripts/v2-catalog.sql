-- Local release witness proposal. Catalog only: no device, auth or telemetry data.
-- Compare on PG17 with same search_path and selected schema; normalize owner names.
with n as (select oid,nspowner,nspacl from pg_namespace where nspname='monitor_v2'),
r as (select c.* from pg_class c join n on n.oid=c.relnamespace where c.relkind in ('r','p','v','m','f','S')),
f as (select p.* from pg_proc p join n on n.oid=p.pronamespace),
objects as (
 select 'schema' kind,'monitor_v2' key,jsonb_build_object(
  'acl',coalesce((select jsonb_agg(jsonb_build_array(case when a.grantee=0 then 'PUBLIC' when a.grantee=n.nspowner then '$owner' else pg_get_userbyid(a.grantee) end,a.privilege_type,a.is_grantable)
   order by (case when a.grantee=0 then 'PUBLIC' when a.grantee=n.nspowner then '$owner' else pg_get_userbyid(a.grantee) end) collate "C",a.privilege_type collate "C",a.is_grantable)
   from aclexplode(coalesce(n.nspacl,acldefault('n',n.nspowner))) a),'[]'::jsonb)) value from n
 union all
 select 'relation',r.relname,jsonb_build_object('kind',r.relkind,'rls',r.relrowsecurity,'force_rls',r.relforcerowsecurity,
  'options',coalesce((select jsonb_agg(o order by o collate "C") from unnest(r.reloptions) o),'[]'::jsonb),
  'view',case when r.relkind in ('v','m') then pg_get_viewdef(r.oid,false) end,
  'acl',coalesce((select jsonb_agg(jsonb_build_array(case when a.grantee=0 then 'PUBLIC' when a.grantee=r.relowner then '$owner' else pg_get_userbyid(a.grantee) end,a.privilege_type,a.is_grantable)
   order by (case when a.grantee=0 then 'PUBLIC' when a.grantee=r.relowner then '$owner' else pg_get_userbyid(a.grantee) end) collate "C",a.privilege_type collate "C",a.is_grantable)
   from aclexplode(coalesce(r.relacl,acldefault(case when r.relkind='S' then 's'::"char" else 'r'::"char" end,r.relowner))) a),'[]'::jsonb))
 from r
 union all
 select 'column',r.relname||'.'||a.attname,jsonb_build_object('number',a.attnum,'type',format_type(a.atttypid,a.atttypmod),
  'notnull',a.attnotnull,'identity',a.attidentity,'generated',a.attgenerated,'default',pg_get_expr(d.adbin,d.adrelid),
  'acl',coalesce((select jsonb_agg(jsonb_build_array(case when q.grantee=0 then 'PUBLIC' when q.grantee=r.relowner then '$owner' else pg_get_userbyid(q.grantee) end,q.privilege_type,q.is_grantable)
   order by (case when q.grantee=0 then 'PUBLIC' when q.grantee=r.relowner then '$owner' else pg_get_userbyid(q.grantee) end) collate "C",q.privilege_type collate "C",q.is_grantable)
   from aclexplode(a.attacl) q),'[]'::jsonb))
 from r join pg_attribute a on a.attrelid=r.oid and a.attnum>0 and not a.attisdropped
 left join pg_attrdef d on d.adrelid=r.oid and d.adnum=a.attnum
 union all
 select 'constraint',r.relname||'.'||c.conname,jsonb_build_object('definition',pg_get_constraintdef(c.oid,false),'validated',c.convalidated,'deferrable',c.condeferrable,'deferred',c.condeferred)
 from r join pg_constraint c on c.conrelid=r.oid
 union all
 select 'index',i.relname,jsonb_build_object('definition',pg_get_indexdef(i.oid),'valid',x.indisvalid,'ready',x.indisready)
 from r join pg_index x on x.indrelid=r.oid join pg_class i on i.oid=x.indexrelid
 union all
 select 'policy',r.relname||'.'||p.polname,jsonb_build_object('command',p.polcmd,'permissive',p.polpermissive,
  'roles',(select jsonb_agg(case when v=0 then 'PUBLIC' else pg_get_userbyid(v) end order by (case when v=0 then 'PUBLIC' else pg_get_userbyid(v) end) collate "C") from unnest(p.polroles) v),
  'using',pg_get_expr(p.polqual,p.polrelid),'check',pg_get_expr(p.polwithcheck,p.polrelid))
 from r join pg_policy p on p.polrelid=r.oid
 union all
 select 'routine',f.proname||'('||pg_get_function_identity_arguments(f.oid)||')',jsonb_build_object('definition',pg_get_functiondef(f.oid),
  'acl',coalesce((select jsonb_agg(jsonb_build_array(case when a.grantee=0 then 'PUBLIC' when a.grantee=f.proowner then '$owner' else pg_get_userbyid(a.grantee) end,a.privilege_type,a.is_grantable)
   order by (case when a.grantee=0 then 'PUBLIC' when a.grantee=f.proowner then '$owner' else pg_get_userbyid(a.grantee) end) collate "C",a.privilege_type collate "C",a.is_grantable)
   from aclexplode(coalesce(f.proacl,acldefault('f',f.proowner))) a),'[]'::jsonb))
 from f
 union all
 select 'sequence',r.relname,jsonb_build_object('type',format_type(s.seqtypid,null),'start',s.seqstart,'increment',s.seqincrement,'min',s.seqmin,'max',s.seqmax,'cache',s.seqcache,'cycle',s.seqcycle)
 from r join pg_sequence s on s.seqrelid=r.oid
 union all
 select 'trigger',r.relname||'.'||t.tgname,jsonb_build_object('definition',pg_get_triggerdef(t.oid,false),'enabled',t.tgenabled)
 from r join pg_trigger t on t.tgrelid=r.oid and not t.tgisinternal
)
select coalesce(jsonb_agg(jsonb_build_object('kind',kind,'key',key,'value',value) order by kind collate "C",key collate "C"),'[]'::jsonb) from objects;
