import {createContext,useContext,useMemo} from 'react';

export const defaultDisplayZone='Asia/Kolkata';
export function validDisplayZone(value:unknown):value is string{
 if(typeof value!=='string'||!value.trim()||value.length>128||/^[+-]/.test(value))return false;
 try{new Intl.DateTimeFormat('en-GB',{timeZone:value});return true;}catch{return false;}
}
function formatter(zone:string){return new Intl.DateTimeFormat('en-GB',{timeZone:validDisplayZone(zone)?zone:defaultDisplayZone,year:'numeric',month:'short',day:'2-digit',hour:'2-digit',minute:'2-digit',second:'2-digit',hourCycle:'h23',timeZoneName:'shortOffset'});}
function formatTimestamp(value:string|number|null|undefined,fmt:Intl.DateTimeFormat){
 if(value===null||value===undefined||value==='')return '—';
 const date=new Date(value);
 if(!Number.isFinite(date.getTime()))return '—';
 return fmt.format(date);
}
export function displayTimestamp(value:string|number|null|undefined,zone:string){return formatTimestamp(value,formatter(zone));}
export const DisplayZoneContext=createContext(defaultDisplayZone);
export function useDisplayZone(){return useContext(DisplayZoneContext);}
export function useDisplayTime(){
 const zone=useDisplayZone();
 // Stable callback keeps memoized historical views independent of unrelated renders.
 return useMemo(()=>{const fmt=formatter(zone);return (value:string|number|null|undefined)=>formatTimestamp(value,fmt);},[zone]);
}
