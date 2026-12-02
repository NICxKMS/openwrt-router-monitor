# Input: one in-use channel survey; previous state is a bounded per-interface list.
# Never derive a current utilization from lifetime ratios.
function uint(v) { return v ~ /^[0-9]+$/ && length(v)<=15 }
$1=="frequency" { f=$2; nf++ }
$1=="active_ms" { a=$2; na++ }
$1=="busy_ms" { b=$2; nb++ }
END {
    if(nf!=1 || na!=1 || nb!=1 || !uint(f) || !uint(a) || !uint(b) ||
       !uint(idx) || idx+0<=0 || now !~ /^[0-9]+([.][0-9]+)?$/ || b+0>a+0) exit
    while ((getline line < state)>0) {
        split(line,v," ")
        if(v[1]==iface && v[2]==idx && v[3]==f && uint(v[4]) && uint(v[5]) &&
           v[6] ~ /^[0-9]+([.][0-9]+)?$/) {
            dt=now-v[6]; da=a-v[4]; db=b-v[5]
            if(dt>0 && dt<=1800 && da>0 && db>=0 && db<=da)
                printf "%.2f %.2f\n",dt,100*db/da
            break
        }
    }
    close(state)
    printf "%s %s %s %s %s %s\n",iface,idx,f,a,b,now >> nextstate
    close(nextstate)
}
