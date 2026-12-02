export class ApiError extends Error {
  constructor(public status:400|401|403|404|409|413|415|429|500|503,public code:string){super(code);}
}
export async function sha256(value:string):Promise<string>{
  const bytes=await crypto.subtle.digest('SHA-256',new TextEncoder().encode(value));
  return Array.from(new Uint8Array(bytes),x=>x.toString(16).padStart(2,'0')).join('');
}
export function issueToken(prefix:'nxd_'|'nxe_'):string{
  return prefix+Array.from(crypto.getRandomValues(new Uint8Array(32)),x=>x.toString(16).padStart(2,'0')).join('');
}
export function bearer(header:string|undefined):string{
  const m=header?.match(/^Bearer ([A-Za-z0-9_.-]{16,2048})$/);
  if(!m) throw new ApiError(401,'unauthorized');
  return m[1];
}
export function deviceToken(header:string|undefined):string{
  const token=bearer(header);
  if(!/^nxd_[a-f0-9]{64}$/.test(token)) throw new ApiError(401,'unauthorized');
  return token;
}
async function boundedBytes(stream:ReadableStream<Uint8Array>,maxBytes:number):Promise<Uint8Array<ArrayBuffer>>{
  const reader=stream.getReader();let total=0;const chunks:Uint8Array[]=[];
  try{
    while(true){
      const {value,done}=await reader.read();if(done)break;
      total+=value.byteLength;
      if(total>maxBytes){await reader.cancel().catch(()=>{});throw new ApiError(413,'body_too_large');}
      chunks.push(value);
    }
  }finally{reader.releaseLock();}
  const joined=new Uint8Array(total);let offset=0;for(const chunk of chunks){joined.set(chunk,offset);offset+=chunk.byteLength;}
  return joined;
}
export async function readJson(request:Request,maxBytes:number,allowGzip=false):Promise<unknown>{
  const contentType=request.headers.get('content-type')??'';
  const gzip=allowGzip&&/^application\/gzip$/i.test(contentType);
  if(!gzip&&!/^application\/json(?:\s*;.*)?$/i.test(contentType))throw new ApiError(415,'json_required');
  // Explicit gzip media type avoids ambiguous HTTP intermediary decoding.
  // All other API routes remain JSON-only.
  if(request.headers.has('content-encoding')&&request.headers.get('content-encoding')!=='identity')throw new ApiError(415,'compressed_requests_not_supported');
  const declared=Number(request.headers.get('content-length'));
  if(Number.isFinite(declared)&&declared>maxBytes)throw new ApiError(413,'body_too_large');
  if(!request.body)throw new ApiError(400,'empty_body');
  let bytes=await boundedBytes(request.body,maxBytes);
  if(gzip){
    const compressed=bytes;let offset=0;
    const source=new ReadableStream<BufferSource>({pull(controller){
      if(offset>=compressed.byteLength){controller.close();return;}
      controller.enqueue(compressed.subarray(offset,offset+1024));offset+=1024;
    }});
    try{bytes=await boundedBytes(source.pipeThrough(new DecompressionStream('gzip')),maxBytes);}
    catch(error){if(error instanceof ApiError)throw error;throw new ApiError(400,'invalid_gzip');}
  }
  try{return JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(bytes));}catch{throw new ApiError(400,'invalid_json');}
}
