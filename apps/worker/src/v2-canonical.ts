import {MAX_BODY_BYTES,jsonStorageBytes} from '@nicx/shared';
import {sanitizeCollectorDetail} from '@nicx/shared/v2/collector-detail';
import {eventStreams} from '@nicx/shared/v2/streams';
import {batchV2Schema,observationSchema,type BatchV2} from '@nicx/shared/v2/wire';
import {ApiError} from './security';

// All inputs here have already passed the bounded JSON and wire schemas.
// Compare actual JSON values, not identity, a probabilistic hash, or
// serialization with reordered keys. Sanitizers may allocate fresh
// equivalent objects. No unvalidated objects bypass this comparison.
function sameJson(a:unknown,b:unknown):boolean{
 if(Object.is(a,b))return true;
 if(a===null||b===null||typeof a!=='object'||typeof b!=='object')return false;
 if(Array.isArray(a)||Array.isArray(b))return Array.isArray(a)&&Array.isArray(b)&&a.length===b.length&&a.every((v,i)=>sameJson(v,b[i]));
 const x=a as Record<string,unknown>,y=b as Record<string,unknown>,keys=Object.keys(x);
 return keys.length===Object.keys(y).length&&keys.every(k=>Object.hasOwn(y,k)&&sameJson(x[k],y[k]));
}
const invalid=()=>new ApiError(400,'validation_failed');
/** Validate the full input, sanitize all detail, and validate each changed
 * observation plus the final batch byte bound. Unchanged observations
 * retain their original parsed witness. The batch-level identity, source
 * order, counts and metadata cannot change: only detail is assigned.
 * Keep this function paired with batchV2Schema's envelope refinements. */
export function canonicalizeV2Batch(input:unknown):BatchV2{
 const parsed=batchV2Schema.safeParse(input);
 if(!parsed.success)throw invalid();
 const body=parsed.data;
 const changed=new Set<number>();
 for(let i=0;i<body.items.length;i++){
  const item=body.items[i];
  if(item.detail===undefined)continue;
  const detail=sanitizeCollectorDetail(item.stream,item.detail);
  if(sameJson(item.detail,detail))continue;
  item.detail=detail;
  changed.add(i);
  if((item.stream==='logs'||item.stream==='critical')&&jsonStorageBytes(item)>eventStreams[item.stream].maxItemBytes)
   item.detail={...item.detail,message:'[message omitted: byte budget]',message_omitted:'byte_budget'};
 }
 // If sanitization did not change any value, the already validated batch
 // is also its exact post-sanitization value.
 if(!changed.size)return body;
 let expandedBytes=jsonStorageBytes(body);
 if(expandedBytes>MAX_BODY_BYTES){
  const candidates=body.items.flatMap((item,index)=>{
   if(item.stream!=='logs'&&item.stream!=='critical')return [];
   const detail={...item.detail,message:'[message omitted: byte budget]',message_omitted:'byte_budget' as const};
   const saved=jsonStorageBytes(item)-jsonStorageBytes({...item,detail});
   return saved>0?[{index,item,detail,saved}]:[];
  }).sort((a,b)=>b.saved-a.saved);
  for(const {index,item,detail,saved} of candidates){
   item.detail=detail;changed.add(index);expandedBytes-=saved;
   if(expandedBytes<=MAX_BODY_BYTES)break;
  }
  // Independent final measurement after budget fallback, even when a
  // future estimator change invalidates the additive savings model.
  expandedBytes=jsonStorageBytes(body);
 }
 if(expandedBytes>MAX_BODY_BYTES)throw invalid();
 for(const i of changed){
  const result=observationSchema.safeParse(body.items[i]);
  if(!result.success)throw invalid();
  body.items[i]=result.data;
 }
 return body;
}
