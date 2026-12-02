import type { z } from 'zod';
import type { batchSchema } from '@nicx/shared';
import { ApiError } from './security';

type Batch = z.infer<typeof batchSchema>;
const modeKeys=['user','nice','system','idle','iowait','irq','softirq','steal','guest','guest_nice'] as const;
const ifaceKeys=['name','role','rx_bytes','tx_bytes','rx_delta','tx_delta','elapsed_s','reset'] as const;

function exactObject(value:unknown,keys:readonly string[]):value is Record<string,unknown>{
  return value!==null&&typeof value==='object'&&!Array.isArray(value)&&
    Object.keys(value).length===keys.length&&keys.every(key=>Object.hasOwn(value,key));
}

// Internal Worker-to-database representation only. The router's canonical
// batch, schema validation, redaction and replay identity are unchanged.
export function packDatabaseBatch(body:Batch):{rpc:'ingest_batch'|'ingest_packed_batch';batch:unknown}{
  // Reserved storage tags must never be interpreted as canonical router data.
  for(const sample of body.samples){
    const cpu=sample.detail?.cpu;
    if(cpu&&typeof cpu==='object'&&!Array.isArray(cpu)){
      const modes=(cpu as Record<string,unknown>).modes;
      if(Array.isArray(modes)&&modes[0]==='m1')throw new ApiError(400,'validation_failed');
    }
  }
  const plain=JSON.stringify(body);
  const plainBytes=new TextEncoder().encode(plain).byteLength;
  if(plainBytes<4096)return {rpc:'ingest_batch',batch:body};
  let changed=false;
  const samples=body.samples.map(sample=>{
    let detail=sample.detail;
    const cpu=detail?.cpu;
    if(cpu&&typeof cpu==='object'&&!Array.isArray(cpu)){
      const modes=(cpu as Record<string,unknown>).modes;
      if(exactObject(modes,modeKeys)){
        detail={...detail,cpu:{...cpu,modes:['m1',...modeKeys.map(k=>modes[k])]}};
        changed=true;
      }
    }
    const interfaces=sample.interfaces?.map(row=>{
      if(!exactObject(row,ifaceKeys))return row;
      changed=true;
      return ['i1',...ifaceKeys.map(k=>row[k])];
    });
    return {...sample,...(detail===undefined?{}:{detail}),...(interfaces===undefined?{}:{interfaces})};
  });
  if(!changed)return {rpc:'ingest_batch',batch:body};
  const packed={...body,samples};
  // ASCII field-name savings are exact in UTF-8, even when diagnostic values
  // include Unicode. Do not add decode work for insignificant savings.
  const saved=plain.length-JSON.stringify(packed).length;
  return saved>=512&&saved>=plainBytes*0.05
    ?{rpc:'ingest_packed_batch',batch:packed}:{rpc:'ingest_batch',batch:body};
}
