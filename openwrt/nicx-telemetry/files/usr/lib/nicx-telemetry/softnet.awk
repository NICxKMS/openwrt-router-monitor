# Linux 6.18.65 softnet_seq_show: explicit CPU ID is column 13.
# Use exact u32 arithmetic, never infer CPU ID from line number.
function hex(s,    i,n,d) {
    if(s !~ /^[0-9a-fA-F]+$/ || length(s)>8) return -1
    s=tolower(s);n=0
    for(i=1;i<=length(s);i++){d=index("0123456789abcdef",substr(s,i,1))-1;n=n*16+d}
    return n
}
function decimal(v) { return v ~ /^[0-9]+$/ && length(v)<=10 && v+0<=4294967295 }
function delta(k,v,    p) {
    if(!(k in old) || dt<=0 || dt>1800) return "null"
    p=old[k]
    if(v>=p) return sprintf("%.0f",v-p)
    # Near-boundary decrease is a probable wrap; other decreases are unknown.
    if(p>=4026531840 && v<=268435455) return sprintf("%.0f",4294967296-p+v)
    return "null"
}
BEGIN {
    n=0
    while((getline line < state)>0) {
        split(line,a," ")
        if(a[1]=="time") prev=a[2]+0
        else if(a[2] ~ /^[0-9]+$/) old[a[1]]=a[2]+0
    }
    close(state)
    dt=(prev>0?now-prev:0)
    print "time",now > (state ".new")
    printf "{\"softnet\":{\"uptime_s\":%s,\"window_s\":%s,\"cores\":[",now,(dt>0&&dt<=1800)?sprintf("%.2f",dt):"null"
}
FILENAME==softirq_path {
    if($1 ~ /^CPU[0-9]+$/) {
        if(NF>64) next
        cols=NF;header_ok=1
        for(j=1;j<=cols;j++){
            if($j !~ /^CPU[0-9]+$/){header_ok=0;break}
            ids[j]=substr($j,4)+0
        }
        next
    }
    if(header_ok && ($1=="NET_RX:" || $1=="NET_TX:") && NF==cols+1) {
        kind=substr($1,1,length($1)-1)
        for(j=1;j<=cols;j++){
            if(!decimal($(j+1))) continue
            id=ids[j];key=id ":" kind
            if(id in seen && id in reported){
                irqdelta[key]=delta(key,$(j+1)+0)
                printf "%s %.0f\n",key,$(j+1) > (state ".new")
            }
        }
    }
    next
}

{
    if(NF!=15){invalid++;next}
    for(i=1;i<=15;i++){v[i]=hex($i);if(v[i]<0){invalid++;next}}
    cpu=v[13]
    if(cpu>4095 || seen[cpu]++){invalid++;next}
    if(n>=16){omitted++;next}
    reported[cpu]=1;order[n]=cpu
    printf "%s{\"cpu\":%d",n++?",":"",cpu
    names[1]="processed";names[2]="dropped";names[3]="time_squeeze";names[10]="received_rps";names[11]="flow_limit"
    for(i=1;i<=11;i++)if(i in names){
        k=cpu ":" names[i]
        if(i==11&&flow_limit_supported!="y"){
            printf ",\"flow_limit_delta\":null"
            continue
        }
        printf ",\"%s_delta\":%s",names[i],delta(k,v[i])
        printf "%s %.0f\n",k,v[i] > (state ".new")
    }
    printf ",\"backlog\":%.0f,\"input_queue\":%.0f,\"process_queue\":%.0f}",v[12],v[14],v[15]
}
END {
    printf "],\"invalid_rows\":%d,\"omitted_rows\":%d,\"softirq\":[",invalid,omitted
    out=0
    for(i=0;i<n;i++){
        id=order[i];rx=id ":NET_RX";tx=id ":NET_TX"
        if(!(rx in irqdelta) && !(tx in irqdelta))continue
        printf "%s{\"cpu\":%d,\"rx_delta\":%s,\"tx_delta\":%s}",out++?",":"",id,(rx in irqdelta)?irqdelta[rx]:"null",(tx in irqdelta)?irqdelta[tx]:"null"
    }
    printf "]}}\n";close(state ".new")
}
