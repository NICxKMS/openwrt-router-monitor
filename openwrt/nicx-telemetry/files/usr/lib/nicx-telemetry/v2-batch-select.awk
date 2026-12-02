# V2 seal: one bounded local scan, no per-item process spawning.
# Inputs: validated registry file and spool paths, ordered by global sequence.
# Reserve accounting and critical data first, then one oldest eligible point
# per other stream before filling the remaining budget in priority order.
function take(i,    path,line,body,cost,rc,copy,s,oversize){
    s=stream[i];path=paths[i]
    if(chosen[i]||discarded[i]||blocked[s]||used[s]>=caps[s]||n>=item_limit)return
    body="";cost=0
    while((rc=getline line < path)>0){
        cost+=length(line)+1;copy=line;cost+=gsub(/[:,]/,"",copy)
        if(cost>maxbytes[s]){oversize=1;break}
        if(cost+total+4>80000){blocked[s]=1;break}
        body=body line "\n"
    }
    close(path)
    if(rc<0){bad=1;return}
    # An impossible item must not block every later item of its stream.
    # Journal the discard in the caller before publishing the new batch.
    if(oversize){print path >> discardfile;discarded[i]=1;discards++;return}
    if(!blocked[s]&&body==""){bad=1;return}
    if(blocked[s])return
    printf "%s%s",(n?",":""),body >> bodyfile
    print names[i] >> selected
    total+=cost+4;n++;used[s]++;chosen[i]=1
}
BEGIN{
    if(item_limit<1||item_limit>128)item_limit=128
    while((rc=getline line < limits)>0){
        split(line,r," ");caps[r[1]]=r[3]+0;maxbytes[r[1]]=r[4]+0;classes[r[1]]=r[5]
    }
    close(limits);if(rc<0)exit 1
    total=2048
    for(i=1;i<ARGC;i++){
        path=ARGV[i];name=path;sub(/^.*\//,"",name)
        if(split(name,f,".")!=4||length(f[1])!=13||f[1]!~/^[0-9]+$/||
           length(f[3])!=13||f[3]!~/^[0-9]+$/||!(f[2] in caps)||f[4]!=classes[f[2]])continue
        if(f[3]+0>now+0)continue
        j=++size;paths[j]=path;names[j]=name;stream[j]=f[2];priority[j]=f[4]
    }
    # All accounting and critical points fit within their own batch caps
    # under the usual workload. Do not make promises about extreme backlog.
    for(i=1;i<=size&&!bad;i++)if(priority[i]=="a")take(i)
    for(i=1;i<=size&&!bad;i++)if(priority[i]=="c")take(i)
    # One oldest record per remaining stream, independent of class.
    for(i=1;i<=size&&!bad;i++)if(priority[i]!="a"&&priority[i]!="c"&&!reserved[stream[i]]++){take(i)}
    split("k n o",order," ")
    for(j=1;j<=3&&!bad;j++)for(i=1;i<=size&&!bad;i++)if(priority[i]==order[j])take(i)
    if(n&&(close(bodyfile)!=0||close(selected)!=0))bad=1
    if(discards&&close(discardfile)!=0)bad=1
    if(bad)exit 1
    print n+0
}
