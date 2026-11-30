# Queue files are immutable, locally generated JSON. Read only candidates
# that can still fit, and stage output without removing any queue records.
BEGIN{
    for(i=1;i<ARGC;i++){
        path=ARGV[i];kind=substr(path,length(path),1)
        if(kind!="s"&&kind!="c"&&kind!="l")continue
        if(blocked[kind]||(kind=="s"?samples>=12:logs>=100))continue
        body="";cost=0;invalid=0
        while((rc=getline line < path)>0){
            cost+=length(line)+1
            copy=line;cost+=gsub(/[:,]/,"",copy)
            if(cost>record_limit){invalid=1;break}
            body=body line "\n"
        }
        close(path)
        if(rc<0)exit 1
        # All supported producer records fit even with maximum inventory and
        # diagnostic reservations. Invalid legacy files cannot block their class.
        if(invalid || body==""){
            print path >> rejected_file;rejected++;continue
        }
        if(cost+used+1>limit){blocked[kind]=1;continue}
        used+=cost+1
        if(kind=="s"){
            printf "%s%s",(samples++?",":""),body >> sample_file
        }else{
            printf "%s%s",(logs++?",":""),body >> log_file
        }
        print path >> selected_file
    }
    if(samples&&close(sample_file)!=0)exit 1
    if(logs&&close(log_file)!=0)exit 1
    if((samples||logs)&&close(selected_file)!=0)exit 1
    if(rejected&&close(rejected_file)!=0)exit 1
    printf "%d %d\n",samples,logs
    exit 0
}
