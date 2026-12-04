// Keep byte arithmetic exact through formatting, even beyond JS safe ints.
export function decimalGB(value:string|null){
 if(value===null)return '—';
 const rounded=(BigInt(value)+5000000n)/10000000n;
 return (rounded/100n).toLocaleString('en-IN')+'.'+String(rounded%100n).padStart(2,'0')+' GB';
}

// Display small but nonzero usage without rounding it to zero GB.
// Exact counters remain separately available in the table/export.
export function readableBytes(value:string|null){
 if(value===null)return 'Not reported';
 const n=BigInt(value);
 if(n===0n)return '0 B';
 if(n>=1000000000n)return decimalGB(value);
 const [scale,unit]=n>=1000000n?[1000000n,'MB']:n>=1000n?[1000n,'KB']:[1n,'B'];
 const rounded=(n*100n+scale/2n)/scale;
 return (rounded/100n).toLocaleString('en-IN')+(rounded%100n?'.'+String(rounded%100n).padStart(2,'0').replace(/0$/,''):'')+' '+unit;
}

export function quotaProgress(rx:string|null,tx:string|null,quota:number){
 if(rx===null||tx===null||!Number.isSafeInteger(quota)||quota<=0)return null;
 const used=BigInt(rx)+BigInt(tx),limit=BigInt(quota)*1000000000n;
 return {percent:Number(used*10000n/limit)/100,remaining:used<limit?String(limit-used):'0',reached:used>=limit};
}
