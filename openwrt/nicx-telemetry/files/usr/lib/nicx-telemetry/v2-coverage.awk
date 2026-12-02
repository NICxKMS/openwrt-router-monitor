# Bounded producer-scoped loss ledger. Main loop is the sole writer.
# Stream, skipped, failed, evicted, privacy, rejected, quarantined.
function uint(v){return v~/^(0|[1-9][0-9]*)$/ && length(v)<=9}
function sat(v){return v>999999999?999999999:v}
function validid(v){return length(v)==36 && v~/^[0-9a-fA-F-]+$/}
function bad(){failed=1;exit 1}
BEGIN{
    count=split("cpu memory traffic pressure temperature connectivity wifi sqm cake_tins process_cpu process_memory conntrack routing services hardware filesystem agent_health structural logs critical diagnostics unknown",names," ")
    for(i=1;i<=count;i++)known[names[i]]=1
    split("skipped failed evicted privacy rejected quarantined",reasons," ")
    for(i=1;i<=6;i++)col[reasons[i]]=i
    while((rc=getline line < ledger)>0){
        n=split(line,f," ")
        if(f[1]=="@skipped"||f[1]=="@rejected"||f[1]=="@quarantined"||f[1]=="@failed"||f[1]=="@evicted"||f[1]=="@privacy"){
            if(n!=2||!validid(f[2])||f[1] in markers)bad()
            markers[f[1]]=f[2];continue
        }
        if(n!=7||!(f[1] in known)||f[1] in seen)bad()
        seen[f[1]]=1
        for(i=1;i<=6;i++){if(!uint(f[i+1]))bad();v[f[1],i]=f[i+1]+0}
    }
    close(ledger);if(rc<0)bad()
    if(mode=="apply"){
        if(!(reason in col))bad()
        if((reason=="rejected"||reason=="quarantined")&&event=="")bad()
        if(event!=""){
            if((reason!="skipped"&&reason!="rejected"&&reason!="quarantined"&&reason!="failed"&&reason!="evicted"&&reason!="privacy")||!validid(event))bad()
            if(markers["@" reason]==event)replay=1
        }
    }else if(mode!="snapshot"&&mode!="totals")bad()
}
{
    if(mode!="apply"||NF!=2||!($1 in known)||!uint($2))bad()
    if(!replay){c=col[reason];v[$1,c]=sat(v[$1,c]+$2);seen[$1]=1}
}
END{
    if(failed)exit 1
    if(mode=="apply"){
        if(event!="")markers["@" reason]=event
        for(i=1;i<=6;i++)if(("@" reasons[i]) in markers)print "@" reasons[i],markers["@" reasons[i]]
        for(j=1;j<=count;j++){s=names[j];if(!(s in seen))continue;printf "%s",s;for(i=1;i<=6;i++)printf " %.0f",v[s,i];print ""}
    }else{
        for(j=1;j<=count;j++)for(i=1;i<=6;i++)tot[i]+=v[names[j],i]
        lost=sat(tot[2]+tot[3]+tot[4]+tot[6]);skipped=sat(tot[1]);rejected=sat(tot[5])
        if(mode=="totals"){printf "%.0f %.0f %.0f\n",lost,skipped,rejected;exit}
        printf "{\"local_loss_count\":%.0f,\"skipped_slots\":%.0f,\"server_rejected_count\":%.0f,\"coverage\":{\"version\":1,\"streams\":{",lost,skipped,rejected
        comma=""
        for(j=1;j<=count;j++){
            s=names[j];sum=0;for(i=1;i<=6;i++)sum+=v[s,i];if(!sum)continue
            printf "%s\"%s\":[",comma,s;for(i=1;i<=6;i++)printf "%s%.0f",(i>1?",":""),v[s,i];printf "]";comma=","
        }
        print "}}}"
    }
}
