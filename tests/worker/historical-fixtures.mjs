// Rehearse the exact pre-retirement Worker/shared test oracle offline.
// Materialize only an explicit set of immutable Git blobs, never a checkout,
// fetch, current-tree fallback, package install, or release build.
import {readFileSync,mkdirSync,mkdtempSync,writeFileSync,symlinkSync,rmSync} from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';
const root=fileURLToPath(new URL('../../',import.meta.url));
const manifest=JSON.parse(readFileSync(new URL('./historical-fixtures.json',import.meta.url),'utf8'));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const allowed=/^(?:vitest\.config\.ts|(?:apps\/worker|packages\/shared)\/package\.json|(?:apps\/worker|packages\/shared)\/src\/(?:v2\/)?[a-z0-9-]+\.ts|tests\/(?:worker|shared)\/[a-z0-9-]+\.test\.ts|v2\/schema\/compact-[a-z]+\.sql|supabase\/migrations\/202611250001_core\.sql)$/;
if(!/^[a-f0-9]{40}$/.test(manifest.commit)||!Array.isArray(manifest.files)||manifest.files.length>64||!manifest.files.length)
 throw new Error('Invalid historical fixture manifest');
const seen=new Set();
const files=manifest.files.map(entry=>{
 if(!allowed.test(entry.path)||seen.has(entry.path)||!(/^[a-f0-9]{64}$/).test(entry.sha256))
  throw new Error('Invalid historical fixture entry: '+entry.path);
 seen.add(entry.path);
 const bytes=execFileSync('git',['show',manifest.commit+':'+entry.path],{cwd:root,maxBuffer:4*1024*1024,timeout:15000});
 if(sha(bytes)!==entry.sha256)throw new Error('Immutable historical fixture changed: '+entry.path);
 return {path:entry.path,bytes};
});
console.log('Verified historical Worker/shared inputs:',files.length,'at',manifest.commit);
if(process.argv.length>3||(process.argv[2]!==undefined&&process.argv[2]!=='--verify-only'))
 throw new Error('Usage: node tests/worker/historical-fixtures.mjs [--verify-only]');
if(process.argv[2]==='--verify-only')process.exit(0);
const parent=resolve(root,'.test-tools');
mkdirSync(parent,{recursive:true});
const fixture=mkdtempSync(join(parent,'historical-worker-'));
try{
 for(const {path,bytes} of files){
  const dest=join(fixture,path);mkdirSync(dirname(dest),{recursive:true});writeFileSync(dest,bytes,{flag:'wx'});
 }
 // Installed dependency links only. Resolve @nicx/shared to the pinned
 // package, never to the active workspace through its original symlink.
 const link=(target,path)=>{const dest=join(fixture,path);mkdirSync(dirname(dest),{recursive:true});symlinkSync(target,dest,'dir');};
 link(resolve(root,'node_modules'),'node_modules');
 for(const dep of ['hono','zod'])link(resolve(root,'apps/worker/node_modules',dep),'apps/worker/node_modules/'+dep);
 link(join(fixture,'packages/shared'),'apps/worker/node_modules/@nicx/shared');
 link(resolve(root,'packages/shared/node_modules/zod'),'packages/shared/node_modules/zod');
 const tests=files.filter(x=>x.path.endsWith('.test.ts')).map(x=>x.path);
 const run=spawnSync(process.execPath,[resolve(root,'node_modules/vitest/vitest.mjs'),'run','--root',fixture,'--config',join(fixture,'vitest.config.ts'),...tests],
  {cwd:fixture,stdio:'inherit',env:{...process.env,CI:'1'},timeout:180000});
 if(run.error)throw run.error;
 if(run.status!==0)process.exitCode=run.status??1;
}finally{rmSync(fixture,{recursive:true,force:true});}
