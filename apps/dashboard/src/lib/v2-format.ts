// Keep byte arithmetic exact through formatting, even beyond JS safe ints.
export function decimalGB(value:string|null){
 if(value===null)return '—';
 const rounded=(BigInt(value)+5000000n)/10000000n;
 return (rounded/100n).toLocaleString('en-IN')+'.'+String(rounded%100n).padStart(2,'0')+' GB';
}

// Storage and query boundaries remain UTC; format for the project display zone.
import {readPreference,validTimezone} from './model';
export function v2DisplayTimezone(){
 const selection=readPreference('zone-selection','Asia/Kolkata');
 return validTimezone(selection)?selection:'Asia/Kolkata';
}
export function formatV2Time(value:string|number|null,zone=v2DisplayTimezone()){
 if(value===null)return '—';
 const date=new Date(value);
 return Number.isFinite(date.getTime())?date.toLocaleString('en-IN',{timeZone:zone,timeZoneName:'short'}):'—';
}
