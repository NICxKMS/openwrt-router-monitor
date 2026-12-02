# Pinned Qualcomm EDMA diagnostic text. Only numeric allowlisted counters.
function uint(v){return v~/^[0-9]+$/&&length(v)<=20&&(length(v)<20||("x" v)<="x18446744073709551615")}
function add(scope,idx,name,value, k){
    if(!uint(value)){invalid++;return}
    k=scope SUBSEP idx
    if(!(k in seen)){seen[k]=++total;order[total]=k}
    if((k,name) in values){invalid++;return}
    values[k,name]=value
    names[k,++counts[k]]=name
}
{
    line=$0;sub(/^[ \t]+/,"",line);sub(/[ \t]+$/,"",line)
    if(line!~/ = /)next
    n=split(line,p," = ")
    if(n!=2){invalid++;next}
    key=p[1];v=p[2]
    if(source=="err_stats"){
        if(key!~/^(axi read error|axi write error|Rx descriptor fifo full|Rx buffer size error|Tx SRAM full|Tx data length error|Tx timeout|Tx completion buffer full)$/){invalid++;next}
        gsub(/ /,"_",key);add("errors","",key,v);next
    }
    if(key!~/^(rxdesc|rxfill|txcmpl|txdesc)\[[0-9]+\]:[a-z_]+$/){invalid++;next}
    scope=key;sub(/\[.*/,"",scope)
    idx=key;sub(/^[^[]*\[/,"",idx);sub(/\].*/,"",idx)
    name=key;sub(/^.*\]:/,"",name)
    if(length(idx)>3||idx+0>255){invalid++;next}
    if(!((source=="rx_ring_stats"&&scope=="rxdesc"&&name~/^(src_port_inval|src_port_inval_type|src_port_inval_netdev)$/)||
         (source=="rx_ring_stats"&&scope=="rxfill"&&name~/^(alloc_failed|page_alloc_failed)$/)||
         (source=="tx_ring_stats"&&scope=="txcmpl"&&name~/^(invalid_buffer|errors|desc_with_more_bit|no_pending_desc)$/)||
         (source=="tx_ring_stats"&&scope=="txdesc"&&name~/^(no_desc_avail|tso_max_seg_exceed)$/))){invalid++;next}
    add(scope,sprintf("%d",idx+0),name,v)
}
END{
    budget=(source=="tx_ring_stats"?6200:source=="rx_ring_stats"?2500:900)
    for(i=1;i<=total;i++){
        k=order[i];split(k,a,SUBSEP)
        expected=(a[1]=="errors"?8:a[1]=="rxdesc"?3:a[1]=="txcmpl"?4:2)
        if(counts[k]!=expected)partial=1
        row=sprintf("{\"scope\":\"%s\",\"index\":%s,\"counters\":{",a[1],(a[2]==""?"null":a[2]))
        important=0
        for(j=1;j<=counts[k];j++){
            name=names[k,j]
            row=row sprintf("%s\"%s\":\"%s\"",(j>1?",":""),name,values[k,name])
            if(name!="desc_with_more_bit"&&values[k,name]+0>0)important=1
        }
        row=row "}}"
        records[i]=row;priority[i]=important
    }
    printf "{\"status\":\"%s\",\"total_rows\":%d,\"rows\":[",(invalid?"invalid_response":total?(partial?"observed_partial":"observed"):"unrecognized"),total
    if(!invalid)for(pass=1;pass>=0;pass--)for(i=1;i<=total;i++){
        if(priority[i]!=pass||out>=64)continue
        row=records[i]
        if(used+length(row)+1>budget)continue
        printf "%s%s",(out++?",":""),row;used+=length(row)+1
    }
    printf "]}\n"
}
