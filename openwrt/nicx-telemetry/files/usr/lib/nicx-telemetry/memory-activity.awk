# Cheap bounded observations: VM counters, PSI totals, slab gauges and zram.
# No sysctl writes, counter resets, or expensive allocator walks.
function uint(s){return s~/^(0|[1-9][0-9]*)$/ && length(s)<=16 && s+0<=9007199254740991}
function decimal(s){return s~/^[0-9]+(\.[0-9]+)?$/ && s+0<=100}
function raw(k){return k in current?current[k]:"null"}
function diff(k, gauge,    d){
    if(window=="null"||!(k in current)||!(k in old))return "null"
    d=current[k]-old[k]
    if(!gauge&&d<0)return "null"
    return sprintf("%.0f",d)
}
function capture(k,v){
    if(uint(v)){current[k]=v;return 1}
    return 0
}
function read_vm(    line,a,n,k){
    while((getline line < (proc "/vmstat"))>0 && n++<2048){
        split(line,a," ");k=a[1]
        if(k~/^(pgmajfault|pgfault|pswpin|pswpout|oom_kill|pgscan_kswapd|pgsteal_kswapd|pgscan_direct|pgsteal_direct|pgscan_proactive|pgsteal_proactive|compact_stall|compact_fail|compact_success|workingset_refault_anon|workingset_refault_file|allocstall_(dma|dma32|normal|movable|highmem|device))$/)
            capture("vm:" k,a[2])
    }
    close(proc "/vmstat")
}
function read_slab(    line,a,n,k){
    while((getline line < (proc "/meminfo"))>0 && n++<128){
        split(line,a," ");k=a[1];sub(/:$/,"",k)
        if(k~/^(Slab|SReclaimable|SUnreclaim|SwapTotal|SwapFree)$/&&a[3]=="kB")capture("mem:" k,a[2])
    }
    close(proc "/meminfo")
}
function read_psi(resource,    path,line,a,i,k,pair,scope,key,sep,n,total,delta,pct){
    path=proc "/pressure/" resource
    while((getline line < path)>0 && n++<4){
        split(line,a," ");scope=a[1]
        # System-wide CPU full is undefined by Linux; never present its zero as evidence.
        if(scope!="some"&&(scope!="full"||resource=="cpu"))continue
        key=resource ":" scope
        if(key in psi_seen)continue
        delete fields
        for(i=2;i<=5;i++){
            split(a[i],pair,"=");k=pair[1]
            if(k~/^avg(10|60|300)$/&&decimal(pair[2]))fields[k]=pair[2]+0
            else if(k=="total"&&capture("psi:" key,pair[2]))fields[k]=pair[2]
        }
        if(!("total" in fields))continue
        psi_seen[key]=1
        delta=diff("psi:" key,0);pct="null"
        if(delta!="null"&&delta+0<=window*1000000)pct=sprintf("%.4f",100*delta/(window*1000000))
        printf "%s{\"resource\":\"%s\",\"scope\":\"%s\",\"avg10\":%s,\"avg60\":%s,\"avg300\":%s,\"total_usec\":%s,\"delta_usec\":%s,\"interval_pct\":%s}",psi_sep,resource,scope,("avg10" in fields?fields["avg10"]:"null"),("avg60" in fields?fields["avg60"]:"null"),("avg300" in fields?fields["avg300"]:"null"),fields["total"],delta,pct
        psi_sep=","
    }
    close(path)
}
function read_zram(path,    line,a,b,n,k,name,ratio,eff,sep){
    if((getline line < path)!=1){close(path);return}
    close(path)
    n=split(line,a,/ +/);if(a[1]==""){for(k=1;k<n;k++)a[k]=a[k+1];n--}
    if(n<5||!uint(a[1])||!uint(a[2])||!uint(a[3]))return
    name=path;sub(/\/mm_stat$/,"",name);sub(/^.*\//,"",name)
    if(name!~/^zram[0-9]+$/)return
    ratio=a[2]+0>0?sprintf("%.3f",a[1]/a[2]):"null"
    eff=a[3]+0>0?sprintf("%.3f",a[1]/a[3]):"null"
    printf "%s{\"name\":\"%s\",\"original_bytes\":%s,\"compressed_bytes\":%s,\"allocated_bytes\":%s,\"limit_bytes\":%s,\"peak_bytes\":%s,\"same_pages\":%s,\"pages_compacted\":%s,\"huge_pages\":%s,\"huge_pages_since\":%s,\"compression_ratio\":%s,\"effective_ratio\":%s",zsep,name,a[1],a[2],a[3],(uint(a[4])?a[4]:"null"),(uint(a[5])?a[5]:"null"),(uint(a[6])?a[6]:"null"),(uint(a[7])?a[7]:"null"),(uint(a[8])?a[8]:"null"),(uint(a[9])?a[9]:"null"),ratio,eff
    sub(/mm_stat$/,"io_stat",path)
    if((getline line < path)==1){
        n=split(line,b,/ +/);if(b[1]==""){for(k=1;k<n;k++)b[k]=b[k+1];n--}
        if(n>=4)printf ",\"failed_reads\":%s,\"failed_writes\":%s,\"invalid_io\":%s,\"notify_free\":%s",(uint(b[1])?b[1]:"null"),(uint(b[2])?b[2]:"null"),(uint(b[3])?b[3]:"null"),(uint(b[4])?b[4]:"null")
    }
    close(path);printf "}";zsep=","
}
BEGIN{
    if(uptime!~/^[0-9]+(\.[0-9]+)?$/)exit 2
    while((getline line < state)>0){
        split(line,a," ")
        if(a[1]=="uptime"&&a[2]~/^[0-9]+(\.[0-9]+)?$/){prior=a[2]+0;have_prior=1}
        else if(uint(a[2]))old[a[1]]=a[2]+0
    }
    close(state)
    window=have_prior&&uptime+0>prior?sprintf("%.3f",uptime-prior):"null"
    read_vm();read_slab()
    printf "{\"memory_activity\":{\"uptime_s\":%s,\"window_s\":%s,\"vm\":[",uptime,window
    for(k in current)if(k~/^vm:/){
        name=substr(k,4);delta=diff(k,0)
        rate=delta!="null"?sprintf("%.3f",delta/window):"null"
        printf "%s{\"name\":\"%s\",\"total\":%s,\"delta\":%s,\"per_s\":%s}",sep,name,current[k],delta,rate
        sep=","
    }
    printf "],\"slab\":{\"total_kb\":%s,\"reclaimable_kb\":%s,\"unreclaimable_kb\":%s,\"reclaimable_delta_kb\":%s,\"unreclaimable_delta_kb\":%s},\"swap\":{\"total_kb\":%s,\"free_kb\":%s},\"psi\":[",raw("mem:Slab"),raw("mem:SReclaimable"),raw("mem:SUnreclaim"),diff("mem:SReclaimable",1),diff("mem:SUnreclaim",1),raw("mem:SwapTotal"),raw("mem:SwapFree")
    read_psi("cpu");read_psi("memory");read_psi("io")
    printf "],\"zram\":["
    for(i=1;i<ARGC&&i<=4;i++)read_zram(ARGV[i])
    printf "]}}\n"
    printf "uptime %s\n",uptime > (state ".new")
    for(k in current)printf "%s %s\n",k,current[k] > (state ".new")
    close(state ".new")
    exit
}
