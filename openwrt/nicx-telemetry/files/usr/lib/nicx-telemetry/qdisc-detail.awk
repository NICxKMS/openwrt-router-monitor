# Read-only tc -s qdisc summary; never report raw configuration or addresses.
function counter(v){return v==""?"null":"\"" v "\""}
function clean(v){sub(/^[ (]+/,"",v);sub(/[,)]$/,"",v);return v~/^[0-9]+$/?v:""}
function flush() {
 if(kind==""||dev==""||sent=="")return
 printf "%s{\"kind\":\"%s\",\"interface\":\"%s\",\"handle\":\"%s\",\"bytes\":\"%s\",\"packets\":\"%s\",\"drops\":%s,\"overlimits\":%s,\"requeues\":%s,\"backlog_bytes\":%s,\"backlog_packets\":%s,\"ecn_marks\":%s}",(out++?",":""),kind,dev,handle,sent,packets,counter(drops),counter(overlimits),counter(requeues),counter(backlog_bytes),counter(backlog_packets),counter(ecn_marks)
}
BEGIN {printf "["}
$1=="qdisc" {
 flush();kind=dev=handle=sent=backlog_bytes=backlog_packets=ecn_marks=""
 if(out>=12)exit
 if($2!="cake"&&$2!="fq_codel")next
 if($3!~/^[0-9a-fA-F]+:$/)next
 for(i=4;i<NF;i++)if($i=="dev"&&$(i+1)~/^[a-zA-Z0-9_.:-]+$/&&length($(i+1))<=32)dev=$(i+1)
 kind=$2;handle=$3
}
$1=="Sent" && kind!="" && $2~/^[0-9]+$/ && $4~/^[0-9]+$/ {
 sent=$2;packets=$4;drops=overlimits=requeues=""
 for(i=5;i<NF;i++){
  k=$i;gsub(/[^a-z]/,"",k);v=clean($(i+1))
  if(v=="")continue
  if(k=="dropped")drops=v
  if(k=="overlimits")overlimits=v
  if(k=="requeues")requeues=v
 }
}
$1=="backlog" && kind!="" {
    if($2~/^[0-9]+b$/){backlog_bytes=$2;sub(/b$/,"",backlog_bytes)}
    if($3~/^[0-9]+p$/){backlog_packets=$3;sub(/p$/,"",backlog_packets)}
}
kind=="fq_codel" {
    for(i=1;i<NF;i++)if($i=="ecn_mark")ecn_marks=clean($(i+1))
}
END {if(out<12)flush();print "]"}
