// Isolated PGlite benchmark, no hosted connection or mutation.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { performance } from 'node:perf_hooks';
const runs=Number(process.argv[2]??10);
if(!Number.isInteger(runs)||runs<1||runs>30)throw new Error('Usage: node benchmarks/benchmark-retention-scan.mjs [1–30 runs]');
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
 const med=v=>{v=[...v].sort((a,b)=>a-b);return Math.round((v[Math.floor((v.length-1)/2)]+v[Math.ceil((v.length-1)/2)])/2*100)/100;};
 await q('insert into public.devices(id,owner_id,name) values($1,$2,$3)',[device,owner,'LOCAL BENCHMARK']);
 // All inputs are synthetic. Use the actual tables, indexes and schema.
 const insert=async(n)=>q(`insert into public.metric_samples(device_id,boot_id,seq,effective_at,received_at,uptime_s,cpu_pct,detail)
 select $1,$2,k,now()-interval '3 days'+k*interval '8 seconds',now()-interval '3 days'+k*interval '8 seconds',k*8,k%100,jsonb_build_object('fixture',repeat(md5(k::text),40))
 from generate_series(1,$3::int) k on conflict do nothing`,[device,boot,n]);
 const old=`select device_id,boot_id,seq from(select device_id,boot_id,seq,row_number() over(partition by device_id order by received_at desc,seq desc) rn from public.metric_samples)x where rn>30000 limit 5000`;
 const optimized=`with over_cap as materialized (select device_id from public.metric_samples group by device_id having count(*)>30000)
 select x.device_id,x.boot_id,x.seq from over_cap d cross join lateral (
 select s.device_id,s.boot_id,s.seq from public.metric_samples s where s.device_id=d.device_id
 order by s.received_at desc,s.seq desc,s.boot_id desc offset 30000 limit 5000) x limit 5000`;
 for(const n of [25920,32000]){
  await insert(n);
  await db.exec('analyze public.metric_samples');
  for(const vacuumed of [false,true]){
  if(vacuumed)await db.exec('vacuum analyze public.metric_samples');
  const results={old:await q(old),new:await q(optimized)};
  const ids=rows=>rows.map(x=>[x.device_id,x.boot_id,Number(x.seq)].join(':')).sort();
  assert.deepEqual(ids(results.old),ids(results.new));
  const timings={old:[],new:[]},plans={};
  for(const [kind,sql] of [['old',old],['new',optimized]]){
   plans[kind]=(await q('explain (analyze,buffers,format text) '+sql)).map(x=>x['QUERY PLAN']).join('\n');
  }
  for(let i=0;i<runs;i++)for(const kind of i%2?['new','old']:['old','new']){
   const start=performance.now();await q(kind==='old'?old:optimized);timings[kind].push(performance.now()-start);
  }
  console.log(JSON.stringify({rows:n,vacuumed,doomed:results.old.length,paired_runs:runs,old_median_ms:med(timings.old),new_median_ms:med(timings.new),plans},null,2));
  }
 }
}finally{await db.close();}
