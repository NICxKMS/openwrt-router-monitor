# wg show INTERFACE latest-handshakes: public key and epoch. Never emit key.
NF!=2 || $1!~/^[A-Za-z0-9+\/]+=$/ || length($1)!=44 || seen[$1]++ || $2!~/^[0-9]+$/ || length($2)>12 {bad=1;next}
{
    peers++
    if($2+0==0)never++
    else{
        ever++
        if($2+0>latest)latest=$2+0
        if(now>0&&$2+0>now)future=1
        if(now>0&&$2+0<=now&&now-$2<=180)recent++
    }
}
END{
    if(bad||peers>256)exit 1
    printf "%d %d %d ",peers,ever,never
    if(now>0&&!future){printf "%d ",recent+0;if(ever)printf "%.0f\n",now-latest;else print "-"}
    else print "- -"
}
