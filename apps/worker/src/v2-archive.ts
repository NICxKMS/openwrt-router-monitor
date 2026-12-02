import {Hono} from 'hono';
import {z} from 'zod';
import {archiveAssociationSchema,archiveHashSchema,archiveManifestSchema,archivePageSchema,archiveSectionSchema,maxArchiveBytes,verifyArchiveContent,type ArchiveAssociation,type ArchiveManifest} from '@nicx/shared/v2/archive';
import {Database,applySupabaseAuth,type Env,type Fetcher} from './db';
import {ApiError,bearer} from './security';

const unavailable=()=>new ApiError(503,'archive_unavailable');
function input<T>(schema:z.ZodType<T>,value:unknown):T{
 const parsed=schema.safeParse(value);if(!parsed.success)throw new ApiError(400,'validation_failed');return parsed.data;
}
// Fixed UTC string comparison preserves PostgreSQL microseconds.
function instant(x:string){const m=x.match(/^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}:\d{2})(?:\.(\d{1,6}))?(?:Z|\+00(?::00)?)$/);
 return m?m[1]+'T'+m[2]+'.'+(m[3]??'').padEnd(6,'0')+'Z':null;
}
async function association(db:Database,owner:string,device:string,archive?:string):Promise<ArchiveAssociation>{
 const raw=await db.v2Rpc('legacy_archive_access',{p_owner:owner,p_device:device,p_archive:archive??null});
 if(raw===null)throw new ApiError(404,'archive_not_found');
 const parsed=archiveAssociationSchema.safeParse(raw);
 if(!parsed.success||parsed.data.owner_id!==owner||parsed.data.v2_device_id!==device||(archive!==undefined&&parsed.data.archive_id!==archive))throw unavailable();
 return parsed.data;
}
async function object(env:Env,fetcher:Fetcher,archiveId:string,name:string,bytes:number,hash:string){
 // The only allowed path parts come from validated UUID and fixed generated
 // names; never accept a storage path or signed URL supplied by a client.
 let url:URL;
 try{url=new URL(env.SUPABASE_URL);if(url.protocol!=='https:'||url.username||url.password||url.pathname!=='/'||url.search||url.hash)throw unavailable();}catch{throw unavailable();}
 const headers=new Headers();applySupabaseAuth(headers,env);
 let response:Response;
 try{response=await fetcher(url.origin+'/storage/v1/object/authenticated/router-diagnostics/legacy-v1/'+archiveId+'/'+name,{headers,method:'GET',redirect:'manual',signal:AbortSignal.timeout(12000)});}catch{throw unavailable();}
 const declared=response.headers.get('Content-Length');
 if(!response.ok||!response.body||bytes<1||bytes>maxArchiveBytes||
  (declared!==null&&(!/^\d+$/.test(declared)||Number(declared)!==bytes))){
  await response.body?.cancel().catch(()=>{});throw unavailable();
 }
 const data=new Uint8Array(bytes),reader=response.body.getReader();let offset=0;
 try{
  while(true){
   const {done,value}=await reader.read();if(done)break;
   if(value.byteLength>bytes-offset){await reader.cancel().catch(()=>{});throw unavailable();}
   data.set(value,offset);offset+=value.byteLength;
  }
  if(offset!==bytes)throw unavailable();
 }catch{throw unavailable();}finally{reader.releaseLock();}
 try{
  const content=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data);
  return {content,value:await verifyArchiveContent(content,bytes,hash)};
 }catch{throw unavailable();}
}
async function readManifest(env:Env,fetcher:Fetcher,a:ArchiveAssociation){
 const raw=await object(env,fetcher,a.archive_id,'manifest.json',a.manifest_bytes,a.manifest_sha256);
 const p=archiveManifestSchema.safeParse(raw.value);
 if(!p.success||p.data.archive_id!==a.archive_id||p.data.owner_id!==a.owner_id||p.data.device_id!==a.source_device_id||instant(p.data.frozen_at)!==instant(a.frozen_at))throw unavailable();
 return {content:raw.content,manifest:p.data};
}
function binding(a:ArchiveAssociation){return {archive_id:a.archive_id,v2_device_id:a.v2_device_id,manifest_bytes:a.manifest_bytes,manifest_sha256:a.manifest_sha256};}
async function recheck(db:Database,a:ArchiveAssociation){
 const current=await association(db,a.owner_id,a.v2_device_id,a.archive_id);
 // Explicit compare, not object-order stringification; storage is not
 // authorization. Refuse if full erase or ownership loss occurred in flight.
 for(const key of ['archive_id','v2_device_id','owner_id','source_device_id','frozen_at','manifest_bytes','manifest_sha256'] as const)
  if(current[key]!==a[key])throw new ApiError(409,'archive_changed');
}
export function legacyArchiveRoutes(fetcher:Fetcher){
 const app=new Hono<{Bindings:Env}>();
 app.get('/devices/:id/legacy-archive',async c=>{
  const db=new Database(c.env,fetcher),owner=await db.user(bearer(c.req.header('Authorization')));
  const device=input(z.uuid(),c.req.param('id'));
  const a=await association(db,owner.id,device);
  const result=await readManifest(c.env,fetcher,a);
  await recheck(db,a);
  c.header('Cache-Control','no-store');
  return c.json({...binding(a),content:result.content});
 });
 app.get('/devices/:id/legacy-archive/:archiveId/:section/:page',async c=>{
  const db=new Database(c.env,fetcher),owner=await db.user(bearer(c.req.header('Authorization')));
  const device=input(z.uuid(),c.req.param('id')),archive=input(z.uuid(),c.req.param('archiveId'));
  const section=input(archiveSectionSchema,c.req.param('section'));
  const page=Number(input(z.string().regex(/^(0|[1-9][0-9]{0,5})$/),c.req.param('page')));
  const root=input(archiveHashSchema,c.req.query('manifest_sha256'));
  const a=await association(db,owner.id,device,archive);
  if(root!==a.manifest_sha256)throw new ApiError(409,'archive_changed');
  const {manifest}=await readManifest(c.env,fetcher,a);
  const pages:ArchiveManifest['sections'][typeof section]['pages']=manifest.sections[section].pages;
  const descriptor=pages[page];
  if(!descriptor)throw new ApiError(404,'archive_page_not_found');
  const raw=await object(c.env,fetcher,archive,section+'-'+String(page).padStart(6,'0')+'.json',descriptor.bytes,descriptor.sha256);
  const p=archivePageSchema.safeParse(raw.value);
  if(!p.success||p.data.archive_id!==archive||p.data.section!==section||p.data.page!==page||p.data.rows.length!==descriptor.rows)throw unavailable();
  await recheck(db,a);
  c.header('Cache-Control','no-store');
  return c.json({...binding(a),section,page,page_bytes:descriptor.bytes,page_sha256:descriptor.sha256,next_page:page+1<pages.length?page+1:null,content:raw.content});
 });
 return app;
}
