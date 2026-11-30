// Isolated PGlite benchmark, no hosted connection or mutation.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
const runs=Number(process.argv[2]??10);
if(!Number.isInteger(runs)||runs<1||runs>30)throw new Error('Usage: node benchmarks/benchmark-cpu-history.mjs [1–30 runs]');
const db=new PGlite();
const root=new URL('../supabase/migrations/',import.meta.url);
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
 for(const f of readdirSync(root).filter(x=>x.endsWith('.sql')&&!x.endsWith('_cron.sql')).sort())await db.exec(readFileSync(new URL(f,root),'utf8'));
 const med=v=>{v=[...v].sort((a,b)=>a-b);return Math.round((v[Math.floor((v.length-1)/2)]+v[Math.floor(v.length/2)])/2*100)/100;};
 await q('insert into public.devices(id,owner_id,name) values($1,$2,$3)',[device,owner,'LOCAL BENCHMARK']);
 await q(`insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s,cpu_pct,mem_total_kb,mem_available_kb,mem_free_kb,cached_kb,slab_kb,sreclaimable_kb,sunreclaim_kb,detail)
 select $1,$2,n,now()-interval '3 days'+n*interval '10 seconds',n*10,n%100,444272,180000+n%100,80000,70000,40000,10000,30000,
 jsonb_build_object('cpu',jsonb_build_object('window_s',10,'cores',jsonb_build_object('cpu0',n%100,'cpu1',n%50,'cpu2',n%25,'cpu3',n%10),'scheduler',jsonb_build_object('ctxt',n::text),'core_modes',jsonb_build_object('cpu0',jsonb_build_array(n%20,0,5,80,0,0,0,0,0,0))),'cpu_uptime_s',n*10,'meminfo',jsonb_build_object('_from_sample_columns',true),'cadence',jsonb_build_object('sample_s',10,'upload_s',60),'router_timezone','Asia/Kolkata')
 || case when n%3=0 then jsonb_build_object('wifi',jsonb_build_object('fixture',repeat(md5(n::text),30)),'wifi_uptime_s',n*10) else '{}'::jsonb end
 || case when n%6=0 then jsonb_build_object('process',jsonb_build_object('fixture',repeat(md5(n::text),100)),'process_uptime_s',n*10) else '{}'::jsonb end
 || case when n%30=0 then jsonb_build_object('memory',jsonb_build_object('fixture',repeat(md5(n::text),100)),'detail_uptime_s',n*10) else '{}'::jsonb end
 from generate_series(1,25920) n`,[device,boot]);
 await db.exec('vacuum analyze public.metric_samples');
 const old=readFileSync(new URL('20261130125637_history_observation_statistics.sql',root),'utf8');
 const start=old.indexOf('create function public.history(');
 const end=old.indexOf('revoke execute on function public.history(',start);
 await db.exec(old.slice(start,end).replace('public.history(','public.history_baseline('));
 await db.exec("set role authenticated; set request.jwt.claim.sub='"+owner+"'");
 const through=new Date(new Date((await q('select max(effective_at) as end from public.metric_samples'))[0].end).getTime()+1);
 for(const mins of [15,180]){
  const params=[device,new Date(through.getTime()-mins*60000),through];
  const run=variant=>q('select * from public.'+(variant==='baseline'?'history_baseline':'history')+'($1,$2,$3)',params);
  const previous=await run('baseline'),next=await run('new');
  assert.deepEqual(next.map(({cpu_window_s,cpu_interval_avg,...row})=>row),previous);
  assert.ok(next.length>0&&next.every(r=>r.cpu_window_s===10));
  const times={baseline:[],new:[]};
  for(let i=0;i<runs;i++)for(const variant of i%2?['new','baseline']:['baseline','new']){
   const start=performance.now();await run(variant);times[variant].push(performance.now()-start);
  }
  console.log(JSON.stringify({minutes:mins,rows:next.length,paired_runs:runs,old_median_ms:med(times.baseline),new_median_ms:med(times.new)}));
 }
}finally{await db.close();}
