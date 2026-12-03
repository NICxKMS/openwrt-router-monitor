// Preserve the pre-retirement dashboard test oracle without shipping V1.
// Only pinned Git blobs and frozen historical dependencies are used. Local runs are offline by default; CI can explicitly fetch missing registry packages.
import {readFileSync,mkdirSync,mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {dirname,join} from 'node:path';
import {fileURLToPath} from 'node:url';
import {createHash} from 'node:crypto';
import {execFileSync,spawnSync} from 'node:child_process';

const root=fileURLToPath(new URL('../../',import.meta.url));
const manifest=JSON.parse(readFileSync(new URL('./historical-dashboard-fixtures.json',import.meta.url),'utf8'));
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const allowed=/^(?:package\.json|pnpm-workspace\.yaml|tsconfig\.base\.json|apps\/worker\/package\.json|apps\/dashboard\/(?:package\.json|build-env\.ts|headers\.template|index\.html|tsconfig\.json|vite(?:st)?\.config\.ts|src\/(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_.-]+\.(?:ts|tsx|css))|packages\/shared\/(?:package\.json|tsconfig\.json|src\/(?:v2\/)?[a-z0-9-]+\.ts)|tests\/browser\/(?:playwright\.config\.ts|dashboard\.spec\.ts|action-feedback\.spec\.ts))$/;
const mode=process.argv[2]??'--unit';
const browserProject=process.argv[3];
if(process.argv.length>4||!['--verify-only','--unit','--browser','--all'].includes(mode)||
   (browserProject!==undefined&&(!['--browser','--all'].includes(mode)||!['--project=desktop','--project=mobile'].includes(browserProject))))
 throw new Error('Usage: node tests/browser/historical-dashboard-fixtures.mjs [--verify-only|--unit|--browser|--all] [--project=desktop|--project=mobile]');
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
// Verify the actual pinned lockfile. Do not reuse a current dependency
// directory or bypass pnpm's workspace task-state safety checks.
const lockfile=execFileSync('git',['show',manifest.commit+':pnpm-lock.yaml'],{cwd:root,maxBuffer:4*1024*1024,timeout:15000});
if(sha(lockfile)!==manifest.lockfile_sha256)throw new Error('Historical lockfile verification failed');
const parent=join(root,'.test-tools');
mkdirSync(parent,{recursive:true});
const fixture=mkdtempSync(join(parent,'historical-dashboard-'));
try{
 for(const {path,bytes} of files){
  const dest=join(fixture,path);
  mkdirSync(dirname(dest),{recursive:true});
  writeFileSync(dest,bytes,{flag:'wx'});
 }
 writeFileSync(join(fixture,'pnpm-lock.yaml'),lockfile,{flag:'wx'});
 const app='apps/dashboard';
 // A genuine local workspace with real node_modules. The default remains
 // offline. On a cold CI runner allow normal registry fetches explicitly;
 // the historical lock and integrity checks never change.
 const online=process.env.NICX_HISTORICAL_DEPS_ONLINE;
 if(online!==undefined&&online!=='0'&&online!=='1')throw new Error('Invalid NICX_HISTORICAL_DEPS_ONLINE setting');
 const install=spawnSync('pnpm',['install',online==='1'?'--prefer-offline':'--offline','--frozen-lockfile','--ignore-scripts'],{cwd:fixture,stdio:'inherit',timeout:120000,killSignal:'SIGKILL'});
 const hint=online==='1'?' Check registry availability and the frozen install output.':' If historical packages are missing, rerun explicitly with NICX_HISTORICAL_DEPS_ONLINE=1 to populate the store from the configured registry without changing the pinned lock.';
 if(install.error)throw new Error('Historical frozen dependency install failed.'+hint,{cause:install.error});
 if(install.status!==0)throw new Error('Historical frozen dependency install failed.'+hint);
 // pnpm may add its own lockfile document header. Verify the project
 // dependency document remains byte-identical to the pinned lock.
 const installed=readFileSync(join(fixture,'pnpm-lock.yaml'),'utf8');
 const docs=installed.split(/^---\n/m);
 const projectLock=docs.length===3&&docs[0]===''?docs[2]:installed;
 if(sha(projectLock)!==manifest.lockfile_sha256)throw new Error('Historical install changed the dependency lock');
 const workers=process.env.NICX_TEST_WORKERS??'1';
 if(!/^[1-4]$/.test(workers))throw new Error('Invalid NICX_TEST_WORKERS');
 const env={...process.env};
 for(const k of Object.keys(env))if(k.startsWith('VITE_')||k==='NICX_DEV_ENV_DIR'||k==='NICX_PROFILE')delete env[k];
 Object.assign(env,{CI:'1',VITE_EXPERIMENTAL_V2:'0',VITE_MONITOR_CHANNEL:'stable'});
 for(const selected of mode==='--all'?['--unit','--browser']:[mode]){
  // Unit tests must not alter the pinned historical source or dependency lock
  // consumed by the browser suite in the shared preparation mode.
  for(const {path,bytes} of files){
   if(sha(readFileSync(join(fixture,path)))!==sha(bytes))throw new Error('Historical fixture changed: '+path);
  }
  if(readFileSync(join(fixture,'pnpm-lock.yaml'),'utf8')!==installed)throw new Error('Historical fixture lock changed');
  const args=selected==='--unit'
  ?[join(fixture,'node_modules/vitest/vitest.mjs'),'run',...(process.env.NICX_TEST_WORKERS?['--maxWorkers='+workers]:[]),'--root',join(fixture,app),'--config',join(fixture,app,'vitest.config.ts'),...files.filter(x=>/\.test\.tsx?$/.test(x.path)).map(x=>join(fixture,x.path))]
  :[join(fixture,'node_modules/@playwright/test/cli.js'),'test','-c',join(fixture,'tests/browser/playwright.config.ts'),'--workers='+workers,...(workers==='1'?[]:['--fully-parallel']),'--output',join(fixture,'test-results'),...(browserProject?[browserProject]:[])];
  const run=spawnSync(process.execPath,args,{cwd:selected==='--unit'?join(fixture,app):fixture,stdio:'inherit',env,timeout:240000});
  if(run.error)throw run.error;
  if(run.status!==0){process.exitCode=run.status??1;break;}
 }
}finally{rmSync(fixture,{recursive:true,force:true});}
