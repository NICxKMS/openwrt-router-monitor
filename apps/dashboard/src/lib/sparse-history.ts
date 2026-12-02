import { num, type Row } from './model';

export type SparseObservation={time:number;boot:string;row:Row};

/** Select the earliest enclosing sample for each boot/collector identity
 * before clipping the window: it has the shortest reconstruction distance. */
export function sparseObservations(raw:Row[],stampKey:string,from:number,to:number):SparseObservation[]{
  const canonical=new Map<string,{observation:SparseObservation;sample:number;effective:number;seq:number}>();
  for(const row of raw){
    const effective=Date.parse(String(row.effective_at)),sample=num(row.uptime_s),collector=num(row[stampKey]);
    const boot=typeof row.boot_id==='string'?row.boot_id:'';
    if(!boot||!Number.isFinite(effective)||sample===null||collector===null||collector<0||sample<collector||sample-collector>3600)continue;
    const time=effective-(sample-collector)*1000;
    const key=JSON.stringify([boot,collector]);
    const seq=num(row.seq)??Number.MAX_SAFE_INTEGER;
    const prior=canonical.get(key);
    if(!prior||sample<prior.sample||(sample===prior.sample&&(seq<prior.seq||(seq===prior.seq&&effective<prior.effective)))){
      canonical.set(key,{observation:{time,boot,row},sample,effective,seq});
    }
  }
  return Array.from(canonical.values(),v=>v.observation)
    .filter(o=>o.time>=from&&o.time<to)
    .sort((a,b)=>a.time-b.time||a.boot.localeCompare(b.boot)||Number(a.row[stampKey])-Number(b.row[stampKey]));
}
