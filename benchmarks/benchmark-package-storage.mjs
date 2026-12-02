// Isolated PGlite benchmark, no hosted connection or mutation.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
const rows=Number(process.argv[2]??8640);
if(!Number.isInteger(rows)||rows<1||rows>30000)throw new Error('Usage: node benchmarks/benchmark-package-storage.mjs [1–30000 rows]');
const db=new PGlite();
const root=new URL('../supabase/migrations/',import.meta.url);
const migration='20261130123150_compact_duplicate_memory_gauges.sql';
const owner='00000000-0000-4000-8000-000000000001',device='10000000-0000-4000-8000-000000000001',boot='20000000-0000-4000-8000-000000000001';
const q=async(sql,params=[])=>(await db.query(sql,params)).rows;
try{
 await db.exec(`create role anon;create role authenticated;create role service_role bypassrls;
 create schema auth;create table auth.users(id uuid primary key);
 create schema storage;create table storage.buckets(id text primary key,name text,public bool,file_size_limit bigint,allowed_mime_types text[]);
 create table storage.objects(id uuid default gen_random_uuid(),bucket_id text,name text,metadata jsonb);
 alter table storage.objects enable row level security;
 grant usage on schema storage to authenticated;grant select on storage.objects to authenticated;
 create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
 grant usage on schema auth to authenticated,service_role;grant execute on function auth.uid() to authenticated;
 insert into auth.users values ('${owner}');`);
 for(const f of readdirSync(root).filter(x=>x.endsWith('.sql')&&!x.endsWith('_cron.sql')&&x<migration).sort())await db.exec(readFileSync(new URL(f,root),'utf8'));
 await db.exec(readFileSync(new URL(migration,root),'utf8'));
 await db.exec('create temporary table baseline_raw (like public.metric_samples including all);');
 // Synthetic four-core router, 10-second samples, variable counter values,
 // two interfaces and occasional larger observations. No personal data.
 await q(`insert into baseline_raw(device_id,boot_id,seq,effective_at,uptime_s,cpu_pct,mem_total_kb,mem_available_kb,mem_free_kb,cached_kb,slab_kb,sreclaimable_kb,sunreclaim_kb,rx_bytes_delta,tx_bytes_delta,elapsed_s,detail,interfaces)
 select $1,$2,n,now()+n*interval '10 seconds',n*10,n%100,444272,180000+n%2000,80000+n%1000,70000+n%500,40000,10000,30000,1000+n%100,500+n%100,10,
 jsonb_build_object('meminfo',jsonb_build_object('mem_total_kb',444272,'mem_available_kb',180000+n%2000,'mem_free_kb',80000+n%1000,'cached_kb',70000+n%500,'slab_kb',40000,'sreclaimable_kb',10000,'sunreclaim_kb',30000),
 'cpu',jsonb_build_object('cores',jsonb_build_object('cpu0',n%100,'cpu1',n%50,'cpu2',n%25,'cpu3',n%10),'modes',jsonb_build_object('user',n%40,'system',n%20,'idle',100-n%60),'core_modes',jsonb_build_object('cpu0',jsonb_build_array(n%20,0,5,80,0,0,0,0,0,0),'cpu1',jsonb_build_array(n%20,0,5,80,0,0,0,0,0,0),'cpu2',jsonb_build_array(n%20,0,5,80,0,0,0,0,0,0),'cpu3',jsonb_build_array(n%20,0,5,80,0,0,0,0,0,0)),'window_s',10,'observed_cores',4,'core_limit',16),
 'cpu_uptime_s',n*10,'cadence',jsonb_build_object('sample_s',10,'upload_s',60,'connectivity_s',30,'detail_s',300),'router_timezone','Asia/Kolkata') ||
 case when n%30=0 then jsonb_build_object('fixture_sparse',repeat(md5(n::text),80)) else '{}'::jsonb end,
 jsonb_build_array(jsonb_build_object('name','wan','role','wan','rx_bytes',(100000+n*1000)::text,'tx_bytes',(200000+n*500)::text,'rx_delta',1000+n%100,'tx_delta',500+n%100,'elapsed_s',10,'reset',false),jsonb_build_object('name','br-lan','role','lan','rx_bytes',(100000+n*500)::text,'tx_bytes',(200000+n*1000)::text,'rx_delta',500+n%100,'tx_delta',1000+n%100,'elapsed_s',10,'reset',false))
 from generate_series(1,$3::int) n`,[device,boot,rows]);

 // A stable 12-service graph, with varied package names and related services.
 // This is structural fixture data, not an installed router inventory.
 const graph=Array.from({length:12},(_,i)=>({package:'fixture-service-'+i+'-1.0-r1',running_dependencies:['fixture-service-'+((i+1)%12)+'-1.0-r1','fixture-service-'+((i+2)%12)+'-1.0-r1'],resolved_package_count:18+i,unresolved_references:i%3,limited:false}));
 const payload={package_dependencies:graph,package_dependency_omitted:0};
 await db.exec("update baseline_raw b set detail=private.compact_sample_detail(to_jsonb(b));");
 const columns=(await q("select attname from pg_attribute where attrelid='baseline_raw'::regclass and attnum>0 and not attisdropped order by attnum")).map(x=>x.attname);
 const result={rows,graph_bytes:Buffer.byteLength(JSON.stringify(payload))-2};
 for(const [name,every] of [['per_scan',6],['heartbeat',30]]){
  await db.exec('create temporary table '+name+' (like public.metric_samples including all);alter table '+name+' alter column detail set compression pglz,alter column interfaces set compression pglz');
  await q('insert into '+name+' select '+columns.map(c=>c==='detail'?'b.detail || case when b.seq%$1::int=0 then $2::jsonb else \'{}\'::jsonb end':'b.'+c).join(',')+' from baseline_raw b order by seq',[every,JSON.stringify(payload)]);
  const [size]=await q("select pg_total_relation_size('"+name+"') total_bytes,(select sum(octet_length(to_jsonb(r)::text)::bigint+256) from "+name+" r) logical_bytes,(select count(*)::int from "+name+" where detail?'package_dependencies') reports");
  assert.equal(size.reports,Math.floor(rows/every));
  result[name]=Object.fromEntries(Object.entries(size).map(([k,v])=>[k,Number(v)]));
 }
 console.log(JSON.stringify(result,null,2));
}finally{await db.close();}
