// Reproducible local fixture builds; measures file-wise gzip, not HTTP transfer.
// Usage: node tests/browser/measure-dashboard-build.mjs /absolute/evidence/dir
import {createRequire} from 'node:module';
import {fileURLToPath,pathToFileURL} from 'node:url';
import {resolve,join,relative,isAbsolute} from 'node:path';
import {mkdir,readFile,readdir,writeFile} from 'node:fs/promises';
import {gzipSync} from 'node:zlib';
import {createHash} from 'node:crypto';
import {execFileSync} from 'node:child_process';

if(!process.argv[2]||!isAbsolute(process.argv[2]))throw Error('Specify an absolute, disposable evidence directory');
const output=resolve(process.argv[2]);
const dashboard=fileURLToPath(new URL('../../apps/dashboard/',import.meta.url));
const require=createRequire(join(dashboard,'package.json'));
const {build,loadConfigFromFile}=await import(pathToFileURL(require.resolve('vite')).href);
process.chdir(dashboard);
// Only known synthetic configuration; don't inherit any browser credentials.
Object.assign(process.env,{VITE_SUPABASE_URL:'https://fixture.supabase.co',VITE_SUPABASE_ANON_KEY:'fixture-public-key',VITE_API_URL:'',VITE_MONITOR_CHANNEL:'stable'});
await mkdir(output,{recursive:true});
const git=(...args)=>execFileSync('git',args,{encoding:'utf8'}).trim();
const results={inputs:{node:process.version,gitHead:git('rev-parse','HEAD'),gitTree:git('rev-parse','HEAD^{tree}'),dirty:!!git('status','--porcelain'),channel:'stable',fixture:true,lockfileSha256:createHash('sha256').update(await readFile('../../pnpm-lock.yaml')).digest('hex')},variants:{}};
const fileSizes=async(root,files)=>{
 const sizes={files:files.size,raw_bytes:0,gzip_bytes:0,css_bytes:0,js_bytes:0};
 for(const file of [...files].sort()){
  const buf=await readFile(join(root,file));sizes.raw_bytes+=buf.length;sizes.gzip_bytes+=gzipSync(buf,{level:9}).length;
  if(file.endsWith('.css'))sizes.css_bytes+=buf.length;
  if(file.endsWith('.js'))sizes.js_bytes+=buf.length;
 }
 return sizes;
};
for(const variant of ['current','automatic']){
 const loaded=await loadConfigFromFile({command:'build',mode:'production'},join(dashboard,'vite.config.ts'),dashboard);
 if(!loaded)throw Error('Missing dashboard build config');
 const config=loaded.config;
 const root=join(output,variant);
 await mkdir(root);
 const moduleGroups={};const testModules=[];
 const evidencePlugin={name:'fixture-module-evidence',generateBundle(_options,bundle){
  for(const chunk of Object.values(bundle)){
   if(chunk.type!=='chunk')continue;
   const groups={};
   for(const [id,info] of Object.entries(chunk.modules)){
    const clean=id.replaceAll('\\','/');
    if(/(?:test-setup|\.test\.[tj]sx?|@testing-library|\/vitest\/|\/jsdom\/)/.test(clean)&&info.renderedLength>0)testModules.push(relative(dashboard,id));
    const match=clean.match(/\/node_modules\/(?!\.pnpm\/)(@[^/]+\/[^/]+|[^/]+)/g);
    const pkg=match?.at(-1)?.replace('/node_modules/','')??'first-party/virtual';
    groups[pkg]=(groups[pkg]??0)+info.renderedLength;
   }
   moduleGroups[chunk.fileName]=groups;
  }
 }};
 const original=config.build?.rolldownOptions??{};
 const opts={...original,output:{...original.output}};
 if(variant==='automatic')delete opts.output.manualChunks;
 await build({...config,configFile:false,root:dashboard,plugins:[...(config.plugins??[]),evidencePlugin],build:{...config.build,outDir:root,emptyOutDir:false,manifest:true,rolldownOptions:opts}});
 const manifest=JSON.parse(await readFile(join(root,'.vite/manifest.json'),'utf8'));
 const closure=keys=>{
  const seen=new Set(),files=new Set();
  function walk(key){
   if(seen.has(key))return;seen.add(key);const n=manifest[key];
   if(!n)throw Error('Unknown manifest entry '+key);
   files.add(n.file);for(const f of [...(n.css??[]),...(n.assets??[])])files.add(f);
   for(const i of n.imports??[])walk(i);
  }
  keys.forEach(walk);return files;
 };
 const entries=Object.keys(manifest).filter(k=>manifest[k].isEntry);
 const workspace=Object.keys(manifest).filter(k=>k.endsWith('/V2Workspace.tsx'));
 if(entries.length!==1||workspace.length!==1)throw Error('Expected one entry and one deferred workspace');
 const all=new Set((await readdir(join(root,'assets'),{recursive:true,withFileTypes:true})).filter(e=>e.isFile()).map(e=>relative(root,join(e.parentPath,e.name))));
 const initial=closure(entries),home=closure([...entries,...workspace]);
 const deferred={};
 for(const [key,n] of Object.entries(manifest))if(n.isDynamicEntry){
  const files=closure([key]);for(const file of home)files.delete(file);
  deferred[key]=await fileSizes(root,files);
 }
 const summed={};
 for(const file of all)for(const [name,length] of Object.entries(moduleGroups[file]??{}))summed[name]=(summed[name]??0)+length;
 const publicFiles=new Set((await readdir(root,{withFileTypes:true})).filter(e=>e.isFile()&&e.name!=='_headers').map(e=>e.name));
 const publicRoot=await fileSizes(root,publicFiles);
 results.variants[variant]={publicRoot,headerSha256:createHash('sha256').update(await readFile(join(root,'_headers'))).digest('hex'),assets:await fileSizes(root,all),entry:await fileSizes(root,initial),entryAndWorkspace:await fileSizes(root,home),deferred,moduleRenderedLengths:summed,chunkModuleRenderedLengths:moduleGroups,testModules};
 if(testModules.length)throw Error('Test-only modules included in built output');
}
await writeFile(join(output,'footprint.json'),JSON.stringify(results,null,2)+'\n');
for(const [name,result] of Object.entries(results.variants))console.log(name,JSON.stringify({assets:result.assets,entry:result.entry,entryAndWorkspace:result.entryAndWorkspace,testModules:result.testModules}));
