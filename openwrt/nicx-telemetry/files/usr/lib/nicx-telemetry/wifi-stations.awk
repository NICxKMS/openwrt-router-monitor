# iw station dump, allowlisted scalar and rate metadata only.
function validmac(v){return length(v)==17&&v~/^[a-fA-F0-9][a-fA-F0-9](:[a-fA-F0-9][a-fA-F0-9]){5}$/}
function norm(v){sub(/^0+/,"",v);return v==""?"0":v}
function uint(v){if(v!~/^[0-9]+$/)return 0;v=norm(v);return length(v)<20||(length(v)==20&&("x" v)<="x18446744073709551615")}
function phy(   i,t,mode,mcs,nss,width,gi,seen,result){
    mode=mcs=nss=width=gi=""
    for(i=5;i<=NF;i++){
        t=$i
        if(t~/^(HE|EHT|VHT)-MCS$/||t=="MCS"){
            if(mode!="")return "-"
            mode=t;sub(/-MCS$/,"",mode);if(mode=="MCS")mode="HT"
            if($(i+1)!~/^[0-9]+$/||$(i+1)+0>76)return "-"
            mcs=$(++i)+0
        }else if(t~/^(HE|EHT|VHT)-NSS$/){
            if(nss!=""||$(i+1)!~/^[0-9]+$/||$(i+1)+0<1||$(i+1)+0>16)return "-"
            nss=$(++i)+0
        }else if(t~/^(5|10|20|40|80|160|320)MHz$/||t=="80+80MHz"){
            if(width!="")return "-"
            width=t
        }else if(t~/^(HE|EHT)-GI$/){
            if(gi!=""||$(i+1)!~/^[012]$/)return "-"
            gi="GI" $(++i)
        }else if(t=="short"&&$(i+1)=="GI"){if(gi!="")return "-";gi="short-GI";i++}
    }
    if(mode=="")return "-"
    result=mode "/MCS" mcs
    if(nss!="")result=result "/NSS" nss
    if(width!="")result=result "/" width
    if(gi!="")result=result "/" gi
    return result
}
function flush(){if(mac!="")print mac,signal,rx,tx,retries,failed,rxrate,txrate,connected,rxphy,txphy}
 /^Station /{
    flush();mac=tolower($2)
    if(!validmac(mac)||seen_mac[mac]++){bad=1;mac=""}
    signal=rx=tx=retries=failed=rxrate=txrate=connected=rxphy=txphy="-"
}
 /^[ \t]*signal:/{if($2~/^-?[0-9]+$/&&$2>=-127&&$2<=0)signal=$2}
 /^[ \t]*rx bytes:/{if(uint($3))rx=norm($3)}
 /^[ \t]*tx bytes:/{if(uint($3))tx=norm($3)}
 /^[ \t]*tx retries:/{if(uint($3))retries=norm($3)}
 /^[ \t]*tx failed:/{if(uint($3))failed=norm($3)}
 /^[ \t]*rx bitrate:/{if($3~/^[0-9]+([.][0-9]+)?$/&&$4=="MBit/s"&&$3+0<=100000){rxrate=$3;rxphy=phy()}}
 /^[ \t]*tx bitrate:/{if($3~/^[0-9]+([.][0-9]+)?$/&&$4=="MBit/s"&&$3+0<=100000){txrate=$3;txphy=phy()}}
 /^[ \t]*connected time:/{if(uint($3)&&$3+0<=4294967295&&$4=="seconds")connected=norm($3)}
END{flush();if(bad)exit 1}
