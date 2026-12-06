// Loopback-only static fixture for the exact production dashboard artifact.
// No proxy, service backend, or runtime configuration injection.
import {createServer} from 'node:http';
import {readFile,readdir} from 'node:fs/promises';
import {resolve,relative,extname,join} from 'node:path';

const root=resolve(process.argv[2] ?? 'apps/dashboard/dist');
const port=Number(process.argv[3] ?? 4187);
if(!Number.isInteger(port)||(port!==0&&port<1024)||port>65535)throw Error('Invalid local fixture port');
const rules=[];
for(const line of (await readFile(join(root,'_headers'),'utf8')).split(/\r?\n/)){
 if(!line.trim())continue;
 if(!/^\s/.test(line)){
  if(!/^\/[\w./-]*\*?$/.test(line)||line.slice(0,-1).includes('*'))throw Error('Unsupported fixture header path');
  rules.push({path:line,headers:{}});
 }else{
  const i=line.indexOf(':');
  if(!rules.length||i<0)throw Error('Malformed generated header');
  rules.at(-1).headers[line.slice(0,i).trim()]=line.slice(i+1).trim();
 }
}
const files=new Map();
async function collect(dir){
 for(const entry of await readdir(dir,{withFileTypes:true})){
  if(entry.name.startsWith('.')||entry.name==='_headers')continue;
  const file=join(dir,entry.name);
  if(entry.isDirectory())await collect(file);
  else if(entry.isFile())files.set('/'+relative(root,file).split('\\').join('/'),file);
 }
}
await collect(root);
if(!files.has('/index.html'))throw Error('Missing built entry document');
const types={'.html':'text/html; charset=utf-8','.js':'text/javascript; charset=utf-8','.css':'text/css; charset=utf-8','.svg':'image/svg+xml','.png':'image/png','.ico':'image/x-icon','.woff2':'font/woff2','.woff':'font/woff','.json':'application/json'};
const server=createServer(async(req,res)=>{
 const path=(req.url??'/').split('?')[0];
 const headers=Object.assign({},...rules.filter(r=>r.path.endsWith('*')?path.startsWith(r.path.slice(0,-1)):r.path===path).map(r=>r.headers));
 if(path==='/index.html')for(const r of rules.filter(r=>r.path==='/'))Object.assign(headers,r.headers);
 const file=files.get(path==='/'?'/index.html':path);
 if(!['GET','HEAD'].includes(req.method)||!file){res.writeHead(file?405:404,headers);res.end();return;}
 try{
  const body=await readFile(file);
  res.writeHead(200,{...headers,'Content-Type':types[extname(file)]??'application/octet-stream','Content-Length':body.length});
  res.end(req.method==='HEAD'?undefined:body);
 }catch{res.writeHead(500,headers);res.end();}
});
server.listen(port,'127.0.0.1',()=>console.log('Production fixture listening on loopback port '+server.address().port));
