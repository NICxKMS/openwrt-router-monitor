// Preserve the pre-retirement dashboard test oracle without shipping V1.
// Only pinned Git blobs and existing lockfile-matched dependencies are used.
import {readFileSync,mkdirSync,mkdtempSync,writeFileSync,symlinkSync,rmSync} from 'node:fs';
import {resolve,dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';

const root=fileURLToPath(new URL('../../',import.meta.url));
const manifest=JSON.parse(readFileSync(new URL('./historical-dashboard-fixtures.json',import.meta.url),'utf8'));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const allowed=/^(?:package\.json|pnpm-workspace\.yaml|tsconfig\.base\.json|apps\/dashboard\/(?:package\.json|build-env\.ts|headers\.template|index\.html|tsconfig\.json|vite(?:st)?\.config\.ts|src\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(?:ts|tsx|css))|packages\/shared\/(?:package\.json|tsconfig\.json|src\/(?:v2\/)?[a-z0-9-]+\.ts)|tests\/browser\/(?:playwright\.config\.ts|dashboard\.spec\.ts|action-feedback\.spec\.ts))$/;
const mode=process.argv[2]??'--unit';
if(process.argv.length>3||!['--verify-only','--unit','--browser'].includes(mode))
 throw new Error('Usage: node tests/browser/historical-dashboard-fixtures.mjs [--verify-only|--unit|--browser]');
if(!/^[a-f0-9]{40}$/.test(manifest.commit)||!Array.isArray(manifest.files)||!manifest.files.length||manifest.files.length>160||!(/^[a-f0-9]{64}$/).test(manifest.lockfile_sha256))
 throw new Error('Invalid historical dashboard manifest');
const seen=new Set();
let total=0;
const files=manifest.files.map(entry=>{
 if(!allowed.test(entry.path)||seen.has(entry.path)||!(/^[a-f0-9]{64}$/).test(entry.sha256))
  throw new Error('Invalid historical dashboard entry: '+entry.path);
 seen.add(entry.path);
 const bytes=execFileSync('git',['show',manifest.commit+':'+entry.path],{cwd:root,maxBuffer:4*1024*1024,timeout:15000});
 total+=bytes.length;
 if(total>16*1024*1024||sha(bytes)!==entry.sha256)throw new Error('Historical dashboard fixture verification failed: '+entry.path);
 return {path:entry.path,bytes};
});
console.log('Verified historical dashboard inputs:',files.length,'at',manifest.commit);
if(mode==='--verify-only')process.exit(0);
// pnpm 12 writes package-manager metadata before the project dependency document.
const lockfile = readFileSync(join(root, 'pnpm-lock.yaml'), 'utf8');
const documents = lockfile.split(/^---\n/m);
const projectLockfile = documents.length === 3 && documents[0] === '' ? documents[2] : lockfile;
if (sha(projectLockfile) !== manifest.lockfile_sha256)
 throw new Error('Installed workspace lockfile differs from the historical dashboard pin');
const parent=join(root,'.test-tools');
mkdirSync(parent,{recursive:true});
const fixture=mkdtempSync(join(parent,'historical-dashboard-'));
try{
 for(const {path,bytes} of files){
  const dest=join(fixture,path);
  mkdirSync(dirname(dest),{recursive:true});
  writeFileSync(dest,bytes,{flag:'wx'});
 }
 const link=(target,path)=>{
  const dest=join(fixture,path);
  mkdirSync(dirname(dest),{recursive:true});
  symlinkSync(target,dest,'dir');
 };
 const app='apps/dashboard';
 link(join(root,'node_modules'),'node_modules');
 const pkg=JSON.parse(readFileSync(join(fixture,app,'package.json'),'utf8'));
 for(const dep of Object.keys({...pkg.dependencies,...pkg.devDependencies})){
  if(dep==='@nicx/shared')link(join(fixture,'packages/shared'),app+'/node_modules/'+dep);
  else link(join(root,app,'node_modules',dep),app+'/node_modules/'+dep);
 }
 link(join(root,app,'node_modules/.bin'),app+'/node_modules/.bin');
 link(join(root,'packages/shared/node_modules/zod'),'packages/shared/node_modules/zod');
 const env={...process.env};
 for(const k of Object.keys(env))if(k.startsWith('VITE_')||k==='NICX_DEV_ENV_DIR'||k==='NICX_PROFILE')delete env[k];
 Object.assign(env,{CI:'1',VITE_EXPERIMENTAL_V2:'0',VITE_MONITOR_CHANNEL:'stable'});
 const args=mode==='--unit'
  ?[join(root,'node_modules/vitest/vitest.mjs'),'run','--root',join(fixture,app),'--config',join(fixture,app,'vitest.config.ts'),...files.filter(x=>/\.test\.tsx?$/.test(x.path)).map(x=>join(fixture,x.path))]
  :[join(root,'node_modules/@playwright/test/cli.js'),'test','-c',join(fixture,'tests/browser/playwright.config.ts'),'--workers=2','--output',join(fixture,'test-results')];
 const run=spawnSync(process.execPath,args,{cwd:mode==='--unit'?join(fixture,app):fixture,stdio:'inherit',env,timeout:180000});
 if(run.error)throw run.error;
 if(run.status!==0)process.exitCode=run.status??1;
}finally{rmSync(fixture,{recursive:true,force:true});}
