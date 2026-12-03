import {archiveManifestReplySchema,archiveManifestSchema,archivePageReplySchema,archivePageSchema,archiveSections,maxArchiveBytes,verifyArchiveContent,type ArchiveManifest,type ArchiveManifestReply,type ArchivePage,type ArchivePageReply,type ArchiveSection} from '@nicx/shared/v2/archive';
import {apiUrl,db} from './client';
import {withTimeout,boundedFetch} from './async';

export type VerifiedManifest={reply:ArchiveManifestReply;manifest:ArchiveManifest};
export type VerifiedPage={reply:ArchivePageReply;page:ArchivePage};
// An escaped JSON envelope may be up to six bytes per original byte.
const maxReplyBytes=6*maxArchiveBytes+4096;
export class ArchiveReadError extends Error{
 constructor(readonly status:number,message:string){super(message);}
}
const invalid=()=>new ArchiveReadError(503,'Archive verification failed. No archive data was accepted.');
export async function readArchiveReply(response:Response):Promise<unknown>{
 if(!response.ok){
  await response.body?.cancel().catch(()=>{});
  throw new ArchiveReadError(response.status,response.status===404?'No accessible imported archive or page.':response.status===401||response.status===403?'Archive access is no longer authorized.':response.status===409?'Archive association changed. Reopen it to verify the new manifest.':'Imported archive is temporarily unavailable.');
 }
 const length=response.headers.get('Content-Length');
 if(length!==null&&(!/^\d+$/.test(length)||Number(length)>maxReplyBytes)){await response.body?.cancel().catch(()=>{});throw invalid();}
 if(!response.body)throw invalid();
 const reader=response.body.getReader(),decoder=new TextDecoder('utf-8',{fatal:true});
 let n=0,text='';
 try{
  while(true){const {done,value}=await reader.read();if(done)break;n+=value.byteLength;if(n>maxReplyBytes)throw invalid();text+=decoder.decode(value,{stream:true});}
  text+=decoder.decode();return JSON.parse(text);
 }catch{await reader.cancel().catch(()=>{});throw invalid();}finally{reader.releaseLock();}
}
export async function archiveGet(owner:string,path:string,signal:AbortSignal):Promise<unknown>{
 if(!db)throw new ArchiveReadError(401,'Sign in to read the archive.');
 const {data}=await withTimeout(db.auth.getSession());signal.throwIfAborted();
 if(!data.session||data.session.user.id!==owner)throw new ArchiveReadError(401,'Archive access is no longer authorized.');
 const r=await boundedFetch(apiUrl+path,{method:'GET',cache:'no-store',redirect:'error',signal,headers:{Authorization:'Bearer '+data.session.access_token}});
 return readArchiveReply(r);
}
export async function verifiedManifest(raw:unknown,owner:string,device:string):Promise<VerifiedManifest>{
 try{
  const reply=archiveManifestReplySchema.parse(raw);
  if(reply.v2_device_id!==device)throw invalid();
  const manifest=archiveManifestSchema.parse(await verifyArchiveContent(reply.content,reply.manifest_bytes,reply.manifest_sha256));
  if(manifest.archive_id!==reply.archive_id||manifest.owner_id!==owner||manifest.device_id!==device)throw invalid();
  return {reply,manifest};
 }catch{throw invalid();}
}
export async function verifiedPage(raw:unknown,root:VerifiedManifest,section:ArchiveSection,index:number):Promise<VerifiedPage>{
 try{
  const reply=archivePageReplySchema.parse(raw),descriptor=root.manifest.sections[section].pages[index];
  if(!descriptor||reply.archive_id!==root.reply.archive_id||reply.v2_device_id!==root.reply.v2_device_id||
   reply.manifest_sha256!==root.reply.manifest_sha256||reply.manifest_bytes!==root.reply.manifest_bytes||
   reply.section!==section||reply.page!==index||reply.page_bytes!==descriptor.bytes||reply.page_sha256!==descriptor.sha256||
   reply.next_page!==(index+1<root.manifest.sections[section].pages.length?index+1:null))throw invalid();
  const page=archivePageSchema.parse(await verifyArchiveContent(reply.content,reply.page_bytes,reply.page_sha256));
  if(page.archive_id!==root.reply.archive_id||page.section!==section||page.page!==index||page.rows.length!==descriptor.rows)throw invalid();
  return {reply,page};
 }catch{throw invalid();}
}
export const archivePath=(device:string)=>'/api/v2/devices/'+encodeURIComponent(device)+'/legacy-archive';
export function archivePagePath(root:VerifiedManifest,section:ArchiveSection,index:number){
 return archivePath(root.reply.v2_device_id)+'/'+encodeURIComponent(root.reply.archive_id)+'/'+section+'/'+index+'?manifest_sha256='+root.reply.manifest_sha256;
}
export function sameArchive(a:VerifiedManifest,b:VerifiedManifest){
 return a.reply.archive_id===b.reply.archive_id&&a.reply.v2_device_id===b.reply.v2_device_id&&a.reply.manifest_sha256===b.reply.manifest_sha256&&a.reply.manifest_bytes===b.reply.manifest_bytes;
}
export function exportPosition(root:VerifiedManifest,offset:number){
 if(!Number.isSafeInteger(offset)||offset<0)throw invalid();
 for(const section of archiveSections){const pages=root.manifest.sections[section].pages;if(offset<pages.length)return {section,index:offset};offset-=pages.length;}
 return null;
}
export const archivePageCount=(root:VerifiedManifest)=>archiveSections.reduce((n,k)=>n+root.manifest.sections[k].pages.length,0);
// A bounded export part includes the exact original manifest and page texts.
// Each part is independently identified; a footer only confirms traversal,
// not browser download completion or transactional restore.
export async function exportArchivePart(root:VerifiedManifest,offset:number,read:(section:ArchiveSection,index:number)=>Promise<VerifiedPage>,signal:AbortSignal){
 const total=archivePageCount(root);
 if(!Number.isSafeInteger(offset)||offset<0||offset>total)throw invalid();
 const header=JSON.stringify({type:'legacy_archive_manifest',archive_id:root.reply.archive_id,v2_device_id:root.reply.v2_device_id,manifest_sha256:root.reply.manifest_sha256,manifest_bytes:root.reply.manifest_bytes,content:root.reply.content,first_page:offset,total_pages:total})+'\n';
 const parts=[header];let size=new TextEncoder().encode(header).byteLength,next=offset;
 // Limit 8 MiB serialized output, 16 authenticated pages per explicit action.
 // Reserve the worst-case next escaped envelope before fetching it.
 while(next<total&&next-offset<16&&size+maxReplyBytes+4096<=8*1024*1024){
  signal.throwIfAborted();const position=exportPosition(root,next)!;const v=await read(position.section,position.index);signal.throwIfAborted();
  const line=JSON.stringify({type:'legacy_archive_page',section:v.reply.section,page:v.reply.page,bytes:v.reply.page_bytes,sha256:v.reply.page_sha256,content:v.reply.content})+'\n';
  size+=new TextEncoder().encode(line).byteLength;parts.push(line);next++;
 }
 const complete=next===total;
 if(next===offset&&!complete)throw invalid();
 parts.push(JSON.stringify({type:'legacy_archive_footer',archive_id:root.reply.archive_id,manifest_sha256:root.reply.manifest_sha256,next_page_offset:next,complete})+'\n');
 return {parts,next,complete};
}
