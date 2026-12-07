import {validOffsetInstant} from './v2-date-guard';
import type {HistoryResult,HistoryRow} from './v2-history-cache';
import {utcFloor,utcShift,type HistoryRange,type HistoryTier} from './v2-history-range';

const object=(v:unknown):v is Record<string,unknown>=>!!v&&typeof v==='object'&&!Array.isArray(v);
const revision=(v:unknown)=>typeof v==='string'&&/^(0|[1-9][0-9]{0,18})$/.test(v)&&BigInt(v)<=9223372036854775807n;
const count=(v:unknown)=>typeof v==='number'&&Number.isSafeInteger(v)&&v>=0;
const numberOrNull=(v:unknown)=>v===null||typeof v==='number'&&Number.isFinite(v);
const bytesOrNull=(v:unknown)=>v===null||typeof v==='string'&&/^[0-9]{1,40}$/.test(v);
// Floating-point rollup sums may drift slightly outside exact extrema.
function validMean(min:number,mean:number,max:number){
 if(min>max)return false;
 const tolerance=Math.max(Math.abs(min),Math.abs(mean),Math.abs(max))*1e-9;
 return mean>=min-tolerance&&mean<=max+tolerance;
}
const instant=(v:unknown)=>validOffsetInstant(v)?Date.parse(v):NaN;

/** Validate the full, independent rollup RPC snapshot before plotting or exporting.
 * SQL emits stream/range/tier and three revision fences. Rows are ordered,
 * UTC-aligned, nonoverlapping full buckets; a missing bucket is not zero.
 */
export function comparisonSnapshot(value:unknown,stream:string,tier:Exclude<HistoryTier,'raw'>,range:HistoryRange):HistoryResult&{rows:HistoryRow[]}{
 const bad=()=>{throw new Error('Comparison snapshot unavailable or mismatched. Retry this track.');};
 const from=Date.parse(range.from),to=Date.parse(range.to);
 if(!object(value)||value.reset_required!==false||value.stream!==stream||value.resolution!==tier||
 instant(value.from)!==from||instant(value.to)!==to||!revision(value.revision)||!revision(value.retention_epoch)||
 !revision(value.generation)||value.generation==='0'||!revision(value.rollup_epoch)||
 !Number.isFinite(instant(value.retention_floor))||typeof value.range_truncated!=='boolean'||
 value.range_truncated!==(from<instant(value.retention_floor))||
 !Array.isArray(value.rows)||value.rows.length>2160)return bad();
 let previous=from;
 for(const row of value.rows){
  if(!object(row))return bad();
  const start=instant(row.bucket),end=instant(row.bucket_end);
  if(!Number.isFinite(start)||!Number.isFinite(end)||start<previous||start<instant(value.retention_floor)||end>to||
   +utcFloor(new Date(start),tier)!==start||+utcShift(new Date(start),tier,1)!==end||
   !count(row.sample_count)||!count(row.count)||!count(row.valid_status_count)||
   Number(row.count)>Number(row.sample_count)||Number(row.valid_status_count)>Number(row.sample_count)||
   !numberOrNull(row.mean)||!numberOrNull(row.min)||!numberOrNull(row.max)||
   (row.count===0)!==(row.mean===null)|| (row.count===0&&(row.min!==null||row.max!==null))|| (row.mean!==null&&
    (typeof row.min!=='number'||typeof row.max!=='number'||!validMean(row.min,Number(row.mean),row.max))))return bad();
  if(stream==='traffic'&&(!bytesOrNull(row.rx_bytes)||!bytesOrNull(row.tx_bytes)||!count(row.rx_count)||!count(row.tx_count)||
   Number(row.rx_count)>Number(row.sample_count)||Number(row.tx_count)>Number(row.sample_count)||
   (row.rx_count===0)!==(row.rx_bytes===null)||(row.tx_count===0)!==(row.tx_bytes===null)))return bad();
  previous=end;
 }
 return value as unknown as HistoryResult&{rows:HistoryRow[]};
}
