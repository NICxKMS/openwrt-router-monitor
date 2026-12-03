// Fresh V2 preferences never import or read V1's nicx: namespace.
const prefix='nicx-v2:';
export function readPreference<T>(key:string,fallback:T):T{
 try{const value=localStorage.getItem(prefix+key);return value?JSON.parse(value) as T:fallback;}catch{return fallback;}
}
export function writePreference(key:string,value:unknown){
 try{localStorage.setItem(prefix+key,JSON.stringify(value));}catch{/* Storage may be disabled. */}
}
