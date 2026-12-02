# Read-only tc -s qdisc summary; never report raw configuration or addresses.
function canonical(v){if(v!~/^[0-9]+$/)return "";sub(/^0+/,"",v);if(v=="")v="0";return length(v)<20||(length(v)==20&&("x" v)<="x18446744073709551615")?v:""}
function counter(v){v=canonical(v);return v==""?"null":"\"" v "\""}
function clean(v){sub(/^[ (]+/,"",v);sub(/[,)]$/,"",v);return canonical(v)}
# tc's default rate output is SI bits/s. Never treat capacity estimate as a configured rate.
function rate(v,    n,u) {
    if(v !~ /^[0-9]+([.][0-9]+)?(bit|Kbit|Mbit|Gbit|Tbit)$/)return "null"
    n=v+0;u=v;sub(/^[0-9.]+/,"",u)
    if(u=="Kbit")n*=1000;else if(u=="Mbit")n*=1000000;else if(u=="Gbit")n*=1000000000;else if(u=="Tbit")n*=1000000000000
    return n>=0&&n<=9007199254740991?sprintf("%.0f",n):"null"
}
function delay(v,    n,u) {
    if(v !~ /^[0-9]+([.][0-9]+)?(us|ms|s)$/)return -1
    n=v+0;u=v;sub(/^[0-9.]+/,"",u)
    return u=="us"?n/1000:u=="s"?n*1000:n
}
function maxdelay(    i,v,m) {
    if(NF<2||NF>9)return "null"
    m=-1
    for(i=2;i<=NF;i++){v=delay($i);if(v<0)return "null";if(v>m)m=v}
    return sprintf("%.3f",m)
}
function flush(    key) {
 if(kind==""||dev==""||sent=="")return
 if(rounded_backlog&&backlog_bytes==""&&backlog_packets!=""){
    key=kind SUBSEP dev SUBSEP handle SUBSEP attachment SUBSEP sent SUBSEP packets SUBSEP backlog_packets
    if((key in exact_backlog)&&!duplicate_backlog[key])backlog_bytes=exact_backlog[key]
 }
 printf "%s{\"kind\":\"%s\",\"interface\":\"%s\",\"handle\":\"%s\",\"attachment\":\"%s\",\"bytes\":\"%s\",\"packets\":\"%s\",\"drops\":%s,\"overlimits\":%s,\"requeues\":%s,\"backlog_bytes\":%s,\"backlog_packets\":%s,\"ecn_marks\":%s,\"bandwidth_bps\":%s,\"rate_mode\":\"%s\",\"capacity_estimate_bps\":%s,\"max_tin_avg_delay_ms\":%s,\"max_tin_peak_delay_ms\":%s}",(out++?",":""),kind,dev,handle,attachment,sent,packets,counter(drops),counter(overlimits),counter(requeues),counter(backlog_bytes),counter(backlog_packets),counter(ecn_marks),bandwidth,mode,capacity,avgdelay,peakdelay
}
BEGIN {
 if(backlog_path!=""){
    while((getline line < backlog_path)>0){
        if(split(line,a," ")!=8||a[8]!~/^[0-9]+$/||length(a[8])>10||a[8]+0>4294967295)continue
        key=a[1] SUBSEP a[2] SUBSEP a[3] SUBSEP a[4] SUBSEP a[5] SUBSEP a[6] SUBSEP a[7]
        if(key in exact_backlog)duplicate_backlog[key]=1
        exact_backlog[key]=a[8]
    }
    close(backlog_path)
 }
 printf "["
}
$1=="qdisc" {
 flush();kind=dev=handle=sent=backlog_bytes=backlog_packets=ecn_marks=""
 rounded_backlog=0;bandwidth=capacity=avgdelay=peakdelay="null";mode="unknown";attachment="unknown"
 if(out>=12)exit
 if($2!="cake"&&$2!="fq_codel")next
 if($3!~/^[0-9a-fA-F]+:$/||length($3)>9)next
 for(i=4;i<NF;i++)if($i=="dev"&&$(i+1)~/^[a-zA-Z0-9_.:-]+$/&&length($(i+1))<=32&&$(i+1)!="."&&$(i+1)!="..")dev=$(i+1)
 kind=$2;handle=$3
 for(i=4;i<=NF;i++){
    if($i=="dev"){i++;continue}
    if($i=="root"||$i=="parent"){attachment=$i;break}
 }
 if(kind=="cake"){
    for(i=4;i<=NF;i++){
        if($i=="bandwidth"&&i<NF){bandwidth=rate($(i+1));if(bandwidth!="null")mode="limited"}
        if($i=="unlimited"){mode="unlimited";bandwidth="null"}
        if($i=="autorate-ingress")auto=1
    }
    if(auto)mode="kernel_autorate_ingress"
 }
 auto=0
}
$1=="Sent" && kind!="" {
 sent=canonical($2);packets=canonical($4);drops=overlimits=requeues=""
 if(sent==""||packets==""||$3!="bytes"||$5!="pkt"){sent="";next}
 for(i=5;i<NF;i++){
  k=$i;gsub(/[^a-z]/,"",k);v=clean($(i+1))
  if(v=="")continue
  if(k=="dropped")drops=v
  if(k=="overlimits")overlimits=v
  if(k=="requeues")requeues=v
 }
}
($1=="backlog"||$1=="rate") && kind!="" {
    for(i=1;i+2<=NF;i++)if($i=="backlog"){
        if($(i+2)~/^[0-9]+p$/){
            backlog_bytes="";rounded_backlog=($(i+1)~/^[0-9]+([.][0-9]+)?[KMGTP]b$/)
            if($(i+1)~/^[0-9]+b$/){backlog_bytes=$(i+1);sub(/b$/,"",backlog_bytes)}
            backlog_packets=$(i+2);sub(/p$/,"",backlog_packets)
        }
        break
    }
}
kind=="cake" && $1=="capacity" && $2=="estimate:" {capacity=rate($3)}
kind=="cake" && $1=="av_delay" {avgdelay=maxdelay()}
kind=="cake" && $1=="pk_delay" {peakdelay=maxdelay()}
kind=="fq_codel" {
    for(i=1;i<NF;i++)if($i=="ecn_mark")ecn_marks=clean($(i+1))
}
END {if(out<12)flush();print "]"}
