// Memory-only range cache. A cache hit is never rendered without an
// authenticated server delta check. Bounds apply to serialized UTF-8 data;
// JavaScript object overhead is not claimed to equal this byte count.
export const HISTORY_CACHE_ENTRIES=6;
export const HISTORY_CACHE_BYTES=1024*1024;
export type HistoryCursor={at:string;producer:string;seq:number};
export type HistoryRow={producer_key?:string;seq?:number;policy_revision?:number;source_ms?:number;effective_at?:string;bucket?:string;bucket_end?:string;clock_quality?:number;status?:number;values?:Record<string,number|string|null>|null;event?:Record<string,unknown>|null;mean?:number|null;min?:number|null;max?:number|null;count?:number;sample_count?:number;valid_status_count?:number;secondary_mean?:number|null;secondary_min?:number|null;secondary_max?:number|null;secondary_count?:number;cpu_interval_mean?:number|null;cpu_window_ms?:number;rx_bytes?:string|null;tx_bytes?:string|null;rx_count?:number;tx_count?:number;rx_reported_interval_ms?:number;tx_reported_interval_ms?:number};
export type HistoryResult={reset_required:boolean;revision:string;retention_epoch:string;generation?:string;rollup_epoch?:string;has_more?:boolean;cursor?:HistoryCursor|null;rows?:HistoryRow[];range_truncated?:boolean;retention_floor?:string};
const decimal=(v:unknown):v is string=>typeof v==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(v)&&BigInt(v)<=9223372036854775807n;
const validTime=(v:unknown):v is string=>typeof v==='string'&&Number.isFinite(Date.parse(v));
const subms=(at:string)=>Number((/\.(\d+)(?:Z|[+-]\d{2}(?::?\d{2})?)$/.exec(at)?.[1]??'').padEnd(6,'0').slice(3,6));
function validRevision(r:HistoryResult){
 return decimal(r.revision)&&decimal(r.retention_epoch)&&(r.generation===undefined||decimal(r.generation)&&r.generation!=='0')&&
  (r.rollup_epoch===undefined||decimal(r.rollup_epoch));
}
export function historyFence(r:HistoryResult){return JSON.stringify([r.retention_epoch,r.generation,r.rollup_epoch]);}
export function historyDeltaArgs(r:HistoryResult,raw:boolean){
 return {p_since:r.revision,p_epoch:r.retention_epoch,...(r.generation!==undefined?{p_generation:r.generation}:{}),
  ...(!raw&&r.generation!==undefined&&r.rollup_epoch!==undefined?{p_rollup_epoch:r.rollup_epoch}:{})};
}
export function mergeHistory(base:HistoryResult,delta:HistoryResult,raw:boolean,limit:number):HistoryResult|null{
 if(base.reset_required||delta.reset_required||base.has_more||delta.has_more||!validRevision(base)||!validRevision(delta)||
    BigInt(delta.revision)<BigInt(base.revision)||BigInt(delta.retention_epoch)<BigInt(base.retention_epoch)||base.generation!==delta.generation)return null;
 if(raw){if(base.retention_epoch!==delta.retention_epoch)return null;}
 else {
  if(base.rollup_epoch!==delta.rollup_epoch)return null;
  // An ordinary raw/billing reclaim may advance the global epoch without
  // deleting any rollup. Only the server's independent generation +
  // rollup epoch, with a valid retained floor, can authorize reuse.
  if(base.retention_epoch!==delta.retention_epoch&&
     (base.generation===undefined||base.rollup_epoch===undefined||!validTime(delta.retention_floor)))return null;
  if(base.retention_floor!==undefined&&(!validTime(base.retention_floor)||!validTime(delta.retention_floor)||
     Date.parse(delta.retention_floor)<Date.parse(base.retention_floor)))return null;
 }
 if(!Array.isArray(base.rows)||!Array.isArray(delta.rows)||base.rows.length>limit||delta.rows.length>limit)return null;
 const rows=new Map<string,HistoryRow>();
 for(const r of [...base.rows,...delta.rows]){
  if(raw?(!decimal(r.producer_key)||r.producer_key==='0'||!Number.isSafeInteger(r.seq)||r.seq!<0||!validTime(r.effective_at)):!validTime(r.bucket))return null;
  rows.set(raw?r.producer_key+':'+r.seq:r.bucket!,r);
 }
 const result=[...rows.values()].filter(r=>raw||!delta.retention_floor||Date.parse(r.bucket!)>=Date.parse(delta.retention_floor));
 if(result.length>limit)return null;
 result.sort((a,b)=>Date.parse(a.effective_at??a.bucket!)-Date.parse(b.effective_at??b.bucket!)||subms(a.effective_at??a.bucket!)-subms(b.effective_at??b.bucket!)||(raw?(BigInt(a.producer_key!)<BigInt(b.producer_key!)?-1:BigInt(a.producer_key!)>BigInt(b.producer_key!)?1:(a.seq??0)-(b.seq??0)):0));
 return {...delta,rows:result,cursor:null,has_more:false};
}
export class HistoryCache{
 private readonly entries=new Map<string,{result:HistoryResult;bytes:number}>();
 private bytes=0;
 get(key:string){
  const found=this.entries.get(key);
  if(!found)return undefined;
  this.entries.delete(key);this.entries.set(key,found);
  return found.result;
 }
 delete(key:string){
  const found=this.entries.get(key);
  if(found){this.entries.delete(key);this.bytes-=found.bytes;}
 }
 clear(){this.entries.clear();this.bytes=0;}
 put(key:string,result:HistoryResult){
  this.delete(key);
  if(result.reset_required||result.has_more||!validRevision(result)||!Array.isArray(result.rows)||result.rows.length>2160)return;
  const bytes=new TextEncoder().encode(JSON.stringify(result)).byteLength+new TextEncoder().encode(key).byteLength;
  if(bytes>HISTORY_CACHE_BYTES)return;
  while(this.entries.size>=HISTORY_CACHE_ENTRIES||this.bytes+bytes>HISTORY_CACHE_BYTES){
   const oldest=this.entries.keys().next().value;
   if(oldest===undefined)return;
   this.delete(oldest);
  }
  this.entries.set(key,{result,bytes});this.bytes+=bytes;
 }
}
