import {spawnSync} from 'node:child_process';
import {readFileSync} from 'node:fs';
import assert from 'node:assert/strict';
const root=process.argv[2];
const host=process.argv[3],qemu=process.argv[4],target=process.argv[5],sysroot=process.argv[6];
const {streams,eventStreams,streamCodes,streamCode}=await import(root+'/packages/shared/src/v2/streams.ts');
const {StreamSchedule}=await import(root+'/packages/shared/src/v2/scheduler.ts');
const all={...streams,...eventStreams};
const sql=readFileSync(root+'/v2/schema/compact-runtime.sql','utf8');
const match=sql.match(/array_position\(array\[([^\]]+)\],p\)/);
assert(match);
const codes=[...match[1].matchAll(/'([^']+)'/g)].map(m=>m[1]);
assert.deepEqual(codes,Object.keys(all));
assert.deepEqual(codes.map(n=>streamCodes[n]),codes.map((_,i)=>i+1));
assert.equal(streamCode('unknown'),null);
assert.equal(streamCode('__proto__'),null);
assert.equal(streamCode('constructor'),null);
const reverse=sql.match(/select \(array\[([^\]]+)\]\)\[p\]/);
assert(reverse);
assert.deepEqual([...reverse[1].matchAll(/'([^']+)'/g)].map(m=>m[1]),codes);
const priorities={accounting:0,core:1,normal:2,optional:3,critical:4};
const expected=codes.map((n,i)=>{
 const d=all[n];
 return [i+1,n,d.sampleS??0,d.publishS??d.heartbeatS??0,d.minSampleS??0,d.maxSampleS??0,d.maxPoints,d.maxItemBytes,priorities[d.priority]].join(' ');
});
const run=(bin,args,input)=>{
 const p=spawnSync(bin,args,{input,encoding:'utf8',maxBuffer:16*1024*1024,env:{...process.env,ASAN_OPTIONS:'detect_leaks=1:halt_on_error=1',UBSAN_OPTIONS:'halt_on_error=1'}});
 if(p.status!==0)throw Error('execution failed '+p.status+' '+p.signal+' '+p.stderr);
 return p.stdout.trim().split('\n');
};
assert.deepEqual(run(host,['registry']),expected);
const em=['-cpu','cortex-a53','-L',sysroot,'-E','LD_LIBRARY_PATH=/lib:/usr/lib',target];
if(qemu)assert.deepEqual(run(qemu,[...em,'registry']),expected);
let seed=0x16ac351;
const rand=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed;};
const choice=n=>rand()%n;
const commands=[],outputs=[];
function send(cmd,result){commands.push(cmd);outputs.push(String(result));}
function line(type,code,p,now){
 return [type,code,Number(p.enabled),Number(p.mode==='count'),p.publishS,p.sampleS??0,p.points??0,now].join(' ');
}
function tick(s,t,busy){
 const a=s.tick(t,busy);
 send('tick '+t+' '+Number(busy),[a.collectAt??-1,a.skipped,a.publicationAt??-1,a.elapsedPublicationWindows].join(' '));
}
function policy(id){
 const d=streams[id],publishS=15+choice(3586),possible=[];
 for(let pts=1;pts<=720;pts++)if(pts*d.minSampleS<=publishS&&pts*d.maxSampleS>=publishS)possible.push(pts);
 return possible.length&&choice(2)?{enabled:choice(5)!==0,mode:'count',publishS,points:possible[choice(possible.length)]}:
 {enabled:choice(5)!==0,mode:'interval',publishS,sampleS:d.minSampleS+choice(d.maxSampleS-d.minSampleS+1)};
}
for(let c=0;c<17;c++){
 const id=codes[c],code=c+1;
 for(let i=0;i<200;i++){
   let t=i%25===0?Number.MAX_SAFE_INTEGER-100000000:choice(86400000);
   let p=policy(id),s=new StreamSchedule(id,p,t);
   send(line('init',code,p,t),'ok');
   tick(s,t,false);
   for(let j=0;j<20;j++){
     if(choice(5)===0){
       p=policy(id);
       s.update(p,t);
       send(line('update',code,p,t),'ok');
     }
     t=Math.min(Number.MAX_SAFE_INTEGER,t+(choice(4)===0?0:choice(8640000)));
     tick(s,t,choice(5)===0);
   }
   send('tick '+(t-1)+' 0','error');
 }
}
// Busy ticks consume due slots even across a same-time policy update.
send('init 1 1 0 60 10 0 0','ok');
send('tick 0 1','-1 1 -1 0');
send('update 1 1 0 60 10 0 0','ok');
send('tick 0 0','-1 0 -1 0');
// Slow-lane retained open slot, and deadline arithmetic.
send('init 1 1 1 60 0 5 0','ok');
send('deadline',0);
send('tick 0 0','0 0 -1 0');
send('deadline',12000);
send('closed 25000',1);
send('tick 25000 0','24000 0 -1 0');
send('deadline',36000);
send('update 1 1 0 60 1 0 25000','error');
send('deadline',36000);
send('closed 24999','error');
send('init 1 0 0 60 10 0 0','ok');
send('deadline',-1);
send('init 1 1 0 60 10 0 9007199254740991','ok');
send('deadline',-1);
send('init 0 1 0 60 10 0 0','error');
send('init 18 1 0 60 10 0 0','error');
send('init 1 1 1 60 0 13 0','error');
send('init 1 1 0 60 10 0 9007199254740992','error');
const input=commands.join('\n')+'\n';
for(const [b,a] of qemu?[[host,[]],[qemu,em]]:[[host,[]]]){
 const got=run(b,a,input);
 assert.equal(got.length,outputs.length);
 for(let i=0;i<got.length;i++)assert.equal(got[i],outputs[i],i+': '+commands[i]);
}
console.log('PASS registry 21 codes + '+commands.length+' differential operations per '+(qemu?'host and emulated target':'host'));
