// Isolated PGlite benchmark, no hosted connection or mutation.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';

const db=new PGlite();
const root=new URL('../supabase/migrations/',import.meta.url);
const migration='20261130151419_compact_raw_observation_layout.sql';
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

 const sizes=async table=>Object.fromEntries(Object.entries((await q("select pg_relation_size('"+table+"') heap_bytes,pg_indexes_size('"+table+"') index_bytes,pg_total_relation_size('"+table+"') total_bytes,(select count(*)::int from "+table+") rows"))[0]).map(([k,v])=>[k,Number(v)]));
 await db.exec('create temp table wide_rollups (like public.metric_rollups including all);create temp table narrow_rollups (like public.metric_rollups including all);');
 const counts=['sample_count','cpu_count','mem_available_count','temp_count','rx_delta_count','tx_delta_count'];
 await db.exec('alter table narrow_rollups '+counts.map(k=>'alter column '+k+' type integer').join(','));
 await q("insert into wide_rollups(device_id,resolution_s,bucket,sample_count,cpu_min,cpu_max,cpu_sum,cpu_count,mem_available_min,mem_available_max,mem_available_sum,mem_available_count,temp_min,temp_max,temp_sum,temp_count,rx_bytes,tx_bytes,coverage_s,rx_delta_count,tx_delta_count,cpu_duration_s,cpu_duration_sum) select $1,r,now()-n*r*interval '1 second',r/10,1,70,30*r/10,r/10,100000,180000,140000::numeric*r/10,r/10,30,45,38*r/10,r/10,1200::numeric*r,500::numeric*r,r,r/10,r/10,r,30*r from (values (60,43200),(900,17280),(3600,8760),(86400,400)) bounds(r,max_n) cross join lateral generate_series(1,max_n) g(n)",[device]);
 await db.exec('insert into narrow_rollups select * from wide_rollups');
 await db.exec('create temp table wide_receipts (like private.ingest_batches including all);create temp table compact_receipts (like private.ingest_batches including all)');
 await q("insert into wide_receipts(device_id,batch_id,payload_hash,received_at,diagnostics_accepted,diagnostics_reason) select $1,gen_random_uuid(),md5(n::text),now()-n*interval '60 seconds',false,'no_diagnostics' from generate_series(1,11520)n",[device]);
 await db.exec('insert into compact_receipts select * from wide_receipts');
 // Build fresh compact pages; UPDATE alone leaves dead rows.
 await db.exec('truncate compact_receipts;insert into compact_receipts(device_id,batch_id,payload_hash,received_at,diagnostics_accepted) select device_id,batch_id,payload_hash,received_at,diagnostics_accepted from wide_receipts');
 console.log(JSON.stringify({wide_rollups:await sizes('wide_rollups'),narrow_rollups:await sizes('narrow_rollups'),wide_receipts:await sizes('wide_receipts'),compact_receipts:await sizes('compact_receipts')},null,2));
}finally{await db.close();}
