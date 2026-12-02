# Only typed SQM queue fields. UCI show output is data, never shell code.
function text(v,limit){return length(v)<=limit && v~/^[a-zA-Z0-9_.:-]+$/?"\"" v "\"":"null"}
function rate(v){return v~/^[0-9]+$/ && length(v)<=10 && v+0<=1000000000?sprintf("%.0f",v+0):"null"}
function boolean(v){return v=="1"?"true":v=="0"?"false":"null"}
BEGIN {count=0}
{
    eq=index($0,"=");if(!eq)next
    key=substr($0,1,eq-1);v=substr($0,eq+1)
    n=split(key,parts,".")
    if(parts[1]!="sqm" || parts[2]!~/^([a-zA-Z0-9_]+|@queue\[[0-9]+\])$/ || length(parts[2])>64)next
    id=parts[2]
    if(n==2 && (v=="queue" || v=="'queue'")){
        if(id in seen)next
        seen[id]=1;total++
        if(count<12){order[count++]=id;selected[id]=1}
        next
    }
    if(n!=3 || !(id in selected))next
    field=parts[3]
    if(field!~/^(interface|enabled|download|upload|qdisc|script)$/)next
    if(substr(v,1,1)=="'" && substr(v,length(v),1)=="'")v=substr(v,2,length(v)-2)
    # Repeated fields are ambiguous, not a last-value guess.
    k=id SUBSEP field
    if(k in fields){fields[k]="";next}
    fields[k]=v
}
END {
    printf "{\"queue_count\":%d,\"reported_count\":%d,\"queues\":[",total,count
    for(i=0;i<count;i++){
        id=order[i]
        printf "%s{\"section\":%s,\"interface\":%s,\"enabled\":%s,\"ingress_kbps\":%s,\"egress_kbps\":%s,\"qdisc\":%s,\"script\":%s}",(i?",":""),"\"" id "\"",text(fields[id SUBSEP "interface"],15),boolean(fields[id SUBSEP "enabled"]),rate(fields[id SUBSEP "download"]),rate(fields[id SUBSEP "upload"]),text(fields[id SUBSEP "qdisc"],32),text(fields[id SUBSEP "script"],64)
    }
    printf "]}\n"
}
