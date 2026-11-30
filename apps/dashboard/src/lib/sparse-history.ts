import { num, type Row } from './model';

export type SparseObservation={time:number;boot:string;row:Row};

/** The raw sample's wall timestamp may be later than its collector observation.
 * Keep first valid occurrence of a collector timestamp in each boot. */
export function sparseObservations(raw:Row[],stampKey:string,from:number,to:number):SparseObservation[]{
  const seen=new Set<string>();
  const result:SparseObservation[]=[];
  for(const row of raw){
    const effective=Date.parse(String(row.effective_at)),sample=num(row.uptime_s),collector=num(row[stampKey]);
    const boot=typeof row.boot_id==='string'?row.boot_id:'';
    if(!boot||!Number.isFinite(effective)||sample===null||collector===null||collector<0||sample<collector||sample-collector>3600)continue;
    const time=effective-(sample-collector)*1000;
    if(time<from||time>=to)continue;
    const key=JSON.stringify([boot,collector]);
    if(seen.has(key))continue;
    seen.add(key);
    result.push({time,boot,row});
  }
  return result.sort((a,b)=>a.time-b.time);
}
