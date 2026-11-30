# Input: a du -ak snapshot. Only delete known spool filenames; pin all
# records referenced by the immutable pending body.
BEGIN{
    while((rc=getline name < pinned)>0)keep[name]=1
    close(pinned);if(rc<0)bad=1
}
{
    if(!match($0,/^[0-9]+[ \t]+/)){bad=1;next}
    bytes=substr($0,1,RLENGTH)*1024;path=substr($0,RLENGTH+1)
    if(path==root){total=bytes;have=1;next}
    if(index(path,root "/")!=1)next
    name=substr(path,length(root)+2)
    if(split(name,f,".")!=4||length(f[1])!=13||f[1]!~/^[0-9]+$/||
        length(f[3])!=13||f[3]!~/^[0-9]+$/||f[4]!~/^[onkac]$/)next
    if(name in keep)next
    n++;paths[n]=path;sizes[n]=bytes;seq[n]=f[1]+0;priority[n]=index("onkac",f[4])
}
END{
    if(bad||!have)exit 1
    # du order is filesystem-specific; choose oldest within each class.
    # The spool is bounded (normally <=384 allocated 4KiB records).
    while(total>limit){
        best=0
        for(i=1;i<=n;i++)if(!removed[i]&&(!best||priority[i]<priority[best]||
            (priority[i]==priority[best]&&seq[i]<seq[best])))best=i
        if(!best)break
        print paths[best];removed[best]=1;total-=sizes[best]
    }
}
