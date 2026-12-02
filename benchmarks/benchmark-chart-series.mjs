import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {performance} from 'node:perf_hooks';
import ts from 'typescript';
import {num} from '../apps/dashboard/src/lib/model.ts';
import {prepareTimeline,projectSeries} from '../apps/dashboard/src/lib/chartSeries.ts';

const baseline=process.argv[2]??'a7ac055';
const runs=Number(process.argv[3]??100);
if(!Number.isInteger(runs)||runs<1||runs>1000)throw new Error('Runs must be 1–1000');
// Compile only the old pure function from a trusted local revision.
const source=execFileSync('git',['show',baseline+':apps/dashboard/src/components/Chart.tsx'],{encoding:'utf8'});
const prior=source.slice(source.indexOf('function seriesPoints('),source.indexOf('export default function Chart'));
const old=new Function('num',ts.transpileModule(prior,{compilerOptions:{target:ts.ScriptTarget.ES2022}}).outputText+';return seriesPoints;')(num);
const median=values=>{const sorted=[...values].sort((a,b)=>a-b);return (sorted[Math.floor((sorted.length-1)/2)]+sorted[Math.floor(sorted.length/2)])/2;};
for(const n of [360,2160,2880]){
 const data=Array.from({length:n},(_,i)=>({
  bucket:new Date(Date.UTC(2026,10,25)+i*60000+Math.floor(i/100)*240000).toISOString(),
  cpu_pct:i%17===0?null:i%100,cpu_min:i%23===0?null:i%90,cpu_max:i%19===0?null:10+i%90,
  sample_count:6,elapsed_s:60
 }));
 // Include out-of-order and equal-time samples without mutating the input.
 [data[1],data[2]]=[data[2],data[1]];
 data[3]={...data[3],bucket:data[2].bucket};
 const extractors=[d=>num(d.cpu_min),d=>num(d.cpu_max),d=>num(d.cpu_pct)];
 const oldRun=()=>extractors.map(fn=>old(data,fn));
 const newRun=()=>{const timeline=prepareTimeline(data);return extractors.map(fn=>projectSeries(timeline,fn));};
 assert.deepEqual(newRun(),oldRun());
 for(let i=0;i<20;i++){oldRun();newRun();}
 const times={old:[],new:[]};
 for(let i=0;i<runs;i++)for(const key of i%2?['new','old']:['old','new']){
  const start=performance.now();const result=(key==='old'?oldRun:newRun)();
  times[key].push(performance.now()-start);
  assert.equal(result.length,3);
 }
 const timeline=prepareTimeline(data);
 const repeat=[];
 for(let i=0;i<runs;i++){const start=performance.now();extractors.map(fn=>projectSeries(timeline,fn));repeat.push(performance.now()-start);}
 console.log(JSON.stringify({rows:n,series:3,runs,old_ms:+median(times.old).toFixed(3),new_ms:+median(times.new).toFixed(3),reuse_ms:+median(repeat).toFixed(3)}));
}
