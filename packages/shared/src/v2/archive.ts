import {z} from 'zod';
import {checkJsonShape,redact,sensitiveDetailKey} from '../index';

// Legacy archive values are intentionally not V2 accounting observations.
// Preserve original textual numeric precision, including signed corrections.
export const maxArchiveBytes=256*1024;
export const maxArchiveRows=100;
export const importedTelemetrySections=['raw_samples','rollups','logs','boots','latest','diagnostic_observations'] as const;
export const archiveSections=['daily','buckets','historical_imports','diagnostics',...importedTelemetrySections] as const;
export const archiveSectionSchema=z.enum(archiveSections);
export const archiveHashSchema=z.string().regex(/^[a-f0-9]{64}$/);
const pageIndex=z.number().int().min(0).max(999999);
const size=z.number().int().min(1).max(maxArchiveBytes);
const count=z.number().int().min(1).max(maxArchiveRows);
const decimal=z.string().max(maxArchiveBytes).regex(/^[+-]?(?:[0-9]+(?:\.[0-9]*)?|\.[0-9]+)(?:[eE][+-]?[0-9]+)?$/).nullable();
const day=z.iso.date();
// Original PostgreSQL timestamptz text, including fractional precision.
// Validate the calendar and UTC offset without normalizing the value.
const utcText=z.string().max(40).refine(x=>/^\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(?:\.\d{1,6})?(?:Z|\+00(?::00)?)$/.test(x)&&
 day.safeParse(x.slice(0,10)).success&&Number(x.slice(11,13))<24&&Number(x.slice(14,16))<60&&Number(x.slice(17,19))<60);
const lineage=z.enum(['utc_day28','configured_zone_day31','effective_zone_day31','effective_zone_history_imports_day31','effective_zone_history_asof_day31']);
const zone=z.string().min(1).max(128).regex(/^[A-Za-z0-9_+./-]+$/);
const meta=z.object({page:pageIndex,rows:count,bytes:size,sha256:archiveHashSchema}).strict();
const section=z.discriminatedUnion('state',[
 z.object({state:z.literal('absent_in_source'),rows:z.null(),pages:z.tuple([])}).strict(),
 z.object({state:z.literal('present'),rows:z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER),pages:z.array(meta).max(4096)}).strict(),
]).refine(x=>x.state==='absent_in_source'||(x.pages.every((p,i)=>p.page===i)&&x.pages.reduce((n,p)=>n+p.rows,0)===x.rows));
export const archiveManifestSchema=z.object({
 version:z.literal(2),archive_id:z.uuid(),owner_id:z.uuid(),device_id:z.uuid(),
 frozen_at:utcText,source_lineage:lineage,billing_timezone:zone,billing_day:z.number().int().min(1).max(31),
 billing_source_policy:z.object({lineage,raw_day:z.string().max(11).regex(/^[+-]?[0-9]{1,10}$/).nullable(),raw_zone:zone.nullable()}).strict(),
 precision:z.literal('original_v1_rows_separate_from_v2_no_automatic_sum'),
 sections:z.object({daily:section,buckets:section,historical_imports:section,diagnostics:section,
  raw_samples:section,rollups:section,logs:section,boots:section,latest:section,diagnostic_observations:section}).strict(),
}).strict().refine(x=>x.billing_source_policy.lineage===x.source_lineage&&
 (x.source_lineage!=='utc_day28'||(x.billing_day<=28&&x.billing_timezone==='UTC'))&&
 x.sections.daily.state==='present'&&x.sections.diagnostics.state==='present'&&
 importedTelemetrySections.every(k=>x.sections[k].state==='present')&&
 (x.sections.buckets.state==='present')===(x.source_lineage!=='utc_day28')&&
 (x.sections.historical_imports.state==='present')===(['effective_zone_history_imports_day31','effective_zone_history_asof_day31'].includes(x.source_lineage)));
