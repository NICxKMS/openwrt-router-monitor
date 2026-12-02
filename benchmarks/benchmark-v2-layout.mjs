// Isolated PGlite benchmark, no hosted connection or mutation.
import { PGlite } from '@electric-sql/pglite';
import { readFileSync, readdirSync } from 'node:fs';
import assert from 'node:assert/strict';
import { gzipSync, gunzipSync } from 'node:zlib';
import { performance } from 'node:perf_hooks';
const args=process.argv.slice(2);
const positional=args.filter(arg=>!arg.startsWith('--'));
const flags=args.filter(arg=>arg.startsWith('--'));
const rows=Number(positional[0]??8640);
if(!Number.isInteger(rows)||rows<1||rows>30000||positional.length>2||flags.some(flag=>flag!=='--batch-only'))throw new Error('Usage: node benchmarks/benchmark-v2-layout.mjs [1–30000 rows] [fixture.json] [--batch-only]');
const widths=flags.includes('--batch-only')?[6,30,60]:[1,6,30,60];
const nativeFixture=positional[1]?JSON.parse(readFileSync(positional[1],'utf8')):null;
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

 if(nativeFixture){
  // Repeat actual collector shapes at their normal cadence, not all in each sample.
  const coreKeys=['cpu','cpu_uptime_s','meminfo','cadence','router_timezone'];
  const core=Object.fromEntries(Object.entries(nativeFixture.detail).filter(([key])=>coreKeys.includes(key)));
  core.cpu={...core.cpu,modes:{user:12.34,nice:0,system:3.21,idle:83.45,iowait:0,irq:0,softirq:1,steal:0,guest:0,guest_nice:0}};
  const fast=Object.fromEntries(Object.entries(nativeFixture.detail).filter(([key])=>['memory_activity','softnet'].includes(key)));
  const slow=Object.fromEntries(Object.entries(nativeFixture.detail).filter(([key])=>!coreKeys.includes(key)&&!['memory_activity','softnet'].includes(key)));
  await q("update baseline_raw set detail=jsonb_set(jsonb_set($1::jsonb,'{cpu_uptime_s}',to_jsonb(uptime_s)), '{cpu,window_s}', '10'::jsonb) || case when seq%3=0 then $2::jsonb else '{}'::jsonb end || case when seq%30=0 then $3::jsonb else '{}'::jsonb end",[JSON.stringify(core),JSON.stringify(fast),JSON.stringify(slow)]);
 }
 // Avoid unrealistically constant high-frequency numeric observations.
 await db.exec("update baseline_raw b set detail=jsonb_set(jsonb_set(detail,'{cpu,cores,cpu0}',to_jsonb((seq%1000)/10.0)), '{cpu,modes,user}',to_jsonb((seq%2000)/100.0)), effective_at='2026-11-25T00:00:00Z'::timestamptz+seq*interval '10 seconds';");
 await db.exec("update baseline_raw b set detail=private.pack_raw_detail(to_jsonb(b)),interfaces=private.pack_raw_interfaces(b.interfaces);");


 const columns=(await q("select attname from pg_attribute where attrelid='baseline_raw'::regclass and attnum>0 and not attisdropped order by attnum")).map(x=>x.attname);
 const hotColumns=columns.filter(c=>!['detail','interfaces'].includes(c));
 const result={rows,fixture:nativeFixture?'native-shaped varying high-frequency counters':'synthetic',execution_order:[]};
 const size=async name=>Number((await q("select pg_total_relation_size('"+name+"') n"))[0].n);
 const ms=async(sql,params=[])=>{const times=[];await q(sql,params);for(let i=0;i<7;i++){const start=performance.now();await q(sql,params);times.push(performance.now()-start);}return times;};
 const median=values=>{const sorted=[...values].sort((a,b)=>a-b);return Math.round((sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2*100)/100;};
 const record=(name,allocation,history,point)=>{
  result[name]??={allocation_runs:[],history_samples_ms:[],point_samples_ms:[]};
  const report=result[name];
  report.allocation_runs.push(allocation);report.history_samples_ms.push(history);report.point_samples_ms.push(point);
  Object.assign(report,report.allocation_runs[0],{history_ms:median(report.history_samples_ms.flat()),point_ms:median(report.point_samples_ms.flat())});
 };
 await db.exec('create temp table row_layout (like baseline_raw including all);insert into row_layout select * from baseline_raw order by seq;analyze row_layout');
 const from=rows-Math.min(rows-1,1080);
 const projection='select seq,cpu_pct,mem_available_kb,temp_c,rx_bytes_delta,tx_bytes_delta,elapsed_s from ';
 const where=' where device_id=$1 and effective_at >= \'2026-11-25T00:00:00Z\'::timestamptz+$2::int*interval \'10 seconds\' order by effective_at,seq';
 const params=[device,from];
 await db.exec('create temp table hot (like row_layout including all);alter table hot drop column detail,drop column interfaces,add column block_seq bigint;');
 // This fixture gives each arrival batch a contiguous set of observations;
 // production would derive first accepted sequence, not divide seq by width.
 const variants=[0,...widths];
 for(const order of [variants,[...variants].reverse()]){
  result.execution_order.push(order.map(width=>width===0?'row_layout':'block_'+width));
  for(const width of order){
   if(width===0){
    record('row_layout',{bytes:await size('row_layout')},await ms(projection+'row_layout'+where,params),await ms('select detail,interfaces from row_layout where device_id=$1 and boot_id=$2 and seq=$3',[device,boot,rows]));
    continue;
   }
  console.error("testing width",width);
  await db.exec('truncate hot;create temp table cold(device_id uuid,boot_id uuid,block_seq bigint,first_at timestamptz,last_at timestamptz,records jsonb,primary key(device_id,boot_id,block_seq));create temp table cold_readable(device_id uuid,boot_id uuid,block_seq bigint,first_at timestamptz,last_at timestamptz,records jsonb,primary key(device_id,boot_id,block_seq));create temp table cold_gzip(device_id uuid,boot_id uuid,block_seq bigint,first_at timestamptz,last_at timestamptz,records bytea,primary key(device_id,boot_id,block_seq));');
  await q('insert into hot('+hotColumns.join(',')+',block_seq) select '+hotColumns.join(',')+',((seq-1)/$1::int)*$1::int+1 from row_layout order by seq',[width]);
  await db.exec('insert into cold select r.device_id,r.boot_id,h.block_seq,min(r.effective_at),max(r.effective_at),jsonb_agg(jsonb_build_array(r.seq,r.detail,r.interfaces) order by r.seq) from row_layout r join hot h using(device_id,boot_id,seq) group by 1,2,3 order by 3;analyze hot;analyze cold;');
  // Expand once, then match by identity. Avoid repeatedly decompressing the
  // same large block during the validation join.
  // A batch-oriented design may make the bespoke positional storage codecs
  // unnecessary: PostgreSQL can compress repeated object keys across rows.
  await db.exec("insert into cold_readable select r.device_id,r.boot_id,h.block_seq,min(r.effective_at),max(r.effective_at),jsonb_agg(jsonb_build_array(r.seq,jsonb_set(r.detail,'{cpu}',public.unpack_cpu_modes(r.detail->'cpu')),public.unpack_sample_interfaces(r.interfaces)) order by r.seq) from row_layout r join hot h using(device_id,boot_id,seq) group by 1,2,3 order by 3;analyze cold_readable;");
  const compare=await q("with expanded as materialized (select device_id,boot_id,(v->>0)::bigint seq,v->1 detail,v->2 interfaces from cold cross join lateral jsonb_array_elements(records) v) select count(*)::int mismatches from row_layout r full join expanded e using(device_id,boot_id,seq) where r.seq is null or e.seq is null or e.detail is distinct from coalesce(r.detail,'null'::jsonb) or e.interfaces is distinct from coalesce(r.interfaces,'null'::jsonb)");
  assert.equal(compare[0].mismatches,0);
  assert.equal(Number((await q('select sum(jsonb_array_length(records)) n from cold'))[0].n),rows);
  const readable=await q("with expanded as materialized (select device_id,boot_id,(v->>0)::bigint seq,v->1 detail,v->2 interfaces from cold_readable cross join lateral jsonb_array_elements(records) v) select count(*)::int mismatches from row_layout r full join expanded e using(device_id,boot_id,seq) where r.seq is null or e.seq is null or e.detail is distinct from coalesce(jsonb_set(r.detail,'{cpu}',public.unpack_cpu_modes(r.detail->'cpu')),'null'::jsonb) or e.interfaces is distinct from coalesce(public.unpack_sample_interfaces(r.interfaces),'null'::jsonb)");
  assert.equal(readable[0].mismatches,0);
  let gzipBytes=0, gzipMs=0;
  const blocks=Number((await q('select count(*) n from cold'))[0].n);
  for(let offset=0;offset<blocks;offset+=250){
   const records=await q('select block_seq,first_at,last_at,records::text body from cold order by block_seq limit 250 offset $1',[offset]);
   const encoded=records.map(r=>{const start=performance.now();const raw=Buffer.from(r.body);const packed=gzipSync(raw,{level:6});gzipMs+=performance.now()-start;assert.ok(gunzipSync(packed).equals(raw));gzipBytes+=packed.length;return {...r,body:packed.toString('hex')};});
   await q("insert into cold_gzip select $1,$2,block_seq,first_at,last_at,decode(body,'hex') from jsonb_to_recordset($3::jsonb) as j(block_seq bigint,first_at timestamptz,last_at timestamptz,body text)",[device,boot,JSON.stringify(encoded)]);
  }
  const point='select v->1 detail,v->2 interfaces from hot h join cold c using(device_id,boot_id,block_seq) cross join lateral jsonb_array_elements(c.records) v where h.device_id=$1 and h.boot_id=$2 and h.seq=$3 and (v->>0)::bigint=h.seq';
  const historyMs=await ms(projection+'hot'+where,params);
  const hotBytes=await size('hot'),coldBytes=await size('cold'),gzipAllocated=await size('cold_gzip');
  record('block_'+width,{blocks,hot_bytes:hotBytes,cold_jsonb_bytes:coldBytes,total_jsonb_bytes:hotBytes+coldBytes,total_readable_jsonb_bytes:hotBytes+await size('cold_readable'),cold_gzip_bytes:gzipAllocated,total_gzip_bytes:hotBytes+gzipAllocated,gzip_payload_bytes:gzipBytes,host_gzip_total_ms:Math.round(gzipMs)},historyMs,await ms(point,[device,boot,rows]));
  console.error('completed width',width,result['block_'+width]);
  await db.exec('drop table cold,cold_readable,cold_gzip;');
  }
 }
 console.log(JSON.stringify(result,null,2));
}finally{await db.close();}
