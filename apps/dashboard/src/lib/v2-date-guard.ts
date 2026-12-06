// PostgreSQL exposes an offset-bearing owner timestamp. Date.parse alone
// normalizes impossible calendar days and accepts timezone-less strings; either
// would silently contaminate the exported page provenance.
export function validOffsetInstant(value:unknown):value is string{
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
