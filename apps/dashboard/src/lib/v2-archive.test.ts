import {describe,it,expect,vi} from 'vitest';
import {readArchiveReply,verifiedManifest,verifiedPage,archivePagePath,exportArchivePart,exportPosition,archivePageCount,sameArchive} from './v2-archive';
const owner='10000000-0000-4000-8000-000000000001',device='20000000-0000-4000-8000-000000000001',source='20000000-0000-4000-8000-000000000002',archive='30000000-0000-4000-8000-000000000001';
async function encoded(value:unknown){
 const content=JSON.stringify(value)+'\n',raw=new TextEncoder().encode(content);
 const sha256=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',raw)),v=>v.toString(16).padStart(2,'0')).join('');
 return {content,bytes:raw.byteLength,sha256};
}
async function fixture(pages=2){
 const row={day:'2026-11-30',interface_name:'eth0',role:'wan',rx_bytes:'9007199254740993',tx_bytes:'123.25',coverage_s:null,cutover_at:'2026-12-01 00:00:00.123456+00',recovered_rx_bytes:'9007199254741016',recovered_tx_bytes:'23.25',rx_adjustment:'-23',tx_adjustment:'100.00'};
 const sourcePages=await Promise.all(Array.from({length:pages},(_,page)=>encoded({archive_id:archive,section:'historical_imports',page,rows:[row]})));
 const manifest={version:2,archive_id:archive,owner_id:owner,device_id:device,frozen_at:'2026-12-02T08:23:28.797313+00:00',source_lineage:'effective_zone_history_imports_day31',billing_timezone:'Asia/Kolkata',billing_day:8,billing_source_policy:{lineage:'effective_zone_history_imports_day31',raw_day:'8',raw_zone:'Asia/Kolkata'},precision:'original_v1_rows_separate_from_v2_no_automatic_sum',sections:{daily:{state:'present',rows:0,pages:[]},buckets:{state:'present',rows:0,pages:[]},historical_imports:{state:'present',rows:pages,pages:sourcePages.map(({bytes,sha256},page)=>({page,rows:1,bytes,sha256}))},diagnostics:{state:'present',rows:0,pages:[]},...Object.fromEntries(['raw_samples','rollups','logs','boots','latest','diagnostic_observations'].map(k=>[k,{state:'present',rows:0,pages:[]}]))}};
 const raw=await encoded(manifest),binding={archive_id:archive,v2_device_id:device,manifest_sha256:raw.sha256,manifest_bytes:raw.bytes};
 const reply={...binding,content:raw.content},root=await verifiedManifest(reply,owner,device);
 const pageReply=(page:number)=>({...binding,section:'historical_imports',page,page_bytes:sourcePages[page].bytes,page_sha256:sourcePages[page].sha256,next_page:page+1<pages?page+1:null,content:sourcePages[page].content});
 return {root,reply,manifest,pageReply,sourcePages,row};
}
describe('immutable imported telemetry archive viewer',()=>{
 it('preserves original UTF-8 bytes, microseconds, fractional, signed and null values',async()=>{
  const f=await fixture(),p=await verifiedPage(f.pageReply(0),f.root,'historical_imports',0);
  expect(p.page.rows).toEqual([f.row]);expect(p.reply.content).toBe(f.sourcePages[0].content);
  expect(f.root.manifest.frozen_at).toBe(f.manifest.frozen_at);
  expect(archivePagePath(f.root,'historical_imports',0)).toContain('/'+archive+'/historical_imports/0?manifest_sha256='+f.reply.manifest_sha256);
 });
 it('rejects foreign owner and mismatched device, archive ID, malformed bytes and manifest mutation',async()=>{
  const f=await fixture();
  for(const [raw,o,d] of [[f.reply,source,device],[f.reply,owner,source],[{...f.reply,archive_id:source},owner,device],[{...f.reply,content:f.reply.content.trimEnd()},owner,device],[{...f.reply,content:f.reply.content.replace('Asia/Kolkata','UTC')},owner,device]] as const)
   await expect(verifiedManifest(raw,o,d)).rejects.toThrow('verification failed');
 });
 it('rejects a validly hashed archive from another original device even with a matching reply and owner',async()=>{
  const f=await fixture();
  const raw=await encoded({...f.manifest,device_id:source});
  await expect(verifiedManifest({...f.reply,content:raw.content,manifest_bytes:raw.bytes,manifest_sha256:raw.sha256},owner,device)).rejects.toThrow('verification failed');
 });
 it('rejects cross-page, cross-archive, wrong digest, wrong continuation and changed root even for valid bytes',async()=>{
  const f=await fixture(),p=f.pageReply(0);
  for(const bad of [{...p,archive_id:source},{...p,v2_device_id:source},{...p,manifest_sha256:'0'.repeat(64)},{...p,page:1},{...p,next_page:null},{...p,page_sha256:'1'.repeat(64)},{...p,content:p.content.replace('-23','-24')},{...p,section:'daily'}])
   await expect(verifiedPage(bad,f.root,'historical_imports',0)).rejects.toThrow('verification failed');
  const other=await fixture(3);expect(sameArchive(f.root,other.root)).toBe(false);
 });
 it('rejects old format and incomplete imported section coverage',async()=>{
  const f=await fixture();
  for(const manifest of [{...f.manifest,version:1},{...f.manifest,sections:{...f.manifest.sections,raw_samples:{state:'absent_in_source',rows:null,pages:[]}}},{...f.manifest,billing_source_policy:{...f.manifest.billing_source_policy,raw_quota:'250'}}]){
   const raw=await encoded(manifest);
   await expect(verifiedManifest({...f.reply,content:raw.content,manifest_bytes:raw.bytes,manifest_sha256:raw.sha256},owner,device)).rejects.toThrow('verification failed');
  }
 });
 it('preserves source absence distinct from known empty; rejects an absent page',async()=>{
  const f=await fixture(),m={...f.manifest,source_lineage:'utc_day28',billing_timezone:'UTC',billing_source_policy:{...f.manifest.billing_source_policy,lineage:'utc_day28',raw_zone:null},sections:{...f.manifest.sections,buckets:{state:'absent_in_source',rows:null,pages:[]},historical_imports:{state:'absent_in_source',rows:null,pages:[]}}};
  const raw=await encoded(m),r=await verifiedManifest({...f.reply,content:raw.content,manifest_bytes:raw.bytes,manifest_sha256:raw.sha256},owner,device);
  expect(r.manifest.sections.daily.rows).toBe(0);expect(r.manifest.sections.buckets.rows).toBeNull();expect(archivePageCount(r)).toBe(0);
  await expect(verifiedPage(f.pageReply(0),r,'historical_imports',0)).rejects.toThrow('verification failed');
 });
 it('exports sequential bounded parts without coercion, with explicit completion',async()=>{
  const f=await fixture(17),read=vi.fn(async(s,i)=>verifiedPage(f.pageReply(i),f.root,s,i)),signal=new AbortController().signal;
  const first=await exportArchivePart(f.root,0,read,signal);expect(first.next).toBe(16);expect(first.complete).toBe(false);expect(read).toHaveBeenCalledTimes(16);
  const lines=first.parts.map(x=>JSON.parse(x));expect(lines[0].content).toBe(f.reply.content);expect(lines[1].content).toBe(f.sourcePages[0].content);expect(lines.at(-1).complete).toBe(false);
  const final=await exportArchivePart(f.root,first.next,read,signal);expect(final.next).toBe(17);expect(final.complete).toBe(true);expect(read).toHaveBeenCalledTimes(17);expect(JSON.parse(final.parts.at(-1)!).complete).toBe(true);
  expect(exportPosition(f.root,17)).toBeNull();
 });
 it('fails closed on a corrupt or cancelled export without confirming a partial part',async()=>{
  const f=await fixture(),read=vi.fn(async(s,i)=>{if(i===1)throw Error('corrupt');return verifiedPage(f.pageReply(i),f.root,s,i);});
  await expect(exportArchivePart(f.root,0,read,new AbortController().signal)).rejects.toThrow('corrupt');
  const controller=new AbortController();controller.abort();
  await expect(exportArchivePart(f.root,0,read,controller.signal)).rejects.toThrow();
 });
 it('bounds response bytes, rejects non-UTF8 or authorization errors without exposing body',async()=>{
  expect(await readArchiveReply(new Response('{"ok":true}'))).toEqual({ok:true});
  await expect(readArchiveReply(new Response('private',{status:403}))).rejects.toThrow('no longer authorized');
  await expect(readArchiveReply(new Response('x',{headers:{'Content-Length':'9999999'}}))).rejects.toThrow('verification failed');
  await expect(readArchiveReply(new Response(new Uint8Array(1600000)))).rejects.toThrow('verification failed');
  await expect(readArchiveReply(new Response(new Uint8Array([0xff,0xfe])))).rejects.toThrow('verification failed');
 });
});
