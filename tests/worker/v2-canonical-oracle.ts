// Original full two-pass gateway validation, kept as a differential oracle.
// No production callers. Compare exact parsed values and rejection behavior.
import {MAX_BODY_BYTES,jsonStorageBytes} from '../../packages/shared/src/index';
import {sanitizeCollectorDetail} from '../../packages/shared/src/v2/collector-detail';
import {eventStreams} from '../../packages/shared/src/v2/streams';
import {batchV2Schema} from '../../packages/shared/src/v2/wire';
export function canonicalOracle(input:unknown){
 const body=batchV2Schema.parse(input);
 for(const item of body.items)if(item.detail!==undefined){
  item.detail=sanitizeCollectorDetail(item.stream,item.detail);
  if((item.stream==='logs'||item.stream==='critical')&&jsonStorageBytes(item)>eventStreams[item.stream].maxItemBytes)
   item.detail={...item.detail,message:'[message omitted: byte budget]',message_omitted:'byte_budget'};
 }
 let expandedBytes=jsonStorageBytes(body);
 if(expandedBytes>MAX_BODY_BYTES){
  const candidates=body.items.flatMap(item=>{
   if(item.stream!=='logs'&&item.stream!=='critical')return [];
   const detail={...item.detail,message:'[message omitted: byte budget]',message_omitted:'byte_budget' as const};
   const saved=jsonStorageBytes(item)-jsonStorageBytes({...item,detail});
   return saved>0?[{item,detail,saved}]:[];
  }).sort((a,b)=>b.saved-a.saved);
  for(const {item,detail,saved} of candidates){
   item.detail=detail;expandedBytes-=saved;
   if(expandedBytes<=MAX_BODY_BYTES)break;
  }
 }
 return batchV2Schema.parse(body);
}
