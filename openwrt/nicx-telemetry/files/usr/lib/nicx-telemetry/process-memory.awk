# One bounded pass across process status and smaps_rollup. Never read cmdline/env.
# First input: procd PID-to-service map (pid service package-version or -).
# Remaining input: /proc/[0-9]*/status. Kernel threads have no VmRSS.
function safe(s) { return s ~ /^[A-Za-z0-9_.:+@-]+$/ && length(s)<=80 }
function val(v) { return v=="" ? "null" : sprintf("%.0f",v) }
function identity(path,    line,rest,a) {
    if ((getline line < path)!=1) { close(path);return "" }
    close(path);rest=line;sub(/^.*\) /,"",rest);split(rest,a," ");return a[20]
}
function pss(pid,path,start,    line,a,end,k) {
    if (!read_pss) return
    if (start=="") return
    while ((getline line < (path "/smaps_rollup"))>0) {
        split(line,a,/[[:space:]]+/)
        if (a[2] !~ /^[0-9]+$/) continue
        k=a[1]
        if(k=="Pss:") p[pid]=a[2]+0
        else if(k=="Pss_Anon:") anon[pid]=a[2]+0
        else if(k=="Pss_File:") file[pid]=a[2]+0
        else if(k=="Pss_Shmem:") shmem[pid]=a[2]+0
        else if(k=="SwapPss:") swap[pid]=a[2]+0
        else if(k=="Swap:") swapped[pid]=a[2]+0
        else if(k=="Private_Clean:") clean[pid]=a[2]+0
        else if(k=="Private_Dirty:") dirty[pid]=a[2]+0
        else if(k=="Private_Hugetlb:") huge[pid]=a[2]+0
    }
    close(path "/smaps_rollup")
    end=identity(path "/stat")
    if(start!=end) { delete p[pid];delete anon[pid];delete file[pid];delete shmem[pid];delete swap[pid];delete swapped[pid];delete clean[pid];delete dirty[pid];delete huge[pid];return }
    if((pid in clean)&&(pid in dirty))uss[pid]=clean[pid]+dirty[pid]
}
function finish(    path) {
    if (pid=="" || rss=="" || pid !~ /^[0-9]+$/ || parent !~ /^[0-9]+$/) return
    gsub(/[^A-Za-z0-9_.:+@-]/,"_",name);name=substr(name,1,80);if(name=="")name="unknown"
    observed++
    if (count>=256) { omitted++;return }
    path=previous;sub(/\/status$/,"",path)
    count++;ids[count]=pid;n[pid]=name;pp[pid]=parent;r[pid]=rss+0;total_rss+=rss
    pss(pid,path,start_before)
    if(pid in p) { measured++;total_pss+=p[pid] }
}
# Read explicitly: a disappearing PID must not abort all other measurements.
BEGIN {
    map=ARGV[1]
    while ((getline line < map)>0) {
        split(line,fields,/[[:space:]]+/)
        if(fields[1] ~ /^[0-9]+$/ && safe(fields[2])) {
            owner[fields[1]]=fields[2]
            if(fields[3]~/^[A-Za-z0-9_.:+@~-]+$/&&length(fields[3])<=160&&fields[3]!="-")pkg[fields[2]]=fields[3]
        }
    }
    close(map)
    for(arg=2;arg<ARGC;arg++) {
        previous=ARGV[arg];pid=parent=rss=name=""
        start_before=""
        if(read_pss){stat_path=previous;sub(/\/status$/,"/stat",stat_path);start_before=identity(stat_path)}
        while ((getline line < previous)>0) {
            split(line,fields,/[[:space:]]+/)
            if(fields[1]=="Name:")name=fields[2]
            else if(fields[1]=="Pid:")pid=fields[2]
            else if(fields[1]=="PPid:")parent=fields[2]
            else if(fields[1]=="VmRSS:"&&fields[2]~/^[0-9]+$/)rss=fields[2]
        }
        close(previous)
        finish()
    }
    exit
}
function group(pid,    cur,depth,root) {
    cur=pid;root=pid
    for(depth=0;depth<32;depth++) {
        if(cur in owner) return "service:" owner[cur]
        if(!(cur in pp)||pp[cur]<=1||pp[cur]==cur) break
        if(pp[cur] in owner) return "service:" owner[pp[cur]]
        if(!(pp[cur] in n)) break
        root=pp[cur];cur=root
    }
    return "process:" n[root]
}
function child(pid) {
    output=output sprintf("{\"pid\":%s,\"ppid\":%s,\"name\":\"%s\",\"rss_kb\":%s,\"pss_kb\":%s,\"uss_kb\":%s}",pid,pp[pid],n[pid],val(r[pid]),val(p[pid]),val(uss[pid]))
}
function member(pid) {
    output=output sprintf("{\"pid\":%s,\"ppid\":%s,\"name\":\"%s\",\"rss_kb\":%s,\"pss_kb\":%s,\"pss_anon_kb\":%s,\"pss_file_kb\":%s,\"pss_shmem_kb\":%s,\"swap_pss_kb\":%s,\"uss_kb\":%s,\"private_hugetlb_kb\":%s,\"swap_kb\":%s}",pid,pp[pid],n[pid],val(r[pid]),val(p[pid]),val(anon[pid]),val(file[pid]),val(shmem[pid]),val(swap[pid]),val(uss[pid]),val(huge[pid]),val(swapped[pid]))
}
END {
    for(i=1;i<=count;i++) {
        pid=ids[i];g=group(pid);groups[pid]=g;gc[g]++;gr[g]+=r[pid]
        if(pid in p && p[pid]!=""){gp[g]+=p[pid];gm[g]++}
    }
    render(summary_only,32,8)
    if (max_bytes>0 && length(output)+1>max_bytes && !summary_only) render(1,32,8)
    # Long service/package names can exceed even the group-only budget.
    # Progressively reduce the ranked subset using the SAME sampled data.
    if(max_bytes>0 && length(output)+1>max_bytes) {
        render(1,16,8)
        if(length(output)+1>max_bytes)render(1,8,4)
        if(length(output)+1>max_bytes)render(1,0,0)
        if(length(output)+1>max_bytes)exit 1
    }
    print output
}
function render(summary,group_limit,task_limit,    i,j,k,g,pid,best,label,members,shown_count,shown_rss,shown_pss,shown,top) {
    output=""
    output=output sprintf("{\"process_accounting\":{\"observed\":%d,\"scanned\":%d,\"pss_measured\":%d,\"omitted\":%d,\"rss_kb\":%.0f,\"measured_pss_kb\":%s},\"process_groups\":[",observed,count,measured,omitted,total_rss,(measured?val(total_pss):"null"))
    # Largest groups first. Bound displayed groups/members independently of totals.
    # Group rows remain complete even where child display is truncated.
    for(j=1;j<=group_limit;j++) {
        best=""
        for(g in gc) if(!(g in shown) && (best==""||gr[g]>gr[best]||(gr[g]==gr[best]&&g<best))) best=g
        if(best=="") break
        shown[best]=1;label=best;sub(/^[^:]+:/,"",label)
        output=output sprintf("%s{\"name\":\"%s\",\"kind\":\"%s\",\"package\":%s,\"count\":%d,\"pss_count\":%d,\"rss_kb\":%.0f,\"pss_kb\":%s,\"members\":[",(j==1?"":","),label,(best~/^service:/?"service":"process"),(best~/^service:/&&label in pkg?"\"" pkg[label] "\"":"null"),gc[best],gm[best]+0,gr[best],(gm[best]?val(gp[best]):"null"))
        k=0
        for(i=1;i<=count && !summary && k<12 && members<64;i++) {
            pid=ids[i];if(groups[pid]!=best)continue
            output=output sprintf("%s",k?",":"");child(pid);k++;members++
        }
        output=output sprintf("]}")
        shown_count+=gc[best];shown_rss+=gr[best];shown_pss+=gp[best]
    }
    output=output sprintf("],\"process_group_omitted_count\":%d,\"process_group_omitted_rss_kb\":%.0f,\"process_group_omitted_pss_kb\":%s,\"processes\":[",count-shown_count,total_rss-shown_rss,(measured?val(total_pss-shown_pss):"null"))
    # Keep a concise largest-process list without a second smaps walk.
    for(j=1;j<=task_limit;j++) {
        best=""
        for(i=1;i<=count;i++) { pid=ids[i];if(!(pid in top)&&(best==""||r[pid]>r[best]))best=pid }
        if(best=="")break
        top[best]=1;output=output sprintf("%s",j==1?"":",");member(best)
    }
    output=output "]}"
}
