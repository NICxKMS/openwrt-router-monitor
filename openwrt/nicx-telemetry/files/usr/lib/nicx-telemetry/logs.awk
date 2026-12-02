# One bounded slice, grouped AFTER redaction. No unredacted log files on disk.
function quote(s, i,c,out) {
    gsub(/[^ -~]/,"?",s);out="\""
    for(i=1;i<=length(s);i++){
        c=substr(s,i,1)
        if(c=="\\")out=out "\\\\"
        else if(c=="\"")out=out "\\\""
        else out=out c
    }
    return out "\""
}
function redact(s, lower) {
    lower=tolower(s)
    # Secret-bearing lines are entirely suppressed; token spellings vary by service.
    if(lower ~ /(authorization|bearer|password|passwd|psk|secret|token|api.key|private.key|cookie|nxd_[[:xdigit:]]|nxe_[[:xdigit:]]|eyj[a-z0-9_-]+\.[a-z0-9_-]+\.[a-z0-9_-]+)/) return "[credential-bearing log redacted]"
    if(private_v2 && lower ~ /(sb_secret_|sb_publishable_|refresh[ _-]*token|access[ _-]*key|client[ _-]*secret|passphrase|ssid[=: ]|wpa[ _-]*key|private[ _-]*key|begin [a-z ]*private key|gh[pousr]_[a-z0-9]|github_pat_|xox[baprs]-|akia[a-z0-9]{16}|asia[a-z0-9]{16}|aiza[a-z0-9_-]{35}|sk_(live|test)_[a-z0-9]+|npm_[a-z0-9]+|ssh-(rsa|ed25519)[[:space:]]+|[a-z][a-z0-9+.-]*:\/\/|[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/) return "[credential-bearing log redacted]"
    if(!addresses) {
        gsub(/[[:xdigit:]][[:xdigit:]](:[[:xdigit:]][[:xdigit:]])(:[[:xdigit:]][[:xdigit:]])(:[[:xdigit:]][[:xdigit:]])(:[[:xdigit:]][[:xdigit:]])(:[[:xdigit:]][[:xdigit:]])/,"[MAC]",s)
        gsub(/[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+/,"[IP]",s)
        # Conservative IPv6 replacement, including compressed and link-local forms.
        gsub(/[[:xdigit:]]*:[[:xdigit:]:]*:[[:xdigit:]:.]+(%[a-zA-Z0-9_.-]+)?/,"[IPv6]",s)
    }
    gsub(/[^ -~]/,"?",s)
    return substr(s,1,1024)
}
function clock_is_synced( line,readable) {
    if(no_wall)return 0
    if(!stream)return synced
    readable=((getline line < clock_marker)>=0)
    close(clock_marker)
    return readable
}
function fail_reader() { fatal=1;exit 1 }
function publish_drops( tmp) {
    if(dropfile=="" || (drops_published && last_drops==dropped))return
    if(dropped>999999999)dropped=999999999
    tmp=dropfile ".new"
    print dropped+0 > tmp
    if(close(tmp)!=0 || system("mv " tmp " " dropfile)!=0){
        # V2 must mark the interrupted reader epoch uncertain. V1 retries
        # the counter publication on the next tick without losing log data.
        if(private_v2)fail_reader()
        return
    }
    drops_published=1;last_drops=dropped
}
function emit( i,k,path,chunk,sep,allowed,published_count) {
    if(!groups){publish_drops();return}
    if(stream){
        slot=(slot+1)%4;path=spool "/" slot ".ready"
        allowed=(system("test ! -e " path)==0)
        if(!allowed){for(i=1;i<=groups;i++)dropped+=counts[order[i]]}
        if((getline line < "/proc/uptime")>0){split(line,t," ");uptime=t[1]}close("/proc/uptime")
    }else allowed=1
    emitted_bytes=0
    for(priority=0;priority<=7;priority++)for(i=1;i<=groups;i++){
        k=order[i];if(k=="" || level[k]!=priority)continue
        row=sprintf("{\"uptime_s\":%s,\"observed_at\":%s,\"severity\":%d,\"service\":%s,\"message\":%s,\"count\":%d,\"first_at\":%s,\"last_at\":%s}",uptime,first[k],level[k],quote(svc[k]),quote(msg[k]),counts[k],first[k],last[k])
        if(allowed){if(stream){if(emitted_bytes+length(row)+1<=16000){print row > (spool "/current.tmp");emitted_bytes+=length(row)+1;published_count+=counts[k]}else dropped+=counts[k]}else print row}
        delete counts[k];delete msg[k];delete svc[k];delete level[k];delete order[i];delete first[k];delete last[k]
    }
    if(stream && allowed && emitted_bytes){
        if(close(spool "/current.tmp")!=0)fail_reader()
        if(system("mv " spool "/current.tmp " path)!=0){
            dropped+=published_count
            # A known failed rename did not publish this chunk. Never
            # append a later slice to that stale temporary file.
            if(system("rm -f " spool "/current.tmp")!=0)fail_reader()
        }
    }
    groups=0;seen=0;low_seen=0
    publish_drops()
}
BEGIN {split("Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec",months," ");for(i=1;i<=12;i++)month[months[i]]=i;
sev["emerg"]=0;sev["alert"]=1;sev["crit"]=2;sev["err"]=3;sev["warn"]=4;sev["warning"]=4;sev["notice"]=5;sev["info"]=6;sev["debug"]=7;if(!budget)budget=100;if(clock_marker=="")clock_marker="/tmp/nicx-telemetry-clock-synced"}
{
    if(stream && $0=="__NICX_TICK__"){emit();next}
    # DNS query/reply logging and URL-like request records are never exported.
    if(tolower($0) ~ /(query\[|reply .* is |\/dns-query|https?:\/\/|dnsmasq.*(cached|forwarded))/)next
    n=split($6,p,"."); severity=(p[n] in sev)?sev[p[n]]:5
    if(severity>threshold)next
    service=$7;sub(/\[[0-9]+\]:?$/,"",service);sub(/:$/,"",service)
    if(service !~ /^[a-zA-Z0-9_.\/-]+$/)service="system"
    message=$0;for(i=1;i<=7;i++) sub(/^[^ \t]+[ \t]+/,"",message)
    # DNS backends may log queried names under many reply prefixes. Retain only
    # known operational formats which carry no hostnames or query data.
    if(private_v2 && tolower(service) ~ /(^|\/)(adguardhome|unbound|smartdns|dnscrypt-proxy|stubby|https-dns-proxy|named)([.-]|$)/)next
    if(tolower(service) ~ /(^|\/)dnsmasq([.-]|$)/ && !(message ~ /^started, version [0-9.]+ (cachesize [0-9]+|cache disabled)$/ ||
        message ~ /^exiting on receipt of SIG(TERM|INT)$/ ||
        message ~ /^compile time options: ([a-zA-Z0-9_-]+ ?)+$/))next
    if(stream){
        # Leave 20% of the occurrence budget available for later critical messages.
        if(seen>=budget || (severity>3 && low_seen>=int(budget*0.8))){dropped++;next}
        seen++;if(severity>3)low_seen++
    }else if(++seen>budget){dropped++;next}
    service=substr(redact(service),1,64);message=redact(message);key=severity SUBSEP service SUBSEP message
    if(!(key in counts)){
        slot_index=0
        if(stream && groups>=12){
            # Evict one lower-priority group instead of letting a notice storm hide OOM.
            if(severity<=3)for(j=groups;j>0;j--)if(level[order[j]]>3){slot_index=j;break}
            if(!slot_index){dropped++;next}
            previous=order[slot_index];dropped+=counts[previous]
            delete counts[previous];delete msg[previous];delete svc[previous];delete level[previous];delete first[previous];delete last[previous]
        }else slot_index=++groups
        order[slot_index]=key;msg[key]=message;svc[key]=substr(service,1,64);level[key]=severity
    }
    timestamp="null"
    if(clock_is_synced() && ($2 in month) && $5>=2025 && $5<=2100 && $3>=1 && $3<=31 && $4~/^[0-9][0-9]:[0-9][0-9]:[0-9][0-9]$/)
        timestamp=quote(sprintf("%04d-%02d-%02dT%sZ",$5,month[$2],$3,$4))
    if(!counts[key])first[key]=timestamp
    last[key]=timestamp
    counts[key]++
}
END { if(!fatal)emit() }
