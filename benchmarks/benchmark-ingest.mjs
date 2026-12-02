// Isolated PGlite benchmark, no hosted connection or mutation.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import assert from 'node:assert/strict';
const runs=Number(process.argv[2]??10);
if(!Number.isInteger(runs)||runs<1||runs>20)throw new Error('Usage: node benchmarks/benchmark-ingest.mjs [1–20 runs]');
const compactMemory=process.argv.includes('--compact-memory');
const cpuIntervals=process.argv.includes('--cpu-intervals');
const packedRaw=process.argv.includes('--packed-raw');
if([compactMemory,cpuIntervals,packedRaw].filter(Boolean).length>1)throw new Error('Choose at most one migration comparison mode');
const db=new PGlite();
const root=new URL('../supabase/migrations/',import.meta.url);
const migration=packedRaw?'20261130151419_compact_raw_observation_layout.sql':cpuIntervals?'20261130144340_rollup_cpu_interval_statistics.sql':compactMemory?'20261130123150_compact_duplicate_memory_gauges.sql':'20261130122132_bulk_ingestion_writes.sql';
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
 const token='a'.repeat(64);
 await q('insert into private.device_credentials(device_id,token_hash) values($1,$2)',[device,token]);
 const baseline=await budget();
 const optimized=readFileSync(new URL(migration,root),'utf8');
 const observed=Math.floor((Date.now()-120000)/900000)*900000+60000;
 for(const [sampleCount,logCount] of [[6,0],[12,100]]){
  const samples=Array.from({length:sampleCount},(_,i)=>({seq:i+1,uptime_s:(i+1)*10,observed_at:new Date(observed+i*10000).toISOString(),cpu_pct:40+i,mem_total_kb:444272,mem_available_kb:180000,rx_bytes_delta:100,tx_bytes_delta:50,elapsed_s:10,detail:{fixture:'x'.repeat(1200)},interfaces:[{name:'wan',role:'wan',rx_delta:100,tx_delta:50,elapsed_s:10,reset:false}]}));
  if(packedRaw)for(const sample of samples){
   sample.detail.cpu={window_s:10,modes:{user:20,nice:0,system:10,idle:70,iowait:0,irq:0,softirq:0,steal:0,guest:0,guest_nice:0}};
   sample.detail.cpu_uptime_s=sample.uptime_s;
   sample.interfaces=sample.interfaces.map(row=>({...row,rx_bytes:'18446744073709551615',tx_bytes:'1000'}));
  }
  if(cpuIntervals)for(const sample of samples){sample.detail.cpu={window_s:10};sample.detail.cpu_uptime_s=sample.uptime_s;}
  if(compactMemory)for(const sample of samples){
   const gauges={mem_total_kb:444272,mem_available_kb:180000,mem_free_kb:80000,cached_kb:70000,slab_kb:40000,sreclaimable_kb:10000,sunreclaim_kb:30000};
   Object.assign(sample,gauges);sample.detail.meminfo=gauges;
  }
  const logs=Array.from({length:logCount},(_,i)=>({seq:sampleCount+i+1,uptime_s:120,severity:5,service:'fixture',message:'x'.repeat(220)+i,count:1}));
  const batch={schema_version:1,device_id:device,boot_id:boot,batch_id:'30000000-0000-4000-8000-000000000001',clock_synced:true,samples,logs};
  const encoded=packedRaw?{...batch,samples:samples.map(sample=>({...sample,detail:{...sample.detail,cpu:{...sample.detail.cpu,modes:['m1',...Object.values(sample.detail.cpu.modes)]}},interfaces:sample.interfaces.map(i=>['i1',i.name,i.role,i.rx_bytes,i.tx_bytes,i.rx_delta,i.tx_delta,i.elapsed_s,i.reset])}))}:batch;
  const times={old:[],new:[]},counts={};

  for(let i=0;i<=runs;i++){
   const results={};
   for(const variant of i%2?['new','old']:['old','new']){
    await db.exec('begin');
    try{
     if(variant==='new')await db.exec(optimized);
     // Warm the function plans for both variants before the compaction timing.
     // Roll back all warm-up data and accounting, not the migration itself.
     if(compactMemory||cpuIntervals||packedRaw){
      await db.exec('savepoint warm');
      await q('select public.'+(packedRaw&&variant==='new'?'ingest_packed_batch':'ingest_batch')+'($1,$2) result',[token,packedRaw&&variant==='new'?encoded:batch]);
      await db.exec('rollback to savepoint warm;release savepoint warm');
     }
     // Count writes in a separate, untimed comparison; avoid instrumentation bias.
     if(i===runs)await db.exec(`create temporary table writes(dummy bool);
       create function pg_temp.track_budget() returns trigger language plpgsql as $$begin insert into writes values(true);return null;end$$;
       create trigger count_budget after update on private.storage_budget for each row execute function pg_temp.track_budget();`);
     const start=performance.now();
     const result=(await q('select public.'+(packedRaw&&variant==='new'?'ingest_packed_batch':'ingest_batch')+'($1,$2) result',[token,packedRaw&&variant==='new'?encoded:batch]))[0].result;
     const elapsed=performance.now()-start;
     assert.equal(result.accepted,true);
     if(i<runs)times[variant].push(elapsed);
     else counts[variant]=Number((await q('select count(*) n from writes'))[0].n);
     const raw=await q(packedRaw&&variant==='new'?"select seq,uptime_s,cpu_pct,effective_at,jsonb_set(detail,'{cpu}',public.unpack_cpu_modes(detail->'cpu')) detail,public.unpack_sample_interfaces(interfaces) interfaces from public.metric_samples order by seq":"select seq,uptime_s,cpu_pct,effective_at,detail,interfaces from public.metric_samples order by seq");
     const retainedLogs=await q('select seq,uptime_s,severity,service,message,count from public.system_logs order by seq');
     const rollups=await q('select * from public.metric_rollups order by resolution_s,bucket');
     const buckets=await q('select * from public.bandwidth_buckets order by bucket,role,interface_name');
     assert.equal(raw.length,sampleCount);assert.equal(retainedLogs.length,logCount);
     // Check live logical accounting against all tracked fixture rows, rather
     // than comparing timestamps that differ across transactions.
     const tables=['public.devices','public.device_latest','public.metric_samples','public.system_logs','public.boot_sessions','public.metric_rollups','public.bandwidth_buckets','private.device_credentials','private.ingest_batches'];
     let expected=0;
     for(const table of tables)expected+=Number((await q('select coalesce(sum(octet_length(to_jsonb(r)::text)::bigint+256),0) n from '+table+' r'))[0].n);
     assert.equal(await budget(),expected);
     if(compactMemory){
      const latest=(await q('select detail from public.device_latest'))[0];
      assert.deepEqual(latest.detail.meminfo,samples.at(-1).detail.meminfo);
      if(variant==='new')for(const r of raw){
       assert.deepEqual(r.detail.meminfo,{_from_sample_columns:true});
       r.detail.meminfo=samples[Number(r.seq)-1].detail.meminfo;
      }
     }
     if(cpuIntervals&&variant==='new')for(const row of rollups){
      assert.equal(row.cpu_duration_s,Number(row.cpu_count)*10);
      assert.equal(row.cpu_duration_sum,row.cpu_sum*10);
      delete row.cpu_duration_s;delete row.cpu_duration_sum;
     }
     results[variant]={raw,retainedLogs,rollups,buckets,result};
    }finally{await db.exec('rollback');}
    assert.equal(await budget(),baseline);
   }
   assert.deepEqual(results.old,results.new);
  }
  console.log(JSON.stringify({samples:sampleCount,logs:logCount,paired_runs:runs,old_median_ms:med(times.old),new_median_ms:med(times.new),old_budget_updates:counts.old,new_budget_updates:counts.new,...(packedRaw?{plain_bytes:Buffer.byteLength(JSON.stringify(batch)),packed_bytes:Buffer.byteLength(JSON.stringify(encoded))}:{})}));
 }
 if(cpuIntervals){
  await q("insert into public.metric_samples(device_id,boot_id,seq,effective_at,uptime_s,cpu_pct) values($1,$2,1,now(),10,20)",[device,boot]);
  await q('select private.accumulate_sample(s) from public.metric_samples s where device_id=$1',[device]);
  const before=await budget();
  const bytesBefore=Number((await q('select sum(octet_length(to_jsonb(r)::text)) n from public.metric_rollups r'))[0].n);
  await db.exec(optimized);
  const bytesAfter=Number((await q('select sum(octet_length(to_jsonb(r)::text)) n from public.metric_rollups r'))[0].n);
  assert.equal(await budget()-before,bytesAfter-bytesBefore);
  const oldRows=await q('select cpu_duration_s,cpu_duration_sum from public.metric_rollups');
  assert.equal(oldRows.length,4);
  assert.ok(oldRows.every(r=>r.cpu_duration_s===null&&r.cpu_duration_sum===null));
  console.log(JSON.stringify({upgrade_existing_buckets:oldRows.length,logical_bytes_added:bytesAfter-bytesBefore}));
 }
}finally{await db.close();}
