# Bounded native procd parent accounting. Input: existing PID/service map.
# No controller writes, no raw cgroup paths exported. Test roots are local fixtures.
function safe(s){return s~/^[A-Za-z0-9_.:+@-]+$/ && s!="." && s!=".." && length(s)<=80}
function integer(s){return s~/^(0|[1-9][0-9]*)$/ && length(s)<=16 && s+0<=9007199254740991}
function value(path,    line){if((getline line < path)!=1)line="?";close(path);return line}
function number(path,    s){s=value(path);return integer(s)?s:"null"}
function identity(path,    cmd,s){
    # Paths contain only validated service names and a fixed/validated local root.
    cmd="stat -c '%d:%i' -- '" path "' 2>/dev/null"
    if((cmd|getline s)!=1)s=""
    close(cmd);return s~/^[0-9]+:[0-9]+$/?s:""
}
function task_start(pid,    s,a){
    s=value(proc "/" pid "/stat");if(!sub(/^.*\) /,"",s))return ""
    split(s,a," ");return integer(a[20])?a[20]:""
}
function membership(pid,name,    line,a,p,n,found,start){
    start=task_start(pid);if(start=="")return ""
    p=proc "/" pid "/cgroup"
    while((getline line < p)>0){
        if(line !~ /^0::\/services\//)continue
        n=split(substr(line,4),a,"/")
        if(n==4&&a[2]=="services"&&a[3]==name&&safe(a[4]))found=a[4]
    }
    close(p)
    return start==task_start(pid)?found:""
}
function clock(    a,s){s=value(proc "/uptime");split(s,a," ");return a[1]~/^[0-9]+(\.[0-9]+)?$/?a[1]:""}
function online(    p,line,s,a){p=proc "/stat";while((getline line < p)>0)if(line~/^cpu[0-9]+ /){split(line,a," ");s=s a[1] ":"};close(p);return s}
function counters(path,    line,a,k,n){
    n=0
    while((getline line < path)>0 && n++<128){
        split(line,a," ");k=a[1]
        if(integer(a[2])&&k~/^(usage_usec|user_usec|system_usec|anon|file|kernel|slab|oom|oom_kill|high|max)$/)v[k]=a[2]
    }
    close(path)
}
function get(k){return k in v?v[k]:"null"}
function delta(name,k,    n){n=get(k);return n!="null"&&((name,k) in old)&&n+0>=old[name,k]?n-old[name,k]:"null"}
function register(pid,name,instance){
    discovered[name]=1
    if(instance=="")instance=membership(pid,name)
    if(instance==""){unverified[name]++;return 0}
    if(!((name,instance) in seen)){
        seen[name,instance]=1;leaves[name]++
        if(number(root "/services/" name "/" instance "/memory.current")!="null")leaf_readable[name]++
    }
    return 1
}
function emit(name,    path,id,end,t,elapsed,usage,user,sysuse,pct,whole,memory,peak,swap,memstate,anon,file,kernel,slab,oom,oomkill,k,subtree,row){
    path=root "/services/" name
    id=identity(path);if(id=="")return
    t=clock();delete v
    counters(path "/cpu.stat")
    usage=get("usage_usec");user=get("user_usec");sysuse=get("system_usec")
    elapsed="null";pct="null";whole="null"
    if(t!=""&&(name in stamp)&&t+0>stamp[name]&&id==generation[name]&&cpus==oldcpus[name]&&cpu_count>0){
        elapsed=t-stamp[name]
        k=delta(name,"usage_usec")
        if(k!="null"&&k<=elapsed*1000000*cpu_count){
            pct=sprintf("%.3f",100*k/(elapsed*1000000))
            whole=sprintf("%.3f",pct/cpu_count)
        }
    }
    if(pct=="null")elapsed="null"
    memory=number(path "/memory.current");peak=number(path "/memory.peak");swap=number(path "/memory.swap.current")
    memstate="unavailable"
    subtree=value(root "/services/cgroup.subtree_control")
    if(memory=="null"&&value(root "/cgroup.controllers")~/(^| )memory( |$)/&&subtree!="?"&&subtree!~/(^| )memory( |$)/)memstate="inactive"
    if(memory!="null"){
        # A parent may be charged while some instances lack the controller.
        memstate="partial"
        if(value(path "/cgroup.subtree_control")~/(^| )memory( |$)/ && leaf_readable[name]==leaves[name] && leaves[name]>0 && !unverified[name])memstate="active"
    }
    delete v;counters(path "/memory.stat")
    anon=get("anon");file=get("file");kernel=get("kernel");slab=get("slab")
    delete v;counters(path "/memory.events");oom=get("oom");oomkill=get("oom_kill")
    end=identity(path)
    if(id!=end||t=="")return
    if(usage=="null"&&memory=="null")return
    row=sprintf("%s{\"name\":\"%s\",\"cpu_pct\":%s,\"core_equivalent_pct\":%s,\"window_s\":%s,\"usage_usec\":%s,\"user_usec\":%s,\"system_usec\":%s,\"memory_state\":\"%s\",\"memory_bytes\":%s,\"peak_bytes\":%s,\"swap_bytes\":%s,\"anon_bytes\":%s,\"file_bytes\":%s,\"kernel_bytes\":%s,\"slab_bytes\":%s,\"oom\":%s,\"oom_kill\":%s,\"verified_instances\":%d,\"memory_instances\":%d}",sep,name,whole,pct,elapsed,usage,user,sysuse,memstate,memory,peak,swap,anon,file,kernel,slab,oom,oomkill,leaves[name],leaf_readable[name]+0)
    # Reserve room for the bounded header/trailer and keep earlier rows.
    if(bytes+length(row)<=10744){printf "%s",row;bytes+=length(row);sep=",";reported++}
    if(name=="nicx-telemetry"&&self_verified&&membership(self_pid,name)!=self_instance)self_verified=0
    if(name=="nicx-telemetry"&&self_verified&&self_file!=""){
        printf "%s %s %s %s %s\n",t,whole,pct,memory,memstate > self_file
        close(self_file)
    }
    if(usage!="null")printf "%s %s %s %s %s %s %s\n",name,id,t,cpus,usage,user,sysuse > (state ".new")
}
BEGIN{
    if(root!~/^\/[A-Za-z0-9_.\/-]+$/||proc!~/^\/[A-Za-z0-9_.\/-]+$/)exit 2
    while((getline line < state)>0){
        if(split(line,a," ")!=7||!safe(a[1]))continue
        generation[a[1]]=a[2];stamp[a[1]]=a[3]+0;oldcpus[a[1]]=a[4]
        if(integer(a[5]))old[a[1],"usage_usec"]=a[5]+0
    }
    close(state)
    cpus=online();cpu_count=gsub(/:/,":",cpus)
    if(self_file!=""){printf "%s","" > self_file;close(self_file)}
    # Verify actual agent membership, not only a service name supplied by ubus.
    if(self_pid~/^[0-9]+$/){
        self_instance=membership(self_pid,"nicx-telemetry")
        if(self_instance!="")self_verified=register(self_pid,"nicx-telemetry",self_instance)
    }
    printf "%s","" > (state ".new")
}
NF>=2 && $1~/^[0-9]+$/ && safe($2) && ++scanned<=256 {
    if(self_verified && $1==self_pid && $2=="nicx-telemetry")next
    register($1,$2)
}
END{
    printf "{\"service_resources\":{\"scope\":\"procd_parent\",\"online_cores\":%d,\"rows\":[",cpu_count
    for(name in discovered)known++
    # Deterministic alphabetical selection, no duplicate parent/leaf totals.
    for(i=0;i<24;i++){
        best=""
        if(i==0&&self_verified)best="nicx-telemetry"
        else for(name in leaves)if(!(name in done)&&(best==""||name<best))best=name
        if(best=="")break
        done[best]=1;emit(best)
    }
    printf "],\"discovered_services\":%d,\"reported_services\":%d,\"omitted_or_unverified\":%d,\"mapping_limit_reached\":%s,\"agent_membership_verified\":%s}}\n",known,reported,known-reported,(scanned>256?"true":"false"),(self_verified?"true":"false")
    close(state ".new")
}
