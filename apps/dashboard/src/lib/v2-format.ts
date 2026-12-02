// Keep byte arithmetic exact through formatting, even beyond JS safe ints.
export function decimalGB(value:string|null){
 if(value===null)return '—';
 const rounded=(BigInt(value)+5000000n)/10000000n;
 return (rounded/100n).toLocaleString('en-IN')+'.'+String(rounded%100n).padStart(2,'0')+' GB';
}
