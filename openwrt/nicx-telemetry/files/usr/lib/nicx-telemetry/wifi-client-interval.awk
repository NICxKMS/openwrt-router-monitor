# Input is already anonymized; the persistent baseline contains no MAC addresses.
function norm(x){sub(/^0+/,"",x);return x==""?"0":x}
function less(a,b){a=norm(a);b=norm(b);return length(a)<length(b)||(length(a)==length(b)&&("x" a)<("x" b))}
function uint(x){return x~/^[0-9]+$/&&length(x)<=20&&!less("18446744073709551615",x)}
function diff(a,b,    i,j,carry,n,result){
    if(!uint(a)||!uint(b)||less(a,b))return "-"
    a=norm(a);b=norm(b);j=length(b);carry=0;result=""
    for(i=length(a);i>0;i--){n=substr(a,i,1)-(j>0?substr(b,j--,1):0)-carry;carry=n<0;if(carry)n+=10;result=n result}
    result=norm(result)
    return less("9007199254740991",result)?"-":result
}
function ageok(v){return uint(v)&&v+0<=4294967295}
function abs(v){return v<0?-v:v}
BEGIN{
    valid_index=idx~/^[0-9]+$/&&idx+0>0
    while((getline line < state)>0){
        if(split(line,p," ")!=9||p[1]!=iface||p[2]!=idx)continue
        k=p[3];previous[k]=p[4];age[k]=p[5];rx[k]=p[6];tx[k]=p[7];retry[k]=p[8];failed[k]=p[9]
    }
    close(state)
}
(NF==9||NF==11) && $1~/^[a-f0-9]+$/ && length($1)==32 {
    k=$1;window=dr=dt=dretry=dfailed="-"
    if(valid_index&&ageok($9)&&k in previous&&ageok(age[k])){
        elapsed=now-previous[k]
        # A reconnect would reset connected time. Allow two seconds of sampling
        # and driver rounding tolerance, but require a nontrivial prior age.
        if(elapsed>0&&elapsed<=1800&&age[k]>=3&&$9>=age[k]&&abs(($9-age[k])-elapsed)<=2){
            dr=diff($3,rx[k]);dt=diff($4,tx[k]);dretry=diff($5,retry[k]);dfailed=diff($6,failed[k])
            # A decrease in any observed counter invalidates the interval.
            if((uint($3)&&uint(rx[k])&&less($3,rx[k]))||
               (uint($4)&&uint(tx[k])&&less($4,tx[k]))||
               (uint($5)&&uint(retry[k])&&less($5,retry[k]))||
               (uint($6)&&uint(failed[k])&&less($6,failed[k]))){dr=dt=dretry=dfailed="-"}
            if(dr!="-"||dt!="-"||dretry!="-"||dfailed!="-")window=sprintf("%.3f",elapsed)
        }
    }
    if(valid_index&&ageok($9))print iface,idx,k,now,$9,$3,$4,$5,$6 >> nextstate
    print $0,window,dr,dt,dretry,dfailed
}
END{close(nextstate)}
