import {validOffsetInstant} from './v2-date-guard';
// Search retained, already-redacted events using the existing frozen
// snapshot RPC. No search index, unbounded fetch, or new server storage.
export type LogFilter={text:string;service:string;severity:string};
export type LogCursor={at:string;producer:string;seq:number};
export type LogContinuation={cursor:LogCursor;revision:string;epoch:string;scanned:number};
export type LogRow={producer_key:string;seq:number;effective_at:string;clock_quality:number;status:number;event:Record<string,unknown>|null};
export type LogPage={reset_required:boolean;revision:string;retention_epoch:string;has_more?:boolean;cursor?:LogCursor|null;rows?:LogRow[]};
export type LogSearchResult={reset:boolean;rows:LogRow[];scanned:number;totalScanned:number;revision:string;epoch:string;next:LogContinuation|null};
export const LOG_SCAN_PAGE=100,LOG_SCAN_MAX_PAGES=5;
const decimal=(v:unknown):v is string=>typeof v==='string'&&/^(0|[1-9]\d{0,18})$/.test(v)&&BigInt(v)<=9223372036854775807n;
function validCursor(c:LogCursor|null|undefined):c is LogCursor{
 return !!c&&validOffsetInstant(c.at)&&decimal(c.producer)&&c.producer!=='0'&&Number.isSafeInteger(c.seq)&&c.seq>=0;
}
function cmp(a:LogCursor,b:LogCursor){
 // PostgreSQL timestamps can retain microseconds beyond Date.parse's ms.
 const subms=(at:string)=>Number((/\.(\d+)(?:Z|[+-]\d{2}(?::?\d{2})?)$/.exec(at)?.[1]??'').padEnd(6,'0').slice(3,6));
 const date=Date.parse(a.at)-Date.parse(b.at)||subms(a.at)-subms(b.at);
 if(date)return date;
 return BigInt(a.producer)<BigInt(b.producer)?-1:BigInt(a.producer)>BigInt(b.producer)?1:a.seq-b.seq;
}
export function matchLog(row:LogRow,filter:LogFilter){
 const event=row.event;
 if(!event)return false;
 const text=filter.text.trim().toLowerCase(),service=filter.service.trim().toLowerCase();
 return (!text||typeof event.message==='string'&&event.message.toLowerCase().includes(text))&&
  (!service||typeof event.service==='string'&&event.service.toLowerCase().includes(service))&&
  (!filter.severity||event.severity===Number(filter.severity));
}
export async function scanRetainedLogs(load:(args:Record<string,unknown>)=>Promise<LogPage>,filter:LogFilter,signal:AbortSignal,continuation:LogContinuation|null=null):Promise<LogSearchResult>{
 if(filter.text.length>128||filter.service.length>80||!/^([0-7])?$/.test(filter.severity))throw new Error('Invalid log filter');
 if(continuation&&(!validCursor(continuation.cursor)||!decimal(continuation.revision)||!decimal(continuation.epoch)||!Number.isSafeInteger(continuation.scanned)||continuation.scanned<0))throw new Error('Invalid log search continuation');
 let cursor=continuation?.cursor??null,revision=continuation?.revision??null,epoch=continuation?.epoch??null;
 let scanned=0;
 const matches:LogRow[]=[];
 const previous=continuation?.scanned??0;
 for(let i=0;i<LOG_SCAN_MAX_PAGES;i++){
  signal.throwIfAborted();
  const page=await load({p_limit:LOG_SCAN_PAGE,...(cursor?{p_snapshot:revision,p_epoch:epoch,p_after_at:cursor.at,p_after_producer:cursor.producer,p_after_seq:cursor.seq}:{})});
  signal.throwIfAborted();
  if(!decimal(page.revision)||!decimal(page.retention_epoch))throw new Error('Invalid log history revision');
  if(page.reset_required)return {reset:true,rows:[],scanned:0,totalScanned:0,revision:page.revision,epoch:page.retention_epoch,next:null};
  if(revision!==null&&(page.revision!==revision||page.retention_epoch!==epoch))throw new Error('Log history snapshot changed; restart search.');
  revision=page.revision;epoch=page.retention_epoch;
  const rows=page.rows;
  if(!Array.isArray(rows)||rows.length>LOG_SCAN_PAGE||typeof page.has_more!=='boolean')throw new Error('Invalid log history page');
  for(const row of rows){
   const key={at:row.effective_at,producer:row.producer_key,seq:row.seq};
   if(!validCursor(key)||(cursor&&cmp(key,cursor)<=0))throw new Error('Invalid log history order');
   cursor=key;
   if(matchLog(row,filter))matches.push(row);
  }
  scanned+=rows.length;
  if(!page.has_more)return {reset:false,rows:matches,scanned,totalScanned:previous+scanned,revision,epoch,next:null};
  if(!rows.length||!validCursor(page.cursor)||!cursor||cmp(page.cursor,cursor)!==0)throw new Error('Invalid log history cursor');
  cursor=page.cursor;
 }
 if(!cursor||revision===null||epoch===null)throw new Error('Missing log history continuation');
 return {reset:false,rows:matches,scanned,totalScanned:previous+scanned,revision,epoch,next:{cursor,revision,epoch,scanned:previous+scanned}};
}
