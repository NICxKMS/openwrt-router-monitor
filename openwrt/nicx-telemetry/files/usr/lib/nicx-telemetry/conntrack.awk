# Header-defined nf_conntrack counters, not entry count or hardware flows.
function hex(s,    i,n,d) {
    if(s!~/^[0-9a-fA-F]+$/ || length(s)>8)return -1
    s=tolower(s);n=0
    for(i=1;i<=length(s);i++){d=index("0123456789abcdef",substr(s,i,1))-1;n=n*16+d}
    return n
}
NR==1 {
    cols=NF
    for(i=1;i<=NF;i++)if($i~/^(insert_failed|drop|early_drop|invalid|error|icmp_error|search_restart|clashres|chainlength)$/){
        if(seen[$i]++){bad=1;next}
        fields[i]=$i
    }
    next
}
{
    if(NF!=cols || NR>65){bad=1;next}
    for(i in fields){n=hex($i);if(n<0){bad=1;next};sum[i]+=n}
    rows++
}
END {
    printf "{\"cpu_rows\":%d,\"complete\":%s,\"counters\":{",rows,(bad||!rows)?"false":"true"
    if(!bad&&rows)for(i=1;i<=cols;i++)if(i in fields)printf "%s\"%s\":\"%.0f\"", (out++?",":""),fields[i],sum[i]
    printf "}}\n"
}