const trafficFields={interface_name:z.string().regex(/^[A-Za-z0-9_.:-]{1,32}$/),role:z.enum(['wan','usbwan']),rx_bytes:decimal,tx_bytes:decimal,coverage_s:decimal};
const daily=z.object({day,...trafficFields}).strict();
const bucket=z.object({bucket:utcText,...trafficFields,uncertain_intervals:decimal}).strict();
const imported=daily.extend({cutover_at:utcText,recovered_rx_bytes:decimal,recovered_tx_bytes:decimal,rx_adjustment:decimal,tx_adjustment:decimal}).strict();
const diagnostic=z.object({id:z.uuid(),boot_id:z.uuid(),created_at:utcText,object:z.discriminatedUnion('state',[
 z.object({state:z.literal('inline_payload_private')}).strict(),
 z.object({state:z.literal('verified_private_copy'),bytes:z.number().int().min(0).max(1048576),sha256:archiveHashSchema}).strict(),
])}).strict();
// Original deployed V1 table fields; no device config, credential, private
// object path or unrelated control table. Device identity is bound by the
// manifest. The record remains original JSONB text: JSON.parse is used only
// for structural/privacy validation, never to reserialize exact numbers.
const importedRecordFields={
 raw_samples:'boot_id seq observed_at received_at effective_at uptime_s cpu_pct load1 mem_total_kb mem_available_kb mem_free_kb cached_kb slab_kb sreclaimable_kb sunreclaim_kb temp_c rx_bytes_delta tx_bytes_delta elapsed_s detail interfaces',
 rollups:'resolution_s bucket sample_count cpu_min cpu_max cpu_sum cpu_count mem_available_min mem_available_max mem_available_sum mem_available_count temp_min temp_max temp_sum temp_count rx_bytes tx_bytes coverage_s rx_delta_count tx_delta_count',
 logs:'id boot_id seq observed_at received_at uptime_s severity service message count first_at last_at',
 boots:'boot_id first_seen_at last_seen_at inventory discarded_through_seq discarded_log_through_seq uptime_origin_at',
 latest:'received_at boot_id seq observed_at uptime_s cpu_pct load1 mem_total_kb mem_available_kb temp_c rx_bytes_delta tx_bytes_delta elapsed_s detail interfaces',
 diagnostic_observations:'id boot_id created_at payload',
} as const;
const importedRecordTime={raw_samples:'effective_at',rollups:'bucket',logs:'received_at',boots:'first_seen_at',latest:'received_at',diagnostic_observations:'created_at'} as const;
type ImportedSection=typeof importedTelemetrySections[number];
// Structural bounds are shared with V2 diagnostic JSON. This second pass
// adds only archive-specific privacy rules; its input has already passed
// the bounded shared shape check.
function privateSafe(value:unknown):boolean{
 if(typeof value==='string')return redact(value)===value;
 if(value===null||typeof value==='boolean'||typeof value==='number')return true;
 if(Array.isArray(value))return value.every(privateSafe);
 if(typeof value!=='object')return false;
 return Object.entries(value).every(([k,v])=>redact(k)===k&&
  (sensitiveDetailKey(k)?v==='[redacted]':privateSafe(v)));
}
// The caller has already checked JSON syntax and the 64KiB record cap.
// Walk string tokens and container boundaries without reserializing numeric
// values. JSON.parse alone loses earlier values of duplicate keys; those
// hidden values must never survive in the returned original record text.
function uniqueJsonObjectKeys(text:string):boolean{
 const containers:(Set<string>|null)[]=[];
 for(let i=0;i<text.length;i++){
  const c=text[i];
  if(c==='{')containers.push(new Set());
  else if(c==='[')containers.push(null);
  else if(c==='}'||c===']')containers.pop();
  else if(c==='"'){
   const start=i;
   while(++i<text.length){
    if(text[i]==='\\')i++;
    else if(text[i]==='"')break;
   }
   let next=i+1;
   while(next<text.length&&/[ \t\r\n]/.test(text[next]))next++;
   if(text[next]===':'){
    const keys=containers.at(-1);
    // Decode escaped names so literal and escaped spellings compare equally.
    const key=JSON.parse(text.slice(start,i+1)) as string;
    if(!keys||keys.has(key))return false;
    keys.add(key);
   }
  }
 }
 return containers.length===0;
}
function importedRecord(section:ImportedSection){
 const keys=importedRecordFields[section].split(' ').sort();
 return z.object({at:utcText,record:z.string().min(2).max(65536)}).strict().superRefine((row,ctx)=>{
  try{
   if(new TextEncoder().encode(row.record).byteLength>65536)throw new Error('record size');
   const x:unknown=JSON.parse(row.record);
   if(!uniqueJsonObjectKeys(row.record))throw new Error('duplicate record key');
   if(!x||typeof x!=='object'||Array.isArray(x))throw new Error('record object');
   const record=x as Record<string,unknown>;
   if(Object.keys(record).sort().join(' ')!==keys.join(' ')||record[importedRecordTime[section]]!==row.at)throw new Error('record fields');
   for(const [k,v] of Object.entries(record)){
    if(k==='boot_id'||k==='id'){if(!z.uuid().safeParse(v).success)throw new Error('record identity');}
    else if(k.endsWith('_at')||k==='bucket'){
     if(v!==null&&!utcText.safeParse(v).success)throw new Error('record time');
    }else if(['detail','inventory','payload','interfaces'].includes(k)){
     if(!checkJsonShape(v)||!privateSafe(v))throw new Error('record structure or privacy');
    }else if(k==='service'||k==='message'){
     if(typeof v!=='string'||!privateSafe(v))throw new Error('record text');
    }else if(v!==null&&!(typeof v==='number'&&Number.isFinite(v))&&!(typeof v==='string'&&['NaN','Infinity','-Infinity'].includes(v)))throw new Error('record scalar');
   }
  }catch{ctx.addIssue({code:'custom',message:'Invalid imported telemetry record'});}
 });
}
const pageBase={archive_id:z.uuid(),page:pageIndex};
export const archivePageSchema=z.discriminatedUnion('section',[
 z.object({...pageBase,section:z.literal('daily'),rows:z.array(daily).min(1).max(maxArchiveRows)}).strict(),
 z.object({...pageBase,section:z.literal('buckets'),rows:z.array(bucket).min(1).max(maxArchiveRows)}).strict(),
 z.object({...pageBase,section:z.literal('historical_imports'),rows:z.array(imported).min(1).max(maxArchiveRows)}).strict(),
 z.object({...pageBase,section:z.literal('diagnostics'),rows:z.array(diagnostic).min(1).max(maxArchiveRows)}).strict(),
 z.object({...pageBase,section:z.literal('raw_samples'),rows:z.array(importedRecord('raw_samples')).min(1).max(maxArchiveRows)}).strict(),
 z.object({...pageBase,section:z.literal('rollups'),rows:z.array(importedRecord('rollups')).min(1).max(maxArchiveRows)}).strict(),
 z.object({...pageBase,section:z.literal('logs'),rows:z.array(importedRecord('logs')).min(1).max(maxArchiveRows)}).strict(),
 z.object({...pageBase,section:z.literal('boots'),rows:z.array(importedRecord('boots')).min(1).max(maxArchiveRows)}).strict(),
 z.object({...pageBase,section:z.literal('latest'),rows:z.array(importedRecord('latest')).min(1).max(maxArchiveRows)}).strict(),
 z.object({...pageBase,section:z.literal('diagnostic_observations'),rows:z.array(importedRecord('diagnostic_observations')).min(1).max(maxArchiveRows)}).strict(),
// Bound the complete serialized page as well as individual rows. The
// producer and verifyArchiveContent also enforce the actual UTF-8 bytes
// (including any whitespace), not just this canonical serialization.
]).refine(page=>new TextEncoder().encode(JSON.stringify(page)).byteLength<=maxArchiveBytes,
 {error:'Archive page exceeds UTF-8 byte limit'});
