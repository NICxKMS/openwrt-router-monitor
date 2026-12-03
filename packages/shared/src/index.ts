import { z } from 'zod';

export const MAX_BODY_BYTES = 96 * 1024;
/** Approximate PostgreSQL JSONB text spacing, without counting commas inside strings. */
export function jsonStorageBytes(value:unknown):number {
  let extra=0,tooDeep=false;
  const visit=(v:unknown,depth=0):void=>{
    if(depth>16){tooDeep=true;return;}
    if(Array.isArray(v)){extra+=Math.max(0,v.length-1);v.forEach(x=>visit(x,depth+1));}
    else if(v && typeof v==='object'){const entries=Object.entries(v);extra+=entries.length+Math.max(0,entries.length-1);entries.forEach(([,x])=>visit(x,depth+1));}
    else if(typeof v==='number'){
      const encoded=String(v);
      const [mantissa,exponent]=encoded.split('e');
      if(exponent===undefined)return;
      const negative=mantissa.startsWith('-');
      const [whole,fraction='']=(negative?mantissa.slice(1):mantissa).split('.');
      const digits=whole.length+fraction.length;
      const position=whole.length+Number(exponent);
      // JSONB expands scientific notation into ordinary decimal digits.
      const expanded=position<=0?2-position+digits:Math.max(position,digits)+Number(position<digits);
      extra+=expanded+Number(negative)-encoded.length;
    }
  };
  visit(value);if(tooDeep)return Infinity;return new TextEncoder().encode(JSON.stringify(value)).byteLength+extra;
}
export function checkJsonShape(v: unknown, depth=0): boolean {
  if (depth > 8) return false;
  if (v === null || typeof v === 'boolean' || typeof v === 'string') return true;
  if (typeof v === 'number') return Number.isFinite(v);
  if (Array.isArray(v)) return v.length <= 256 && v.every(x => checkJsonShape(x,depth+1));
  if (typeof v === 'object') return Object.entries(v).length <= 256 && Object.entries(v).every(([k,x]) => !['__proto__','constructor','prototype'].includes(k) && checkJsonShape(x,depth+1));
  return false;
}
export const jsonObject = z.record(z.string().max(128), z.unknown()).superRefine((value, ctx) => {
  if (jsonStorageBytes(value) > 16384) ctx.addIssue({code:'custom',message:'Diagnostic object too large'});
  if (!checkJsonShape(value)) ctx.addIssue({code:'custom',message:'Invalid diagnostic structure'});
});

export function redact(input:string, addresses=true):string {
  let text=input
    .replace(/("(?:password|passwd|secret|token|psk|cookie|set[_-]?cookie|api[_-]?key|private[_-]?key|preshared[_-]?key|authorization)"\s*:\s*)"(?:[^"\\\r\n]|\\[^\r\n])*"/gi,'$1"[redacted]"')
    .replace(/\b(?:authorization\s*:\s*)?(?:bearer|basic)\s+[^\s,;]+/gi,'[credential redacted]')
    .replace(/\b(password|passwd|secret|token|psk|api[_-]?key|private[_-]?key|preshared[_-]?key)\s*[=:]\s*(?:"(?:[^"\\\r\n]|\\[^\r\n])*"|'(?:[^'\\\r\n]|\\[^\r\n])*'|[^\s,;]+)/gi,'$1=[redacted]')
    .replace(/\b(?:nxd_|nxe_)[a-f0-9]{64}\b/gi,'[credential redacted]')
    .replace(/\bsb_secret_[A-Za-z0-9_-]+\b/g,'[credential redacted]')
    .replace(/\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,'[credential redacted]')
    .replace(/\b(?:set-cookie|cookie)\s*[:=][^\r\n]*/gi,'[cookie redacted]')
    .replace(/https?:\/\/[^\s/@:]+:[^\s/@]+@/gi,'https://[redacted]@');
  if(addresses) text=text.replace(/\b(?:\d{1,3}\.){3}\d{1,3}\b/g,'[ip]').replace(/\b(?:[a-f0-9]{2}:){5}[a-f0-9]{2}\b/gi,'[mac]').replace(/(?<![\w])(?:[a-f0-9]{0,4}:){2,}[a-f0-9:.]{0,39}(?:%[a-z0-9]+)?/gi,'[ip6]');
  return text;
}
// Keep structured redaction aligned with free-text credential handling.
export function sensitiveDetailKey(key:string):boolean {
  return /password|passwd|secret|token|api[_-]?key|private[_-]?key|preshared[_-]?key|authorization|cookie|psk/i.test(key);
}
export function sanitizeJson(value:unknown,addresses=true,depth=0):unknown {
  if(depth>8) return null;
  if(typeof value==='string') return redact(value,addresses);
  if(Array.isArray(value)) return value.map(x=>sanitizeJson(x,addresses,depth+1));
  if(value!==null && typeof value==='object') return Object.fromEntries(Object.entries(value).filter(([k])=>!['__proto__','constructor','prototype'].includes(k)&&redact(k,addresses)===k).map(([k,v])=>[k,sensitiveDetailKey(k)?'[redacted]':sanitizeJson(v,addresses,depth+1)]));
  return value;
}
export function csv(rows:unknown[][]):string {
  return rows.map(row=>row.map(value=>{
    let text=value===null || value===undefined?'':String(value);
    if(/^[\s\u0000-\u001f]*[=+@-]/.test(text)) text="'"+text;
    return '"'+text.replaceAll('"','""')+'"';
  }).join(',')).join('\r\n')+'\r\n';
}
export function estimateUsage(input:{routers:number;sampleInterval:number;uploadInterval:number;rawDays:number;rowBytes:number;viewers:number}) {
  const effectiveUploadInterval=Math.min(input.uploadInterval,input.sampleInterval*10);
  const requestsPerDay=Math.ceil(86400/effectiveUploadInterval)*input.routers;
  const samplesPerDay=Math.ceil(86400/input.sampleInterval);
  const retainedRowsPerRouter=Math.min(30000,Math.ceil(86400*input.rawDays/input.sampleInterval));
  return {estimated:true,effectiveUploadInterval,requestsPerDay,requestsPerMonth:requestsPerDay*30,
    samplesPerDayPerRouter:samplesPerDay,retainedRowsPerRouter,rawCoverageDays:retainedRowsPerRouter*input.sampleInterval/86400,
    rawDatabaseBytes:retainedRowsPerRouter*input.routers*input.rowBytes,
    monthlyRawRowBytes:samplesPerDay*input.routers*30*input.rowBytes,
    realtimeMessagesPerMonth:requestsPerDay*30*input.viewers,workerDailyLimit:100000,databaseLimitBytes:500_000_000,storageLimitBytes:1_000_000_000};
}
