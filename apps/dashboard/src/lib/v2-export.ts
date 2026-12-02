// All exports describe the exact bounded data already selected by the owner.
// No remote fetch, flattening of nested data, or numeric coercion of counters.
type ExportRecord=Record<string,unknown>;
export type ExportScope={device:string;kind:string;timezone:'UTC';metadata:ExportRecord};
export function encodeV2Export(scope:ExportScope,rows:readonly ExportRecord[],format:'json'|'csv'){
 const envelope={schema_version:2,scope,records:rows};
 if(format==='json')return JSON.stringify(envelope,null,2);
 // JSON-valued cells preserve null, nested fields and uint64 strings exactly.
 // Quoting JSON values prevents spreadsheet formula injection and preserves
 // numeric-looking string identities. Decoding each cell as JSON round-trips.
 const cell=(v:unknown)=>'"'+JSON.stringify(v??null).replaceAll('"','""')+'"';
 const keys=[...new Set(rows.flatMap(r=>Object.keys(r)))].sort();
 return ['"schema_version","scope",'+keys.map(k=>cell(k)).join(','),...rows.map(r=>[cell(2),cell(scope),...keys.map(k=>cell(Object.hasOwn(r,k)?{value:r[k]}:{absent:true}))].join(','))].join('\r\n');
}
export function downloadV2Export(scope:ExportScope,rows:readonly ExportRecord[],format:'json'|'csv'){
 if(!rows.length)throw new Error('No selected records to export.');
 const blob=new Blob([encodeV2Export(scope,rows,format)],{type:format==='json'?'application/json;charset=utf-8':'text/csv;charset=utf-8'});
 const url=URL.createObjectURL(blob);
 const a=document.createElement('a');
 a.href=url;
 a.download='nicx-v2-'+scope.kind.replace(/[^a-z0-9_-]/gi,'-')+'.'+format;
 try{document.body.appendChild(a);a.click();}finally{a.remove();setTimeout(()=>URL.revokeObjectURL(url),1000);}
}
