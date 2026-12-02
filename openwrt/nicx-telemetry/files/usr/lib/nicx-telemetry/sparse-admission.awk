# The compact fragment was read once from the atomically published cache.
# Timestamp, when present, is the final top-level field. Count structural
# punctuation conservatively just like json_budget_bytes.
NR==1 {
    size=length($0)
    if(key!=""){
        marker="\"" key "\":"
        tail=$0;found=0
        while((pos=index(tail,marker))>0){
            tail=substr(tail,pos+length(marker));found=1
        }
        if(found){
            gsub(/^[[:space:]]+|[[:space:]]+$/,"",tail)
            if(tail!~/^[0-9]+([.][0-9]+)?$/){print "invalid";exit}
            if(tail+0>uptime+0){print "future";exit}
        }
    }
    storage=size+1+gsub(/[:,]/,"")
    printf "ready %d %d\n",size,storage
}
