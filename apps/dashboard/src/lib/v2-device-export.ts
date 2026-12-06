// Explicit, bounded retained-data export. No persisted server archive, no
// unbounded browser accumulation, no claim of a transactional DB backup.
export const exportSections=[
 ['device','Router identity'],['client_names','Wi-Fi client labels'],['producers','Boot and producer identities'],['receipts','Retained receipt metadata'],
 ['observations','Retained raw telemetry and events'],['detail_blocks','Retained redacted detail blocks'],
 ['structures','Retained structural versions'],['live','Current live summary'],['latest_collectors','Latest collector detail'],
 ['latest_structures','Current structural pointers'],['rollups','All retained numeric history tiers'],
 ['billing_scopes','Retained uplink accounting identities'],['billing_buckets','Exact scoped billing buckets'],['billing_boundaries','Exact crossing intervals'],
 ['billing_unallocated','Clock-uncertain billing'],['billing_policies','Billing policy history'],
 ['alert_rules','Alert rule settings'],['alert_incidents','Retained alert incidents'],['diagnostic_requests','Retained diagnostic requests']
] as const;
export type ExportSection=typeof exportSections[number][0];
type RecordValue=Record<string,unknown>;
type Snapshot={unregistered:true}|{active_producer:string;state_revision:string;revision:string;retention_epoch:string};
export type ExportState={id:string;device:string;section:number;cursor:string[]|null;snapshot:Snapshot|null;counts:Partial<Record<ExportSection,number>>;part:number};
const object=(x:unknown):x is RecordValue=>!!x&&typeof x==='object'&&!Array.isArray(x);
const decimal=(x:unknown):x is string=>typeof x==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(x)&&BigInt(x)<=9223372036854775807n;
// PostgreSQL exposes an offset-bearing owner timestamp. Date.parse alone
// normalizes impossible calendar days and accepts timezone-less strings; either
// would silently contaminate the exported page provenance.
function offsetTimestamp(value:unknown):value is string{
 if(typeof value!=='string')return false;
 const parts=/^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})(?:\.\d+)?(Z|([+-])(\d{2}):(\d{2}))$/.exec(value);
 if(!parts)return false;
 const at=Date.parse(value);
 if(!Number.isFinite(at))return false;
 const h=parts[9]===undefined?0:Number(parts[9]),m=parts[10]===undefined?0:Number(parts[10]);
 if(h>23||m>59)return false;
 const offset=parts[7]==='Z'?0:(parts[8]==='+'?1:-1)*(h*60+m);
 const local=new Date(at+offset*60000).toISOString();
 return local.slice(0,19)===parts[1]+'-'+parts[2]+'-'+parts[3]+'T'+parts[4]+':'+parts[5]+':'+parts[6];
}
function validSnapshot(x:unknown):x is Snapshot{
 return object(x)&&((Object.keys(x).length===1&&x.unregistered===true)||(Object.keys(x).length===4&&decimal(x.active_producer)&&x.active_producer!=='0'&&decimal(x.state_revision)&&decimal(x.revision)&&decimal(x.retention_epoch)));
}
const sameSnapshot=(a:Snapshot,b:Snapshot)=>('unregistered' in a)?'unregistered' in b:!('unregistered' in b)&&a.active_producer===b.active_producer&&a.state_revision===b.state_revision&&a.revision===b.revision&&a.retention_epoch===b.retention_epoch;
const equalCursor=(a:string[]|null,b:string[]|null)=>!!a&&!!b&&a.length===b.length&&a.every((x,i)=>x===b[i]);
export const beginDeviceExport=(device:string):ExportState=>({id:crypto.randomUUID(),device,section:0,cursor:null,snapshot:null,counts:{},part:1});
type Page={snapshot:Snapshot;rows:RecordValue[];next:string[]|null;observed_at:string};
function pageValue(value:unknown,state:ExportState):Page{
 if(!object(value)||value.device_id!==state.device||value.section!==exportSections[state.section][0]||!validSnapshot(value.snapshot))throw new Error('Unexpected device export response.');
 if(value.reset_required===true||state.snapshot&&!sameSnapshot(state.snapshot,value.snapshot))throw new Error('Telemetry changed during export. Discard incomplete parts and restart after stopping uploads, or try a shorter export.');
 if(value.reset_required!==false||!Array.isArray(value.rows)||value.rows.length>100||value.rows.some(x=>!object(x))||!offsetTimestamp(value.observed_at)||typeof value.has_more!=='boolean')throw new Error('Invalid export page.');
 const next=value.next;
 if(value.has_more?(!Array.isArray(next)||!next.length||next.length>5||next.some(x=>typeof x!=='string'||!x.length||x.length>128)||!value.rows.length||equalCursor(next,state.cursor)):next!==null)throw new Error('Invalid export continuation.');
 return {snapshot:value.snapshot,rows:value.rows,next:next as string[]|null,observed_at:value.observed_at};
}
const line=(x:unknown)=>JSON.stringify(x)+'\n';
export async function writeDeviceExportPart(initial:ExportState,load:(args:RecordValue,signal:AbortSignal)=>Promise<unknown>,write:(text:string)=>Promise<void>,signal:AbortSignal,limits={reads:64,bytes:8*1024*1024}){
 if(initial.section<0||initial.section>=exportSections.length||!Number.isSafeInteger(limits.reads)||limits.reads<1||limits.reads>512||!Number.isSafeInteger(limits.bytes)||limits.bytes<2*1024*1024||limits.bytes>64*1024*1024)throw new Error('Invalid export limits.');
 const state:ExportState={...initial,counts:{...initial.counts}};
 let bytes=0,reads=0;
 const append=async(text:string)=>{signal.throwIfAborted();await write(text);signal.throwIfAborted();bytes+=new TextEncoder().encode(text).length;};
 await append(line({type:'manifest',schema_version:2,export_id:state.id,device:state.device,part:state.part,sections:exportSections.map(x=>x[0]),starts_at:{section:exportSections[state.section][0],after:state.cursor},snapshot:state.snapshot,consistency:'Each page is a statement snapshot. Telemetry revisions are guarded; mutable settings and alerts are observed per page. This is not a database restore backup.',numeric_encoding:'Top-level SQL numbers are decimal strings; nested wire JSON keeps its encoding.',excluded:'Credentials, internal hashes/replay state, notification delivery secrets, separately preserved V1 archives and expired history.'}));
 while(state.section<exportSections.length&&reads<limits.reads){
  signal.throwIfAborted();
  const section=exportSections[state.section][0];
  const page=pageValue(await load({p_device:state.device,p_section:section,p_after:state.cursor,p_snapshot:state.snapshot,p_limit:100},signal),state);
  signal.throwIfAborted();reads++;
  const record=line({type:'page',section,observed_at:page.observed_at,snapshot:page.snapshot,after:state.cursor,next:page.next,rows:page.rows});
  const size=new TextEncoder().encode(record).length;
  if(size>2*1024*1024)throw new Error('Export page exceeds the safe client size.');
  // Reserve space for footer. A page that would exceed the limit is
  // fetched again next part; never advance a cursor before writing.
  if(bytes+size+8192>limits.bytes){if(reads===1)throw new Error('Export page exceeds part budget.');break;}
  await append(record);
  state.snapshot=page.snapshot;
  state.counts[section]=(state.counts[section]??0)+page.rows.length;
  state.cursor=page.next;
  if(!page.next){state.section++;state.cursor=null;}
 }
 const complete=state.section===exportSections.length;
 await append(line({type:'footer',export_id:state.id,part:state.part,complete,snapshot:state.snapshot,counts:state.counts,continuation:complete?null:{section:exportSections[state.section][0],after:state.cursor},consistency:'Telemetry revision guarded; control metadata per page, not a transactional backup.'}));
 state.part++;
 return {state,complete,bytes,reads};
}
