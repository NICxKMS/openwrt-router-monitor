// Compare timestamp fractions without Date.parse's sub-millisecond truncation.
function timestamp(value:string){
 const normalized=value.replace(' ','T').replace(/\+00$/,'+00:00');
 const parts=/^(\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2})(?:\.(\d+))?(Z|[+-]\d{2}:\d{2})$/.exec(normalized);
 if(!parts)return null;
 const second=Date.parse(parts[1]+parts[3]);
 return Number.isFinite(second)?{second,fraction:parts[2]??''}:null;
}
function compare(a:NonNullable<ReturnType<typeof timestamp>>,b:NonNullable<ReturnType<typeof timestamp>>){
 if(a.second!==b.second)return a.second<b.second?-1:1;
 const length=Math.max(a.fraction.length,b.fraction.length);
 const x=a.fraction.padEnd(length,'0'),y=b.fraction.padEnd(length,'0');
 return x===y?0:x<y?-1:1;
}
export type FreezeRelation='before_or_ends_at'|'crosses'|'at_or_after'|'unknown';
export function freezeRelation(frozenAt:string,startAt:string,endAt:string):FreezeRelation{
 const f=timestamp(frozenAt),s=timestamp(startAt),e=timestamp(endAt);
 if(!f||!s||!e||compare(s,e)>=0)return 'unknown';
 if(compare(e,f)<=0)return 'before_or_ends_at';
 if(compare(s,f)>=0)return 'at_or_after';
 return 'crosses';
}
export const freezeRelationText:Record<FreezeRelation,string>={
 before_or_ends_at:'Selected period ends at or before the V1 frozen boundary.',
 crosses:'Selected period crosses the V1 frozen boundary.',
 at_or_after:'Selected period starts at or after the V1 frozen boundary.',
 unknown:'Unable to compare this selected period with the V1 frozen boundary.',
};
