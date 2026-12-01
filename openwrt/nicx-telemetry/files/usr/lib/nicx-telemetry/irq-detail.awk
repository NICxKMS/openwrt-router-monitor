# Allowlisted Qualcomm/network IRQ actions; explicit CPU identity, no PCI addresses.
function valid(v){return v~/^[0-9]+$/ && length(v)<=15}
# Budget includes pessimistic JSONB spacing and fixed envelope headroom.
function emit(name,irq,    j,v,k,oldv,row,copy,cost) {
    row=sprintf("{\"irq\":%s,\"action\":\"%s\",\"counts\":[",irq,name)
    for(j=1;j<=cores;j++)row=row sprintf("%s\"%s\"",(j>1?",":""),counts[j])
    row=row "],\"delta\":["
    for(j=1;j<=cores;j++){
        k=irq ":" name ":cpu" ids[j];v=counts[j]+0;oldv=(k in old)?old[k]:-1
        row=row sprintf("%s%s",(j>1?",":""),(dt>0&&dt<=7200&&oldv>=0&&v>=oldv)?sprintf("%.0f",v-oldv):"null")
    }
    row=row "]}";copy=row
    cost=length(row)+gsub(/[:,]/,"",copy)+2
    if(bytes+cost>7800){omitted++;return}
    bytes+=cost
    printf "%s%s",(out++?",":""),row
    for(j=1;j<=cores;j++)print irq ":" name ":cpu" ids[j],counts[j] > (state ".new")
}
BEGIN {
    while((getline line < state)>0){
        split(line,a," ")
        if(a[1]=="time")previous=a[2]+0
        else if(valid(a[2]))old[a[1]]=a[2]+0
    }
    close(state);dt=(previous>0?now-previous:0)
    print "time",now > (state ".new")
    printf "{\"irq_rows\":["
}
NR==1 {
    actual=NF
    if(actual<1 || actual>64){actual=0;next}
    for(j=1;j<=actual;j++){
        if($j!~/^CPU[0-9]+$/ || length($j)>7 || substr($j,4)+0>4095 || seen[substr($j,4)+0]++){actual=0;next}
        ids[j]=substr($j,4)+0
    }
    cores=actual>8?8:actual;next
}
$1~/^[0-9]+:$/ && actual>=1 && actual<=64 {
    name=$NF
    if(name!~/^(DP_EXT_IRQ[-_0-9]*|ce[0-9]+|ath11k[-_a-zA-Z0-9]*|ppe[-_a-zA-Z0-9]*|edma[-_a-zA-Z0-9]*)$/)next
    if(length(name)>128){invalid++;next}
    if(out>=24){omitted++;next}
    irq=$1;sub(/:$/,"",irq)
    if(length(irq)>9 || NF<actual+2){invalid++;next}
    for(j=1;j<=cores;j++){if(!valid($(j+1))){invalid++;next};counts[j]=$(j+1)}
    emit(name,irq)
}
END {
    printf "],\"irq_omitted\":%d,\"irq_invalid\":%d,\"irq_cpu_count\":%d,\"irq_window_s\":%s,\"irq_cpu_ids\":[",omitted,invalid,cores,(dt>0&&dt<=7200)?sprintf("%.2f",dt):"null"
    for(j=1;j<=cores;j++)printf "%s%d",(j>1?",":""),ids[j]
    printf "]}\n";close(state ".new")
}
