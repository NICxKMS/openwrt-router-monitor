import {adaptiveQuantity,ratioLabel,unsignedInteger} from './v2-format';
const rateUnits=['bps','kbps','Mbps','Gbps','Tbps','Pbps','Ebps','Zbps','Ybps'] as const;
const maximumBytes=18446744073709551615n;
// Exact measured byte delta and integer milliseconds. The existing live
// interval contract is at most one hour; never substitute nominal cadence.
export function formatIntervalRate(bytes:unknown,durationMs:unknown):string{
 const n=unsignedInteger(bytes);
 if(n===null||n>maximumBytes||typeof durationMs!=='number'||!Number.isSafeInteger(durationMs)||durationMs<=0||durationMs>3600000)return '—';
 return adaptiveQuantity(n*8000n,BigInt(durationMs),rateUnits,'Mbps');
}
export function formatMeasuredRate(bytes:unknown,seconds:unknown):string{
 if(typeof seconds!=='number'||!Number.isFinite(seconds)||seconds<=0||seconds>3600)return '—';
 const ms=Math.round(seconds*1000);
 return Math.abs(seconds*1000-ms)>1e-6?'—':formatIntervalRate(bytes,ms);
}
// For already-derived approximate chart values, never for exact counters.
export function formatMbps(value:string|number|null):string{
 if(value===null||typeof value==='string'&&!/^(?:0|[1-9]\d*)(?:\.\d+)?$/.test(value))return '—';
 const n=Number(value);
 if(!Number.isFinite(n)||n<0)return '—';
 if(n===0)return typeof value==='string'&&/[1-9]/.test(value)?'<0.01 bps':'0 Mbps';
 let scaled=n*1000000,i=0;
 if(!Number.isFinite(scaled))return '—';
 while(scaled>=1000&&i<rateUnits.length-1){scaled/=1000;i++;}
 if(Math.round(scaled*100)>=100000&&i<rateUnits.length-1){scaled/=1000;i++;}
 if(scaled<.005)return '<0.01 '+rateUnits[i];
 const rounded=Math.round(scaled*100)/100;
 return (rounded===scaled?'':'≈')+rounded.toLocaleString('en-IN',{maximumFractionDigits:2})+' '+rateUnits[i];
}
export function quotaUsage(total:string,quotaGb:number){
 const bytes=unsignedInteger(total);
 if(bytes===null||!Number.isSafeInteger(quotaGb)||quotaGb<=0)return null;
 const limit=BigInt(quotaGb)*1000000000n;
 const progress=bytes>=limit?100:Math.min(99.99999999999999,Number(bytes)/Number(limit)*100);
 return {progress,label:ratioLabel(bytes,limit)};
}
