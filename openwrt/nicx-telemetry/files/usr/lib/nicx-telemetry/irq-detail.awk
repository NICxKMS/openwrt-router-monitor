# Allowlisted Qualcomm/network IRQ actions only. No addresses or other device names.
function emit(name,irq,    j,v,k,oldv) {
    printf "%s{\"irq\":%s,\"action\":\"%s\",\"counts\":[",out++?",":"",irq,name
    for(j=1;j<=cores;j++)printf "%s\"%s\"",(j>1?",":""),counts[j]
    printf "],\"delta\":["
    for(j=1;j<=cores;j++){
        k=irq ":" name ":" j;v=counts[j]+0;oldv=(k in old)?old[k]:-1
        printf "%s%s",(j>1?",":""),(oldv>=0&&v>=oldv)?sprintf("%.0f",v-oldv):"null"
        print k,counts[j] > (state ".new")
    }
    printf "]}"
}
BEGIN {
    while((getline line < state)>0){split(line,a," ");old[a[1]]=a[2]+0}
    close(state);printf "{\"irq_rows\":["
}
NR==1 {cores=NF;if(cores>8)cores=8;actual=NF;next}
$1~/^[0-9]+:$/ && actual>=1 && actual<=64 {
    name=$NF
    if(name!~/^(DP_EXT_IRQ[-_0-9]*|ce[0-9]+|ath11k[-_a-zA-Z0-9]*|ppe[-_a-zA-Z0-9]*|edma[-_a-zA-Z0-9]*)$/)next
    if(out>=24){omitted++;next}
    irq=$1;sub(/:$/,"",irq)
    for(j=1;j<=cores;j++){if($(j+1)!~/^[0-9]+$/)next;counts[j]=$(j+1)}
    emit(name,irq)
}
END {printf "],\"irq_omitted\":%d,\"irq_cpu_count\":%d}\n",omitted,cores}
