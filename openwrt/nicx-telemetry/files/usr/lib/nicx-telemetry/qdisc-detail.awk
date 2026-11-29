# Read-only tc -s qdisc summary; never report raw configuration or addresses.
function counter(v){return v==""?"null":"\"" v "\""}
function flush() {
 if(kind==""||dev==""||sent=="")return
 printf "%s{\"kind\":\"%s\",\"interface\":\"%s\",\"handle\":\"%s\",\"bytes\":\"%s\",\"packets\":\"%s\",\"drops\":%s,\"overlimits\":%s,\"requeues\":%s}",out++?",":"",kind,dev,handle,sent,packets,counter(drops),counter(overlimits),counter(requeues)
}
BEGIN {printf "["}
$1=="qdisc" {
 flush();kind=dev=handle=sent=""
 if(out>=12)exit
 if($2!="cake"&&$2!="fq_codel")next
 if($3!~/^[0-9a-fA-F]+:$/)next
 for(i=4;i<NF;i++)if($i=="dev"&&$(i+1)~/^[a-zA-Z0-9_.:-]+$/&&length($(i+1))<=32)dev=$(i+1)
 kind=$2;handle=$3
}
$1=="Sent" && kind!="" && $2~/^[0-9]+$/ && $4~/^[0-9]+$/ {
 sent=$2;packets=$4;drops=overlimits=requeues=""
 for(i=5;i<NF;i++){
  k=$i;gsub(/[^a-z]/,"",k);v=$(i+1);gsub(/[^0-9]/,"",v)
  if(v=="")continue
  if(k=="dropped")drops=v
  if(k=="overlimits")overlimits=v
  if(k=="requeues")requeues=v
 }
}
END {if(out<12)flush();print "]"}
