// Display only. Keep original integer quantities authoritative.
export function unsignedInteger(value:unknown):bigint|null{
 return typeof value==='string'&&/^(0|[1-9][0-9]{0,39})$/.test(value)?BigInt(value):null;
}
function decimalHundredths(n:bigint){
 const fraction=String(n%100n).padStart(2,'0').replace(/0+$/,'');
 return (n/100n).toLocaleString('en-IN')+(fraction?'.'+fraction:'');
}
// Choose unit before rounding, promote a rounded 1000 into the next unit.
// The explicit approximation sign applies only to rounded presentation.
export function adaptiveQuantity(n:bigint,d:bigint,units:readonly string[],zeroUnit=units[0]):string{
 if(n<0n||d<=0n)return 'Not reported';
 if(n===0n)return '0 '+zeroUnit;
 let i=0,scale=d;
 while(i<units.length-1&&n>=scale*1000n){scale*=1000n;i++;}
 let rounded=(n*100n+scale/2n)/scale;
 if(rounded>=100000n&&i<units.length-1){
  scale*=1000n;i++;rounded=(n*100n+scale/2n)/scale;
 }
 if(rounded===0n)return '<0.01 '+units[i];
 return (rounded*scale===n*100n?'':'≈')+decimalHundredths(rounded)+' '+units[i];
}
export function decimalGB(value:string|null){
 const n=unsignedInteger(value);
 if(n===null)return '—';
 const rounded=(n+5000000n)/10000000n;
 if(n>0n&&rounded===0n)return '<0.01 GB';
 return (rounded/100n).toLocaleString('en-IN')+'.'+String(rounded%100n).padStart(2,'0')+' GB';
}
export function readableBytes(value:string|null){
 const n=unsignedInteger(value);
 return n===null?'Not reported':adaptiveQuantity(n,1n,['B','KB','MB','GB','TB','PB','EB','ZB','YB']);
}
// Exact conservative percentage text; only the visual progress is clamped.
export function ratioLabel(n:bigint,d:bigint){
 const bp=n*10000n/d;
 return n>0n&&bp===0n?'<0.01%':(bp/100n).toString()+'.'+String(bp%100n).padStart(2,'0')+'%';
}
export function formatCoverage(covered:string|null|undefined,elapsed:string|null|undefined):{label:string;progress:number|null}{
 const n=unsignedInteger(covered),d=unsignedInteger(elapsed);
 if(d===null)return {label:'Not reported',progress:null};
 if(d===0n)return {label:'No elapsed time',progress:null};
 if(n===null||n>d)return {label:'Not reported',progress:null};
 // The actual share can be subpixel. Never manufacture a minimum fill or
 // report full geometry for an incomplete ratio rounded by floating point.
 const progress=n===d?100:Math.min(99.99999999999999,Number(n)/Number(d)*100);
 return {label:ratioLabel(n,d),progress};
}
export function quotaProgress(rx:string|null,tx:string|null,quota:number){
 const r=unsignedInteger(rx),t=unsignedInteger(tx);
 if(r===null||t===null||!Number.isSafeInteger(quota)||quota<=0)return null;
 const used=r+t,limit=BigInt(quota)*1000000000n;
 return {percent:Number(used*10000n/limit)/100,remaining:used<limit?String(limit-used):'0',reached:used>=limit};
}
