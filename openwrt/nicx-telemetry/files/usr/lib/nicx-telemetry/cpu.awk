# /proc/stat user and nice already include guest time. Read one coherent interval.
# The JIDU target has four cores. Bound diagnostic arrays on larger hosts.
BEGIN {
    split("user nice system idle iowait irq softirq steal guest guest_nice", mode, " ")
    while ((getline line < state) > 0) {
        count = split(line, previous, " ")
        if (previous[1] == "uptime" && count == 2 && previous[2] ~ /^[0-9]+(\.[0-9]+)?$/) {
            previous_uptime = previous[2]+0; have_uptime=1; continue
        }
        if (count != 11 || previous[1] !~ /^cpu([0-9]+)?$/) continue
        ok=1
        for (i=2;i<=11;i++) if(previous[i]!~/^[0-9]+$/)ok=0
        if(!ok)continue
        old_cpu[previous[1]]=1
        for (i=1;i<=10;i++) last[previous[1],i]=previous[i+1]+0
    }
    close(state)
}
/^cpu([0-9]+)?[[:space:]]/ && ++cpu_rows<=65 {
    if (NF<11 || ($1 in seen)) { invalid_topology=1;next }
    for (i=2;i<=11;i++) if ($i !~ /^[0-9]+$/) { invalid_topology=1;next }
    seen[$1]=1
    if (!($1 in old_cpu)) invalid_topology=1
    total=0
    valid=($1 in old_cpu)
    if (uptime!="" && (!have_uptime || uptime+0<=previous_uptime)) valid=0
    nextstate=nextstate $1
    for (i=1;i<=10;i++) {
        delta[i]=$(i+1)-last[$1,i]
        # Linux iowait can decrease; do not clamp it and invent valid utilization.
        if(delta[i]<0)valid=0
        if(i<=8)total+=delta[i]
        nextstate=nextstate sprintf(" %.0f",$(i+1))
    }
    nextstate=nextstate "\n"
    delta[1]-=delta[9];delta[2]-=delta[10]
    value="null"
    if(valid && total>0 && delta[1]>=0 && delta[2]>=0) {
        value=sprintf("%.3f",100*(total-delta[4]-delta[5])/total)
        modes=""
        for(i=1;i<=10;i++) {
            percent=sprintf("%.2f",100*delta[i]/total)
            sub(/0+$/,"",percent);sub(/\.$/,"",percent)
            modes=modes (i==1?"":",") ($1=="cpu"?"\"" mode[i] "\":":"") percent
        }
        if($1=="cpu")aggregate_modes=modes
        else if(cpu_rows<=17) {
            core_modes=core_modes mode_sep "\"" $1 "\":[" modes "]"
            mode_sep=","
        }
    }
    if($1=="cpu")aggregate=value
    else if(cpu_rows<=17) {
        cores=cores core_sep "\"" $1 "\":" value
        core_sep=","
    }
}
/^(ctxt|intr|softirq|procs_running|procs_blocked|processes) / && $2~/^[0-9]+$/ {
    scheduler=scheduler scheduler_sep "\"" $1 "\":\"" $2 "\""
    scheduler_sep=","
}
END {
    for(k in old_cpu)if(!(k in seen))invalid_topology=1
    if(cpu_rows>65)invalid_topology=1
    if(invalid_topology){aggregate="null";aggregate_modes=""}
    elapsed=(uptime!=""&&have_uptime&&uptime+0>previous_uptime)?sprintf("%.3f",uptime-previous_uptime):"null"
    printf "{\"cpu_pct\":%s,\"cores\":{%s},\"modes\":{%s},\"core_modes\":{%s},\"scheduler\":{%s},\"window_s\":%s,\"observed_cores\":%d,\"core_limit\":16}\n",aggregate==""?"null":aggregate,cores,aggregate_modes,core_modes,scheduler,elapsed,(cpu_rows>0?cpu_rows-1:0)
    if(uptime!="")printf "uptime %.3f\n",uptime > state
    printf "%s",nextstate > state
    close(state)
}
