// Isolated PGlite benchmark, no hosted connection or mutation.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
const rows=Number(process.argv[2]??8640);
if(!Number.isInteger(rows)||rows<1||rows>30000)throw new Error('Usage: node benchmarks/benchmark-toast-layout.mjs [1–30000 rows]');
const db=new PGlite();
const root=new URL('../supabase/migrations/',import.meta.url);
const migration='20261130123150_compact_duplicate_memory_gauges.sql';
import {performance} from 'node:perf_hooks';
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

 // Use the already compacted wire representation for every comparison.
 await db.exec("update baseline_raw b set detail=private.compact_sample_detail(to_jsonb(b));");
 const variants=[['pglz_default','pglz',2040],['lz4_default','lz4',2040],['pglz_1280','pglz',1280],['lz4_1280','lz4',1280],['pglz_1024','pglz',1024],['lz4_1024','lz4',1024]];
 const result={rows,execution_order:[]};
 const median=values=>{const sorted=[...values].sort((a,b)=>a-b);return (sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2;};
 // Confirm which compression algorithms actually appear in the fixture.
 const compression=async name=>q('select pg_column_compression(detail) algorithm,count(*)::int rows from '+name+' group by 1 order by 1');

 // Alternate execution position; every variant runs once in each order.
 for(const order of [variants,[...variants].reverse()]){
  result.execution_order.push(order.map(([name])=>name));
  for(const [name,algorithm,target] of order){
  await db.exec('create temporary table '+name+' (like public.metric_samples including all);alter table '+name+' set (toast_tuple_target='+target+');alter table '+name+' alter column detail set compression '+algorithm+',alter column interfaces set compression '+algorithm+';');
  const columns=(await q("select attname from pg_attribute where attrelid='baseline_raw'::regclass and attnum>0 and not attisdropped order by attnum")).map(x=>x.attname);
  // JSONB round-trip forces fresh compression rather than copying an already compressed datum.
  const start=performance.now();
  await db.exec('insert into '+name+' select '+columns.map(c=>['detail','interfaces'].includes(c)?'b.'+c+'::text::jsonb':'b.'+c).join(',')+' from baseline_raw b order by seq;');
  const insertMs=performance.now()-start;
  assert.equal(Number((await q('select count(*) n from '+name+' t join baseline_raw b using(device_id,boot_id,seq) where t.detail is distinct from b.detail or t.interfaces is distinct from b.interfaces'))[0].n),0);
  const [size]=await q("select pg_relation_size('"+name+"') heap_bytes,pg_indexes_size('"+name+"') index_bytes,pg_total_relation_size('"+name+"') total_bytes");
  const scan=[];
  for(let i=0;i<5;i++){
   const started=performance.now();await q('select sum(octet_length(detail::text)),sum(octet_length(interfaces::text)) from '+name);scan.push(performance.now()-started);
  }
  result[name]??={allocation_runs:[],insert_samples_ms:[],scan_samples_ms:[]};
  const report=result[name];
  report.allocation_runs.push({...Object.fromEntries(Object.entries(size).map(([k,v])=>[k,Number(v)])),compression:await compression(name)});
  report.insert_samples_ms.push(insertMs);report.scan_samples_ms.push(scan);
  // Preserve the original aggregate fields, with separate raw allocations.
  Object.assign(report,report.allocation_runs[0],{insert_ms:Math.round(median(report.insert_samples_ms)),scan_median_ms:Math.round(median(report.scan_samples_ms.flat()))});
  await db.exec('drop table '+name);
  }
 }
 console.log(JSON.stringify(result,null,2));
}finally{await db.close();}
