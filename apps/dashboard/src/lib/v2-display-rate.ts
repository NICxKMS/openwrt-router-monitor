// Display only. Input is Mbps; measured intervals and exact counters stay unchanged.
export function formatMbps(value:string|number|null):string {
 if(value===null||value==='')return '—';
 const n=Number(value);
 if(!Number.isFinite(n)||n<0)return '—';
 if(n===0)return '0 Mbps';
 const units=['Mbps','Gbps','Tbps','Pbps','Ebps','Zbps','Ybps'];
 let scaled=n,i=0;
 while(scaled>=1000&&i<units.length-1){scaled/=1000;i++;}
 if(scaled<.01)return (typeof value==='string'&&i===0?value:scaled.toLocaleString(undefined,{maximumSignificantDigits:3}))+' '+units[i];
 return (Number(scaled.toFixed(2))===scaled?'':'≈')+scaled.toLocaleString(undefined,{maximumFractionDigits:2})+' '+units[i];
}
// Floor to basis points; positive sub-basis-point usage is not zero.
export function quotaUsage(total:string,quotaGb:number){
 const bytes=BigInt(total),limit=BigInt(quotaGb)*1000000000n,bp=bytes*10000n/limit;
 return {progress:Math.min(100,Number(bp)/100),label:bytes>0n&&bp===0n?'<0.01%':(bp/100n).toString()+'.'+String(bp%100n).padStart(2,'0')+'%'};
}
