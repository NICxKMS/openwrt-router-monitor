import {z} from 'zod';

// Legacy archive values are intentionally not V2 accounting observations.
// Preserve original textual numeric precision, including signed corrections.
export const maxArchiveBytes=256*1024;
export const maxArchiveRows=100;
export const archiveSections=['daily','buckets','historical_imports','diagnostics'] as const;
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
 version:z.literal(1),archive_id:z.uuid(),owner_id:z.uuid(),device_id:z.uuid(),
 frozen_at:utcText,source_lineage:lineage,billing_timezone:zone,billing_day:z.number().int().min(1).max(31),
 billing_source_policy:z.object({lineage,raw_day:z.string().max(11).regex(/^[+-]?[0-9]{1,10}$/).nullable(),raw_quota:decimal,raw_zone:zone.nullable()}).strict(),
 precision:z.literal('original_v1_rows_separate_from_v2_no_automatic_sum'),
 sections:z.object({daily:section,buckets:section,historical_imports:section,diagnostics:section}).strict(),
}).strict().refine(x=>x.billing_source_policy.lineage===x.source_lineage&&
 (x.source_lineage!=='utc_day28'||(x.billing_day<=28&&x.billing_timezone==='UTC'))&&
 x.sections.daily.state==='present'&&x.sections.diagnostics.state==='present'&&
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
const pageBase={archive_id:z.uuid(),page:pageIndex};
export const archivePageSchema=z.discriminatedUnion('section',[
 z.object({...pageBase,section:z.literal('daily'),rows:z.array(daily).min(1).max(maxArchiveRows)}).strict(),
 z.object({...pageBase,section:z.literal('buckets'),rows:z.array(bucket).min(1).max(maxArchiveRows)}).strict(),
 z.object({...pageBase,section:z.literal('historical_imports'),rows:z.array(imported).min(1).max(maxArchiveRows)}).strict(),
 z.object({...pageBase,section:z.literal('diagnostics'),rows:z.array(diagnostic).min(1).max(maxArchiveRows)}).strict(),
]);
export const archiveAssociationSchema=z.object({
 archive_id:z.uuid(),v2_device_id:z.uuid(),source_device_id:z.uuid(),owner_id:z.uuid(),
 frozen_at:utcText,manifest_bytes:size,manifest_sha256:archiveHashSchema,
}).strict();
const replyBase={archive_id:z.uuid(),v2_device_id:z.uuid(),manifest_sha256:archiveHashSchema,manifest_bytes:size};
const rawContent=z.string().min(1).max(maxArchiveBytes);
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