export const archiveAssociationSchema=z.object({
 archive_id:z.uuid(),v2_device_id:z.uuid(),source_device_id:z.uuid(),owner_id:z.uuid(),
 frozen_at:utcText,manifest_bytes:size,manifest_sha256:archiveHashSchema,
}).strict().refine(x=>x.source_device_id===x.v2_device_id);
const replyBase={archive_id:z.uuid(),v2_device_id:z.uuid(),manifest_sha256:archiveHashSchema,manifest_bytes:size};
const rawContent=z.string().min(1).max(maxArchiveBytes).refine(s=>new TextEncoder().encode(s).byteLength<=maxArchiveBytes);
export const archiveManifestReplySchema=z.object({...replyBase,content:rawContent}).strict();
export const archivePageReplySchema=z.object({...replyBase,section:archiveSectionSchema,page:pageIndex,page_bytes:size,page_sha256:archiveHashSchema,next_page:pageIndex.nullable(),content:rawContent}).strict().refine(x=>x.next_page===null||x.next_page===x.page+1);
export type ArchiveManifest=z.infer<typeof archiveManifestSchema>;
export type ArchivePage=z.infer<typeof archivePageSchema>;
export type ArchiveAssociation=z.infer<typeof archiveAssociationSchema>;
export type ArchiveManifestReply=z.infer<typeof archiveManifestReplySchema>;
export type ArchivePageReply=z.infer<typeof archivePageReplySchema>;
export type ArchiveSection=z.infer<typeof archiveSectionSchema>;

// Hash the original verified UTF-8 bytes, not JSON.stringify(parsed).
// The raw text is sent once; no duplicated parsed payload or object key.
export async function verifyArchiveContent(content:string,bytes:number,sha256:string):Promise<unknown>{
 const raw=new TextEncoder().encode(content);
 if(bytes<1||bytes>maxArchiveBytes||raw.byteLength!==bytes)throw new Error('archive_size_mismatch');
 const digest=Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',raw)),x=>x.toString(16).padStart(2,'0')).join('');
 if(digest!==sha256)throw new Error('archive_digest_mismatch');
 return JSON.parse(content);
}
