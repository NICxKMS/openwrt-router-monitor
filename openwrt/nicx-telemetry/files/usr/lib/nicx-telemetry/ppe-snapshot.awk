# Pinned PPE sparse hardware-table output. Indices are decimal, not ifindexes.
function uint(v,max){return v~/^[0-9]+$/&&length(v)<=10&&v+0<=max}
function init(label,scope,indexkind,fields,limits){
    labels[label]=scope;idxkind[label]=indexkind;keys[label]=fields;maxima[label]=limits
}
BEGIN{
    if(source=="bm"){
        init("BM SILENT_DROP:","silent_drop","port","drops","4294967295")
        init("BM OVERFLOW_DROP:","overflow_drop","port","drops","4294967295")
        init("BM USED/REACT:","buffer","port","used react","2047 511")
    }else if(source=="parse")init("PARSE TPRX/IPRX:","parse","port","tunnel ingress","4294967295 4294967295")
    else if(source=="port_rx"){
        init("PORT RX/RX_DROP:","port_rx","port","rx drops","4294967295 4294967295")
        init("VPORT RX/RX_DROP:","vport_rx","port","rx drops","4294967295 4294967295")
    }else if(source=="vlan_rx")init("VLAN RX:","vlan_rx","vsi","rx","4294967295")
    else if(source=="l2_forward")init("L2 RX/RX_DROP:","l2","vsi","rx drops","4294967295 4294967295")
    else if(source=="vlan_tx")init("VLAN TX:","vlan_tx","vsi","tx","4294967295")
    else if(source=="port_tx"){
        init("VPORT TX/TX_DROP:","vport_tx","port","tx drops","4294967295 4294967295")
        init("PORT TX/TX_DROP:","port_tx","port","tx drops","4294967295 4294967295")
    }else if(source=="qm")init("QUEUE TX/PEND/DROP:","queue","queue","tx pending drops","4294967295 8191 4294967295")
    else if(source=="cpu_code")init("CPU CODE:","cpu_code","","packets","4294967295")
}
function emit(token,   a,b,c,n,j,k,idx,code,field,lim,scope,vals,prefix,row){
    scope=labels[section];code=""
    if(source=="cpu_code"){
        if(token~/^[0-9]+\(cpucode:[0-9]+\)$/){
            split(token,a,/[():]/);idx=a[3];n=1;b[1]=a[1];scope="cpu_code"
            if(!uint(idx,255)){invalid++;return}
        }else if(token~/^[0-9]+\(port=[0-9]+\),dropcode:[0-9]+$/){
            split(token,a,/[()=,:]/);idx=a[3];code=a[6];n=1;b[1]=a[1];scope="drop_code"
            if(!uint(idx,7)||!uint(code,127)){invalid++;return}
        }else{invalid++;return}
    }else{
        n=split(token,a,/[()=]/)
        if(n!=4||a[4]!=""||a[2]!=idxkind[section]||!uint(a[3],source=="qm"?299:source=="vlan_rx"||source=="vlan_tx"||source=="l2_forward"?63:255)){invalid++;return}
        idx=a[3];n=split(a[1],b,"/")
    }
    if(n!=split(keys[section],field," ")||n!=split(maxima[section],lim," ")){invalid++;return}
    for(j=1;j<=n;j++)if(!uint(b[j],lim[j]+0)){invalid++;return}
    k=scope SUBSEP (idx+0) SUBSEP code
    if(seen[k]++){invalid++;return}
    total++
    # Favor nonzero drop/event records over ordinary traffic if the file is dense.
    row=sprintf("{\"scope\":\"%s\",\"index\":%d",scope,idx+0)
    if(code!="")row=row sprintf(",\"code\":%d",code+0)
    row=row ",\"counters\":{"
    for(j=1;j<=n;j++)row=row sprintf("%s\"%s\":\"%.0f\"",(j>1?",":""),field[j],b[j]+0)
    row=row "}}"
    priority=(scope=="drop_code"&&code+0!=0)||(field[n]=="drops"&&b[n]+0>0)
    if(priority){if(hot<8)high[++hot]=row}
    else if(cold<8)low[++cold]=row
}
{
    line=$0;sub(/^[ \t]+/,"",line);sub(/[ \t]+$/,"",line)
    if(line=="")next
    for(label in labels)if(index(line,label)==1){
        section=label;headers[label]=1;line=substr(line,length(label)+1);break
    }
    sub(/^[ \t]+/,"",line)
    if(line=="")next
    if(section==""){invalid++;next}
    # Hardware table counters use a minimum print width, not a delimiter.
    # CPU dropcode records have no closing delimiter after the code, so keep
    # their line/token grammar rather than guessing where a number ends.
    if(source=="cpu_code"){
        n=split(line,t,/[ \t]+/)
        for(i=1;i<=n;i++)emit(t[i])
    }else while(line!=""){
        if(!match(line,/^[0-9\/]+\([a-z_]+=[0-9]+\)/)){invalid++;break}
        emit(substr(line,1,RLENGTH))
        line=substr(line,RLENGTH+1);sub(/^[ \t]+/,"",line)
    }
}
END{
    for(label in labels)if(!(label in headers))missing++
    printf "{\"status\":\"%s\",\"total_rows\":%d,\"rows\":[",(invalid||missing?"invalid_response":"observed_sparse"),total
    if(!invalid&&!missing){
        for(i=1;i<=hot&&out<8;i++)printf "%s%s",(out++?",":""),high[i]
        for(i=1;i<=cold&&out<8;i++)printf "%s%s",(out++?",":""),low[i]
    }
    printf "]}\n"
}
