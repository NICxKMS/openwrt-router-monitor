# iproute2 7.3.0 tc/q_cake.c text output. Keep bounded, separate from fast shaper samples.
function canonical(v){if(v!~/^[0-9]+$/)return "";sub(/^0+/,"",v);if(v=="")v="0";return length(v)<20||(length(v)==20&&("x" v)<="x18446744073709551615")?v:""}
function decimal(v){v=canonical(v);return v==""?"null":"\"" v "\""}
function delay(v, n,u){
    if(v!~/^[0-9]+([.][0-9]+)?([eE][+-]?[0-9][0-9]?[0-9]?)?(us|ms|s)$/)return "null"
    n=v+0;u=v;sub(/^[0-9]+([.][0-9]+)?([eE][+-]?[0-9][0-9]?[0-9]?)?/,"",u)
    if(n<0 || n>1e12)return "null"
    return sprintf("%.3f",u=="us"?n/1000:u=="s"?n*1000:n)
}
function flush( i,j,k){
    if(!n||!dev||!handle)return
    total++
    if(out>=4)return
    printf "%s{\"interface\":\"%s\",\"handle\":\"%s\",\"tins\":[",(out++?",":""),dev,handle
    for(i=1;i<=n;i++){
        printf "%s{\"name\":\"%s\"",(i>1?",":""),names[i]
        for(j=1;j<=6;j++){k=fields[j];if((k,i) in values)printf ",\"%s\":%s",keys[j],values[k,i]}
        printf "}"
    }
    printf "]}"
}
BEGIN{
    fields[1]="pkts";keys[1]="packets";fields[2]="bytes";keys[2]="bytes"
    fields[3]="drops";keys[3]="drops";fields[4]="marks";keys[4]="ecn_marks"
    fields[5]="av_delay";keys[5]="avg_delay_ms";fields[6]="pk_delay";keys[6]="peak_delay_ms"
    printf "{\"queues\":["
}
$1=="qdisc" {
    flush();n=0;dev=handle="";delete names;delete values;delete seen
    if($2!="cake"||$3!~/^[0-9a-fA-F]+:$/||length($3)>9)next
    handle=$3
    for(i=4;i<NF;i++)if($i=="dev"&&$(i+1)~/^[a-zA-Z0-9_.:-]+$/&&length($(i+1))<=15&&$(i+1)!="."&&$(i+1)!="..")dev=$(i+1)
    next
}
dev!="" && $1=="Bulk" && $2=="Best" && $3=="Effort" {
    if(NF==4&&$4=="Voice"){n=3;names[1]="Bulk";names[2]="Best Effort";names[3]="Voice"}
    else if(NF==5&&$4=="Video"&&$5=="Voice"){n=4;names[1]="Bulk";names[2]="Best Effort";names[3]="Video";names[4]="Voice"}
    next
}
dev!="" && $1=="Tin" {
    if(NF%2||NF>16)next
    for(i=1;i<=NF;i+=2)if($i!="Tin"||$(i+1)!~/^[0-7]$/||$(i+1)+0!=(i-1)/2)next
    n=NF/2;for(i=1;i<=n;i++)names[i]="Tin " (i-1)
    next
}
n>0 && $1~/^(pkts|bytes|drops|marks|av_delay|pk_delay)$/ {
    k=$1
    if(seen[k]++||NF!=n+1){for(i=1;i<=n;i++)values[k,i]="null";next}
    for(i=1;i<=n;i++)values[k,i]=(k~/delay$/)?delay($(i+1)):decimal($(i+1))
}
END{flush();printf "],\"queue_count\":%d,\"reported_count\":%d}\n",total,out}
