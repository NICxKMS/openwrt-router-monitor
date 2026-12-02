# Compare CPU ticks across samples. PID and start time together identify a task.
# Keep only the eight highest reported rates, using the prior sort -nr
# ordering (rounded numeric rate, then descending lexical line).
function retain(rate,pid,name,    row,i,j,n) {
    row=sprintf("%.3f %s %s",rate,pid,name)
    n=substr(row,1,index(row," ")-1)+0
    for(i=1;i<=used;i++)
        if(n>rates[i] || (n==rates[i] && row>top[i]))break
    if(i>8)return
    if(used<8)used++
    for(j=used;j>i;j--){top[j]=top[j-1];rates[j]=rates[j-1]}
    top[i]=row;rates[i]=n
}
function aggregate(line,    f,i,n) {
    n=split(line,f,/[[:space:]]+/)
    if(f[1]!="cpu" || n<9)return
    for(i=2;i<=9;i++)if(f[i]!~/^[0-9]+$/)return
    total=0
    for(i=2;i<=9;i++)total+=f[i]
    elapsed=total-previous_total
    next_snapshot=sprintf("cpu %.0f\n",total)
}
function task(line,    pid,name,fields,start,current,key,delta) {
    if(line!~/^[0-9]+ \(/ || total<=0 || count>=512)return
    pid=substr(line,1,index(line," ")-1)
    if (!match(line,/^.*\) /))return
    name=substr(line,length(pid)+3,RLENGTH-length(pid)-4)
    if (name !~ /^[A-Za-z0-9_.:\/-]+$/ || length(name)>64) name = "task"
    if (split(substr(line,RLENGTH+1), fields, " ")<20)return
    start=fields[20]
    if (start !~ /^[0-9]+$/ || fields[12] !~ /^[0-9]+$/ || fields[13] !~ /^[0-9]+$/)return
    current=fields[12]+fields[13]
    key=pid ":" start
    next_snapshot=next_snapshot sprintf("%s %s %.0f\n",pid,start,current)
    count++
    if (previous_total<=0 || elapsed<=0 || !(key in ticks))return
    delta=current-ticks[key]
    if(delta>=0 && delta<=elapsed){matched++;if(delta>0){active++;retain(100*delta/elapsed,pid,name)}}
}
BEGIN {
    while ((getline line < state) > 0) {
        split(line, fields, " ")
        if (fields[1]=="cpu") previous_total=fields[2]
        else ticks[fields[1] ":" fields[2]]=fields[3]
    }
    close(state)
    if(direct){
        # Only the first aggregate line is needed from /proc/stat.
        if((getline line < ARGV[1])!=1){failed=1;exit 1}
        close(ARGV[1]);aggregate(line)
        if(total<=0){failed=1;exit 1}
        bytes=length(line)+1
        for(arg=2;arg<ARGC&&count<512&&bytes<262144;arg++){
            path=ARGV[arg]
            rc=getline line < path
            close(path)
            # Processes may exit between enumeration and reading.
            if(rc!=1)continue
            bytes+=length(line)+1
            if(bytes>262144)break
            task(line)
        }
        if(arg<ARGC)scan_limited=1
        exit
    }
}
!direct && /^cpu / {aggregate($0)}
!direct && /^[0-9]+ \(/ {task($0)}
END {
    if(failed)exit 1
    if (total>0) {
        printf "%s",next_snapshot > (state ".new")
        if(close(state ".new")!=0)exit 1
    }
    if(coverage_file!=""){
        status=previous_total<=0||elapsed<=0?"baseline_unavailable":matched==0?"no_comparable_tasks":"observed"
        printf "{\"status\":\"%s\",\"scanned\":%d,\"matched\":%d,\"active\":%d,\"reported\":%d,\"limited\":%s}\n",status,count,matched,active,used,scan_limited?"true":"false" > coverage_file
        if(close(coverage_file)!=0)exit 1
    }
    for(i=1;i<=used;i++)print top[i]
}
