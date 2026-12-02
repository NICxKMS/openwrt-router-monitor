// Isolated PGlite benchmark, no hosted connection or mutation.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { cpus, platform, release, arch } from 'node:os';
import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import assert from 'node:assert/strict';
const runs=Number(process.argv[2]??5), rows=Number(process.argv[3]??5000);
if(!Number.isInteger(runs)||runs<1||runs>20||!Number.isInteger(rows)||rows<1||rows>5000)throw new Error('Usage: node benchmarks/benchmark-storage-deletes.mjs [1–20 runs] [1–5000 rows]');
const db=new PGlite();
const root=new URL('../supabase/migrations/',import.meta.url);
const migration='20261130121714_batch_storage_deletes.sql';
const owner='00000000-0000-4000-8000-000000000001',device='10000000-0000-4000-8000-000000000001',boot='20000000-0000-4000-8000-000000000001';
const q=async(sql,params=[])=>(await db.query(sql,params)).rows;
const budget=async()=>Number((await q('select live_bytes from private.storage_budget'))[0].live_bytes);
const med=values=>{const v=[...values].sort((a,b)=>a-b);return Math.round((v[Math.floor((v.length-1)/2)]+v[Math.ceil((v.length-1)/2)])/2*100)/100;};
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
 await q('insert into public.devices(id,owner_id,name) values($1,$2,$3)',[device,owner,'LOCAL BENCHMARK']);
 const baseline=await budget();
 const optimized=readFileSync(new URL(migration,root),'utf8');
 const times={old:[],new:[]},execution_order=[];
 for(let i=0;i<runs;i++){
  const order=i%2?['new','old']:['old','new'];
  execution_order.push(order);
  for(const variant of order){
  await db.exec('begin');
  try{
   if(variant==='new')await db.exec(optimized);
   await q(`insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s,cpu_pct,mem_total_kb,mem_available_kb,detail)
    select $1,$2,n,now(),n*10,50,444272,180000,
    jsonb_build_object('meminfo',jsonb_build_object('mem_total_kb',444272,'mem_available_kb',180000),'fixture',repeat(md5(n::text),n%40))
    from generate_series(1,$3::int) n`,[device,boot,rows]);
   const before=await budget();
   const start=performance.now();
   await q('delete from public.metric_samples where device_id=$1',[device]);
   times[variant].push(performance.now()-start);
   assert.equal(await budget(),baseline);
   assert.ok(before>baseline);
   assert.equal(Number((await q('select count(*) n from public.metric_samples'))[0].n),0);
  }finally{await db.exec('rollback');}
  }
 }
 let source_commit=null;
 try{source_commit=execFileSync('git',['rev-parse','HEAD'],{cwd:new URL('../',import.meta.url),encoding:'utf8',stdio:['ignore','pipe','ignore'],timeout:5000}).trim();}catch{/* A detached fixture records exact input hashes instead. */}
 const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
 const migration_inputs=Object.fromEntries(readdirSync(root).filter(x=>x.endsWith('.sql')&&!x.endsWith('_cron.sql')&&x<=migration).sort().map(name=>[name,sha(readFileSync(new URL(name,root)))]));
 console.log(JSON.stringify({rows,paired_runs:runs,old_median_ms:med(times.old),new_median_ms:med(times.new),old_budget_updates:rows,new_budget_updates:1,execution_order,paired_timings_ms:times,source_commit,script_sha256:sha(readFileSync(new URL(import.meta.url))),migration_inputs,host:{platform:platform(),release:release(),arch:arch(),cpu_model:cpus()[0]?.model??null,node:process.version}}));
}finally{await db.close();}
