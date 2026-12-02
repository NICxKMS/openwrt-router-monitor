# BusyBox and iputils ping summaries. Never infer loss from a missing summary.
function decimal(v){return v~/^[0-9]+([.][0-9]+)?$/ && length(v)<=20}
/^[0-9]+ packets transmitted,/ {
    if(summary++)bad=1
    tx=$1;rx=$4
    if(tx!~/^[0-9]+$/||rx!~/^[0-9]+$/||tx<1||tx>2||rx>tx||$2!="packets"||$3!="transmitted,"||($5!="received,"&& !($5=="packets"&&$6=="received,")))bad=1
}
/^(round-trip|rtt) min\/avg\/max/ {
    if(timing++)bad_time=1
    split($0,p," = ")
    n=split(p[2],a,"/")
    sub(/ ms$/,"",a[n])
    if((n!=3&&n!=4)||!decimal(a[1])||!decimal(a[2])||!decimal(a[3])||a[1]+0>a[2]+0||a[2]+0>a[3]+0)bad_time=1
    else{avg=a[2]+0;spread=a[3]-a[1]}
}
END{
    if(summary!=1||bad){print "unknown - - - - -";exit}
    printf "%s %d %d %.3f ",(rx>0?"reachable":"unreachable"),tx,rx,(tx-rx)*100/tx
    if(rx>0&&timing==1&&!bad_time){printf "%.3f ",avg;if(rx>=2)printf "%.3f\n",spread;else print "-"}
    else print "- -"
}
