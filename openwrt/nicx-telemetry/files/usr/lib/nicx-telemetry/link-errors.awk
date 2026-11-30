# Linux /proc/net/dev: grouped standard netdev counters, not raw MAC MIB.
function uint(v){return v~/^[0-9]+$/&&length(v)<=20&&(length(v)<20||("x" v)<="x18446744073709551615")}
NR==1{if($0!~/Inter-.*Receive.*Transmit/)bad=1;next}
NR==2{if($0!~/face.*bytes.*packets.*errs.*drop.*fifo.*frame.*compressed.*multicast.*bytes.*packets.*errs.*drop.*fifo.*colls.*carrier.*compressed/)bad=1;next}
{
    line=$0;sub(/^[ \t]+/,"",line)
    # Last colon is the separator, including interface names with colons.
    if(!match(line,/:[ \t]+/)){bad=1;next}
    name=substr(line,1,RSTART-1)
    if(name!~/^[a-zA-Z0-9_.:-]+$/||length(name)>15||name=="."||name==".."||seen[name]++){bad=1;next}
    if(name=="lo")next
    line=substr(line,RSTART+RLENGTH);sub(/[ \t]+$/,"",line)
    n=split(line,a,/[ \t]+/);if(n!=16){bad=1;next}
    for(i=1;i<=16;i++)if(!uint(a[i])){bad=1;next}
    print name,a[3],a[4],a[5],a[11],a[12],a[13],a[14],a[15]
}
END{if(bad||NR<2)exit 1}
